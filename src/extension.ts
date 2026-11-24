import * as vscode from 'vscode'
import { registerHistory } from './ui/history'
import { registerControls } from './ui/controls'
import { AccountUsage } from './ui/accountUsage'
import { PreviewGuard } from './ui/previewGuard'
import { registerCockpit, UsageBar } from './ui/cockpit'
import { registerCommands } from './ui/commands'
import { Decorator, Hovers, IndexContent, Lenses, ReviewBar, StatusBar } from './ui/editorUi'
import { Sidebar } from './ui/sidebar'
import { ReviewStore } from './ui/store'
import { Threads } from './ui/threads'
import { Insets, registerRichModeSetup } from './ui/insets'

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
    new UsageBar(store),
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
  const threads = new Threads(store)
  const sidebar = new Sidebar(store, log)
  ctx.subscriptions.push(threads, sidebar, new Insets(store))
  registerRichModeSetup(ctx, log)
  registerCockpit(ctx, store, threads, sidebar, log)
  registerHistory(ctx, store, log)
  registerControls(ctx, store, log)
  AccountUsage.memento = ctx.globalState
  ctx.subscriptions.push(new AccountUsage(store, log))
  ctx.subscriptions.push(new PreviewGuard(store))
}

export function deactivate(): void {}
