import * as vscode from 'vscode'
import { registerHistory } from './ui/history'
import { registerControls } from './ui/controls'
import { AccountUsage } from './ui/accountUsage'
import { PreviewGuard } from './ui/previewGuard'
import { RejectReasons } from './ui/rejectReasons'
import { registerCockpit, UsageBar } from './ui/cockpit'
import { registerCommands } from './ui/commands'
import { Decorator, Hovers, IndexContent, Lenses, ReviewBar, StatusBar } from './ui/editorUi'
import { Sidebar } from './ui/sidebar'
import { ReviewStore } from './ui/store'
import { Threads } from './ui/threads'
import { Insets, registerRichModeSetup } from './ui/insets'
import { OLD_EXTENSION_ID } from './ui/controlsModel'

export async function activate(ctx: vscode.ExtensionContext): Promise<void> {
  // Redline used to be gitam.redline: with both installed every command is registered twice, so remove the old one.
  // Asked first thing, before anything here can fail on a command the old one already registered
  if (vscode.extensions.getExtension(OLD_EXTENSION_ID))
    void vscode.window
      .showWarningMessage(
        'The old Redline extension is still installed next to this one. Remove it, then reload the window.',
        'Remove old Redline',
      )
      .then(async (pick) => {
        if (pick !== 'Remove old Redline') return
        await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', OLD_EXTENSION_ID)
        await vscode.commands.executeCommand('workbench.action.reloadWindow')
      })
  const log = vscode.window.createOutputChannel('Redline')
  const store = new ReviewStore(log)
  const files = { scheme: 'file' }
  const lenses = new Lenses(store)
  ctx.subscriptions.push(
    log,
    store,
    lenses,
    new Decorator(store),
    new StatusBar(store),
    new ReviewBar(store),
    new UsageBar(store),
    vscode.languages.registerCodeLensProvider([files, { scheme: 'redline-index' }], lenses),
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
  ctx.subscriptions.push(threads, sidebar, new Insets(store), new RejectReasons(store, log))
  registerRichModeSetup(ctx, log)
  registerCockpit(ctx, store, threads, sidebar, log)
  registerHistory(ctx, store, log)
  registerControls(ctx, store, log)
  // Inline Review is Redline's old name: running both would draw everything twice
  if (vscode.extensions.getExtension('gitam.inline-review'))
    void vscode.window
      .showWarningMessage(
        'Redline replaces the old Inline Review extension, which is still installed. Uninstall it?',
        'Uninstall Inline Review',
      )
      .then(async (pick) => {
        if (!pick) return
        await vscode.commands.executeCommand('workbench.extensions.uninstallExtension', 'gitam.inline-review')
        const name = vscode.env.appName
        const go = await vscode.window.showInformationMessage(
          /cursor/i.test(name)
            ? 'Done. Quit Cursor (Cmd+Q) and open it again to finish.'
            : 'Done. Reload the window to finish.',
          /cursor/i.test(name) ? 'Quit Cursor now' : 'Reload now',
        )
        if (go)
          await vscode.commands.executeCommand(
            /cursor/i.test(name) ? 'workbench.action.quit' : 'workbench.action.reloadWindow',
          )
      })
  AccountUsage.memento = ctx.globalState
  ctx.subscriptions.push(new AccountUsage(store, log))
  ctx.subscriptions.push(new PreviewGuard(store))
}

export function deactivate(): void {}
