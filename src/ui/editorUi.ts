import * as vscode from 'vscode'
import { isOneLineEdit } from '../core/hunks'
import { anchorLine, hoverMarkdown, planDecorations } from './plan'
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
    if (!config().get('codeLens', true)) return []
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

/** The hover card on a change's first line: removed code as a diff, with actions. */
export class Hovers implements vscode.HoverProvider {
  constructor(private store: ReviewStore) {}

  provideHover(doc: vscode.TextDocument, pos: vscode.Position): vscode.Hover | undefined {
    const rev = this.store.review(doc.uri)
    const h = rev?.hunks.find((x) => x.oldLines.length > 0 && anchorLine(x, doc.lineCount) === pos.line)
    if (!h) return undefined
    const md = new vscode.MarkdownString(hoverMarkdown(h, doc.uri.toString()), true)
    md.isTrusted = {
      enabledCommands: [
        'inlineReview.acceptHunk',
        'inlineReview.rejectHunk',
        'inlineReview.showInline',
        'inlineReview.fullDiff',
      ],
    }
    return new vscode.Hover(md)
  }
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
