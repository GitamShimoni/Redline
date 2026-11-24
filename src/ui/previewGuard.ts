// A rendered view (Markdown preview, Cursor's plan view, any custom editor) can't show Accept / Reject.
// When one is showing a file with changes to review, offer to open its source: a status bar button and an
// editor title button ("Review changes"), both one click.
import * as path from 'node:path'
import * as vscode from 'vscode'
import type { ReviewStore } from './store'

/** The file a non-text tab shows, if any: a custom editor's uri, or a Markdown preview's "Preview X.md" label. */
function previewedFile(store: ReviewStore, tab: vscode.Tab | undefined): string | undefined {
  if (!tab) return undefined
  const input = tab.input
  if (input instanceof vscode.TabInputText || input instanceof vscode.TabInputTextDiff) return undefined
  if (input instanceof vscode.TabInputCustom) return input.uri.scheme === 'file' ? input.uri.fsPath : undefined
  // Markdown preview (a webview): no uri, only the label "Preview README.md" (or "[Preview] README.md")
  const name = tab.label.replace(/^\[?Preview\]?\s*/i, '').trim()
  if (!name || name === tab.label) return undefined
  return store.model.pendingFiles().find((f) => path.basename(f.fsPath) === name)?.fsPath
}

export class PreviewGuard implements vscode.Disposable {
  private item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 49)
  private subs: vscode.Disposable[] = []
  private file: string | undefined

  constructor(private store: ReviewStore) {
    this.subs.push(
      this.item,
      vscode.window.tabGroups.onDidChangeTabs(() => this.update()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.update()),
      store.onDidChange(() => this.update()),
      vscode.commands.registerCommand('inlineReview.reviewSource', () => this.openSource()),
    )
    this.update()
  }

  private update(): void {
    const file = previewedFile(this.store, vscode.window.tabGroups.activeTabGroup.activeTab)
    const f = file ? this.store.model.pendingFiles().find((p) => p.fsPath === file) : undefined
    this.file = f?.fsPath
    void vscode.commands.executeCommand('setContext', 'inlineReview.previewHasChanges', !!f)
    if (!f) return this.item.hide()
    this.item.text = `$(diff) Review changes in ${path.basename(f.fsPath)}`
    this.item.tooltip = `This is a rendered view, so it can't show Accept / Reject (+${f.added} −${f.removed}). Click to open the source and review.`
    this.item.command = 'inlineReview.reviewSource'
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
    this.item.show()
  }

  private async openSource(): Promise<void> {
    if (!this.file) return
    // Same column as the preview, as a normal text editor, at the first change
    await vscode.commands.executeCommand('inlineReview.openPending', this.file)
  }

  dispose(): void {
    for (const s of this.subs) s.dispose()
  }
}
