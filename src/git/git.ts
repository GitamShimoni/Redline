import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'

export interface IndexEntry {
  mode: string
  sha: string
  /** Content as it would be checked out (filters and line-ending settings applied). */
  text: string
  /** Contains NUL bytes or isn't valid UTF-8: file-level review only. */
  binary: boolean
  /** A Git LFS file: file-level review only. */
  lfs: boolean
  /** Unmerged (merge conflict): never touched. */
  conflict: boolean
}

export type PendingStatus = 'modified' | 'added' | 'deleted' | 'conflict'

export interface PendingFile {
  rel: string
  status: PendingStatus
  added: number
  removed: number
  binary: boolean
}

interface RunResult {
  code: number
  stdout: Buffer
  stderr: string
}

const LOCK_RETRY_MS = 100
const MAX_BUFFER = 64 * 1024 * 1024

function exec(gitPath: string, cwd: string, args: string[], input?: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      gitPath,
      args,
      { cwd, encoding: 'buffer', maxBuffer: MAX_BUFFER, windowsHide: true },
      (err, stdout, stderr) => {
        const code =
          err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
            ? Number((err as { code: number }).code)
            : 0
        if (err && code === 0) return reject(err) // spawn failure: git missing
        resolve({ code, stdout: stdout as Buffer, stderr: (stderr as Buffer).toString('utf8') })
      },
    )
    if (input !== undefined) child.stdin?.end(Buffer.from(input, 'utf8'))
  })
}

const splitZ = (buf: Buffer) => buf.toString('utf8').split('\0').filter(Boolean)

function isBinary(buf: Buffer): boolean {
  if (buf.subarray(0, 8000).includes(0)) return true
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return false
  } catch {
    return true
  }
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile()
  } catch {
    return false
  }
}

/** Git commands for one repository, with no ordering of their own. */
export class GitRaw {
  constructor(
    readonly root: string,
    readonly gitPath = 'git',
  ) {}

  static async findRoot(dir: string, gitPath = 'git'): Promise<string | null> {
    try {
      const r = await exec(gitPath, dir, ['rev-parse', '--show-toplevel'])
      return r.code === 0 ? r.stdout.toString('utf8').trim() : null
    } catch {
      return null
    }
  }

  protected async run(args: string[], input?: string): Promise<Buffer> {
    let r = await exec(this.gitPath, this.root, args, input)
    for (let tries = 0; tries < 3 && r.code !== 0 && r.stderr.includes('index.lock'); tries++) {
      await new Promise((res) => setTimeout(res, LOCK_RETRY_MS * (tries + 1)))
      r = await exec(this.gitPath, this.root, args, input)
    }
    if (r.code !== 0) throw new Error('git ' + args[0] + ' failed: ' + r.stderr.trim())
    return r.stdout
  }

  async readIndex(rel: string): Promise<IndexEntry | null> {
    const ls = splitZ(await this.run(['ls-files', '-s', '-z', '--', rel]))
    if (!ls.length) return null
    const [meta] = ls[0]!.split('\t')
    const [mode, sha, stage] = meta!.split(' ')
    if (ls.length > 1 || stage !== '0')
      return { mode: mode!, sha: sha!, text: '', binary: false, lfs: false, conflict: true }
    // Git submodule (gitlink): sha is a commit, not a blob
    if (mode === '160000') return { mode: mode!, sha: sha!, text: '', binary: true, lfs: false, conflict: false }
    const attr = (await this.run(['check-attr', 'filter', '--', rel])).toString('utf8')
    const lfs = /: filter: lfs\s*$/.test(attr)
    const buf = await this.run(['cat-file', '--filters', '--path=' + rel, sha!])
    const binary = isBinary(buf)
    return { mode: mode!, sha: sha!, text: binary ? '' : buf.toString('utf8'), binary, lfs, conflict: false }
  }

  async writeIndex(rel: string, text: string, mode?: string): Promise<void> {
    const sha = (await this.run(['hash-object', '-w', '--stdin', '--path=' + rel], text)).toString('utf8').trim()
    const m = mode ?? (await this.defaultMode(rel))
    await this.run(['update-index', '--add', '--cacheinfo', m + ',' + sha + ',' + rel])
  }

  private async defaultMode(rel: string): Promise<string> {
    const ls = splitZ(await this.run(['ls-files', '-s', '-z', '--', rel]))
    if (ls.length) return ls[0]!.split(' ')[0]!
    try {
      const st = await fs.stat(path.join(this.root, rel))
      return st.mode & 0o111 ? '100755' : '100644'
    } catch {
      return '100644'
    }
  }

  /** Stages a whole path as it is on disk (including a deletion). Only for whole-file accepts. */
  async stagePath(rel: string): Promise<void> {
    await this.run(['add', '-A', '--', rel])
  }

  async removeFromIndex(rel: string): Promise<void> {
    await this.run(['update-index', '--force-remove', '--', rel])
  }

  async restoreFromIndex(rel: string): Promise<void> {
    await this.run(['checkout-index', '-f', '--', rel])
  }

  async addAll(): Promise<void> {
    await this.run(['add', '-A'])
  }

  async pending(): Promise<PendingFile[]> {
    const [numstat, untracked, deleted, unmerged] = await Promise.all([
      this.run(['diff', '--numstat', '-z', '--no-renames']),
      this.run(['ls-files', '--others', '--exclude-standard', '-z']),
      this.run(['ls-files', '--deleted', '-z']),
      this.run(['ls-files', '-u', '-z']),
    ])
    const conflicts = new Set(splitZ(unmerged).map((l) => l.split('\t')[1]!))
    const gone = new Set(splitZ(deleted))
    const out = new Map<string, PendingFile>()
    for (const rec of splitZ(numstat)) {
      const [a, r, rel] = rec.split('\t')
      if (!rel || conflicts.has(rel)) continue
      const binary = a === '-'
      out.set(rel, {
        rel,
        status: gone.has(rel) ? 'deleted' : 'modified',
        added: binary ? 0 : Number(a),
        removed: binary ? 0 : Number(r),
        binary,
      })
    }
    for (const rel of splitZ(untracked)) {
      // A nested repository is listed as "dir/"; a file can vanish between the listing and now
      if (rel.endsWith('/') || !(await isFile(path.join(this.root, rel)))) continue
      out.set(rel, { rel, status: 'added', added: 0, removed: 0, binary: false })
    }
    for (const rel of conflicts) out.set(rel, { rel, status: 'conflict', added: 0, removed: 0, binary: false })
    return [...out.values()].sort((x, y) => (x.rel < y.rel ? -1 : x.rel > y.rel ? 1 : 0))
  }

  private marker?: Promise<string>

  /**
   * The marker that says "review is on in this repo": inside .git, so never committed. Asked of git once per
   * repository (it never moves), not on every refresh; a failure is retried next time.
   */
  markerPath(): Promise<string> {
    this.marker ??= this.run(['rev-parse', '--git-path', 'inline-review/active']).then(
      (out) => path.resolve(this.root, out.toString('utf8').trim()),
      (err: unknown) => {
        this.marker = undefined
        throw err
      },
    )
    return this.marker
  }

  /** True when the index differs from HEAD (something accepted and not yet committed). */
  async hasStaged(): Promise<boolean> {
    const r = await exec(this.gitPath, this.root, ['diff', '--cached', '--quiet'])
    return r.code === 1
  }

  /** Commits on this branch that no remote has. */
  async unpushedCount(): Promise<number> {
    const r = await exec(this.gitPath, this.root, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
    return r.code === 0 ? Number(r.stdout.toString('utf8').trim()) || 0 : 0
  }

  async branch(): Promise<string | null> {
    const r = await exec(this.gitPath, this.root, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const b = r.code === 0 ? r.stdout.toString('utf8').trim() : ''
    return b && b !== 'HEAD' ? b : null
  }

  /** This worktree's own Redline folder (inside its git dir), for why/inbox/outbox/threads/stats. */
  async irDir(): Promise<string> {
    return path.dirname(await this.markerPath())
  }

  async isActive(): Promise<boolean> {
    try {
      await fs.access(await this.markerPath())
      return true
    } catch {
      return false
    }
  }

  async setActive(on: boolean): Promise<void> {
    const p = await this.markerPath()
    if (on) {
      await fs.mkdir(path.dirname(p), { recursive: true })
      await fs.writeFile(p, new Date().toISOString() + '\n')
    } else await fs.rm(p, { force: true })
  }
}

/**
 * GitRaw with one queue per repository. Index writes run one at a time; `exclusive` runs a
 * whole read-decide-write sequence (an accept) without another write slipping in between.
 */
export class Git extends GitRaw {
  private chain: Promise<unknown> = Promise.resolve()

  exclusive<T>(fn: (raw: GitRaw) => Promise<T>): Promise<T> {
    const raw = new GitRaw(this.root, this.gitPath)
    const next = this.chain.then(
      () => fn(raw),
      () => fn(raw),
    )
    this.chain = next.catch(() => undefined)
    return next
  }

  override writeIndex(rel: string, text: string, mode?: string): Promise<void> {
    return this.exclusive((raw) => raw.writeIndex(rel, text, mode))
  }
  override stagePath(rel: string): Promise<void> {
    return this.exclusive((raw) => raw.stagePath(rel))
  }
  override removeFromIndex(rel: string): Promise<void> {
    return this.exclusive((raw) => raw.removeFromIndex(rel))
  }
  override restoreFromIndex(rel: string): Promise<void> {
    return this.exclusive((raw) => raw.restoreFromIndex(rel))
  }
  override addAll(): Promise<void> {
    return this.exclusive((raw) => raw.addAll())
  }
}
