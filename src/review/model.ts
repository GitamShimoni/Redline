import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { computeHunks, type Hunk } from '../core/hunks'
import { splitLines } from '../core/text'
import { Git, type PendingStatus } from '../git/git'
import { Baselines } from './baselines'
import { nativePath } from '../../claude-plugin/hooks/lib/paths.js'

export type ReviewStatus = PendingStatus | 'clean' | 'binary' | 'tooLarge'

export interface FileReview {
  root: string
  rel: string
  status: ReviewStatus
  hunks: Hunk[]
}

export interface RepoFile {
  root: string
  fsPath: string
  rel: string
  status: PendingStatus
  added: number
  removed: number
  binary: boolean
}

interface Repo {
  git: Git
  baselines: Baselines | null
  active: boolean
  pending: RepoFile[]
  generation: number
}

const isBinary = (s: string) => s.includes('\u0000')
const isOutside = (rel: string) =>
  !rel || rel === '..' || rel.startsWith('..' + path.sep) || rel.startsWith('../') || path.isAbsolute(rel)

const DEFAULT_MAX_BYTES = 1024 * 1024

async function readOrNull(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8')
  } catch {
    return null
  }
}

/**
 * What the extension knows about its repositories, without VS Code. A file is up for review when it has a
 * baseline (its content before Claude first changed it) that differs from the file now. Git isn't used to
 * decide what's pending, so your own uncommitted work never shows up as Claude's, and no fresh worktree is needed.
 */
export class ReviewModel {
  private repos = new Map<string, Repo>()

  roots(): string[] {
    return [...this.repos.keys()]
  }

  git(root: string): Git | undefined {
    return this.repos.get(root)?.git
  }

  async baselines(root: string): Promise<Baselines | undefined> {
    const repo = this.repos.get(root)
    if (!repo) return undefined
    if (!repo.baselines) repo.baselines = new Baselines(await repo.git.irDir())
    return repo.baselines
  }

  isActive(root: string): boolean {
    return !!this.repos.get(root)?.active
  }

  async addRepo(root: string, gitPath = 'git'): Promise<void> {
    if (this.repos.has(root)) return
    this.repos.set(root, { git: new Git(root, gitPath), baselines: null, active: false, pending: [], generation: 0 })
    await this.refreshRepo(root)
  }

  removeRepo(root: string): void {
    this.repos.delete(root)
  }

  /** The repository a file is in (the innermost one), and its path there with forward slashes. */
  locate(fsPath: string): { root: string; rel: string } | undefined {
    let best: { root: string; rel: string } | undefined
    for (const root of this.repos.keys()) {
      const rel = path.relative(root, fsPath)
      if (isOutside(rel)) continue
      if (!best || root.length > best.root.length) best = { root, rel: rel.split(path.sep).join('/') }
    }
    return best
  }

  /**
   * Re-reads what's pending: every file with a baseline that differs from the file now. Files back to their
   * baseline are forgotten. Only the newest of overlapping refreshes writes its answer.
   */
  /** Set by the editor: true for a file whose clean baseline must stay (it's open, so undo is possible). */
  keepSettled: (fsPath: string) => boolean = () => false
  /** Set by the editor (redline.maxFileSizeKB): larger files are listed without line counts. */
  maxBytes = Infinity

  async refreshRepo(root: string): Promise<void> {
    const repo = this.repos.get(root)
    if (!repo) return
    // A worktree folder that was removed (git worktree remove, rm -rf): forget it, or every file in it
    // would show as deleted
    if (!(await exists(root))) {
      this.repos.delete(root)
      return
    }
    const gen = ++repo.generation
    const bl = await this.baselines(root)
    const manifest = bl ? await bl.manifest() : { files: {} }
    const files = Object.entries(manifest.files)
    const active = (await repo.git.isActive()) || files.length > 0
    const pending: RepoFile[] = []
    const settled: string[] = []
    for (const [key, e] of files) {
      const fsPath = nativePath(key)
      const rawRel = path.relative(root, fsPath)
      if (isOutside(rawRel)) continue
      const rel = rawRel.split(path.sep).join('/')
      const st = await fs.stat(fsPath).catch(() => null)
      const now = st && st.size <= DEFAULT_MAX_BYTES ? await readOrNull(fsPath) : null
      const base = e.existed && !e.binary ? await bl!.text(fsPath) : null
      if (!st && !e.existed) {
        settled.push(fsPath) // created, then removed again: nothing to review
        continue
      }
      if (!st) {
        pending.push({
          root,
          fsPath,
          rel,
          status: 'deleted',
          added: 0,
          removed: splitLines(base ?? '').length,
          binary: !!e.binary,
        })
        continue
      }
      if (e.binary || st.size > DEFAULT_MAX_BYTES || now === null || isBinary(now) || base === undefined) {
        if (e.binary || st.size > DEFAULT_MAX_BYTES || now !== base)
          pending.push({
            root,
            fsPath,
            rel,
            status: e.existed ? 'modified' : 'added',
            added: 0,
            removed: 0,
            binary: true,
          })
        continue
      }
      if (base === now) {
        settled.push(fsPath)
        continue
      }
      const status = e.existed ? 'modified' : 'added'
      // A big file (generated code, a lock file) isn't diffed on every refresh: it's reviewed as a whole anyway
      if (Buffer.byteLength(now) > this.maxBytes || Buffer.byteLength(base ?? '') > this.maxBytes) {
        pending.push({ root, fsPath, rel, status, added: 0, removed: 0, binary: false })
        continue
      }
      const hunks = computeHunks(base ?? '', now)
      pending.push({
        root,
        fsPath,
        rel,
        status,
        added: hunks.reduce((n, h) => n + h.newLines.length, 0),
        removed: hunks.reduce((n, h) => n + h.oldLines.length, 0),
        binary: false,
      })
    }
    if (gen !== repo.generation) return
    // A file back to its baseline is forgotten, except while it's open in the editor: Cmd+Z there can bring
    // the rejected change back, and it must show up again (dropped when the file is closed)
    for (const f of settled) if (!this.keepSettled(f)) await bl?.drop(f)
    repo.active = active
    repo.pending = pending.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  }

  /** Pending files in active repositories, sorted by path. */
  pendingFiles(): RepoFile[] {
    const out: RepoFile[] = []
    for (const repo of this.repos.values()) if (repo.active) out.push(...repo.pending)
    return out.sort((a, b) => (a.fsPath < b.fsPath ? -1 : a.fsPath > b.fsPath ? 1 : 0))
  }

  /** The review of one file given its current text (the editor buffer), or undefined when it isn't under review. */
  async review(fsPath: string, text: string, maxBytes: number): Promise<FileReview | undefined> {
    const at = this.locate(fsPath)
    if (!at) return undefined
    const bl = await this.baselines(at.root)
    const e = bl && (await bl.entry(fsPath))
    if (!bl || !e) return undefined
    const base = { root: at.root, rel: at.rel }
    if (e.binary || isBinary(text)) return { ...base, status: 'binary', hunks: [] }
    const before = (await bl.text(fsPath)) ?? ''
    if (Buffer.byteLength(text) > maxBytes || Buffer.byteLength(before) > maxBytes)
      return { ...base, status: 'tooLarge', hunks: [] }
    const hunks = computeHunks(before, text)
    return { ...base, status: !e.existed ? 'added' : hunks.length ? 'modified' : 'clean', hunks }
  }

  /** The baseline text of a file, for the full diff ('' when it's new). */
  async baselineText(root: string, fsPath: string): Promise<string> {
    return (await (await this.baselines(root))?.text(fsPath)) ?? ''
  }

  /**
   * Turns review on in a repo by hand. reviewUncommitted: every uncommitted change there now is up for review
   * (baselines from git's staged version); otherwise only changes from now on.
   */
  async start(root: string, reviewUncommitted: boolean): Promise<void> {
    const repo = this.repos.get(root)
    if (!repo) return
    await repo.git.setActive(true)
    if (reviewUncommitted) {
      const bl = (await this.baselines(root))!
      for (const f of await repo.git.pending()) {
        if (f.status === 'conflict') continue
        const fsPath = path.join(root, ...f.rel.split('/'))
        const entry = f.status === 'added' ? null : await repo.git.readIndex(f.rel)
        if (entry?.binary || f.binary) await bl.add(fsPath, null, undefined, true)
        else await bl.add(fsPath, entry ? entry.text : f.status === 'added' ? null : '')
      }
    }
    await this.refreshRepo(root)
  }

  /** How many files are uncommitted in a repo (for "review these?" prompts). */
  async uncommitted(root: string): Promise<number> {
    const repo = this.repos.get(root)
    return repo ? (await repo.git.pending()).length : 0
  }

  /** Turns review off and forgets the baselines. Your files and git are left exactly as they are. */
  async stop(root: string): Promise<void> {
    const repo = this.repos.get(root)
    if (!repo) return
    await repo.git.setActive(false)
    await (await this.baselines(root))?.dropAll()
    await this.refreshRepo(root)
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p)
    return true
  } catch {
    return false
  }
}
