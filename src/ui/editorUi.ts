import * as vscode from 'vscode'
import { isOneLineEdit, type Hunk } from '../core/hunks'
import { paletteEntry } from '../../claude-plugin/hooks/lib/colors.js'
import { matchWhy } from '../../claude-plugin/hooks/lib/why.js'
import { stripEol } from '../core/text'
import { readWhy } from '../review/files'
import { anchorLine, fileLabel, hoverMarkdown, hunkCovers, planDecorations, positionLabel, type WhyInfo } from './plan'
import { config, type ReviewStore } from './store'

const color = (id: string) => new vscode.ThemeColor(id)
const rgba = (rgb: number[], a: number) => `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`

interface DecorationSet {
  added: vscode.TextEditorDecorationType
  words: vscode.TextEditorDecorationType
  seamAbove: vscode.TextEditorDecorationType
  seamBelow: vscode.TextEditorDecorationType
}

/** One set of marks per worktree color: tinted lines, a colored bar on the left, and the seam in that color. */
function decorationSet(rgb: number[]): DecorationSet {
  const seam = (width: string) =>
    vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      borderWidth: width,
      borderStyle: 'dashed',
      borderColor: rgba([230, 70, 70], 0.9),
      overviewRulerColor: rgba([230, 70, 70], 0.9),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    })
  return {
    added: vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: rgba(rgb, 0.13),
      borderWidth: '0 0 0 3px',
      borderStyle: 'solid',
      borderColor: rgba(rgb, 0.85),
      overviewRulerColor: rgba(rgb, 0.9),
      overviewRulerLane: vscode.OverviewRulerLane.Left,
    }),
    words: vscode.window.createTextEditorDecorationType({ backgroundColor: rgba(rgb, 0.32), borderRadius: '2px' }),
    seamAbove: seam('1px 0 0 0'),
    seamBelow: seam('0 0 1px 0'),
  }
}

/** Draws the marks for every visible editor whenever the store changes, in each worktree's color. */
export class Decorator implements vscode.Disposable {
  private sets = new Map<string, DecorationSet>()
  private ghost = vscode.window.createTextEditorDecorationType({
    after: {
      color: color('inlineReview.ghostText'),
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

  private set(name: string): DecorationSet {
    let s = this.sets.get(name)
    if (!s) {
      s = decorationSet(paletteEntry(name).rgb)
      this.sets.set(name, s)
    }
    return s
  }

  drawAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.draw(ed)
  }

  private draw(ed: vscode.TextEditor): void {
    const rev = this.store.review(ed.document.uri)
    const mine = rev ? this.store.colorOf(rev.root) : undefined
    const plan = planDecorations(rev?.hunks ?? [], ed.document.lineCount, config().get('ghostText', true))
    const line = (n: number) => ed.document.lineAt(Math.min(n, ed.document.lineCount - 1)).range
    // Clear every color's marks, then draw this file's in its worktree's color
    for (const [name, s] of this.sets) {
      if (name === mine) continue
      for (const t of Object.values(s)) ed.setDecorations(t, [])
    }
    ed.setDecorations(
      this.ghost,
      plan.ghosts.map((g) => ({ range: line(g.line), renderOptions: { after: { contentText: g.text } } })),
    )
    if (!mine) return
    const s = this.set(mine)
    ed.setDecorations(s.added, plan.added.map(line))
    ed.setDecorations(
      s.words,
      plan.words.map((w) => new vscode.Range(w.line, w.start, w.line, w.end)),
    )
    ed.setDecorations(
      s.seamAbove,
      plan.seams.filter((x) => !x.below).map((x) => line(x.line)),
    )
    ed.setDecorations(
      s.seamBelow,
      plan.seams.filter((x) => x.below).map((x) => line(x.line)),
    )
  }

  dispose(): void {
    this.ghost.dispose()
    for (const s of this.sets.values()) for (const t of Object.values(s)) t.dispose()
    for (const d of this.subs) d.dispose()
  }
}

/** 🟦 be-kling4 · ✅ Accept · ❌ Reject · 💬 Ask · ⌄ N removed · ⧉ Diff above every change. */
export class Lenses implements vscode.CodeLensProvider {
  private emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeCodeLenses = this.emitter.event

  constructor(private store: ReviewStore) {
    store.onDidChange(() => this.emitter.fire())
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (!config().get<boolean>('codeLens', true)) return []
    const rev = this.store.review(doc.uri)
    if (!rev) return []
    const uri = doc.uri.toString()
    const label = this.store.labelOf(rev.root)
    return rev.hunks.flatMap((h) => {
      const at = anchorLine(h, doc.lineCount)
      const range = new vscode.Range(at, 0, at, 0)
      const removed = h.oldLines.length > 0 && !isOneLineEdit(h)
      const lens = (title: string, command: string, args: unknown[]) =>
        new vscode.CodeLens(range, { title, command, arguments: args })
      return [
        lens(label, 'inlineReview.list', []),
        lens('✅ Accept', 'inlineReview.acceptHunk', [uri, h.id]),
        lens('❌ Reject', 'inlineReview.rejectHunk', [uri, h.id]),
        lens('💬 Ask', 'inlineReview.ask', [uri, h.id]),
        ...(removed ? [lens(`⌄ ${h.oldLines.length} removed`, 'inlineReview.showInline', [uri, h.id])] : []),
        lens('⧉ Diff', 'inlineReview.fullDiff', [uri]),
      ]
    })
  }
}

/**
 * The review bar at the bottom right. While anything is pending:
 * 🟦 be-kling4 · ‹ File 2 of 3 ›   and when this file has changes:   ↑ Change 2 of 5 ↓   ❌ Reject file   ✅ Accept file
 * When this worktree has nothing left and something accepted:  🟦 be-kling4 · ✓ all accepted   Open PR
 */
export class ReviewBar implements vscode.Disposable {
  private items = [
    { text: '$(chevron-left)', tooltip: 'Previous file to review (⌥⇧[)', command: 'inlineReview.prevFile' },
    { text: '', tooltip: 'All changes to review', command: 'inlineReview.list' },
    { text: '$(chevron-right)', tooltip: 'Next file to review (⌥⇧])', command: 'inlineReview.nextFile' },
    { text: '$(arrow-up)', tooltip: 'Previous change (⌥[)', command: 'inlineReview.prev' },
    { text: '', tooltip: 'Change at the cursor', command: undefined },
    { text: '$(arrow-down)', tooltip: 'Next change (⌥])', command: 'inlineReview.next' },
    { text: '❌ Reject file', tooltip: 'Reject every change in this file', command: 'inlineReview.rejectFile' },
    { text: '✅ Accept file', tooltip: 'Accept every change in this file', command: 'inlineReview.acceptFile' },
    {
      text: '$(git-pull-request) Open PR',
      tooltip: 'Everything here is accepted: open a PR',
      command: 'inlineReview.openPr',
    },
  ].map((d, i) => {
    const it = vscode.window.createStatusBarItem('inlineReview.bar.' + i, vscode.StatusBarAlignment.Right, 1000 - i)
    it.name = 'Inline Review: ' + d.tooltip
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
    if (!config().get<boolean>('enabled', true)) return show(false, 0, 8)
    const files = this.store.model.pendingFiles()
    const keys = files.map((f) => vscode.Uri.file(f.fsPath).toString())
    const ed = vscode.window.activeTextEditor
    const at = ed && this.store.model.locate(ed.document.uri.fsPath)
    const root = at && this.store.model.isActive(at.root) ? at.root : undefined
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
      this.items[1]!.text = label + '✓ all accepted'
      show(true, 1, 1)
      show(false, 0, 0)
      show(false, 2, 7)
      return show(true, 8, 8)
    }
    show(false, 8, 8)
    if (!keys.length) return show(false, 0, 7)
    this.items[1]!.text = label + fileLabel(keys, ed?.document.uri.toString())
    show(true, 0, 2)
    if (!ed || !rev?.hunks.length) return show(false, 3, 7)
    this.items[4]!.text = positionLabel(rev.hunks, ed.selection.active.line, ed.document.lineCount)
    show(true, 3, 7)
  }

  dispose(): void {
    for (const d of [...this.items, ...this.subs]) d.dispose()
  }
}

/** The hover card on a change's first line: removed code as a diff, with actions. */
export class Hovers implements vscode.HoverProvider {
  constructor(private store: ReviewStore) {}

  async provideHover(doc: vscode.TextDocument, pos: vscode.Position): Promise<vscode.Hover | undefined> {
    const rev = this.store.review(doc.uri)
    const h = rev?.hunks.find((x) => hunkCovers(x, pos.line, doc.lineCount))
    if (!rev || !h) return undefined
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

const CARD_COMMANDS = [
  'inlineReview.ask',
  'inlineReview.acceptHunk',
  'inlineReview.rejectHunk',
  'inlineReview.showInline',
  'inlineReview.fullDiff',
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
    if (!config().get('enabled', true) || !roots.length) return this.item.hide()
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
      this.item.tooltip = `Inline Review is off in ${off.split(/[\\/]/).pop()}. Click to start reviewing here.`
      this.item.command = { command: 'inlineReview.start', title: 'Start review here', arguments: [off] }
      this.item.color = n ? undefined : new vscode.ThemeColor('descriptionForeground')
      return this.item.show()
    }
    if (!files.length) return this.item.hide()
    const added = files.reduce((s, f) => s + f.added, 0)
    const removed = files.reduce((s, f) => s + f.removed, 0)
    this.item.text = `◆ ${files.length} file${files.length === 1 ? '' : 's'} to review`
    this.item.tooltip = `+${added} −${removed} lines waiting for review. Click to see them.`
    this.item.command = 'inlineReview.list'
    this.item.color = undefined
    this.item.show()
  }

  dispose(): void {
    this.item.dispose()
    this.sub.dispose()
    this.sub2.dispose()
  }
}

/** Serves the index version of a file for the full diff: inline-review-index:/path?root=…&rel=… */
export class IndexContent implements vscode.TextDocumentContentProvider {
  static scheme = 'inline-review-index'
  constructor(private store: ReviewStore) {}

  static uri(root: string, rel: string, fsPath: string): vscode.Uri {
    return vscode.Uri.file(fsPath).with({
      scheme: IndexContent.scheme,
      query: new URLSearchParams({ root, rel }).toString(),
    })
  }

  provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = new URLSearchParams(uri.query)
    return this.store.model.indexText(q.get('root') ?? '', q.get('rel') ?? '')
  }
}
