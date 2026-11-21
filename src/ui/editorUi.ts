import * as vscode from 'vscode'
import { isOneLineEdit, type Hunk } from '../core/hunks'
import {
  anchorLine,
  fileLabel,
  hoverMarkdown,
  hunkCovers,
  pillLine,
  pillParts,
  planDecorations,
  positionLabel,
} from './plan'
import { config, type ReviewStore } from './store'

const color = (id: string) => new vscode.ThemeColor(id)

/** Draws the marks for every visible editor whenever the store changes. */
export class Decorator implements vscode.Disposable {
  private added = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: color('inlineReview.addedLineBackground'),
    overviewRulerColor: color('editorOverviewRuler.addedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  })
  private words = vscode.window.createTextEditorDecorationType({
    backgroundColor: color('inlineReview.addedWordBackground'),
    borderRadius: '2px',
  })
  private ghost = vscode.window.createTextEditorDecorationType({
    after: {
      color: color('inlineReview.ghostText'),
      fontStyle: 'italic',
      margin: '0 0 0 2em',
      textDecoration: 'line-through; opacity: 0.75',
    },
  })
  private seamAbove = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: '1px 0 0 0',
    borderStyle: 'dashed',
    borderColor: color('inlineReview.removedSeam'),
    overviewRulerColor: color('editorOverviewRuler.deletedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  })
  private seamBelow = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    borderWidth: '0 0 1px 0',
    borderStyle: 'dashed',
    borderColor: color('inlineReview.removedSeam'),
    overviewRulerColor: color('editorOverviewRuler.deletedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Left,
  })
  private subs: vscode.Disposable[]

  constructor(private store: ReviewStore) {
    this.subs = [
      store.onDidChange(() => this.drawAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.drawAll()),
    ]
  }

  drawAll(): void {
    for (const ed of vscode.window.visibleTextEditors) this.draw(ed)
  }

  private draw(ed: vscode.TextEditor): void {
    const rev = this.store.review(ed.document.uri)
    const plan = planDecorations(rev?.hunks ?? [], ed.document.lineCount, config().get('ghostText', true))
    const line = (n: number) => ed.document.lineAt(Math.min(n, ed.document.lineCount - 1)).range
    ed.setDecorations(this.added, plan.added.map(line))
    ed.setDecorations(
      this.words,
      plan.words.map((w) => new vscode.Range(w.line, w.start, w.line, w.end)),
    )
    ed.setDecorations(
      this.ghost,
      plan.ghosts.map((g) => ({ range: line(g.line), renderOptions: { after: { contentText: g.text } } })),
    )
    ed.setDecorations(
      this.seamAbove,
      plan.seams.filter((s) => !s.below).map((s) => line(s.line)),
    )
    ed.setDecorations(
      this.seamBelow,
      plan.seams.filter((s) => s.below).map((s) => line(s.line)),
    )
  }

  dispose(): void {
    for (const d of [this.added, this.words, this.ghost, this.seamAbove, this.seamBelow, ...this.subs]) d.dispose()
  }
}

/** ✓ Accept · ✗ Reject · ⌄ N removed · Diff above every change. */
export class Lenses implements vscode.CodeLensProvider {
  private emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeCodeLenses = this.emitter.event

  constructor(private store: ReviewStore) {
    store.onDidChange(() => this.emitter.fire())
  }

  provideCodeLenses(doc: vscode.TextDocument): vscode.CodeLens[] {
    if (config().get<string>('buttons', 'floating') !== 'codelens') return []
    const rev = this.store.review(doc.uri)
    if (!rev) return []
    const uri = doc.uri.toString()
    return rev.hunks.flatMap((h) => {
      const range = new vscode.Range(anchorLine(h, doc.lineCount), 0, anchorLine(h, doc.lineCount), 0)
      const removed = h.oldLines.length > 0 && !isOneLineEdit(h)
      return [
        new vscode.CodeLens(range, {
          title: '$(check) Accept',
          command: 'inlineReview.acceptHunk',
          arguments: [uri, h.id],
        }),
        new vscode.CodeLens(range, {
          title: '$(close) Reject',
          command: 'inlineReview.rejectHunk',
          arguments: [uri, h.id],
        }),
        ...(removed
          ? [
              new vscode.CodeLens(range, {
                title: `$(chevron-down) ${h.oldLines.length} removed`,
                command: 'inlineReview.showInline',
                arguments: [uri, h.id],
              }),
            ]
          : []),
        new vscode.CodeLens(range, { title: '$(diff) Diff', command: 'inlineReview.fullDiff', arguments: [uri] }),
      ]
    })
  }
}

/**
 * Cursor-style floating buttons: clickable pills at the end of each change's last line.
 * Inlay hints are the only clickable element an extension can put inside the code.
 */
export class Pills implements vscode.InlayHintsProvider {
  private emitter = new vscode.EventEmitter<void>()
  readonly onDidChangeInlayHints = this.emitter.event

  constructor(private store: ReviewStore) {
    store.onDidChange(() => this.emitter.fire())
  }

  provideInlayHints(doc: vscode.TextDocument, range: vscode.Range): vscode.InlayHint[] {
    if (config().get<string>('buttons', 'floating') !== 'floating') return []
    const rev = this.store.review(doc.uri)
    if (!rev) return []
    const uri = doc.uri.toString()
    const mac = process.platform === 'darwin'
    return rev.hunks
      .map((h) => ({ h, line: pillLine(h, doc.lineCount) }))
      .filter(({ line }) => line >= range.start.line && line <= range.end.line)
      .map(({ h, line }) => {
        const parts = pillParts(h, uri, mac).map((p) => {
          const part = new vscode.InlayHintLabelPart(p.text)
          // The pill itself needs Cmd+click (VS Code's rule for inlay hints); its tooltip has plain-click buttons
          if (p.command) part.tooltip = card(h, uri)
          else if (p.tooltip) part.tooltip = p.tooltip
          if (p.command) part.command = { title: p.text.trim(), command: p.command, arguments: p.args }
          return part
        })
        const hint = new vscode.InlayHint(doc.lineAt(line).range.end, parts)
        hint.paddingLeft = true
        return hint
      })
  }
}

/**
 * The review bar, Cursor-style, at the bottom right. While anything is pending:
 * ‹ File 2 of 3 ›    and when this file has changes:   ↑ Change 2 of 5 ↓   ✕ Reject file   ✓ Accept file
 */
export class ReviewBar implements vscode.Disposable {
  private items = [
    { text: '$(chevron-left)', tooltip: 'Previous file to review (⌥⇧[)', command: 'inlineReview.prevFile' },
    { text: '', tooltip: 'All changes to review', command: 'inlineReview.list' },
    { text: '$(chevron-right)', tooltip: 'Next file to review (⌥⇧])', command: 'inlineReview.nextFile' },
    { text: '$(arrow-up)', tooltip: 'Previous change (⌥[)', command: 'inlineReview.prev' },
    { text: '', tooltip: 'Change at the cursor', command: undefined },
    { text: '$(arrow-down)', tooltip: 'Next change (⌥])', command: 'inlineReview.next' },
    { text: '$(close) Reject file', tooltip: 'Reject every change in this file', command: 'inlineReview.rejectFile' },
    { text: '$(check) Accept file', tooltip: 'Accept every change in this file', command: 'inlineReview.acceptFile' },
  ].map((d, i) => {
    const it = vscode.window.createStatusBarItem('inlineReview.bar.' + i, vscode.StatusBarAlignment.Right, 1000 - i)
    it.name = 'Inline Review: ' + d.tooltip
    it.text = d.text
    it.tooltip = d.tooltip
    it.command = d.command
    return it
  })
  private subs: vscode.Disposable[]

  constructor(private store: ReviewStore) {
    this.items[7]!.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground')
    this.subs = [
      store.onDidChange(() => this.update()),
      vscode.window.onDidChangeActiveTextEditor(() => this.update()),
      vscode.window.onDidChangeTextEditorSelection(() => this.update()),
    ]
    this.update()
  }

  update(): void {
    const show = (on: boolean, from: number, to: number) => {
      for (let i = from; i <= to; i++) {
        if (on) this.items[i]!.show()
        else this.items[i]!.hide()
      }
    }
    const keys = this.store.model.pendingFiles().map((f) => vscode.Uri.file(f.fsPath).toString())
    const ed = vscode.window.activeTextEditor
    const rev = ed && this.store.review(ed.document.uri)
    const floating = config().get<string>('buttons', 'floating') === 'floating'
    if (!floating || !keys.length) return show(false, 0, 7)
    this.items[1]!.text = fileLabel(keys, ed?.document.uri.toString())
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

  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    const h = this.store.review(doc.uri)?.hunks.find((x) => hunkCovers(x, pos.line, doc.lineCount))
    return h ? new vscode.Hover(card(h, doc.uri.toString())) : undefined
  }
}

const CARD_COMMANDS = [
  'inlineReview.acceptHunk',
  'inlineReview.rejectHunk',
  'inlineReview.showInline',
  'inlineReview.fullDiff',
]

/** The change's card with plain-click buttons: the hover on its lines and the tooltip of its pills. */
function card(h: Hunk, uri: string): vscode.MarkdownString {
  const md = new vscode.MarkdownString(hoverMarkdown(h, uri), true)
  md.isTrusted = { enabledCommands: CARD_COMMANDS }
  return md
}

/** ◆ 7 changes · 3 files, or ◇ Review off in a repo that isn't active. */
export class StatusBar implements vscode.Disposable {
  private item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50)
  private sub: vscode.Disposable

  constructor(private store: ReviewStore) {
    this.sub = store.onDidChange(() => this.update())
    this.update()
  }

  update(): void {
    const roots = this.store.model.roots()
    if (!config().get('enabled', true) || !roots.length) return this.item.hide()
    const files = this.store.model.pendingFiles()
    if (!roots.some((r) => this.store.model.isActive(r))) {
      this.item.text = '◇ Review off'
      this.item.tooltip = 'Inline Review is off in this repository. Click to start.'
      this.item.command = 'inlineReview.start'
      this.item.color = new vscode.ThemeColor('descriptionForeground')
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
