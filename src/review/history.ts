// The review history of a worktree: every accept and reject, with what's needed to undo it. No `vscode`.
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { appendJsonl, readJsonl, readText, writeAtomic } from './files'

export type HistoryAction = 'accept' | 'reject'

export interface HistoryEntry {
  id: string
  ts: number
  action: HistoryAction
  /** 'change' = one change; 'file' = a whole file */
  scope: 'change' | 'file'
  file: string
  rel: string
  lines: string
  sessionId: string | null
  /** what Undo restores: the baseline (for an accept) or the file (for a reject); null = didn't exist */
  restores: 'baseline' | 'file'
  hadText: boolean
  undone?: boolean
}

const LIST = 'history.jsonl'
const DIR = 'history'
const KEEP = 300

export async function record(
  irDir: string,
  e: Omit<HistoryEntry, 'id' | 'ts' | 'hadText'>,
  before: string | null,
): Promise<HistoryEntry> {
  const entry: HistoryEntry = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    ts: Date.now(),
    hadText: before !== null,
    ...e,
  }
  if (before !== null) await writeAtomic(path.join(irDir, DIR, entry.id), before)
  await appendJsonl(path.join(irDir, LIST), entry)
  return entry
}

/** Newest first; an entry marked undone later is shown as undone. */
export async function list(irDir: string): Promise<HistoryEntry[]> {
  const all = await readJsonl<HistoryEntry & { undoOf?: string }>(path.join(irDir, LIST))
  const undone = new Set(all.filter((e) => e.undoOf).map((e) => e.undoOf!))
  return all
    .filter((e) => !e.undoOf)
    .map((e) => ({ ...e, undone: undone.has(e.id) }))
    .reverse()
    .slice(0, KEEP)
}

/** The text an entry restores (null = the file/baseline didn't exist then). */
export async function beforeText(irDir: string, e: HistoryEntry): Promise<string | null> {
  return e.hadText ? ((await readText(path.join(irDir, DIR, e.id))) ?? '') : null
}

export async function markUndone(irDir: string, e: HistoryEntry): Promise<void> {
  await appendJsonl(path.join(irDir, LIST), { undoOf: e.id, ts: Date.now() })
}

/** Keeps the list from growing forever: drops blobs of entries past the newest KEEP. */
export async function prune(irDir: string): Promise<void> {
  const all = await readJsonl<HistoryEntry>(path.join(irDir, LIST))
  if (all.length <= KEEP * 2) return
  const keep = all.slice(all.length - KEEP)
  const ids = new Set(keep.map((e) => e.id))
  for (const e of all) if (!ids.has(e.id)) await fs.rm(path.join(irDir, DIR, e.id), { force: true })
  await writeAtomic(path.join(irDir, LIST), keep.map((e) => JSON.stringify(e)).join('\n') + '\n')
}
