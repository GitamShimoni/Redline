// File IO shared with the Claude Code mod. No `vscode` import.
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { FILES, WT_FILES, userDir } from '../../claude-plugin/hooks/lib/paths.js'
import { parseJson, parseJsonl, toJsonl } from '../../claude-plugin/hooks/lib/jsonl.js'
import { parseRegistry } from '../../claude-plugin/hooks/lib/registry.js'

export interface RegistryEntry {
  path: string
  repoRoot?: string
  repoName?: string
  name?: string
  branch?: string
  color: string
  sessionId?: string
  addedAt?: number
  prUrl?: string
}
export interface Registry {
  worktrees: RegistryEntry[]
}

export interface WhyRecordT {
  ts: number
  sessionId: string | null
  file: string
  prompt: string
  reasoning: string
  newText?: string
  via?: string
  command?: string
}

export interface SessionBeat {
  sessionId: string
  cwd: string
  worktrees: string[]
  state: 'busy' | 'idle'
  ts: number
}

export const home = () => process.env.INLINE_REVIEW_HOME || os.homedir()
export const userPath = (...p: string[]) => path.join(userDir(home()), ...p)

export async function readText(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8')
  } catch {
    return null
  }
}

/** Writes through a temp file and a rename, so a reader never sees half a file. */
export async function writeAtomic(p: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(p), { recursive: true })
  const tmp = p + '.' + process.pid + '.' + Date.now() + '.tmp'
  await fs.writeFile(tmp, text)
  await fs.rename(tmp, p)
}

export async function appendJsonl(p: string, obj: unknown): Promise<void> {
  await fs.mkdir(path.dirname(p), { recursive: true })
  await fs.appendFile(p, toJsonl(obj))
}

export async function readJsonl<T = Record<string, unknown>>(p: string): Promise<T[]> {
  return parseJsonl(await readText(p)) as T[]
}

// ---------- registry ----------

export async function readRegistry(): Promise<Registry> {
  return parseRegistry(await readText(userPath(FILES.registry))) as Registry
}

/** Re-reads, applies fn, writes atomically: the mod writes the same file. */
export async function updateRegistry(fn: (r: Registry) => Registry): Promise<Registry> {
  const next = fn(await readRegistry())
  await writeAtomic(userPath(FILES.registry), JSON.stringify(next, null, 2))
  return next
}

// ---------- sessions and usage ----------

async function readDirJson<T>(dir: string): Promise<T[]> {
  let names: string[] = []
  try {
    names = await fs.readdir(dir)
  } catch {
    return []
  }
  const out: T[] = []
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    const v = parseJson(await readText(path.join(dir, n)), null)
    if (v) out.push(v as T)
  }
  return out
}

export const readSessions = () => readDirJson<SessionBeat>(userPath(FILES.sessions))
export const readUsage = () => readDirJson<Record<string, number | string | null>>(userPath(FILES.usage))

// ---------- per worktree ----------

const whyCache = new Map<string, { mtime: number; records: WhyRecordT[] }>()

export async function readWhy(irDir: string): Promise<WhyRecordT[]> {
  const p = path.join(irDir, WT_FILES.why)
  let mtime = 0
  try {
    mtime = (await fs.stat(p)).mtimeMs
  } catch {
    return []
  }
  const hit = whyCache.get(p)
  if (hit && hit.mtime === mtime) return hit.records
  const records = await readJsonl<WhyRecordT>(p)
  whyCache.set(p, { mtime, records })
  return records
}

export interface InboxMessage {
  id: string
  ts: number
  kind: 'fix' | 'pr' | 'note'
  text: string
  file?: string
  lines?: string
  base?: string
  worktree?: string
  threadId?: string
  /** The session this is for; the Claude plugin of every other session ignores it. */
  sessionId?: string
}

export async function appendInbox(irDir: string, msg: Omit<InboxMessage, 'id' | 'ts'>): Promise<InboxMessage> {
  const full = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), ts: Date.now(), ...msg }
  await appendJsonl(path.join(irDir, WT_FILES.inbox), full)
  return full
}

export const readOutbox = (irDir: string) =>
  readJsonl<{ id: string; ts: number; status: string }>(path.join(irDir, WT_FILES.outbox))

export type StatKey = 'accepted' | 'rejected' | 'asked' | 'fixed' | 'prs'

export async function readStats(irDir: string): Promise<Partial<Record<StatKey, number>>> {
  return parseJson(await readText(path.join(irDir, WT_FILES.stats)), {}) as Partial<Record<StatKey, number>>
}

export async function bumpStat(irDir: string, key: StatKey, by = 1): Promise<void> {
  const s = await readStats(irDir)
  s[key] = (s[key] ?? 0) + by
  await writeAtomic(path.join(irDir, WT_FILES.stats), JSON.stringify(s))
}

// ---------- tools ----------

/** GUI apps on macOS don't get the shell's PATH: add the usual places gh, claude and cursor live. */
export function toolEnv(): NodeJS.ProcessEnv {
  const h = home()
  const extra = [
    '/opt/homebrew/bin',
    '/usr/local/bin',
    path.join(h, '.local', 'bin'),
    path.join(h, '.claude', 'local'),
    path.join(h, '.npm-global', 'bin'),
  ]
  const cur = (process.env.PATH || '').split(path.delimiter)
  return { ...process.env, PATH: [...cur, ...extra.filter((e) => !cur.includes(e))].join(path.delimiter) }
}

export interface ToolResult {
  code: number
  stdout: string
  stderr: string
  /** The tool couldn't be started at all (not installed / not on PATH). */
  missing?: boolean
}

export function runTool(
  cmd: string,
  args: string[],
  cwd: string,
  opts: { input?: string; timeoutMs?: number } = {},
): Promise<ToolResult> {
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { cwd, env: toolEnv(), maxBuffer: 32 * 1024 * 1024, timeout: opts.timeoutMs ?? 60_000, windowsHide: true },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { code?: unknown }) | null
        if (e && e.code === 'ENOENT') return resolve({ code: -1, stdout: '', stderr: String(e.message), missing: true })
        const code = e ? (typeof e.code === 'number' ? e.code : 1) : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (e ? String(e.message) : '') })
      },
    )
    if (opts.input !== undefined) child.stdin?.end(opts.input)
  })
}
