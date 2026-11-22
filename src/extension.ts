import * as vscode from 'vscode'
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

  // A repo where review is off changed on disk: offer to review it, once per repo per window
  const asked = new Set<string>()
  ctx.subscriptions.push(
    store.onDidChangeOffRepo((root) => {
      const never = ctx.workspaceState.get<string[]>('inlineReview.neverAsk', [])
      if (asked.has(root) || never.includes(root)) return
      asked.add(root)
      setTimeout(async () => {
        const n = await store.model.uncommitted(root)
        if (!n || store.model.isActive(root)) return
        const name = root.split(/[\\/]/).pop()
        const pick = await vscode.window.showInformationMessage(
          `${name} has ${n} changed file${n === 1 ? '' : 's'}, but Inline Review is off there. Review them inline?`,
          'Review them',
          'Not now',
          'Never for this repo',
        )
        if (pick === 'Review them') await vscode.commands.executeCommand('inlineReview.start', root)
        if (pick === 'Never for this repo') await ctx.workspaceState.update('inlineReview.neverAsk', [...never, root])
      }, 1500)
    }),
  )
}

export function deactivate(): void {}
