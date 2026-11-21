import * as path from 'node:path'
import { computeHunks, type Hunk } from '../core/hunks'
import { Git, type IndexEntry, type PendingFile, type PendingStatus } from '../git/git'

export type ReviewStatus = PendingStatus | 'clean' | 'binary' | 'tooLarge'

export interface FileReview {
  root: string
  rel: string
  status: ReviewStatus
  hunks: Hunk[]
}

export interface RepoFile extends PendingFile {
  root: string
  fsPath: string
}

interface Repo {
  git: Git
  active: boolean
  pending: PendingFile[]
  /** Bumped by every refresh: only the newest refresh may write its answer. */
  generation: number
}

/**
 * Everything the extension knows about its repositories, without VS Code: which are active,
 * what's pending in each, and the review of an open file. The VS Code layer feeds it document
 * text and turns its answers into decorations.
 */
export class ReviewModel {
  private repos = new Map<string, Repo>()
  private index = new Map<string, Promise<IndexEntry | null>>()

  roots(): string[] {
    return [...this.repos.keys()]
  }

  git(root: string): Git | undefined {
    return this.repos.get(root)?.git
  }

  isActive(root: string): boolean {
    return !!this.repos.get(root)?.active
  }

  async addRepo(root: string, gitPath = 'git'): Promise<void> {
    if (this.repos.has(root)) return
    const git = new Git(root, gitPath)
    this.repos.set(root, { git, active: false, pending: [], generation: 0 })
    await this.refreshRepo(root)
  }

  removeRepo(root: string): void {
    this.repos.delete(root)
    this.dropIndex(root)
  }

  /** The repository a file is in (the innermost one), and its path there with forward slashes. */
  locate(fsPath: string): { root: string; rel: string } | undefined {
    let best: { root: string; rel: string } | undefined
    for (const root of this.repos.keys()) {
      const rel = path.relative(root, fsPath)
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
      if (!best || root.length > best.root.length) best = { root, rel: rel.split(path.sep).join('/') }
    }
    return best
  }

  /** Re-reads the active marker and the pending list. The cached index texts are dropped. */
  async refreshRepo(root: string): Promise<void> {
    const repo = this.repos.get(root)
    if (!repo) return
    const gen = ++repo.generation
    const active = await repo.git.isActive()
    const pending = active ? await repo.git.pending() : []
    // Refreshes overlap while files change quickly; an older answer must not overwrite a newer one
    if (gen !== repo.generation) return
    repo.active = active
    repo.pending = pending
    this.dropIndex(root)
  }

  private dropIndex(root: string): void {
    for (const k of this.index.keys()) if (k.startsWith(root + '\0')) this.index.delete(k)
  }

  private readIndex(root: string, rel: string): Promise<IndexEntry | null> {
    const key = root + '\0' + rel
    let p = this.index.get(key)
    if (!p) {
      p = this.repos.get(root)!.git.readIndex(rel)
      this.index.set(key, p)
      p.catch(() => this.index.delete(key))
    }
    return p
  }

  /** Pending files in active repositories, sorted by path. */
  pendingFiles(): RepoFile[] {
    const out: RepoFile[] = []
    for (const [root, repo] of this.repos) {
      if (!repo.active) continue
      for (const f of repo.pending) out.push({ ...f, root, fsPath: path.join(root, ...f.rel.split('/')) })
    }
    return out.sort((a, b) => (a.fsPath < b.fsPath ? -1 : a.fsPath > b.fsPath ? 1 : 0))
  }

  /** The review of one file given its current text (the editor buffer), or undefined when it isn't reviewed. */
  async review(fsPath: string, text: string, maxBytes: number): Promise<FileReview | undefined> {
    const at = this.locate(fsPath)
    if (!at || !this.isActive(at.root)) return undefined
    const repo = this.repos.get(at.root)!
    const listed = repo.pending.find((f) => f.rel === at.rel)
    const entry = await this.readIndex(at.root, at.rel)
    const base = { root: at.root, rel: at.rel }
    if (!entry && listed?.status !== 'added') return undefined // ignored or outside git
    if (entry?.conflict) return { ...base, status: 'conflict', hunks: [] }
    if (entry?.binary || entry?.lfs) return { ...base, status: 'binary', hunks: [] }
    if (Buffer.byteLength(text) > maxBytes || (entry && Buffer.byteLength(entry.text) > maxBytes))
      return { ...base, status: 'tooLarge', hunks: [] }
    const hunks = computeHunks(entry?.text ?? '', text)
    const status: ReviewStatus = !entry ? 'added' : hunks.length ? 'modified' : 'clean'
    return { ...base, status, hunks }
  }

  /** The index text of a file, for the full diff ('' when it's new). */
  async indexText(root: string, rel: string): Promise<string> {
    const e = await this.readIndex(root, rel)
    return e && !e.binary ? e.text : ''
  }

  /** Turns review on: what's there now becomes the accepted starting point. */
  /**
   * Turns review on. stageFirst: what's there now becomes the accepted starting point (git add -A).
   * Without it, every uncommitted change already there is up for review too; nothing is staged.
   */
  async start(root: string, stageFirst = true): Promise<void> {
    const repo = this.repos.get(root)
    if (!repo) return
    if (stageFirst) await repo.git.addAll()
    await repo.git.setActive(true)
    await this.refreshRepo(root)
  }

  /** How many files are uncommitted in a repo whether or not review is on (for "review these?" prompts). */
  async uncommitted(root: string): Promise<number> {
    const repo = this.repos.get(root)
    return repo ? (await repo.git.pending()).length : 0
  }

  /** Turns review off. Git is left exactly as it is. */
  async stop(root: string): Promise<void> {
    const repo = this.repos.get(root)
    if (!repo) return
    await repo.git.setActive(false)
    await this.refreshRepo(root)
  }
}
