// The Controls panel: one place to set up, update, switch on/off and check everything, with live status.
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { newestPlanSnapshot, usageText } from '../../claude-plugin/hooks/lib/usage.js'
import { home, readText } from '../review/files'
import { AccountUsage } from './accountUsage'
import { insetsAvailable } from './insets'
import { argvPath } from './insetModel'
import type { Node } from './sidebarModel'
import { config, isKilled, type ReviewStore } from './store'

import { installedPluginVersion, newerVersion, newestVsix, PLUGIN } from './controlsModel'
const EXTENSION_ID = 'gitam.inline-review'

interface Status {
  source: string
  sourceOk: boolean
  plugin: string | null | undefined
  pluginLatest: string | null
  marketplace: boolean
  ext: string
  vsix?: { name: string; version: string }
  rich: 'on' | 'restart' | 'off'
  usage: string | null
  usageSetUp: boolean
}

class Tree implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<undefined>()
  readonly onDidChangeTreeData = this.emitter.event
  nodes: Node[] = []
  set(n: Node[]): void {
    this.nodes = n
    this.emitter.fire(undefined)
  }
  getChildren(n?: Node): Node[] {
    return n ? [] : this.nodes
  }
  getTreeItem(n: Node): vscode.TreeItem {
    const it = new vscode.TreeItem(n.label)
    it.id = n.id
    it.description = n.description
    it.tooltip = n.tooltip
    const color = { ok: 'testing.iconPassed', warn: 'editorWarning.foreground', high: 'errorForeground' }[
      n.iconColor ?? ''
    ]
    if (n.icon) it.iconPath = new vscode.ThemeIcon(n.icon, color ? new vscode.ThemeColor(color) : undefined)
    if (n.command) it.command = { command: n.command.command, title: n.label, arguments: n.command.args }
    return it
  }
}

export function registerControls(ctx: vscode.ExtensionContext, store: ReviewStore, log: vscode.OutputChannel): void {
  const tree = new Tree()
  const view = vscode.window.createTreeView('inlineReview.controls', { treeDataProvider: tree })
  ctx.subscriptions.push(view)

  const sourceDir = () =>
    config()
      .get<string>('sourceFolder', '~/Documents/inline-review')
      .replace(/^~(?=\/|$)/, home())

  const status = async (): Promise<Status> => {
    const source = sourceDir()
    const pluginJson = await readText(path.join(source, 'claude-plugin', '.claude-plugin', 'plugin.json'))
    let pluginLatest: string | null = null
    try {
      pluginLatest = pluginJson ? ((JSON.parse(pluginJson) as { version?: string }).version ?? null) : null
    } catch {
      pluginLatest = null
    }
    const names = await fs.readdir(source).catch(() => [] as string[])
    const plugins = path.join(home(), '.claude', 'plugins')
    const argv = (await readText(argvPath(vscode.env.appName, home()))) ?? ''
    const settings = (await readText(path.join(home(), '.claude', 'settings.json'))) ?? ''
    const snap = newestPlanSnapshot(store.allUsage() as never)
    return {
      source,
      sourceOk: !!pluginJson,
      plugin: installedPluginVersion(await readText(path.join(plugins, 'installed_plugins.json'))),
      pluginLatest,
      marketplace: ((await readText(path.join(plugins, 'known_marketplaces.json'))) ?? '').includes('"inline-review"'),
      ext: String(ctx.extension.packageJSON.version ?? '?'),
      vsix: newestVsix(names),
      rich:
        config().get<string>('style', 'auto') !== 'classic' && insetsAvailable()
          ? 'on'
          : argv.includes(EXTENSION_ID)
            ? 'restart'
            : 'off',
      usage: snap ? usageText(snap) : null,
      usageSetUp: settings.includes('inline-review'),
    }
  }

  const usageRow = (s: Status): Node => {
    const on = AccountUsage.isOn()
    const snap = newestPlanSnapshot(store.allUsage() as never) as { fiveHourResetsAt?: number | null } | null
    const reset = snap?.fiveHourResetsAt
      ? ' · 5h resets ' +
        new Date(snap.fiveHourResetsAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : ''
    if (s.usage)
      return {
        id: 'usage',
        label: `Claude usage: ${s.usage}`,
        description: (AccountUsage.problem ? '⚠ ' + AccountUsage.problem : 'click to refresh') + reset,
        tooltip: 'Your Claude plan limits: 5-hour window and week. Also at the bottom right of the status bar.',
        icon: 'dashboard',
        iconColor: 'ok',
        command: { command: on ? 'inlineReview.refreshUsage' : 'inlineReview.enableAccountUsage', args: [] },
      }
    return {
      id: 'usage',
      label: 'Claude usage',
      description: on ? '⚠ ' + (AccountUsage.problem ?? 'reading…') : 'click to show your 5-hour and weekly limits',
      icon: 'dashboard',
      iconColor: 'warn',
      command: { command: on ? 'inlineReview.refreshUsage' : 'inlineReview.enableAccountUsage', args: [] },
    }
  }

  const draw = async () => {
    let s: Status
    try {
      s = await status()
    } catch (err) {
      log.appendLine('Controls: ' + String(err))
      return
    }
    const killed = isKilled()
    const pluginRow: Node =
      s.plugin === undefined
        ? {
            id: 'plugin',
            label: 'Claude plugin: not installed',
            description: 'click to install',
            icon: 'warning',
            iconColor: 'warn',
            command: { command: 'inlineReview.installPlugin', args: [] },
          }
        : s.pluginLatest && s.plugin && newerVersion(s.pluginLatest, s.plugin)
          ? {
              id: 'plugin',
              label: `Claude plugin: update to ${s.pluginLatest}`,
              description: `installed ${s.plugin} · click to update`,
              icon: 'cloud-download',
              iconColor: 'warn',
              command: { command: 'inlineReview.installPlugin', args: [] },
            }
          : {
              id: 'plugin',
              label: 'Claude plugin',
              description: `✓ ${s.plugin ?? 'installed'} · click to reinstall`,
              icon: 'plug',
              iconColor: 'ok',
              command: { command: 'inlineReview.installPlugin', args: [] },
            }
    const extUpdate = s.vsix && newerVersion(s.vsix.version, s.ext) ? s.vsix : undefined
    tree.set([
      {
        id: 'onoff',
        label: killed ? 'Review is off' : 'Review is on',
        description: killed ? 'click to turn on (editor and Claude)' : 'click to turn off (editor and Claude)',
        icon: killed ? 'circle-slash' : 'pass-filled',
        iconColor: killed ? 'warn' : 'ok',
        command: { command: 'inlineReview.toggle', args: [] },
      },
      pluginRow,
      {
        id: 'reloadPlugins',
        label: 'Reload Claude sessions',
        description: 'copies /reload-plugins: paste it in each open session after a plugin update',
        icon: 'debug-restart',
        command: { command: 'inlineReview.copyReloadPlugins', args: [] },
      },
      extUpdate
        ? {
            id: 'ext',
            label: `Editor extension: update to ${extUpdate.version}`,
            description: `installed ${s.ext} · click to install and reload`,
            icon: 'cloud-download',
            iconColor: 'warn',
            command: { command: 'inlineReview.updateExtension', args: [] },
          }
        : {
            id: 'ext',
            label: 'Editor extension',
            description: `✓ ${s.ext}`,
            icon: 'extensions',
            iconColor: 'ok',
            command: { command: 'inlineReview.updateExtension', args: [] },
          },
      {
        id: 'reload',
        label: 'Reload window',
        description: /cursor/i.test(vscode.env.appName)
          ? 'in Cursor, quit and reopen after an update'
          : 'after installing an update',
        icon: 'refresh',
        command: { command: 'workbench.action.reloadWindow', args: [] },
      },
      {
        id: 'rich',
        label: 'Rich mode (Cursor-style blocks)',
        description:
          s.rich === 'on'
            ? '✓ on'
            : s.rich === 'restart'
              ? `set up: quit ${vscode.env.appName} (Cmd+Q) and reopen`
              : 'off · click to turn on',
        icon: 'layout',
        iconColor: s.rich === 'on' ? 'ok' : 'warn',
        command: s.rich === 'off' ? { command: 'inlineReview.enableRichMode', args: [] } : undefined,
      },
      usageRow(s),
      {
        id: 'notes',
        label: "Add review notes to this repo's CLAUDE.md",
        icon: 'book',
        command: { command: 'inlineReview.addClaudeNotes', args: [] },
      },
      {
        id: 'task',
        label: 'New task in a new worktree',
        icon: 'add',
        command: { command: 'inlineReview.newTask', args: [] },
      },
      {
        id: 'logs',
        label: 'Show logs',
        icon: 'output',
        command: { command: 'inlineReview.showLogs', args: [] },
      },
      {
        id: 'source',
        label: 'Updates folder',
        description: s.sourceOk ? s.source.replace(home(), '~') : 'not found · click to choose',
        tooltip: 'Where the Claude plugin and the newest .vsix are read from (setting inlineReview.sourceFolder).',
        icon: 'folder',
        iconColor: s.sourceOk ? undefined : 'warn',
        command: { command: 'inlineReview.chooseSourceFolder', args: [] },
      },
    ])
  }

  let timer: NodeJS.Timeout | undefined
  const schedule = (ms = 300) => {
    clearTimeout(timer)
    timer = setTimeout(() => void draw(), ms)
  }

  const reg = (id: string, fn: (...args: unknown[]) => unknown) =>
    ctx.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        try {
          await fn(...args)
        } catch (err) {
          log.appendLine(id + ': ' + String(err))
          void vscode.window.showErrorMessage('Inline Review: ' + (err instanceof Error ? err.message : String(err)))
        }
      }),
    )

  reg('inlineReview.installPlugin', async () => {
    const s = await status()
    if (!s.sourceOk) {
      await vscode.commands.executeCommand('inlineReview.chooseSourceFolder')
      return
    }
    const q = (p: string) => `"${p.replace(/"/g, '\\"')}"`
    const steps = [
      s.marketplace ? 'claude plugin marketplace update inline-review' : `claude plugin marketplace add ${q(s.source)}`,
      s.plugin === undefined
        ? `claude plugin install ${PLUGIN}`
        : `(claude plugin update ${PLUGIN} || claude plugin install ${PLUGIN})`,
    ]
    const term = vscode.window.createTerminal({ name: 'Inline Review setup', cwd: s.source })
    term.show()
    term.sendText(steps.join(' && ') + ' && echo "\\n✓ Done. In each open Claude session, type /reload-plugins"')
    const sub = vscode.window.onDidCloseTerminal((t) => {
      if (t === term) {
        sub.dispose()
        schedule()
      }
    })
    setTimeout(() => schedule(), 8000)
    setTimeout(() => schedule(), 20000)
    const pick = await vscode.window.showInformationMessage(
      'Installing the Claude plugin in the terminal. When it says Done, type /reload-plugins in each open Claude session (new sessions pick it up by themselves).',
      'Copy /reload-plugins',
    )
    if (pick) await vscode.commands.executeCommand('inlineReview.copyReloadPlugins')
  })

  reg('inlineReview.copyReloadPlugins', async () => {
    await vscode.env.clipboard.writeText('/reload-plugins')
    vscode.window.setStatusBarMessage('$(clippy) Copied /reload-plugins: paste it in each open Claude session', 5000)
  })

  reg('inlineReview.updateExtension', async () => {
    const s = await status()
    if (!s.vsix)
      return void vscode.window
        .showInformationMessage(`No inline-review-*.vsix in ${s.source}.`, 'Choose folder')
        .then((p) => p && vscode.commands.executeCommand('inlineReview.chooseSourceFolder'))
    if (!newerVersion(s.vsix.version, s.ext)) {
      const again = await vscode.window.showInformationMessage(
        `You have the newest version (${s.ext}).`,
        'Reinstall it',
        'Reload window',
      )
      if (again === 'Reload window') return vscode.commands.executeCommand('workbench.action.reloadWindow')
      if (again !== 'Reinstall it') return
    }
    await vscode.commands.executeCommand(
      'workbench.extensions.installExtension',
      vscode.Uri.file(path.join(s.source, s.vsix.name)),
    )
    // Cursor keeps the old version's buttons and settings after a window reload (new code, old manifest):
    // only quitting and reopening it picks up everything
    const cursor = /cursor/i.test(vscode.env.appName)
    const go = await vscode.window.showInformationMessage(
      cursor
        ? `Installed Inline Review ${s.vsix.version}. Quit Cursor (Cmd+Q) and open it again to use it: a window reload isn't enough in Cursor.`
        : `Installed Inline Review ${s.vsix.version}. Reload the window to use it.`,
      cursor ? 'Quit Cursor now' : 'Reload now',
    )
    if (go) await vscode.commands.executeCommand(cursor ? 'workbench.action.quit' : 'workbench.action.reloadWindow')
  })

  reg('inlineReview.chooseSourceFolder', async () => {
    const pick = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      defaultUri: vscode.Uri.file(home()),
      openLabel: 'Use this folder',
      title: 'The inline-review folder (with claude-plugin/ and the .vsix files)',
    })
    if (!pick?.[0]) return
    await config().update('sourceFolder', pick[0].fsPath.replace(home(), '~'), vscode.ConfigurationTarget.Global)
    schedule()
  })

  reg('inlineReview.showLogs', () => log.show())
  reg('inlineReview.refreshControls', () => draw())
  reg('inlineReview.focusControls', async () => {
    // Every editor has <view>.focus, but some builds (Cursor) don't always: fall back to opening the sidebar
    try {
      await vscode.commands.executeCommand('inlineReview.controls.focus')
    } catch {
      await vscode.commands.executeCommand('workbench.view.extension.inlineReview')
    }
    schedule(0)
  })

  reg('inlineReview.enableAccountUsage', async () => {
    const mac = process.platform === 'darwin'
    const go = await vscode.window.showInformationMessage(
      'Show your Claude plan usage (5-hour and weekly limits)?',
      {
        modal: true,
        detail:
          'The editor reads it from your Claude account every few minutes, with the sign-in Claude Code already has on this computer, the same way /usage does. Nothing is sent anywhere else.' +
          (mac
            ? '\n\nmacOS will ask whether the editor may use "Claude Code-credentials" from your Keychain: enter your Mac password and click Always Allow.'
            : ''),
      },
      'Show usage',
    )
    if (go !== 'Show usage') return
    await AccountUsage.setOn(true)
    await vscode.commands.executeCommand('inlineReview.refreshUsage')
    schedule(1500)
  })

  ctx.subscriptions.push(
    store.onDidChangeShared(() => schedule(1000)),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('inlineReview') && schedule()),
    vscode.window.onDidChangeWindowState((w) => w.focused && schedule()),
    view.onDidChangeVisibility((e) => e.visible && schedule(0)),
  )
  void draw()
}
