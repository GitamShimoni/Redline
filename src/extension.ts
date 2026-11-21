import * as vscode from 'vscode'
import { registerCommands } from './ui/commands'
import { Decorator, Hovers, IndexContent, Lenses, Pills, ReviewBar, StatusBar } from './ui/editorUi'
import { ReviewStore } from './ui/store'

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel('Inline Review')
  const store = new ReviewStore(log)
  const files = { scheme: 'file' }
  ctx.subscriptions.push(
    log,
    store,
    new Decorator(store),
    new StatusBar(store),
    new ReviewBar(store),
    vscode.languages.registerInlayHintsProvider(files, new Pills(store)),
    vscode.languages.registerCodeLensProvider(files, new Lenses(store)),
    vscode.languages.registerHoverProvider(files, new Hovers(store)),
    vscode.workspace.registerTextDocumentContentProvider(IndexContent.scheme, new IndexContent(store)),
    vscode.window.onDidChangeActiveTextEditor((ed) => ed && store.scheduleDoc(ed.document)),
  )
  registerCommands(ctx, store, log)
  try {
    await store.init()
  } catch (err) {
    log.appendLine('Could not start: ' + String(err))
  }
}

export function deactivate(): void {}
