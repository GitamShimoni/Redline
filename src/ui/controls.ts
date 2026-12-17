// The Controls panel: one place to set up, update, switch on/off and check everything, with live status.
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { FILES, userDir } from '../../claude-plugin/hooks/lib/paths.js'
import { newestPlanSnapshot, usageText } from '../../claude-plugin/hooks/lib/usage.js'
import { home, readStats, readText, runTool } from '../review/files'
import { AccountUsage } from './accountUsage'
import { insetsAvailable, insetsProbed } from './insets'
import { argvPath } from './insetModel'
import type { Node } from './sidebarModel'
import { config, isKilled, type ReviewStore } from './store'

import {
  GITHUB_MARKETPLACE,
  installedPluginVersion,
  latestPlugin,
  newerVersion,
  newestVsix,
  OLD_PLUGIN,
  PLUGIN,
  showRate,
  storeFor,
} from './controlsModel'
const EXTENSION_ID = 'gitam.redline-inline-review'
/** globalState: the rating line was answered (rated, issue or hidden) */
const RATED = 'redline.rateAnswered'
/** The Claude plugin version this build ships with (esbuild.mjs reads it from claude-plugin/) */
declare const __REDLINE_PLUGIN_VERSION__: string
const BUNDLED_PLUGIN = typeof __REDLINE_PLUGIN_VERSION__ === 'string' ? __REDLINE_PLUGIN_VERSION__ : null
const quitHint = () => (process.platform === 'darwin' ? 'Cmd+Q' : 'close every window')

interface Status {
  source: string
  sourceOk: boolean
  plugin: string | null | undefined
  pluginLatest: string | null
  marketplacePath: string | null
  /** Claude Code knows a "redline" plugin marketplace (a folder or GitHub) */
  marketplaceKnown: boolean
  ext: string
  vsix?: { name: string; version: string }
  rich: 'on' | 'restart' | 'off'
  usage: string | null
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
  dispose(): void {
    this.emitter.dispose()
  }
}

export function registerControls(ctx: vscode.ExtensionContext, store: ReviewStore, log: vscode.OutputChannel): void {
  const tree = new Tree()
  const view = vscode.window.createTreeView('redline.controls', { treeDataProvider: tree })
  ctx.subscriptions.push(view, tree)

  /**
   * The Redline folder: the setting when you set it and it holds Redline, else the clone `npm run setup` last ran
   * from, else the setting or ~/Documents/redline if it exists.
   */
  const sourceDir = async () => {
    const expand = (p: string) => p.replace(/^~(?=[\\/]|$)/, home())
    const holdsRedline = async (p: string) =>
      !!(await readText(path.join(p, 'claude-plugin', '.claude-plugin', 'plugin.json')))
    const set = config().inspect<string>('sourceFolder')
    // Your user settings only: a repo's .vscode/settings.json must not choose where Redline installs updates from
    const chosen = set?.globalValue?.trim()
    if (chosen && (await holdsRedline(expand(chosen)))) return expand(chosen)
    const fromSetup = (await readText(path.join(userDir(home()), FILES.source)))?.trim()
    if (fromSetup && (await holdsRedline(fromSetup))) return fromSetup
    const fallback = expand(chosen || '~/Documents/redline')
    return (await holdsRedline(fallback)) ? fallback : ''
  }

  const AVATARS = ['avatar.svg', 'avatar.png', 'avatar.jpg', 'avatar.jpeg']
  const avatarDir = () => userDir(home())
  const avatarFile = async () => {
    for (const f of AVATARS) {
      const p = path.join(avatarDir(), f)
      if (await fs.stat(p).catch(() => null)) return p
    }
    return undefined
  }

  const status = async (): Promise<Status> => {
    const source = await sourceDir()
    const pluginJson = source
      ? await readText(path.join(source, 'claude-plugin', '.claude-plugin', 'plugin.json'))
      : null
    let pluginLatest: string | null = null
    try {
      pluginLatest = pluginJson ? ((JSON.parse(pluginJson) as { version?: string }).version ?? null) : null
    } catch {
      pluginLatest = null
    }
    pluginLatest = latestPlugin(pluginLatest, BUNDLED_PLUGIN)
    const names = source ? await fs.readdir(source).catch(() => [] as string[]) : []
    const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(home(), '.claude')
    const plugins = path.join(claudeDir, 'plugins')
    const installed = await readText(path.join(plugins, 'installed_plugins.json'))
    const knownText = (await readText(path.join(plugins, 'known_marketplaces.json'))) ?? ''
    let known: Record<string, { source?: { source?: string; path?: string } }> = {}
    try {
      known = knownText ? (JSON.parse(knownText) as typeof known) : {}
    } catch {
      known = {}
    }
    const argv = (await readText(argvPath(vscode.env.appName, home()))) ?? ''
    const snap = newestPlanSnapshot(store.allUsage() as never)
    const style = config().get<string>('style', 'auto')
    const probed = insetsProbed()
    const inArgv = argv.includes(`"${EXTENSION_ID}"`)
    const rich: 'on' | 'restart' | 'off' =
      style === 'classic'
        ? 'off'
        : probed === true
          ? 'on'
          : probed === false
            ? inArgv
              ? 'restart'
              : 'off'
            : insetsAvailable() && inArgv
              ? 'on'
              : inArgv
                ? 'restart'
                : 'off'
    return {
      source,
      sourceOk: !!pluginJson,
      plugin: installedPluginVersion(installed),
      oldPlugin: installedPluginVersion(installed, OLD_PLUGIN) !== undefined,
      oldMarketplace: !!known['inline-review'],
      avatar: await avatarFile(),
      pluginLatest,
      marketplacePath: known.redline?.source?.source === 'directory' ? (known.redline.source.path ?? null) : null,
      marketplaceKnown: !!known.redline,
      ext: String(ctx.extension.packageJSON.version ?? '?'),
      vsix: newestVsix(names),
      rich,
      usage: snap ? usageText(snap) : null,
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
        description: (AccountUsage.problem ? '⚠ ' + AccountUsage.problem : 'click to refresh or turn off') + reset,
        tooltip: 'Your Claude plan limits: 5-hour window and week. Also at the bottom right of the status bar.',
        icon: 'dashboard',
        iconColor: 'ok',
        command: { command: 'redline.enableAccountUsage', args: [] },
      }
    return {
      id: 'usage',
      label: 'Claude usage',
      description: on
        ? '⚠ ' + (AccountUsage.problem ?? 'reading…') + ' · click to retry or turn off'
        : 'click to show your 5-hour and weekly limits',
      icon: 'dashboard',
      iconColor: 'warn',
      command: { command: 'redline.enableAccountUsage', args: [] },
    }
  }

  /** Accepts and rejects so far, over every repository Redline follows. */
  const reviewedCount = async () => {
    let n = 0
    for (const root of store.model.roots()) {
      const dir = await store.model.git(root)?.irDir()
      if (!dir) continue
      const st = await readStats(dir)
      n += (st.accepted ?? 0) + (st.rejected ?? 0)
    }
    return n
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
    const rateStore = storeFor(vscode.env.appName)
    const rateRow: Node[] = showRate(await reviewedCount(), !!ctx.globalState.get(RATED))
      ? [
          {
            id: 'rate',
            label: 'Like Redline? Rate it',
            description: 'on ' + rateStore.name,
            tooltip: 'A rating helps other people find Redline. Click to rate it, or to hide this line.',
            icon: 'star-empty',
            command: { command: 'redline.rate', args: [] },
          },
        ]
      : []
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
        : s.sourceOk
          ? {
              id: 'ext',
              label: 'Editor extension',
              description: `✓ ${s.ext}`,
              icon: 'extensions',
              iconColor: 'ok',
              command: { command: 'redline.updateExtension', args: [] },
            }
          : {
              // Installed from the Marketplace / Open VSX: the editor updates it
              id: 'ext',
              label: 'Editor extension',
              description: `✓ ${s.ext} · updates through the Extensions view`,
              icon: 'extensions',
              iconColor: 'ok',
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
              ? `set up: quit ${vscode.env.appName} (${quitHint()}) and reopen`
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
      ...rateRow,
      // Only for a Redline clone: a store install updates through the editor and GitHub
      ...(s.sourceOk
        ? [
            {
              id: 'source',
              label: 'Updates folder',
              description: s.source.replace(home(), '~'),
              tooltip: 'Where the Claude plugin and the newest .vsix are read from (setting redline.sourceFolder).',
              icon: 'folder',
              command: { command: 'redline.chooseSourceFolder', args: [] },
            },
          ]
        : []),
    ])
  }

  let timer: NodeJS.Timeout | undefined
  const schedule = (ms = 300) => {
    clearTimeout(timer)
    timer = setTimeout(() => void draw(), ms)
  }
  ctx.subscriptions.push({ dispose: () => clearTimeout(timer) })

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
    const ok = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Installing Redline Claude plugin…' },
      async () => {
        const claude = (args: string[]) =>
          runTool('claude', args, s.sourceOk ? s.source : home(), { timeoutMs: 60_000 })
        if (s.oldPlugin) await claude(['plugin', 'uninstall', OLD_PLUGIN])
        if (s.oldMarketplace) await claude(['plugin', 'marketplace', 'remove', 'inline-review'])
        let market
        if (s.sourceOk) {
          // If registered from another folder (moved clone), point the marketplace to the current folder
          if (s.marketplacePath && s.marketplacePath !== s.source)
            await claude(['plugin', 'marketplace', 'remove', 'redline'])
          market =
            s.marketplacePath === s.source
              ? await claude(['plugin', 'marketplace', 'update', 'redline'])
              : await claude(['plugin', 'marketplace', 'add', s.source])
        } else {
          // No Redline clone here (installed from a store): the plugin comes from GitHub. A folder marketplace
          // whose clone is gone can't update, so it's replaced
          if (s.marketplacePath) await claude(['plugin', 'marketplace', 'remove', 'redline'])
          market =
            s.marketplaceKnown && !s.marketplacePath
              ? await claude(['plugin', 'marketplace', 'update', 'redline'])
              : await claude(['plugin', 'marketplace', 'add', GITHUB_MARKETPLACE])
        }
        if (market.missing) {
          void vscode.window.showErrorMessage(
            'Redline: could not find the `claude` CLI. Install Claude Code first, then try again.',
          )
          return false
        }
        if (market.code !== 0) {
          log.appendLine('installPlugin marketplace: ' + (market.stderr || market.stdout))
          void vscode.window.showErrorMessage(
            'Redline: plugin marketplace setup failed: ' + (market.stderr || market.stdout).trim().slice(0, 200),
          )
          return false
        }
        let res =
          s.plugin === undefined
            ? await claude(['plugin', 'install', PLUGIN])
            : await claude(['plugin', 'update', PLUGIN])
        if (res.code !== 0 && s.plugin !== undefined) res = await claude(['plugin', 'install', PLUGIN])
        if (res.code !== 0) {
          log.appendLine('installPlugin: ' + (res.stderr || res.stdout))
          void vscode.window.showErrorMessage(
            'Redline: plugin install failed: ' + (res.stderr || res.stdout).trim().slice(0, 200),
          )
          return false
        }
        return true
      },
    )
    schedule(0)
    if (!ok) return
    const pick = await vscode.window.showInformationMessage(
      'Redline Claude plugin installed. In each open Claude session, type /reload-plugins (new sessions pick it up automatically).',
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
    if (!s.vsix) {
      const p = await vscode.window.showInformationMessage(
        s.source ? `No redline-inline-review-*.vsix in ${s.source}.` : 'No updates folder configured yet.',
        'Choose folder',
      )
      if (p) await vscode.commands.executeCommand('redline.chooseSourceFolder')
      return
    }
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
        ? `Installed Redline ${s.vsix.version}. Quit Cursor (${quitHint()}) and open it again to use it: a window reload isn't enough in Cursor.`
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
    const p = pick[0].fsPath
    const rel = p.startsWith(home()) ? '~' + p.slice(home().length) : p
    await config().update('sourceFolder', rel, vscode.ConfigurationTarget.Global)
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
    if (pick.id === 'reset') {
      for (const f of AVATARS) await fs.rm(path.join(avatarDir(), f), { force: true })
    } else {
      const file = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { Pictures: ['svg', 'png', 'jpg', 'jpeg'] },
        openLabel: 'Use this picture',
      })
      if (!file?.[0]) return
      const src = file[0].fsPath
      const size = (await fs.stat(src)).size
      const ext = path.extname(src).toLowerCase().replace('.jpeg', '.jpg')
      if (ext !== '.svg' && size > 85_000)
        return void vscode.window.showWarningMessage(
          `That picture is ${Math.round(size / 1000)} KB; the band takes up to about 85 KB. Use a smaller PNG/JPG (64×64 is plenty) or an SVG.`,
        )
      // Remove old avatars only after the new file is picked and validated
      await fs.mkdir(avatarDir(), { recursive: true })
      for (const f of AVATARS) await fs.rm(path.join(avatarDir(), f), { force: true })
      await fs.copyFile(src, path.join(avatarDir(), 'avatar' + ext))
    }
    vscode.window.setStatusBarMessage('$(check) Band picture updated: Claude shows it within 15 seconds', 4000)
    schedule()
  })

  reg('redline.rate', async () => {
    const st = storeFor(vscode.env.appName)
    const rate = { label: '$(star-full) Rate Redline on ' + st.name }
    const issue = { label: '$(bug) Something is wrong: tell me on GitHub' }
    const hide = { label: '$(eye-closed) Hide this line' }
    const pick = await vscode.window.showQuickPick([rate, issue, hide], { title: 'Thanks for using Redline' })
    if (!pick) return
    if (pick === rate) await vscode.env.openExternal(vscode.Uri.parse(st.url))
    if (pick === issue)
      await vscode.env.openExternal(vscode.Uri.parse('https://github.com/' + GITHUB_MARKETPLACE + '/issues'))
    // Any answer hides the line for good: it's asked once, never again
    await ctx.globalState.update(RATED, true)
    await draw()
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
    if (AccountUsage.isOn()) {
      const choice = await vscode.window.showQuickPick(
        [
          { label: '$(refresh) Refresh Claude usage now', id: 'refresh' },
          { label: '$(circle-slash) Turn off Claude usage', id: 'off' },
        ],
        { placeHolder: 'Claude plan usage is currently on' },
      )
      if (!choice) return
      if (choice.id === 'off') {
        await AccountUsage.setOn(false)
        AccountUsage.problem = null
        store.setAccountUsage(null)
        schedule(0)
        return
      }
      await vscode.commands.executeCommand('redline.refreshUsage')
      schedule(1500)
      return
    }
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

  // The editor works alone, but the band, the snapshots before each edit and Accept all need the Claude plugin:
  // offer it once per version when it's missing, and an update once per version when it's older than this build's
  const offerPlugin = async () => {
    if (isKilled()) return
    const s = await status()
    if (ctx.globalState.get('redline.pluginOffered') === s.ext) return
    if (s.plugin && s.pluginLatest && newerVersion(s.pluginLatest, s.plugin)) {
      await ctx.globalState.update('redline.pluginOffered', s.ext)
      const pick = await vscode.window.showInformationMessage(
        `Redline: a newer Claude plugin is ready (${s.plugin} → ${s.pluginLatest}).`,
        'Update plugin',
        'Later',
      )
      if (pick === 'Update plugin') await vscode.commands.executeCommand('redline.installPlugin')
      return
    }
    if (s.plugin !== undefined) return
    const pick = await vscode.window.showInformationMessage(
      'Redline needs its Claude Code plugin: it saves each file before Claude edits it, so the edit shows up here.',
      'Install plugin',
      'Later',
    )
    // Asked again next version after "Later"; never again for this one once it's dismissed or done
    await ctx.globalState.update('redline.pluginOffered', s.ext)
    if (pick !== 'Install plugin') return
    await vscode.commands.executeCommand('redline.installPlugin')
  }
  const offerTimer = setTimeout(
    () => void offerPlugin().catch((err) => log.appendLine('Plugin offer: ' + String(err))),
    5000,
  )
  ctx.subscriptions.push({ dispose: () => clearTimeout(offerTimer) })

  ctx.subscriptions.push(
    store.onDidChangeShared(() => schedule(1000)),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('redline') && schedule()),
    vscode.window.onDidChangeWindowState((w) => w.focused && schedule()),
    view.onDidChangeVisibility((e) => e.visible && schedule(0)),
  )
  void draw()
}
