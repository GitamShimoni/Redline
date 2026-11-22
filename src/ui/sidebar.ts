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
import { readStats, updateRegistry } from '../review/files'
import {
  prTree,
  sessionsTree,
  worktreeTree,
  type Node,
  type RepoPrs,
  type RepoWorktrees,
  type SessionInput,
} from './sidebarModel'
import { enabled, type ReviewStore } from './store'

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
    if (n.icon) {
      const color =
        n.iconColor === 'high'
          ? new vscode.ThemeColor('errorForeground')
          : n.iconColor === 'warn'
            ? new vscode.ThemeColor('editorWarning.foreground')
            : undefined
      it.iconPath = new vscode.ThemeIcon(n.icon, color)
    }
    if (n.command)
      it.command = { command: n.command.command, title: n.command.title ?? n.label, arguments: n.command.args }
    return it
  }
}

/** The Review sidebar: Sessions, Pull requests (→ main / → staging), Worktrees with Clean up. */
export class Sidebar implements vscode.Disposable {
  private sessions = new Tree()
  private prs = new Tree()
  private worktrees = new Tree()
  private subs: vscode.Disposable[] = []
  private repoData: Array<{ repo: string; name: string; list: PrList; rows: WorktreeRow[] }> = []
  private ghTimer: NodeJS.Timeout | undefined
  private loading: Promise<void> | null = null

  constructor(
    private store: ReviewStore,
    private log: vscode.OutputChannel,
  ) {
    this.subs.push(
      vscode.window.registerTreeDataProvider('inlineReview.sessions', this.sessions),
      vscode.window.registerTreeDataProvider('inlineReview.pullRequests', this.prs),
      vscode.window.registerTreeDataProvider('inlineReview.worktrees', this.worktrees),
      store.onDidChange(() => void this.drawSessions()),
      store.onDidChangeShared(() => void this.drawSessions()),
      vscode.window.onDidChangeWindowState((w) => {
        if (w.focused) void this.load()
      }),
    )
    void this.drawSessions()
    void this.load()
  }

  private async drawSessions(): Promise<void> {
    if (!enabled()) return this.drawOff()
    const items: SessionInput[] = []
    const files = this.store.model.pendingFiles()
    for (const e of this.store.registry.worktrees) {
      const git = this.store.model.git(e.path)
      const live = this.store.liveSession(e.path)
      items.push({
        root: e.path,
        label: this.store.labelOf(e.path),
        files: files.filter((f) => f.root === e.path),
        ctx: this.store.contextPct(e.path),
        state: live ? live.state : 'none',
        stats: git ? await readStats(await git.irDir()).catch(() => ({})) : {},
      })
    }
    this.sessions.set(sessionsTree(items))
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
      this.ghTimer = setTimeout(() => void this.load(), failed ? GH_BACKOFF_MS : GH_MS)
    }
  }

  /** While the kill switch is on: one row in each view, to turn it back on. */
  private drawOff(): void {
    const off: Node[] = [
      {
        id: 'off',
        label: 'Inline Review is off',
        description: 'click to turn it on',
        icon: 'debug-disconnect',
        command: { command: 'inlineReview.turnOn', args: [] },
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
        'Inline Review: nothing to clean up.' + (lines.length ? ' ' + lines.join('; ') : ''),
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
    clearTimeout(this.ghTimer)
    for (const d of this.subs) d.dispose()
  }
}
