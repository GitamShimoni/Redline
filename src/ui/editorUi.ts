import * as vscode from 'vscode'
import { isOneLineEdit, type Hunk } from '../core/hunks'
import { paletteEntry } from '../../claude-plugin/hooks/lib/colors.js'
import { matchWhy } from '../../claude-plugin/hooks/lib/why.js'
import { stripEol } from '../core/text'
import { readWhy } from '../review/files'
import { anchorLine, fileLabel, hoverMarkdown, hunkCovers, planDecorations, positionLabel, type WhyInfo } from './plan'
import { config, enabled, isKilled, type ReviewStore } from './store'
import { deletedFile, richMode } from './insets'

const color = (id: string) => new vscode.ThemeColor(id)
const rgba = (rgb: number[], a: number) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`

/** Additions and removals keep the usual diff colors in every worktree, so the kind of change reads at a glance. */
const ADDED_RGB = [46, 180, 90]
const REMOVED_RGB = [230, 70, 70]

/**
 * The mark in the gutter of each change's first line (the line right under its Accept / Reject row): a bar in the
 * worktree's color, with a red notch when lines were removed there. Nothing on that line is drawn with a border:
 * borders and other overlays next to the button row can sit on top of it and swallow clicks.
 */
const gutterMark = (rgb: number[], removed: boolean) => {
  const notch = removed ? `<path d="M0 1 L5 5 L0 9 Z" fill="${rgba(REMOVED_RGB, 1)}"/>` : ''
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect x="7" y="1" width="5" height="14" rx="2" fill="${rgba(rgb, 1)}"/>${notch}</svg>`
  return vscode.window.createTextEditorDecorationType({
    gutterIconPath: vscode.Uri.parse('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')),
    gutterIconSize: 'contain',
    overviewRulerColor: removed ? rgba(REMOVED_RGB, 0.9) : undefined,
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  })
}

/** Draws the marks for every visible editor: green added lines (background only), the worktree's color in the gutter. */
export class Decorator implements vscode.Disposable {
  private marks = new Map<string, vscode.TextEditorDecorationType>()
  private added = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: color('diffEditor.insertedLineBackground'),
    overviewRulerColor: rgba(ADDED_RGB, 0.9),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  })
  private words = vscode.window.createTextEditorDecorationType({
    backgroundColor: color('diffEditor.insertedTextBackground'),
  })
  private ghost = vscode.window.createTextEditorDecorationType({
    after: {
      color: color('redline.ghostText'),
      fontStyle: 'italic',
      margin: '0 0 0 2em',
      textDecoration: 'line-through; opacity: 0.75',
    },
  })
  private subs: vscode.Disposable[]

  constructor(private store: ReviewStore) {
    this.subs = [
      store.onDidChange(() => this.drawAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.drawAll()),
    ]
  }

  private mark(name: string, removed: boolean): vscode.TextEditorDecorationType {
    const key = name + (removed ? ':r' : '')
    let m = this.marks.get(key)
    if (!m) {
      m = gutterMark(paletteEntry(name).rgb, removed)
      this.marks.set(key, m)
    }
    return m
  }

  drawAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.draw(ed)
  }

  private draw(ed: vscode.TextEditor): void {
    const rev = this.store.review(ed.document.uri)
    const mine = rev ? this.store.colorOf(rev.root) : undefined
    // In rich mode the removed lines are shown as red rows, so the faded "was:" text would repeat them
    const plan = planDecorations(
      rev?.hunks ?? [],
      ed.document.lineCount,
      config().get('ghostText', true) && !richMode(),
    )
    const line = (n: number) => ed.document.lineAt(Math.min(n, ed.document.lineCount - 1)).range
    for (const [key, m] of this.marks) if (!mine || !key.startsWith(mine)) ed.setDecorations(m, [])
    ed.setDecorations(
      this.ghost,
      plan.ghosts.map((g) => ({ range: line(g.line), renderOptions: { after: { contentText: g.text } } })),
    )
    ed.setDecorations(this.added, plan.added.map(line))
    ed.setDecorations(
      this.words,
      plan.words.map((w) => new vscode.Range(w.line, w.start, w.line, w.end)),
    )
    if (!mine || !rev) return
    const n = ed.document.lineCount
    const removedHere = (h: Hunk) => h.oldLines.length > 0 && !isOneLineEdit(h)
    ed.setDecorations(
      this.mark(mine, false),
      rev.hunks.filter((h) => !removedHere(h)).map((h) => line(anchorLine(h, n))),
    )
    ed.setDecorations(
      this.mark(mine, true),
      rev.hunks.filter(removedHere).map((h) => line(anchorLine(h, n))),
    )
  }

  dispose(): void {
    for (const t of [this.ghost, this.added, this.words, ...this.marks.values()]) t.dispose()
    for (const d of this.subs) d.dispose()
  }
}

/** 🟦 be-kling4 · ✓ Accept · ✕ Reject · Ask · Why · ⌄ N removed · Diff above every change (codicons). */
export class Lenses implements vscode.CodeLensProvider, vscode.Disposable {
  private emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeCodeLenses = this.emitter.event
  private sub: vscode.Disposable

  constructor(private store: ReviewStore) {
    this.sub = store.onDidChange(() => this.emitter.fire())
  }

  dispose(): void {
    this.sub.dispose()
    this.emitter.dispose()
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!config().get<boolean>('codeLens', true) || richMode()) return []
    const del = deletedFile(this.store, doc.uri)
    if (del) {
      const range = new vscode.Range(0, 0, 0, 0)
      const fileUri = vscode.Uri.file(del.fsPath).toString()
      return [
        new vscode.CodeLens(range, {
          title: this.store.labelOf(del.root) + ' · Deleted file',
          command: 'redline.list',
        }),
        new vscode.CodeLens(range, {
          title: '$(check) Accept (keep deleted)',
          command: 'redline.acceptFile',
          arguments: [fileUri],
        }),
        new vscode.CodeLens(range, {
          title: '$(close) Reject (restore)',
          command: 'redline.rejectFile',
          arguments: [fileUri],
        }),
      ]
    }
    const rev = this.store.review(doc.uri)
    if (!rev) return []
    const uri = doc.uri.toString()
    const label = this.store.labelOf(rev.root)
    // A new empty file (or a binary / too large one): one row for the whole file
    const note = { added: 'New empty file', binary: 'Binary file', tooLarge: 'File too large to show' }[
      rev.status as string
    ]
    if (!rev.hunks.length && note) {
      const range = new vscode.Range(0, 0, 0, 0)
      const lens = (title: string, command: string, args: unknown[]) =>
        new vscode.CodeLens(range, { title, command, arguments: args })
      return [
        lens(label + ' · ' + note, 'redline.list', []),
        lens('$(check) Accept file', 'redline.acceptFile', [uri]),
        lens('$(close) Reject file', 'redline.rejectFile', [uri]),
      ]
    }
    return rev.hunks.flatMap((h) => {
      const at = anchorLine(h, doc.lineCount)
      const range = new vscode.Range(at, 0, at, 0)
      const removed = h.oldLines.length > 0 && !isOneLineEdit(h)
      const lens = (title: string, command: string, args: unknown[]) =>
        new vscode.CodeLens(range, { title, command, arguments: args })
      return [
        lens(label, 'redline.list', []),
        lens('$(check) Accept', 'redline.acceptHunk', [uri, h.id]),
        lens('$(close) Reject', 'redline.rejectHunk', [uri, h.id]),
        lens('$(comment-discussion) Ask', 'redline.ask', [uri, h.id]),
        lens('$(info) Why', 'redline.why', [uri, h.id]),
        ...(removed ? [lens(`$(chevron-down) ${h.oldLines.length} removed`, 'redline.showInline', [uri, h.id])] : []),
        lens('$(diff) Diff', 'redline.fullDiff', [uri]),
      ]
    })
  }
}

/**
 * The review bar at the bottom right. While anything is pending:
 * 🟦 be-kling4 · ‹ File 2 of 3 ›   and when this file has changes:   ↑ Change 2 of 5 ↓   ✕ Reject file   ✓ Accept file
 * When this worktree has nothing left and something accepted:  🟦 be-kling4 · ✓ all accepted   Open PR
 */
export class ReviewBar implements vscode.Disposable {
  private items = [
    {
      text: '$(chevron-left)',
      tooltip: `Previous file to review (${process.platform === 'darwin' ? '⌥⇧[' : 'Alt+Shift+['})`,
      command: 'redline.prevFile',
    },
    { text: '', tooltip: 'All changes to review', command: 'redline.list' },
    {
      text: '$(chevron-right)',
      tooltip: `Next file to review (${process.platform === 'darwin' ? '⌥⇧]' : 'Alt+Shift+]'})`,
      command: 'redline.nextFile',
    },
    {
      text: '$(arrow-up)',
      tooltip: `Previous change (${process.platform === 'darwin' ? '⌥[' : 'Alt+['})`,
      command: 'redline.prev',
    },
    { text: '', tooltip: 'Change at the cursor', command: undefined },
    {
      text: '$(arrow-down)',
      tooltip: `Next change (${process.platform === 'darwin' ? '⌥]' : 'Alt+]'})`,
      command: 'redline.next',
    },
    { text: '$(close) Reject file', tooltip: 'Reject every change in this file', command: 'redline.rejectFile' },
    { text: '$(check) Accept file', tooltip: 'Accept every change in this file', command: 'redline.acceptFile' },
    {
      text: '$(git-pull-request) Open PR',
      tooltip: 'Everything here is accepted: open a PR',
      command: 'redline.openPr',
    },
  ].map((d, i) => {
    const it = vscode.window.createStatusBarItem('redline.bar.' + i, vscode.StatusBarAlignment.Right, 1000 - i)
    it.name = 'Redline: ' + d.tooltip
    it.text = d.text
    it.tooltip = d.tooltip
    it.command = d.command
    return it
  })
  private subs: vscode.Disposable[]
  private staged = new Map<string, boolean>()

  constructor(private store: ReviewStore) {
    this.items[7]!.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground')
    this.items[8]!.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground')
    this.subs = [
      store.onDidChange(() => this.update(true)),
      vscode.window.onDidChangeActiveTextEditor(() => this.update(true)),
      vscode.window.onDidChangeTextEditorSelection(() => this.update(false)),
      store.onDidChangeTotal(() => this.update(false)),
    ]
    this.update(true)
  }

  update(recheck: boolean): void {
    const show = (on: boolean, from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        if (on) this.items[i]!.show()
        else this.items[i]!.hide()
      }
    }
    if (!enabled()) return show(false, 0, 8)
    const files = this.store.model.pendingFiles()
    const ed = vscode.window.activeTextEditor
    const at = ed && this.store.model.locate(ed.document.uri.fsPath)
    const root = at && this.store.model.isActive(at.root) ? at.root : undefined
    // Paused worktrees aren't counted or stepped through, except the one you're in
    const keys = this.store.reviewFiles(root).map((f) => vscode.Uri.file(f.fsPath).toString())
    const rev = ed && this.store.review(ed.document.uri)
    const label = root ? this.store.labelOf(root) + ' · ' : ''
    // Open PR: this worktree has nothing pending and something staged
    const rootPending = root ? files.some((f) => f.root === root) : true
    if (root && !rootPending && recheck) {
      const git = this.store.model.git(root)
      void git?.hasStaged().then((v) => {
        if (this.staged.get(root) !== v) {
          this.staged.set(root, v)
          this.update(false)
        }
      })
    }
    this.items[8]!.text = '$(git-pull-request) Open PR'
    if (root && !rootPending && this.staged.get(root)) {
      this.items[1]!.text = label + '$(pass-filled) all accepted'
      show(true, 1, 1)
      show(false, 0, 0)
      show(false, 2, 7)
      return show(true, 8, 8)
    }
    show(false, 8, 8)
    if (!keys.length) return show(false, 0, 7)
    const paused = !!root && this.store.isPaused(root)
    this.items[1]!.text = label + (paused ? '⏸ paused · ' : '') + fileLabel(keys, ed?.document.uri.toString())
    show(true, 0, 2)
    if (!ed || !rev?.hunks.length) return show(false, 3, 7)
    this.items[4]!.text =
      positionLabel(rev.hunks, ed.selection.active.line, ed.document.lineCount) +
      (this.store.totalBlocks ? ` · ${this.store.totalBlocks} left` : '')
    show(true, 3, 7)
  }

  dispose(): void {
    for (const d of [...this.items, ...this.subs]) d.dispose()
  }
}

/** The hover card on a change's first line: removed code as a diff, with actions. */
/**
 * The change card: why it exists, buttons, removed lines. It opens on demand (ⓘ Why), or by itself only on lines
 * far enough below the button row: VS Code puts a hover card above the line, and near the row it would cover the
 * Accept / Reject buttons and swallow the click.
 */
export class Hovers implements vscode.HoverProvider {
  /** Set by the Why button: the next hover on this line opens even though it's next to the row. */
  static forced: { uri: string; line: number; until: number } | null = null

  constructor(private store: ReviewStore) {}

  async provideHover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
    const rev = this.store.review(doc.uri)
    const h = rev?.hunks.find((x) => hunkCovers(x, pos.line, doc.lineCount))
    if (!rev || !h) return undefined
    const f = Hovers.forced
    const forced = !!f && f.uri === doc.uri.toString() && f.line === pos.line && Date.now() < f.until
    if (forced) Hovers.forced = null
    else if (pos.line - anchorLine(h, doc.lineCount) < HOVER_CLEAR_LINES) return undefined
    let why: WhyInfo | null | undefined
    try {
      const git = this.store.model.git(rev.root)
      if (git)
        why = matchWhy(await readWhy(await git.irDir()), doc.uri.fsPath, h.newLines.map(stripEol)) as WhyInfo | null
    } catch {
      why = undefined
    }
    return new vscode.Hover(card(h, doc.uri.toString(), this.store.labelOf(rev.root), why))
  }
}

/** A card opened by itself on a line this close under the button row could cover the buttons. */
const HOVER_CLEAR_LINES = 12

const CARD_COMMANDS = [
  'redline.ask',
  'redline.acceptHunk',
  'redline.rejectHunk',
  'redline.showInline',
  'redline.fullDiff',
]

/** The hover card for a change with removed code: buttons, then the removed lines. */
function card(h: Hunk, uri: string, label: string, why: WhyInfo | null | undefined): vscode.MarkdownString {
  const md = new vscode.MarkdownString(hoverMarkdown(h, uri, { label, why }), true)
  md.isTrusted = { enabledCommands: CARD_COMMANDS }
  return md
}

/** ◆ 7 changes · 3 files, or ◇ Review off · 4 files when the file you're in is in a repo where review is off. */
export class StatusBar implements vscode.Disposable {
  private item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50)
  private sub: vscode.Disposable
  private sub2: vscode.Disposable
  private offCounts = new Map<string, number>()

  constructor(private store: ReviewStore) {
    this.sub = store.onDidChange(() => this.update())
    this.sub2 = vscode.window.onDidChangeActiveTextEditor(() => this.update())
    this.update()
  }

  /** The repo of the file you're looking at, when review is off there. */
  private offHere(): string | undefined {
    const ed = vscode.window.activeTextEditor
    const at = ed && this.store.model.locate(ed.document.uri.fsPath)
    return at && !this.store.model.isActive(at.root) ? at.root : undefined
  }

  update(): void {
    const roots = this.store.model.roots()
    if (isKilled()) {
      this.item.text = '⏻ Redline off'
      this.item.tooltip = 'Redline is turned off everywhere (editor and Claude). Click to turn it back on.'
      this.item.command = 'redline.turnOn'
      this.item.color = new vscode.ThemeColor('descriptionForeground')
      return this.item.show()
    }
    if (!enabled() || !roots.length) return this.item.hide()
    const files = this.store.model.pendingFiles()
    const off = this.offHere() ?? (!roots.some((r) => this.store.model.isActive(r)) ? roots[0] : undefined)
    if (off) {
      const n = this.offCounts.get(off)
      void this.store.model.uncommitted(off).then((c) => {
        if (c !== this.offCounts.get(off)) {
          this.offCounts.set(off, c)
          this.update()
        }
      })
      this.item.text = '◇ Review off' + (n ? ` · ${n} file${n === 1 ? '' : 's'}` : '')
      this.item.tooltip = `Redline is off in ${off.split(/[\\/]/).pop()}. Click to start reviewing here.`
      this.item.command = { command: 'redline.start', title: 'Start review here', arguments: [off] }
      this.item.color = n ? undefined : new vscode.ThemeColor('descriptionForeground')
      return this.item.show()
    }
    if (!files.length) return this.item.hide()
    const added = files.reduce((s, f) => s + f.added, 0)
    const removed = files.reduce((s, f) => s + f.removed, 0)
    this.item.text = `◆ ${files.length} file${files.length === 1 ? '' : 's'} to review`
    this.item.tooltip = `+${added} −${removed} lines waiting for review. Click to see them.`
    this.item.command = 'redline.list'
    this.item.color = undefined
    this.item.show()
  }

  dispose(): void {
    this.item.dispose()
    this.sub.dispose()
    this.sub2.dispose()
  }
}

/** Serves the accepted (baseline) version of a file for the full diff: redline-index:/path?root=…&rel=… */
export class IndexContent implements vscode.TextDocumentContentProvider {
  static scheme = 'redline-index'
  constructor(private store: ReviewStore) {}

  static uri(root: string, rel: string, fsPath: string): vscode.Uri {
    return vscode.Uri.file(fsPath).with({
      scheme: IndexContent.scheme,
      query: new URLSearchParams({ root, rel }).toString(),
    })
  }

  provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = new URLSearchParams(uri.query)
    // The accepted version is the baseline; a file with no baseline is accepted as it is on disk
    return this.store.model.baselineText(q.get('root') ?? '', uri.with({ scheme: 'file', query: '' }).fsPath)
  }
}
