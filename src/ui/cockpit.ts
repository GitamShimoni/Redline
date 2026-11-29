import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { defaultBase } from '../../claude-plugin/hooks/lib/git-info.js'
import { FILES, userDir } from '../../claude-plugin/hooks/lib/paths.js'
import { removeWorktree, upsertWorktree } from '../../claude-plugin/hooks/lib/registry.js'
import { newestPlanSnapshot, usageLevel, usageText } from '../../claude-plugin/hooks/lib/usage.js'
import { workspaceJson } from '../../claude-plugin/hooks/lib/workspace.js'
import {
  appendInbox,
  bumpStat,
  home,
  readRegistry,
  readText,
  runTool,
  updateRegistry,
  userPath,
  writeAtomic,
} from '../review/files'
import { anchorLine, parsePaused, withPaused } from './plan'
import { Hovers } from './editorUi'
import type { Sidebar } from './sidebar'
import { enabled, isKilled, type ReviewStore } from './store'
import type { Threads } from './threads'

const STALE_MS = 10 * 60 * 1000

/** ◷ 5h 34% · wk 12%, always on; amber at 70 %, red at 90 %. */
export class UsageBar implements vscode.Disposable {
  private item = vscode.window.createStatusBarItem('redline.usage', vscode.StatusBarAlignment.Right, 900)
  private subs: vscode.Disposable[]
  constructor(private store: ReviewStore) {
    this.item.name = 'Redline: Claude usage'
    this.subs = [
      store.onDidChangeShared(() => this.update()),
      store.onDidChange(() => this.update()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('redline') && this.update()),
    ]
    this.update()
  }

  update(): void {
    if (!enabled()) return this.item.hide()
    const snap = newestPlanSnapshot(this.store.allUsage() as never)
    if (!snap) {
      this.item.text = '◷ Claude usage'
      this.item.tooltip = 'Click to show your Claude plan usage (5-hour and weekly limits) here.'
      this.item.command = 'redline.enableAccountUsage'
      this.item.backgroundColor = undefined
      return this.item.show()
    }
    const level = usageLevel(Math.max(snap.fiveHourPct ?? 0, snap.sevenDayPct ?? 0))
    const stale = Date.now() - snap.ts > STALE_MS
    const at = new Date(snap.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const reset = (t: number | null) =>
      t ? new Date(t * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
    this.item.text = '◷ ' + usageText(snap) + (stale ? ' (as of ' + at + ')' : '')
    this.item.tooltip = `Claude plan usage\n5-hour window resets ${reset(snap.fiveHourResetsAt)}\nWeekly resets ${reset(snap.sevenDayResetsAt)}\nUpdated ${at}`
    this.item.command = 'redline.refreshUsage'
    this.item.backgroundColor =
      level === 'high'
        ? new vscode.ThemeColor('statusBarItem.errorBackground')
        : level === 'warn'
          ? new vscode.ThemeColor('statusBarItem.warningBackground')
          : undefined
    this.item.color = stale ? new vscode.ThemeColor('descriptionForeground') : undefined
    this.item.show()
  }

  dispose(): void {
    this.item.dispose()
    for (const s of this.subs) s.dispose()
  }
}

export function registerCockpit(
  ctx: vscode.ExtensionContext,
  store: ReviewStore,
  threads: Threads,
  sidebar: Sidebar,
  log: vscode.OutputChannel,
): void {
  const model = store.model
  const wsPath = () => userPath(FILES.workspace)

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

  const rootFor = async (arg: unknown, onlyActive = true): Promise<string | undefined> => {
    if (typeof arg === 'string' && model.roots().includes(arg)) return arg
    if (arg && typeof arg === 'object' && 'id' in arg) {
      const id = String((arg as { id: string }).id)
      // Review panel rows: s:<root>:<session>, w:<root>
      if (id.startsWith('s:')) return id.slice(2, id.lastIndexOf(':'))
      if (id.startsWith('w:')) return id.slice(2)
      if (id.startsWith('pr:')) return id.slice(3)
    }
    const ed = vscode.window.activeTextEditor
    const here = ed && model.locate(ed.document.uri.fsPath)?.root
    if (here && (!onlyActive || model.isActive(here))) return here
    const roots = store.registry.worktrees.map((w) => w.path)
    if (roots.length === 1) return roots[0]
    const pick = await vscode.window.showQuickPick(
      roots.map((r) => ({ label: store.labelOf(r), description: r, root: r })),
      { placeHolder: 'Which worktree?' },
    )
    return pick?.root
  }

  // ---------- review window ----------

  const writeWorkspace = async () => {
    const regNow = await readRegistry()
    const live = []
    for (const e of regNow.worktrees)
      if (
        await fs.stat(e.path).then(
          () => true,
          () => false,
        )
      )
        live.push(e)
    const text = JSON.stringify(workspaceJson(live), null, 2)
    // The file sits in the watched shared folder: rewriting it unchanged would loop (watch → refresh → write)
    if ((await readText(wsPath())) !== text) await writeAtomic(wsPath(), text)
    return live.length
  }

  reg('redline.openReviewWindow', async () => {
    const n = await writeWorkspace()
    if (!n)
      return void vscode.window.showInformationMessage(
        'Redline: no worktree is under review yet. Claude adds one on its first edit in a worktree.',
      )
    const current = vscode.workspace.workspaceFile?.fsPath
    if (current === wsPath()) return void vscode.commands.executeCommand('workbench.view.extension.redline')
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(wsPath()), { forceNewWindow: true })
  })

  // Keep the open Review window's file in step with the registry (VS Code reloads the folders itself)
  ctx.subscriptions.push(
    store.onDidChangeShared(() => {
      if (vscode.workspace.workspaceFile?.fsPath === wsPath()) void writeWorkspace()
    }),
  )

  // Drops a worktree from the Review panel for good: the marker AND its baselines (a worktree with baselines left
  // stays active, so turning the marker off alone never removed it). Files and git stay as they are.
  reg('redline.removeFromReview', async (arg) => {
    const root = await rootFor(arg, false)
    if (!root) return
    const left = model.pendingFiles().filter((f) => f.root === root).length
    if (left) {
      const ok = await vscode.window.showWarningMessage(
        `Remove ${store.labelOf(root)} from review?`,
        {
          modal: true,
          detail: `${left} file${left === 1 ? ' is' : 's are'} still unreviewed. They stay exactly as they are on disk, but Redline forgets what they looked like before Claude, so you can't reject those changes from here anymore. Claude's next edit there brings the worktree back.`,
        },
        'Remove',
      )
      if (ok !== 'Remove') return
    }
    await model.stop(root)
    await updateRegistry((r) => removeWorktree(r, root))
    await store.refreshRepo(root)
    await store.refreshShared()
  })

  // ---------- ask / fix ----------

  reg('redline.ask', async (uriArg, id) => {
    const uri = typeof uriArg === 'string' ? vscode.Uri.parse(uriArg) : vscode.window.activeTextEditor?.document.uri
    if (!uri) return
    const doc = await vscode.workspace.openTextDocument(uri)
    const at = model.locate(uri.fsPath)
    if (!at) return
    const rev = store.review(uri)
    const ed =
      vscode.window.activeTextEditor?.document.uri.toString() === uri.toString()
        ? vscode.window.activeTextEditor
        : undefined
    let hunk = typeof id === 'string' ? rev?.hunks.find((h) => h.id === id) : undefined
    if (!hunk && ed) {
      const line = ed.selection.active.line
      hunk = rev?.hunks.find((h) => line >= h.newStart && line < h.newStart + Math.max(1, h.newLines.length))
    }
    if (!ed) await vscode.window.showTextDocument(doc, { preview: false })
    await threads.open(doc, at.root, hunk, typeof id === 'string' ? undefined : ed?.selection)
  })
  reg('redline.why', async (uriArg, id) => {
    const uri = typeof uriArg === 'string' ? vscode.Uri.parse(uriArg) : vscode.window.activeTextEditor?.document.uri
    if (!uri) return
    const ed = await vscode.window.showTextDocument(uri, { preview: false })
    const h = store.review(uri)?.hunks.find((x) => x.id === id) ?? store.review(uri)?.hunks[0]
    if (!h) return
    const line = anchorLine(h, ed.document.lineCount)
    const pos = new vscode.Position(line, 0)
    ed.selection = new vscode.Selection(pos, pos)
    Hovers.forced = { uri: uri.toString(), line, until: Date.now() + 5000 }
    await vscode.commands.executeCommand('editor.action.showHover')
  })
  reg('redline.thread.ask', (reply) => threads.ask(reply as vscode.CommentReply))
  reg('redline.thread.fix', (reply) => threads.fix(reply as vscode.CommentReply))

  reg('redline.startSession', async (arg) => {
    const root = await rootFor(arg, false)
    if (!root) return
    const rowId = typeof arg === 'object' && arg && 'id' in arg ? String((arg as { id: string }).id) : ''
    const rowSession = rowId.startsWith('s:') ? rowId.slice(rowId.lastIndexOf(':') + 1) : ''
    const last = rowSession
      ? store.sessions.find((b) => b.sessionId === rowSession)
      : typeof arg === 'object' && arg && 'sessionId' in arg
        ? store.sessions.find((b) => b.sessionId === (arg as { sessionId: string }).sessionId)
        : store.lastSession(root)
    const term = vscode.window.createTerminal({ name: 'Claude · ' + store.labelOf(root), cwd: last?.cwd || root })
    term.show()
    const validId = last?.sessionId && /^[A-Za-z0-9._-]+$/.test(last.sessionId) ? last.sessionId : null
    term.sendText(validId ? `claude --resume ${validId}` : 'claude')
  })

  // ---------- open PR ----------

  reg('redline.openPr', async (arg) => {
    const root = await rootFor(arg)
    if (!root) return
    const git = model.git(root)
    if (!git) return
    await store.refreshRepo(root)
    if (model.pendingFiles().some((f) => f.root === root))
      return void vscode.window.showWarningMessage(
        `${store.labelOf(root)} still has changes to review. Accept or reject them first.`,
      )
    const entry = store.entry(root)
    const branch = (await git.branch()) ?? entry?.branch ?? ''
    // Detect actual default/common target branches on origin instead of hardcoding only main/staging
    const sym = await runTool('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], root)
    const originDefault = sym.code === 0 ? sym.stdout.trim().replace(/^origin\//, '') : ''
    const remoteBranches = await runTool('git', ['branch', '-r', '--format=%(refname:short)'], root)
    const remotes = new Set(
      remoteBranches.code === 0
        ? remoteBranches.stdout
            .split('\n')
            .map((s) => s.trim().replace(/^origin\//, ''))
            .filter((s) => s && s !== 'HEAD')
        : [],
    )
    const candidates = [
      ...(defaultBase(entry?.name ?? path.basename(root)) === 'staging' || defaultBase(branch) === 'staging'
        ? ['staging', 'develop', originDefault, 'main', 'master']
        : [originDefault, 'main', 'master', 'staging', 'develop']),
    ].filter((b): b is string => !!b && (remotes.size === 0 || remotes.has(b)))
    const unique = [...new Set(candidates.length ? candidates : ['main', 'staging'])]
    const pick = await vscode.window.showQuickPick(
      [...unique.map((b) => ({ label: '→ ' + b, base: b })), { label: 'Other branch…', base: '__other__' }],
      { placeHolder: `Open a PR from ${store.labelOf(root)} (${branch}) to…` },
    )
    if (!pick) return
    const targetBase =
      pick.base === '__other__'
        ? (
            await vscode.window.showInputBox({
              prompt: 'Target base branch for the PR',
              placeHolder: originDefault || 'main',
            })
          )?.trim()
        : pick.base
    if (!targetBase) return
    const base = { base: targetBase }
    const dir = await git.irDir()
    const live = await store.sessionForWorktree(root)
    if (live) {
      await appendInbox(dir, {
        kind: 'pr',
        text: '',
        base: base.base,
        worktree: path.basename(root),
        sessionId: live.sessionId,
      })
      await bumpStat(dir, 'prs')
      void vscode.window.showInformationMessage(
        `Asked Claude (${store.labelOf(root)}) to commit what you accepted, push, and open the PR to ${base.base}.` +
          (live.state === 'busy' ? ' It starts when Claude is free.' : ''),
      )
      return
    }
    // No live session: do it here
    if (await git.hasStaged()) {
      const msg = await vscode.window.showInputBox({
        prompt: 'Commit message for the accepted changes',
        value: branch.replace(/[-_/]+/g, ' '),
      })
      if (!msg) return
      const c = await runTool('git', ['commit', '-m', msg], root, { timeoutMs: 120_000 })
      if (c.code !== 0)
        return void vscode.window.showErrorMessage('git commit failed: ' + (c.stderr || c.stdout).trim().slice(0, 300))
    }
    const p = await runTool('git', ['push', '-u', 'origin', 'HEAD'], root, { timeoutMs: 120_000 })
    if (p.code !== 0) return void vscode.window.showErrorMessage('git push failed: ' + p.stderr.trim().slice(0, 300))
    const pr = await runTool('gh', ['pr', 'create', '--base', base.base, '--fill'], root, { timeoutMs: 120_000 })
    if (pr.missing)
      return void vscode.window.showErrorMessage('Pushed. Install the GitHub CLI (gh) to open the PR from here.')
    if (pr.code !== 0)
      return void vscode.window.showErrorMessage('gh pr create failed: ' + pr.stderr.trim().slice(0, 300))
    const url = pr.stdout.trim().split('\n').pop() ?? ''
    await bumpStat(dir, 'prs')
    await updateRegistry((r) => upsertWorktree(r, { path: root, prUrl: url }))
    const open = await vscode.window.showInformationMessage('PR opened: ' + url, 'Open in browser')
    if (open) void vscode.env.openExternal(vscode.Uri.parse(url))
    void sidebar.load()
  })

  // ---------- the Review panel ----------

  reg('redline.openBlock', async (fsPath, id) => {
    const uri = vscode.Uri.file(String(fsPath))
    if (
      !(await fs.stat(uri.fsPath).then(
        () => true,
        () => false,
      ))
    )
      return void vscode.commands.executeCommand('redline.fullDiff', uri)
    const ed = await vscode.window.showTextDocument(uri, { preview: false })
    await store.refreshDoc(ed.document)
    const h = store.review(uri)?.hunks.find((x) => x.id === id) ?? store.review(uri)?.hunks[0]
    if (!h) return
    const pos = new vscode.Position(anchorLine(h, ed.document.lineCount), 0)
    ed.selection = new vscode.Selection(pos, pos)
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
  })

  /** Accept or reject everything under a panel row: one change, a file, a session's work, or a worktree. */
  const bulk = async (node: unknown, accept: boolean) => {
    const blocks = sidebar.blocksOf(node)
    if (!blocks.length) return
    const label =
      node && typeof node === 'object' && 'label' in node
        ? String((node as { label: string }).label).replace(/^▶ /, '')
        : ''
    if (!accept && blocks.length > 1) {
      const files = new Set(blocks.map((b) => b.fsPath)).size
      const go = await vscode.window.showWarningMessage(
        `Reject ${blocks.length} changes in ${files} file${files === 1 ? '' : 's'}?`,
        {
          modal: true,
          detail: (label ? label + '\n\n' : '') + 'They go back to the accepted version. Cmd+Z undoes each file.',
        },
        'Reject',
      )
      if (go !== 'Reject') return
    }
    // One redraw at the end: everything under the row drops out at once
    await store.quietly(async () => {
      for (const b of blocks) {
        const uri = vscode.Uri.file(b.fsPath)
        if (b.hunk)
          await vscode.commands.executeCommand(
            accept ? 'redline.acceptHunk' : 'redline.rejectHunk',
            uri.toString(),
            b.hunk.id,
            { quiet: true },
          )
        else
          await vscode.commands.executeCommand(accept ? 'redline.acceptFile' : 'redline.rejectFile', uri, {
            quiet: true,
            confirmed: !accept && blocks.length > 1,
          })
      }
    })
  }
  reg('redline.acceptNode', (n) => bulk(n, true))
  reg('redline.rejectNode', (n) => bulk(n, false))

  // ---------- sidebar ----------

  reg('redline.refreshSidebar', async () => {
    await store.refreshShared()
    await sidebar.load()
  })
  reg('redline.cleanupWorktrees', (n) => sidebar.cleanup(n))
  reg('redline.removeWorktree', (n) => sidebar.removeOne(n))
  reg('redline.openUrl', (url) => {
    const raw = String(url || '')
    if (!/^https?:\/\//i.test(raw)) return
    return vscode.env.openExternal(vscode.Uri.parse(raw))
  })
  reg('redline.focusSessions', () => vscode.commands.executeCommand('redline.sessions.focus'))
  reg('redline.openPending', async (fsPath) => {
    const uri = vscode.Uri.file(String(fsPath))
    if (
      !(await fs.stat(uri.fsPath).then(
        () => true,
        () => false,
      ))
    )
      return void vscode.commands.executeCommand('redline.fullDiff', uri)
    const ed = await vscode.window.showTextDocument(uri, { preview: false })
    await store.refreshDoc(ed.document)
    const first = store.review(uri)?.hunks[0]
    if (first) {
      const pos = new vscode.Position(anchorLine(first, ed.document.lineCount), 0)
      ed.selection = new vscode.Selection(pos, pos)
      ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
    }
  })
  reg('redline.openWorktreeInReview', async (n) => {
    const hit = sidebar.rowFor(n)
    if (!hit || hit.row.missing) return
    await updateRegistry((r) =>
      upsertWorktree(r, {
        path: hit.row.path,
        name: path.basename(hit.row.path),
        repoRoot: hit.repo,
        repoName: path.basename(hit.repo),
        branch: hit.row.branch ?? undefined,
      }),
    )
    await vscode.commands.executeCommand('redline.openReviewWindow')
  })

  // ---------- the kill switch (shared with the Claude plugin) ----------

  const setKilled = async (off: boolean) => {
    const p = userPath(FILES.off)
    if (off) await writeAtomic(p, new Date().toISOString() + ' (turned off in the editor)\n')
    else await fs.rm(p, { force: true })
    await store.refreshShared()
    void sidebar.load()
    vscode.window.setStatusBarMessage(
      off ? '⏻ Redline is off everywhere (editor and Claude)' : '$(check) Redline is on again',
      4000,
    )
  }
  // ---------- pausing one worktree's review ----------

  /** A paused review stays drawn in its files, but navigation, auto-advance and the banner skip it. */
  const setPaused = async (resume: string[], pause: string[]) => {
    const file = userPath(FILES.paused)
    const before = parsePaused(await readText(file))
    const next = withPaused(withPaused(before, resume, false), pause, true)
    if (JSON.stringify(next) !== JSON.stringify(before)) await writeAtomic(file, JSON.stringify(next, null, 2) + '\n')
    await store.refreshShared()
  }
  // A pause ends with its review: a worktree with nothing left to review here, or one that's gone, is taken off
  // the list, so a later session (or a new worktree at the same path) isn't skipped without a word
  let pruning = false
  const prune = async () => {
    if (pruning || !enabled() || !store.paused.size) return
    pruning = true
    try {
      const drop: string[] = []
      for (const root of store.paused) {
        const here = model.roots().includes(root)
        const gone =
          !here &&
          !(await fs.stat(root).then(
            () => true,
            () => false,
          ))
        if (gone || (here && !model.pendingFiles().some((f) => f.root === root))) drop.push(root)
      }
      if (drop.length) await setPaused(drop, [])
    } finally {
      pruning = false
    }
  }
  ctx.subscriptions.push(store.onDidChange(() => void prune().catch((err) => log.appendLine('Pause: ' + String(err)))))

  reg('redline.pauseReview', async (arg) => {
    const root = await rootFor(arg)
    if (!root) return
    await setPaused([], [root])
    vscode.window.setStatusBarMessage(`$(debug-pause) ${store.labelOf(root)} paused: skipped until you resume it`, 4000)
  })
  reg('redline.resumeReview', async (arg) => {
    const root = await rootFor(arg)
    if (!root) return
    await setPaused([root], [])
    vscode.window.setStatusBarMessage(`$(play) ${store.labelOf(root)} is back in review`, 4000)
  })
  reg('redline.chooseReviews', async () => {
    if (!enabled()) return void vscode.window.showInformationMessage('Redline is off. Turn it on to choose reviews.')
    const roots = [...new Set(model.pendingFiles().map((f) => f.root))]
    if (!roots.length) return void vscode.window.showInformationMessage('Redline: nothing is waiting for review.')
    const count = (root: string) => model.pendingFiles().filter((f) => f.root === root).length
    const picks = await vscode.window.showQuickPick(
      roots.map((root) => ({
        label: store.labelOf(root),
        description: `${count(root)} file${count(root) === 1 ? '' : 's'}` + (store.isPaused(root) ? ' · paused' : ''),
        picked: !store.isPaused(root),
        root,
      })),
      { canPickMany: true, placeHolder: 'Reviews to go through now (unticked ones are paused)' },
    )
    if (!picks) return
    const on = new Set(picks.map((p) => p.root))
    await setPaused(
      roots.filter((r) => on.has(r)),
      roots.filter((r) => !on.has(r)),
    )
  })

  reg('redline.turnOff', () => setKilled(true))
  reg('redline.turnOn', () => setKilled(false))
  reg('redline.toggle', () => setKilled(!isKilled()))

  // ---------- usage tracking setup ----------

  reg('redline.setupUsage', async () => {
    const settingsPath = path.join(home(), '.claude', 'settings.json')
    const raw = await readText(settingsPath)
    let settings: Record<string, unknown> = {}
    if (raw && raw.trim()) {
      try {
        settings = JSON.parse(raw)
      } catch {
        return void vscode.window.showErrorMessage(
          `~/.claude/settings.json isn't plain JSON (comments?), so it wasn't changed. Set statusLine by hand: see the README.`,
        )
      }
    }
    const node =
      process.platform === 'win32'
        ? await runTool('where', ['node'], home())
        : await runTool('sh', ['-lc', 'command -v node'], home())
    const nodePath = node.stdout.trim().split(/\r?\n/)[0] ?? ''
    if (!nodePath)
      return void vscode.window.showErrorMessage(
        'Usage tracking needs Node.js installed on PATH (the status-line script runs with node).',
      )
    const target = path.join(userDir(home()), FILES.snapshot)
    const command = `"${nodePath}" "${target}"`
    const prev = (settings.statusLine as { command?: string } | undefined)?.command
    const detail =
      `Copies the status-line script to ${target}\n` +
      `Sets in ~/.claude/settings.json:\n  statusLine.command = ${command}\n` +
      (prev && !prev.includes(FILES.snapshot) ? `Your current status line keeps showing: it runs\n  ${prev}\n` : '') +
      `Takes effect in new Claude Code sessions.`
    const go = await vscode.window.showWarningMessage(
      'Set up Claude usage tracking?',
      { modal: true, detail },
      'Set up',
    )
    if (go !== 'Set up') return
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(path.join(ctx.extensionPath, 'dist', 'snapshot.mjs'), target)
    if (prev && !prev.includes(FILES.snapshot))
      await writeAtomic(userPath(FILES.previousStatusLine), JSON.stringify({ command: prev }))
    settings.statusLine = { ...(settings.statusLine as object | undefined), type: 'command', command }
    if (raw) await writeAtomic(settingsPath + '.redline-backup', raw)
    await writeAtomic(settingsPath, JSON.stringify(settings, null, 2) + '\n')
    void vscode.window.showInformationMessage(
      'Usage tracking is set up. It starts with your next Claude Code session (a backup of your settings is next to the file).',
    )
  })
}
