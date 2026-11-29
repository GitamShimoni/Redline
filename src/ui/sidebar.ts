import * as path from 'node:path'
import * as vscode from 'vscode'
import { removeWorktree } from '../../claude-plugin/hooks/lib/registry.js'
import {
  ghPrs,
  isCleanable,
  listWorktrees,
  planCleanup,
  repoRootOf,
  runCleanup,
  type PrList,
  type WorktreeRow,
} from '../git/worktrees'
import { updateRegistry } from '../review/files'
import { prTree, worktreeTree, type Node, type RepoPrs, type RepoWorktrees } from './sidebarModel'
import { LIVE_SESSION_MS } from '../../claude-plugin/hooks/lib/paths.js'
import { computeBlocks, type Block } from '../review/blocks'
import { hunkCovers } from './plan'
import { blockKey, reviewTree } from './reviewTree'
import { config, enabled, type ReviewStore } from './store'

const GH_MS = 2 * 60 * 1000
const GH_BACKOFF_MS = 10 * 60 * 1000

class Tree implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<Node | undefined>()
  readonly onDidChangeTreeData = this.emitter.event
  nodes: Node[] = []

  set(nodes: Node[]): void {
    this.nodes = nodes
    this.emitter.fire(undefined)
  }

  getChildren(n?: Node): Node[] {
    return n ? (n.children ?? []) : this.nodes
  }

  getTreeItem(n: Node): vscode.TreeItem {
    const state = n.children?.length
      ? n.expanded
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.Collapsed
      : vscode.TreeItemCollapsibleState.None
    const it = new vscode.TreeItem(n.label, state)
    it.id = n.id
    it.description = n.description
    it.tooltip = n.tooltip
    it.contextValue = n.contextValue
    if (n.resourceUri) {
      it.resourceUri = vscode.Uri.file(n.resourceUri)
      it.iconPath = vscode.ThemeIcon.File
    }
    if (n.icon) {
      const name = {
        high: 'errorForeground',
        warn: 'editorWarning.foreground',
        ok: 'testing.iconPassed',
        add: 'gitDecoration.addedResourceForeground',
        del: 'gitDecoration.deletedResourceForeground',
        mod: 'gitDecoration.modifiedResourceForeground',
      }[n.iconColor ?? '']
      it.iconPath = new vscode.ThemeIcon(n.icon, name ? new vscode.ThemeColor(name) : undefined)
    }
    if (n.command)
      it.command = { command: n.command.command, title: n.command.title ?? n.label, arguments: n.command.args }
    return it
  }

  dispose(): void {
    this.emitter.dispose()
  }
}

/** The Review sidebar: Sessions, Pull requests (→ main / → staging), Worktrees with Clean up. */
export class Sidebar implements vscode.Disposable {
  private sessions = new Tree()
  private reviewView = vscode.window.createTreeView('redline.sessions', { treeDataProvider: this.sessions })
  /** The blocks shown in the Review panel, so its buttons can act on a node. */
  blocks: Block[] = []
  private drawTimer: NodeJS.Timeout | undefined
  private prs = new Tree()
  private worktrees = new Tree()
  private subs: vscode.Disposable[] = []
  private repoData: Array<{ repo: string; name: string; list: PrList; rows: WorktreeRow[] }> = []
  private ghTimer: NodeJS.Timeout | undefined
  private loading: Promise<void> | null = null
  private disposed = false

  constructor(
    private store: ReviewStore,
    private log: vscode.OutputChannel,
  ) {
    this.subs.push(
      this.reviewView,
      vscode.window.registerTreeDataProvider('redline.pullRequests', this.prs),
      vscode.window.registerTreeDataProvider('redline.worktrees', this.worktrees),
      store.onDidChange(() => this.scheduleDraw()),
      store.onDidChangeShared(() => this.scheduleDraw()),
      vscode.window.onDidChangeTextEditorSelection(() => this.scheduleDraw(400)),
      vscode.window.onDidChangeWindowState((w) => {
        if (w.focused) void this.load()
      }),
    )
    void this.drawSessions()
    void this.load()
  }

  private scheduleDraw(ms = 250): void {
    clearTimeout(this.drawTimer)
    this.drawTimer = setTimeout(
      () => void this.drawSessions().catch((err) => this.log.appendLine('Review panel: ' + String(err))),
      ms,
    )
  }

  /** The Review panel: repository → worktree → session → file → change, with counts and a badge. */
  private async drawSessions(): Promise<void> {
    if (!enabled()) {
      this.reviewView.badge = undefined
      this.reviewView.message = undefined
      return this.drawOff()
    }
    const open = new Map(vscode.workspace.textDocuments.map((d) => [d.uri.fsPath, d]))
    const max = config().get<number>('maxFileSizeKB', 1024) * 1024
    this.blocks = await computeBlocks(this.store.model, (p) => open.get(p)?.getText(), max)
    // The change under the cursor: which session you're reviewing right now
    const ed = vscode.window.activeTextEditor
    let current: string | undefined
    if (ed) {
      const line = ed.selection.active.line
      const here = this.blocks.find(
        (b) => b.fsPath === ed.document.uri.fsPath && b.hunk && hunkCovers(b.hunk, line, ed.document.lineCount),
      )
      if (here) current = blockKey(here)
    }
    const worktrees = this.store.model
      .roots()
      .filter((r) => this.store.model.isActive(r))
      .map((root) => ({
        root,
        repoName: this.store.entry(root)?.repoName ?? path.basename(root),
        label: this.store.labelOf(root),
        paused: this.store.isPaused(root),
      }))
    const now = Date.now()
    const sessions = this.store.sessions.map((b) => ({
      sessionId: b.sessionId,
      title: (b as { title?: string }).title,
      state: (now - b.ts < LIVE_SESSION_MS ? b.state : 'gone') as 'busy' | 'idle' | 'gone',
      ctx: this.store.usageOf(b.sessionId),
    }))
    const readyForPr: string[] = []
    for (const w of worktrees)
      if (
        await this.store.model
          .git(w.root)
          ?.hasStaged()
          .catch(() => false)
      )
        readyForPr.push(w.root)
    const t = reviewTree({ blocks: this.blocks, worktrees, sessions, current, readyForPr })
    this.store.setTotal(t.total)
    this.reviewView.badge = t.total ? { value: t.total, tooltip: t.message } : undefined
    this.reviewView.message = t.total ? t.message : undefined
    this.reviewView.description = t.total ? `${t.total} left` : '✓ done'
    this.sessions.set(t.nodes)
  }

  /** The blocks under a Review panel node: one change, a file, a session's or a worktree's. */
  blocksOf(node: unknown): Block[] {
    const id = node && typeof node === 'object' && 'id' in node ? String((node as Node).id) : ''
    if (id.startsWith('b:')) return this.blocks.filter((b) => 'b:' + blockKey(b) === id)
    if (id.startsWith('f:')) {
      const rest = id.slice(2)
      const cut = rest.indexOf(':')
      const sid = rest.slice(0, cut)
      const fsPath = rest.slice(cut + 1)
      return this.blocks.filter((b) => b.fsPath === fsPath && (b.sessionId ?? '') === sid)
    }
    if (id.startsWith('s:')) {
      const rest = id.slice(2)
      const cut = rest.lastIndexOf(':')
      const root = rest.slice(0, cut)
      const sid = rest.slice(cut + 1)
      return this.blocks.filter((b) => b.root === root && (b.sessionId ?? '') === sid)
    }
    if (id.startsWith('w:')) return this.blocks.filter((b) => b.root === id.slice(2))
    return []
  }

  /** Re-reads worktrees and PRs for every repository in view. GitHub is polled every 2 min, 10 after errors. */
  /** Concurrent callers share one load, so Clean up always plans from data that's fully loaded. */
  load(): Promise<void> {
    if (!this.loading) this.loading = this.loadNow().finally(() => (this.loading = null))
    return this.loading
  }

  private async loadNow(): Promise<void> {
    clearTimeout(this.ghTimer)
    if (!enabled()) return this.drawOff()
    let failed = false
    try {
      const repos = new Set<string>()
      for (const e of this.store.registry.worktrees) if (e.repoRoot) repos.add(e.repoRoot)
      for (const r of this.store.model.roots()) {
        const main = await repoRootOf(r)
        if (main) repos.add(main)
      }
      const data = []
      for (const repo of repos) {
        const list = await ghPrs(repo)
        if (list.error) failed = true
        const rows = await listWorktrees(repo, list.all)
        data.push({ repo, name: path.basename(repo), list, rows })
      }
      this.repoData = data
      this.drawRepos()
      await this.recordPrUrls()
    } catch (err) {
      failed = true
      this.log.appendLine('Sidebar: ' + String(err))
    } finally {
      if (!this.disposed) this.ghTimer = setTimeout(() => void this.load(), failed ? GH_BACKOFF_MS : GH_MS)
    }
  }

  /** While the kill switch is on: one row in each view, to turn it back on. */
  private drawOff(): void {
    const off: Node[] = [
      {
        id: 'off',
        label: 'Redline is off',
        description: 'click to turn it on',
        icon: 'debug-disconnect',
        command: { command: 'redline.turnOn', args: [] },
      },
    ]
    this.sessions.set(off)
    this.prs.set(off.map((n) => ({ ...n, id: 'off-p' })))
    this.worktrees.set(off.map((n) => ({ ...n, id: 'off-w' })))
  }

  private drawRepos(): void {
    if (!enabled()) return this.drawOff()
    const prInput: RepoPrs[] = this.repoData.map((d) => ({
      repo: d.repo,
      name: d.name,
      list: d.list,
      worktrees: new Map(d.rows.filter((r) => r.branch).map((r) => [r.branch!, r.path])),
    }))
    const wtInput: RepoWorktrees[] = this.repoData.map((d) => ({ repo: d.repo, name: d.name, rows: d.rows }))
    this.prs.set(prTree(prInput))
    this.worktrees.set(worktreeTree(wtInput, isCleanable))
  }

  /** A worktree whose PR got merged or closed leaves the review; one with an open PR remembers its URL. */
  private async recordPrUrls(): Promise<void> {
    const byPath = new Map<string, WorktreeRow>()
    for (const d of this.repoData) for (const r of d.rows) byPath.set(r.path, r)
    const reg = this.store.registry.worktrees
    // A merged/closed PR last touched before this worktree joined the review belongs to an older
    // branch of the same name: it must not end the new review.
    const old = (e: { addedAt?: number }, pr: { state: string; updatedAt?: string }) =>
      pr.state !== 'OPEN' && !!e.addedAt && !!pr.updatedAt && Date.parse(pr.updatedAt) < e.addedAt
    const changes = reg.filter((e) => {
      const row = byPath.get(e.path)
      return row?.pr && !old(e, row.pr) && (row.pr.url !== e.prUrl || row.pr.state !== 'OPEN')
    })
    if (!changes.length) return
    await updateRegistry((r) => {
      let next = r
      for (const e of changes) {
        const row = byPath.get(e.path)!
        if (row.pr!.state === 'OPEN')
          next = { worktrees: next.worktrees.map((w) => (w.path === e.path ? { ...w, prUrl: row.pr!.url } : w)) }
        else next = removeWorktree(next, e.path)
      }
      return next
    })
    for (const e of changes) {
      const row = byPath.get(e.path)!
      if (row.pr!.state !== 'OPEN') await this.store.model.git(e.path)?.setActive(false)
    }
    await this.store.refreshShared()
  }

  rowFor(arg: unknown): { repo: string; row: WorktreeRow } | undefined {
    const id = arg && typeof arg === 'object' && 'id' in arg ? String((arg as Node).id) : ''
    const p = id.startsWith('w:') ? id.slice(2) : typeof arg === 'string' ? arg : ''
    for (const d of this.repoData) {
      const row = d.rows.find((r) => r.path === p)
      if (row) return { repo: d.repo, row }
    }
    return undefined
  }

  /** Clean up: one confirm listing exactly what happens, then remove / prune; never --force. */
  async cleanup(arg?: unknown): Promise<void> {
    await this.load()
    const id = arg && typeof arg === 'object' && 'id' in arg ? String((arg as Node).id) : ''
    const only = id.startsWith('wr:') ? id.slice(3) : undefined
    const targets = this.repoData.filter((d) => !only || d.repo === only)
    const plans = targets.map((d) => ({ d, plan: planCleanup(d.rows) }))
    const lines: string[] = []
    for (const { d, plan } of plans) {
      for (const r of plan.remove)
        lines.push(`Remove ${path.basename(r.path)} (${r.status.label}) and its branch ${r.branch ?? ''}`.trim())
      if (plan.prune) lines.push(`Forget worktrees of ${d.name} whose folder is gone (git worktree prune)`)
      for (const s of plan.skipped) lines.push(`Skip ${path.basename(s.row.path)}: ${s.reason}`)
    }
    if (!plans.some((p) => p.plan.remove.length || p.plan.prune)) {
      void vscode.window.showInformationMessage(
        'Redline: nothing to clean up.' + (lines.length ? ' ' + lines.join('; ') : ''),
      )
      return
    }
    const go = await vscode.window.showWarningMessage(
      'Clean up worktrees?',
      { modal: true, detail: lines.join('\n') },
      'Clean up',
    )
    if (go !== 'Clean up') return
    const failed: string[] = []
    for (const { d, plan } of plans) {
      const res = await runCleanup(d.repo, plan)
      for (const f of res.failed) failed.push(path.basename(f.path) + ': ' + f.error)
      if (res.removed.length) await updateRegistry((r) => res.removed.reduce((acc, p) => removeWorktree(acc, p), r))
    }
    if (failed.length) void vscode.window.showWarningMessage('Some worktrees were kept: ' + failed.join('; '))
    await this.store.refreshShared()
    await this.load()
  }

  async removeOne(arg: unknown): Promise<void> {
    const hit = this.rowFor(arg)
    if (!hit || hit.row.main) return
    const { row, repo } = hit
    if (row.dirty || row.unpushed) {
      void vscode.window.showWarningMessage(
        `${path.basename(row.path)} ${row.dirty ? 'has uncommitted changes' : 'has commits that were never pushed'}: not removed.`,
      )
      return
    }
    const go = await vscode.window.showWarningMessage(
      `Remove worktree ${path.basename(row.path)}?`,
      {
        modal: true,
        detail:
          `git worktree remove ${row.path}` + (row.branch ? `\ngit branch -d ${row.branch} (kept if not merged)` : ''),
      },
      'Remove',
    )
    if (go !== 'Remove') return
    const res = await runCleanup(repo, { prune: row.missing, remove: row.missing ? [] : [row], skipped: [] })
    if (res.failed.length) void vscode.window.showWarningMessage(res.failed[0]!.error)
    await updateRegistry((r) => removeWorktree(r, row.path))
    await this.store.refreshShared()
    await this.load()
  }

  dispose(): void {
    this.disposed = true
    clearTimeout(this.drawTimer)
    clearTimeout(this.ghTimer)
    this.sessions.dispose()
    this.prs.dispose()
    this.worktrees.dispose()
    for (const d of this.subs) d.dispose()
  }
}
