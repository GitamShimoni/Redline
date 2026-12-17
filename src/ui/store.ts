import { stat } from 'node:fs/promises'
import * as vscode from 'vscode'
import * as path from 'node:path'
import { assignColor, paletteEntry } from '../../claude-plugin/hooks/lib/colors.js'
import { reviewOrder } from '../core/order'
import { LIVE_SESSION_MS } from '../../claude-plugin/hooks/lib/paths.js'
import { newestWriter } from '../../claude-plugin/hooks/lib/sessions.js'
import { matchWhy } from '../../claude-plugin/hooks/lib/why.js'
import { GitRaw } from '../git/git'
import { FILES } from '../../claude-plugin/hooks/lib/paths.js'
import {
  readText,
  readRegistry,
  readWhy,
  readSessions,
  readUsage,
  userPath,
  type Registry,
  type RegistryEntry,
  type SessionBeat,
} from '../review/files'
import { ReviewModel, type FileReview, type RepoFile } from '../review/model'
import { parsePaused, reviewable } from './plan'

const DOC_DEBOUNCE_MS = 150
const REPO_DEBOUNCE_MS = 300

interface GitApiRepository {
  rootUri: vscode.Uri
  state: { onDidChange: vscode.Event<void> }
}
interface GitApi {
  git: { path: string }
  repositories: GitApiRepository[]
  onDidOpenRepository: vscode.Event<GitApiRepository>
  onDidCloseRepository: vscode.Event<GitApiRepository>
}

/** A stable string for "what the UI shows"; equal strings mean nothing to redraw. */
export function changeSignature(...parts: unknown[]): string {
  return JSON.stringify(parts)
}

export const config = () => vscode.workspace.getConfiguration('redline')
/** The kill switch (~/.claude/inline-review/off), shared with the Claude plugin. Set by the store. */
let killed = false
export const isKilled = () => killed
export const enabled = () => !killed && config().get<boolean>('enabled', true)

/**
 * The VS Code side of the model: finds repositories, follows documents, the index and the
 * disk, and keeps one FileReview per open document. Everything else listens to onDidChange.
 */
export class ReviewStore implements vscode.Disposable {
  readonly model = new ReviewModel()
  private reviews = new Map<string, FileReview>()
  private timers = new Map<string, NodeJS.Timeout>()
  private disposables: vscode.Disposable[] = []
  private emitter = new vscode.EventEmitter<void>()
  readonly onDidChange = this.emitter.event
  private gitPath = 'git'
  registry: Registry = { worktrees: [] }
  sessions: SessionBeat[] = []
  usage: Array<Record<string, number | string | null>> = []
  /** Plan usage read from the Claude account (see accountUsage.ts); null until read */
  accountUsage: Record<string, number | string | null> | null = null
  setAccountUsage(u: Record<string, number | string | null> | null): void {
    this.accountUsage = u
    this.sharedEmitter.fire()
  }
  /** Every usage snapshot: the status line's per session, and the account's. */
  allUsage(): Array<Record<string, number | string | null>> {
    return this.accountUsage ? [...this.usage, this.accountUsage] : this.usage
  }
  private sharedEmitter = new vscode.EventEmitter<void>()
  private offEmitter = new vscode.EventEmitter<string>()
  /** A file changed on disk in a repo where review is off (an agent or a tool wrote it). */
  readonly onDidChangeOffRepo = this.offEmitter.event
  /** Fires when the registry, sessions or usage files change (the mod writes them). */
  readonly onDidChangeShared = this.sharedEmitter.event

  constructor(readonly log: vscode.OutputChannel) {}

  entry(root: string): RegistryEntry | undefined {
    return this.registry.worktrees.find((w) => w.path === root)
  }

  colorOf(root: string): string {
    return this.entry(root)?.color ?? assignColor(root, [])
  }

  /** "🟦 be-kling4" */
  labelOf(root: string): string {
    const e = this.entry(root)
    return paletteEntry(this.colorOf(root)).emoji + ' ' + (e?.name ?? path.basename(root))
  }

  /** Worktrees whose review you paused (~/.claude/inline-review/paused.json, so every window agrees). */
  paused: ReadonlySet<string> = new Set()

  isPaused(root: string): boolean {
    return this.paused.has(root)
  }

  /**
   * Pending files to step through: paused worktrees are left out, except `current` (the worktree you're
   * reviewing, so its own files still come next), most important first (see reviewOrder). Empty while Redline
   * is off.
   */
  reviewFiles(current?: string): RepoFile[] {
    if (!enabled()) return []
    const files = reviewable(this.model.pendingFiles(), this.paused, current)
    return config().get<string>('reviewOrder', 'importance') === 'path' ? files : reviewOrder(files)
  }

  /** The session working in this worktree with a recent heartbeat, if any. */
  liveSession(root: string): SessionBeat | undefined {
    const now = Date.now()
    return this.sessions
      .filter((b) => now - b.ts < LIVE_SESSION_MS && (b.worktrees ?? []).includes(root))
      .sort((a, b) => b.ts - a.ts)[0]
  }

  /** A session's latest heartbeat, if it is still live. */
  liveBeat(sessionId: string | null | undefined): SessionBeat | undefined {
    if (!sessionId) return undefined
    const b = this.sessions.find((x) => x.sessionId === sessionId)
    return b && Date.now() - b.ts < LIVE_SESSION_MS ? b : undefined
  }

  /** The session that wrote this change (from the why records), or null when it wasn't Claude. */
  async writerOf(root: string, fsPath: string, addedLines: string[]): Promise<string | null> {
    const git = this.model.git(root)
    if (!git) return null
    const rec = matchWhy(await readWhy(await git.irDir()), fsPath, addedLines) as { sessionId?: string | null } | null
    return rec?.sessionId ?? null
  }

  /** The session to hand worktree-wide work to (Open PR): the newest live writer there, else any live session there. */
  async sessionForWorktree(root: string): Promise<SessionBeat | undefined> {
    const git = this.model.git(root)
    if (git) {
      const live = new Set(this.sessions.filter((b) => this.liveBeat(b.sessionId)).map((b) => b.sessionId))
      const sid = newestWriter(await readWhy(await git.irDir()), live) as string | null
      if (sid) return this.liveBeat(sid)
    }
    return this.liveSession(root)
  }

  /** The newest session known for this worktree, live or not (for --resume). */
  lastSession(root: string): SessionBeat | undefined {
    const bySession = this.entry(root)?.sessionId
    return this.sessions
      .filter((b) => (b.worktrees ?? []).includes(root) || b.sessionId === bySession)
      .sort((a, b) => b.ts - a.ts)[0]
  }

  /** Changes left to review everywhere (set by the Review panel). */
  totalBlocks = 0
  private totalEmitter = new vscode.EventEmitter<void>()
  readonly onDidChangeTotal = this.totalEmitter.event
  setTotal(n: number): void {
    if (n === this.totalBlocks) return
    this.totalBlocks = n
    this.totalEmitter.fire()
  }

  /** Context-window % of one session, from its status-line snapshot. */
  usageOf(sessionId: string): number | null {
    const u = this.usage.find((x) => x.sessionId === sessionId)
    return u && typeof u.contextPct === 'number' ? u.contextPct : null
  }

  /** Context-window % of the session working in this worktree. */
  contextPct(root: string): number | null {
    const s = this.lastSession(root)
    const u = s && this.usage.find((x) => x.sessionId === s.sessionId)
    return u && typeof u.contextPct === 'number' ? u.contextPct : null
  }

  private sharedInFlight: Promise<void> | null = null
  private repoSubs = new Map<string, vscode.Disposable>()

  refreshShared(): Promise<void> {
    if (!this.sharedInFlight)
      this.sharedInFlight = this.refreshSharedNow().finally(() => {
        this.sharedInFlight = null
      })
    return this.sharedInFlight
  }

  private async refreshSharedNow(): Promise<void> {
    const wasKilled = killed
    killed = (await readText(userPath(FILES.off))) !== null
    if (killed !== wasKilled) {
      // Turned off: clear everything drawn. Turned on: read everything again.
      await this.refreshAll()
      this.lastSignature = ''
    }
    const before = JSON.stringify([this.registry, [...this.paused]])
    try {
      let paused: string | null
      ;[this.registry, this.sessions, this.usage, paused] = await Promise.all([
        readRegistry(),
        readSessions(),
        readUsage(),
        readText(userPath(FILES.paused)),
      ])
      this.paused = new Set(parsePaused(paused))
    } catch (err) {
      this.log.appendLine('Reading shared files: ' + String(err))
    }
    // Worktrees Claude works in under an open folder (claude --worktree puts them in .claude/worktrees/<name>):
    // the git extension doesn't scan that deep, so add them here, or their changes never show up
    const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath + path.sep)
    for (const w of this.registry.worktrees ?? []) {
      const p = w.path
      if (!p || this.model.roots().includes(p) || !folders.some((f) => p.startsWith(f))) continue
      if (await stat(p).catch(() => null)) await this.model.addRepo(p, this.gitPath).catch(() => undefined)
    }
    this.sharedEmitter.fire()
    // Usage and heartbeats change constantly; only a registry change (colors, names) redraws the code
    if (JSON.stringify([this.registry, [...this.paused]]) !== before || killed !== wasKilled) this.fire()
  }

  async init(): Promise<void> {
    const api = await this.gitApi()
    if (api) {
      this.gitPath = api.git.path || 'git'
      for (const r of api.repositories) await this.addRepo(r)
      this.disposables.push(
        api.onDidOpenRepository((r) => void this.addRepo(r).catch((err) => this.log.appendLine(String(err)))),
        api.onDidCloseRepository((r) => {
          const root = r.rootUri.fsPath
          this.model.removeRepo(root)
          this.repoSubs.get(root)?.dispose()
          this.repoSubs.delete(root)
          this.baselineWatchers.get(root)?.dispose()
          this.baselineWatchers.delete(root)
          this.fire()
        }),
      )
    }
    // Fallback, and for repos the git extension hasn't opened yet
    for (const f of vscode.workspace.workspaceFolders ?? []) {
      const root = await GitRaw.findRoot(f.uri.fsPath, this.gitPath)
      if (root && !this.model.roots().includes(root)) await this.model.addRepo(root, this.gitPath)
    }
    if (!this.model.roots().length) this.log.appendLine('No git repository in this workspace: Redline stays off.')
    // The mod's files (registry, sessions, usage) live outside the workspace
    const shared = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(userPath()), '**/*'),
    )
    let sharedTimer: NodeJS.Timeout | undefined
    const onShared = () => {
      clearTimeout(sharedTimer)
      sharedTimer = setTimeout(() => void this.refreshShared().catch(() => undefined), 200)
    }
    const poll = setInterval(() => void this.refreshShared().catch(() => undefined), 30_000)
    // Changes made outside this window's folders (another worktree, a shell in Claude: git restore, rm) don't
    // reach the file watcher: re-read repos under review every few seconds while the window is in front
    const review = setInterval(() => {
      if (!vscode.window.state.focused || !enabled()) return
      for (const r of this.model.roots()) if (this.model.isActive(r)) this.scheduleRepo(r)
    }, 8000)
    this.disposables.push({ dispose: () => clearInterval(review) }, { dispose: () => clearTimeout(sharedTimer) })
    this.disposables.push(
      shared,
      shared.onDidCreate(onShared),
      shared.onDidChange(onShared),
      shared.onDidDelete(onShared),
      {
        dispose: () => clearInterval(poll),
      },
    )
    await this.refreshShared()
    this.model.keepSettled = (fsPath) =>
      vscode.workspace.textDocuments.some((d) => d.uri.scheme === 'file' && d.uri.fsPath === fsPath)
    const watcher = vscode.workspace.createFileSystemWatcher('**/*')
    const onFs = (uri: vscode.Uri) => {
      const at = this.model.locate(uri.fsPath)
      if (!at || at.rel.split('/').includes('.git')) return
      this.scheduleRepo(at.root)
      if (!this.model.isActive(at.root) && enabled()) this.offEmitter.fire(at.root)
    }
    // A "change" can be only a new access time: on macOS a read updates it, and every refresh's `git diff` reads the
    // unstaged files, so reacting to it refreshes forever (and the Accept / Reject row, redrawn nonstop, can't be
    // clicked). Only a new modification time or size counts.
    const seen = new Map<string, string>()
    const onFsChange = async (uri: vscode.Uri) => {
      try {
        const st = await vscode.workspace.fs.stat(uri)
        const stamp = st.mtime + ':' + st.size
        if (seen.get(uri.fsPath) === stamp) return
        if (seen.size > 5000) seen.clear()
        seen.set(uri.fsPath, stamp)
      } catch {
        // Gone or unreadable: let the refresh find out
      }
      onFs(uri)
    }
    const onFsGone = (uri: vscode.Uri) => {
      seen.delete(uri.fsPath)
      onFs(uri)
    }
    this.disposables.push(
      watcher,
      watcher.onDidCreate(onFs),
      watcher.onDidDelete(onFsGone),
      watcher.onDidChange((uri) => void onFsChange(uri)),
      vscode.workspace.onDidChangeTextDocument((e) => this.scheduleDoc(e.document)),
      vscode.workspace.onDidOpenTextDocument((d) => this.scheduleDoc(d)),
      vscode.workspace.onDidCloseTextDocument((d) => {
        this.reviews.delete(d.uri.toString())
        this.fire()
        // Its clean baseline was kept for Cmd+Z; now it can go
        const at = d.uri.scheme === 'file' ? this.model.locate(d.uri.fsPath) : undefined
        if (at) this.scheduleRepo(at.root)
      }),
      vscode.window.onDidChangeWindowState((w) => {
        if (!w.focused) return
        for (const r of this.model.roots()) this.scheduleRepo(r)
        void this.refreshShared()
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('redline')) void this.refreshAll()
      }),
    )
    await this.refreshAll()
  }

  private async gitApi(): Promise<GitApi | undefined> {
    try {
      const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>('vscode.git')
      if (!ext) return undefined
      const exp = ext.isActive ? ext.exports : await ext.activate()
      return exp.getAPI(1)
    } catch (err) {
      this.log.appendLine('Git extension unavailable: ' + String(err))
      return undefined
    }
  }

  private async addRepo(r: GitApiRepository): Promise<void> {
    const root = (await GitRaw.findRoot(r.rootUri.fsPath, this.gitPath)) ?? r.rootUri.fsPath
    await this.model.addRepo(root, this.gitPath)
    if (!this.repoSubs.has(root)) {
      const sub = r.state.onDidChange(() => this.scheduleRepo(root))
      this.repoSubs.set(root, sub)
    }
    await this.refreshRepo(root)
  }

  review(uri: vscode.Uri): FileReview | undefined {
    return this.reviews.get(uri.toString())
  }

  private schedule(key: string, ms: number, fn: () => Promise<void>): void {
    clearTimeout(this.timers.get(key))
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key)
        fn().catch((err) => this.log.appendLine(String(err)))
      }, ms),
    )
  }

  scheduleDoc(doc: vscode.TextDocument): void {
    if (doc.uri.scheme !== 'file') return
    this.schedule('doc:' + doc.uri.toString(), DOC_DEBOUNCE_MS, () => this.refreshDoc(doc))
  }

  scheduleRepo(root: string): void {
    this.schedule('repo:' + root, REPO_DEBOUNCE_MS, () => this.refreshRepo(root))
  }

  async refreshDoc(doc: vscode.TextDocument): Promise<void> {
    if (!enabled() || doc.isClosed) return
    const version = doc.version
    const max = config().get<number>('maxFileSizeKB', 1024) * 1024
    const rev = await this.model.review(doc.uri.fsPath, doc.getText(), max)
    if (doc.version !== version) return // a newer refresh is scheduled
    const key = doc.uri.toString()
    if (rev) this.reviews.set(key, rev)
    else this.reviews.delete(key)
    this.fire()
  }

  /** One watcher per repo on the plugin's baselines.json (inside .git, which the workspace watcher skips). */
  private baselineWatchers = new Map<string, vscode.Disposable>()
  private async watchBaselines(root: string): Promise<void> {
    if (this.baselineWatchers.has(root)) return
    this.baselineWatchers.set(root, { dispose() {} })
    try {
      const dir = await this.model.git(root)?.irDir()
      if (!dir) return
      const w = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(dir), 'baselines.json'),
      )
      const go = () => this.scheduleRepo(root)
      const subs = [w, w.onDidCreate(go), w.onDidChange(go), w.onDidDelete(go)]
      const all = { dispose: () => subs.forEach((d) => d.dispose()) }
      this.baselineWatchers.set(root, all)
      this.disposables.push(all)
    } catch (err) {
      this.log.appendLine('Watching baselines in ' + root + ': ' + String(err))
    }
  }

  async refreshRepo(root: string): Promise<void> {
    if (!enabled()) return
    this.model.maxBytes = config().get<number>('maxFileSizeKB', 1024) * 1024
    void this.watchBaselines(root)
    await this.model.refreshRepo(root)
    await Promise.all(
      vscode.workspace.textDocuments
        .filter((d) => d.uri.scheme === 'file' && this.model.locate(d.uri.fsPath)?.root === root)
        .map((d) => this.refreshDoc(d)),
    )
    this.fire()
  }

  async refreshAll(): Promise<void> {
    if (!enabled()) {
      this.reviews.clear()
      this.fire()
      return
    }
    for (const root of this.model.roots()) await this.refreshRepo(root)
  }

  /** Pending changes anywhere: listed files plus unsaved edits in open documents. */
  hasPending(): boolean {
    if (!enabled()) return false
    return this.model.pendingFiles().length > 0 || [...this.reviews.values()].some((r) => r.hunks.length > 0)
  }

  private lastSignature = ''
  private lastActive: string | undefined

  /**
   * Tells the UI something changed, but only when something did: the same changes, files, colors and
   * active editor as last time redraw nothing. Every redraw rebuilds the Accept / Reject rows, so firing
   * on no-op refreshes would make them flicker and miss clicks.
   */
  private holds = 0
  private heldFire = false

  /**
   * Runs a batch (Accept all, Reject all, a whole panel row) without redrawing in between: every change drops
   * out at once when it ends, instead of one by one.
   */
  async quietly<T>(fn: () => Promise<T>): Promise<T> {
    this.holds++
    try {
      return await fn()
    } finally {
      if (--this.holds === 0 && this.heldFire) {
        this.heldFire = false
        this.fire()
      }
    }
  }

  private fire(): void {
    if (this.holds) {
      this.heldFire = true
      return
    }
    const ed = vscode.window.activeTextEditor
    const rev = ed && this.review(ed.document.uri)
    const signature = changeSignature(
      killed,
      [...this.reviews.entries()].map(([k, r]) => [k, r.status, r.hunks.map((h) => h.id + '@' + h.newStart)]),
      this.model.pendingFiles().map((f) => [f.fsPath, f.status, f.added, f.removed]),
      this.model.roots().map((r) => [r, this.model.isActive(r), this.colorOf(r), this.isPaused(r)]),
    )
    const active = ed?.document.uri.toString()
    if (signature === this.lastSignature && active === this.lastActive) return
    this.lastSignature = signature
    this.lastActive = active
    void vscode.commands.executeCommand('setContext', 'redline.hasPending', this.hasPending())
    void vscode.commands.executeCommand(
      'setContext',
      'redline.fileHasPending',
      !!rev && (rev.hunks.length > 0 || ['binary', 'tooLarge', 'added'].includes(rev.status)),
    )
    this.emitter.fire()
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    for (const s of this.repoSubs.values()) s.dispose()
    for (const w of this.baselineWatchers.values()) w.dispose()
    for (const d of this.disposables) d.dispose()
    this.emitter.dispose()
    this.sharedEmitter.dispose()
    this.offEmitter.dispose()
    this.totalEmitter.dispose()
  }
}
