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

import { installedPluginVersion, newerVersion, newestVsix, OLD_PLUGIN, PLUGIN } from './controlsModel'
const EXTENSION_ID = 'gitam.redline'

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
  oldPlugin: boolean
  oldMarketplace: boolean
  avatar: string | undefined
}

type Row = Node & { iconPath?: string }

class Tree implements vscode.TreeDataProvider<Row> {
  private emitter = new vscode.EventEmitter<undefined>()
  readonly onDidChangeTreeData = this.emitter.event
  nodes: Row[] = []
  set(n: Row[]): void {
    this.nodes = n
    this.emitter.fire(undefined)
  }
  getChildren(n?: Row): Row[] {
    return n ? [] : this.nodes
  }
  getTreeItem(n: Row): vscode.TreeItem {
    const it = new vscode.TreeItem(n.label)
    it.id = n.id
    it.description = n.description
    it.tooltip = n.tooltip
    const color = { ok: 'testing.iconPassed', warn: 'editorWarning.foreground', high: 'errorForeground' }[
      n.iconColor ?? ''
    ]
    if (n.iconPath) it.iconPath = vscode.Uri.file(n.iconPath)
    else if (n.icon) it.iconPath = new vscode.ThemeIcon(n.icon, color ? new vscode.ThemeColor(color) : undefined)
    if (n.command) it.command = { command: n.command.command, title: n.label, arguments: n.command.args }
    return it
  }
}

export function registerControls(ctx: vscode.ExtensionContext, store: ReviewStore, log: vscode.OutputChannel): void {
  const tree = new Tree()
  const view = vscode.window.createTreeView('redline.controls', { treeDataProvider: tree })
  ctx.subscriptions.push(view)

  const sourceDir = () =>
    config()
      .get<string>('sourceFolder', '~/Documents/redline')
      .replace(/^~(?=\/|$)/, home())

  const AVATARS = ['avatar.svg', 'avatar.png', 'avatar.jpg', 'avatar.jpeg']
  const avatarDir = () => path.join(home(), '.claude', 'inline-review')
  const avatarFile = async () => {
    for (const f of AVATARS) {
      const p = path.join(avatarDir(), f)
      if (await fs.stat(p).catch(() => null)) return p
    }
    return undefined
  }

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
    const installed = await readText(path.join(plugins, 'installed_plugins.json'))
    const known = (await readText(path.join(plugins, 'known_marketplaces.json'))) ?? ''
    const argv = (await readText(argvPath(vscode.env.appName, home()))) ?? ''
    const settings = (await readText(path.join(home(), '.claude', 'settings.json'))) ?? ''
    const snap = newestPlanSnapshot(store.allUsage() as never)
    return {
      source,
      sourceOk: !!pluginJson,
      plugin: installedPluginVersion(installed),
      oldPlugin: installedPluginVersion(installed, OLD_PLUGIN) !== undefined,
      oldMarketplace: known.includes('"inline-review"'),
      avatar: await avatarFile(),
      pluginLatest,
      marketplace: known.includes('"redline"'),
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
        command: { command: on ? 'redline.refreshUsage' : 'redline.enableAccountUsage', args: [] },
      }
    return {
      id: 'usage',
      label: 'Claude usage',
      description: on ? '⚠ ' + (AccountUsage.problem ?? 'reading…') : 'click to show your 5-hour and weekly limits',
      icon: 'dashboard',
      iconColor: 'warn',
      command: { command: on ? 'redline.refreshUsage' : 'redline.enableAccountUsage', args: [] },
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
      s.plugin === undefined && s.oldPlugin
        ? {
            id: 'plugin',
            label: 'Claude plugin: switch to Redline',
            description: 'the old inline-review plugin is installed · click to replace it',
            icon: 'warning',
            iconColor: 'warn',
            command: { command: 'redline.installPlugin', args: [] },
          }
        : s.plugin === undefined
          ? {
              id: 'plugin',
              label: 'Claude plugin: not installed',
              description: 'click to install',
              icon: 'warning',
              iconColor: 'warn',
              command: { command: 'redline.installPlugin', args: [] },
            }
          : s.pluginLatest && s.plugin && newerVersion(s.pluginLatest, s.plugin)
            ? {
                id: 'plugin',
                label: `Claude plugin: update to ${s.pluginLatest}`,
                description: `installed ${s.plugin} · click to update`,
                icon: 'cloud-download',
                iconColor: 'warn',
                command: { command: 'redline.installPlugin', args: [] },
              }
            : {
                id: 'plugin',
                label: 'Claude plugin',
                description: `✓ ${s.plugin ?? 'installed'} · click to reinstall`,
                icon: 'plug',
                iconColor: 'ok',
                command: { command: 'redline.installPlugin', args: [] },
              }
    const extUpdate = s.vsix && newerVersion(s.vsix.version, s.ext) ? s.vsix : undefined
    tree.set([
      {
        id: 'onoff',
        label: killed ? 'Review is off' : 'Review is on',
        description: killed ? 'click to turn on (editor and Claude)' : 'click to turn off (editor and Claude)',
        icon: killed ? 'circle-slash' : 'pass-filled',
        iconColor: killed ? 'warn' : 'ok',
        command: { command: 'redline.toggle', args: [] },
      },
      pluginRow,
      {
        id: 'reloadPlugins',
        label: 'Reload Claude sessions',
        description: 'copies /reload-plugins: paste it in each open session after a plugin update',
        icon: 'debug-restart',
        command: { command: 'redline.copyReloadPlugins', args: [] },
      },
      extUpdate
        ? {
            id: 'ext',
            label: `Editor extension: update to ${extUpdate.version}`,
            description: `installed ${s.ext} · click to install and reload`,
            icon: 'cloud-download',
            iconColor: 'warn',
            command: { command: 'redline.updateExtension', args: [] },
          }
        : {
            id: 'ext',
            label: 'Editor extension',
            description: `✓ ${s.ext}`,
            icon: 'extensions',
            iconColor: 'ok',
            command: { command: 'redline.updateExtension', args: [] },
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
        command: s.rich === 'off' ? { command: 'redline.enableRichMode', args: [] } : undefined,
      },
      usageRow(s),
      {
        id: 'avatar',
        label: 'Band picture',
        description: s.avatar ? path.basename(s.avatar) + ' · click to change' : 'Redline mark · click to use your own',
        tooltip:
          'The picture at the left of the band above Claude’s prompt: an .svg, .png or .jpg (up to about 80 KB).',
        icon: s.avatar ? undefined : 'file-media',
        iconPath: s.avatar,
        command: { command: 'redline.chooseAvatar', args: [] },
      },
      {
        id: 'notes',
        label: "Add review notes to this repo's CLAUDE.md",
        icon: 'book',
        command: { command: 'redline.addClaudeNotes', args: [] },
      },
      {
        id: 'task',
        label: 'New task in a new worktree',
        icon: 'add',
        command: { command: 'redline.newTask', args: [] },
      },
      {
        id: 'logs',
        label: 'Show logs',
        icon: 'output',
        command: { command: 'redline.showLogs', args: [] },
      },
      {
        id: 'source',
        label: 'Updates folder',
        description: s.sourceOk ? s.source.replace(home(), '~') : 'not found · click to choose',
        tooltip: 'Where the Claude plugin and the newest .vsix are read from (setting redline.sourceFolder).',
        icon: 'folder',
        iconColor: s.sourceOk ? undefined : 'warn',
        command: { command: 'redline.chooseSourceFolder', args: [] },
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
          void vscode.window.showErrorMessage('Redline: ' + (err instanceof Error ? err.message : String(err)))
        }
      }),
    )

  reg('redline.installPlugin', async () => {
    const s = await status()
    if (!s.sourceOk) {
      await vscode.commands.executeCommand('redline.chooseSourceFolder')
      return
    }
    const q = (p: string) => `"${p.replace(/"/g, '\\"')}"`
    const steps = [
      // The plugin used to be called inline-review: take it out first, so the two never run together
      ...(s.oldPlugin ? [`(claude plugin uninstall ${OLD_PLUGIN} || true)`] : []),
      ...(s.oldMarketplace ? ['(claude plugin marketplace remove inline-review || true)'] : []),
      s.marketplace ? 'claude plugin marketplace update redline' : `claude plugin marketplace add ${q(s.source)}`,
      s.plugin === undefined
        ? `claude plugin install ${PLUGIN}`
        : `(claude plugin update ${PLUGIN} || claude plugin install ${PLUGIN})`,
    ]
    const term = vscode.window.createTerminal({ name: 'Redline setup', cwd: s.source })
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
    if (pick) await vscode.commands.executeCommand('redline.copyReloadPlugins')
  })

  reg('redline.copyReloadPlugins', async () => {
    await vscode.env.clipboard.writeText('/reload-plugins')
    vscode.window.setStatusBarMessage('$(clippy) Copied /reload-plugins: paste it in each open Claude session', 5000)
  })

  reg('redline.updateExtension', async () => {
    const s = await status()
    if (!s.vsix)
      return void vscode.window
        .showInformationMessage(`No redline-*.vsix in ${s.source}.`, 'Choose folder')
        .then((p) => p && vscode.commands.executeCommand('redline.chooseSourceFolder'))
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
        ? `Installed Redline ${s.vsix.version}. Quit Cursor (Cmd+Q) and open it again to use it: a window reload isn't enough in Cursor.`
        : `Installed Redline ${s.vsix.version}. Reload the window to use it.`,
      cursor ? 'Quit Cursor now' : 'Reload now',
    )
    if (go) await vscode.commands.executeCommand(cursor ? 'workbench.action.quit' : 'workbench.action.reloadWindow')
  })

  reg('redline.chooseSourceFolder', async () => {
    const pick = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      defaultUri: vscode.Uri.file(home()),
      openLabel: 'Use this folder',
      title: 'The redline folder (with claude-plugin/ and the .vsix files)',
    })
    if (!pick?.[0]) return
    await config().update('sourceFolder', pick[0].fsPath.replace(home(), '~'), vscode.ConfigurationTarget.Global)
    schedule()
  })

  reg('redline.chooseAvatar', async () => {
    const current = await avatarFile()
    const pick = await vscode.window.showQuickPick(
      [
        { label: '$(file-media) Choose a picture…', id: 'choose' },
        ...(current ? [{ label: '$(discard) Back to the Redline mark', id: 'reset' }] : []),
      ],
      { placeHolder: 'The picture at the left of the band above Claude’s prompt' },
    )
    if (!pick) return
    for (const f of AVATARS) await fs.rm(path.join(avatarDir(), f), { force: true })
    if (pick.id === 'choose') {
      const file = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { Pictures: ['svg', 'png', 'jpg', 'jpeg'] },
        openLabel: 'Use this picture',
      })
      if (!file?.[0]) return schedule()
      const src = file[0].fsPath
      const size = (await fs.stat(src)).size
      const ext = path.extname(src).toLowerCase().replace('.jpeg', '.jpg')
      if (ext !== '.svg' && size > 85_000)
        return void vscode.window.showWarningMessage(
          `That picture is ${Math.round(size / 1000)} KB; the band takes up to about 85 KB. Use a smaller PNG/JPG (64×64 is plenty) or an SVG.`,
        )
      await fs.mkdir(avatarDir(), { recursive: true })
      await fs.copyFile(src, path.join(avatarDir(), 'avatar' + ext))
    }
    vscode.window.setStatusBarMessage('$(check) Band picture updated: Claude shows it within 15 seconds', 4000)
    schedule()
  })

  reg('redline.showLogs', () => log.show())
  reg('redline.refreshControls', () => draw())
  reg('redline.focusControls', async () => {
    // Every editor has <view>.focus, but some builds (Cursor) don't always: fall back to opening the sidebar
    try {
      await vscode.commands.executeCommand('redline.controls.focus')
    } catch {
      await vscode.commands.executeCommand('workbench.view.extension.redline')
    }
    schedule(0)
  })

  reg('redline.enableAccountUsage', async () => {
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
    await vscode.commands.executeCommand('redline.refreshUsage')
    schedule(1500)
  })

  ctx.subscriptions.push(
    store.onDidChangeShared(() => schedule(1000)),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('redline') && schedule()),
    vscode.window.onDidChangeWindowState((w) => w.focused && schedule()),
    view.onDidChangeVisibility((e) => e.visible && schedule(0)),
  )
  void draw()
}
