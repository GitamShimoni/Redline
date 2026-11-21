import { applyHunkToBase, computeHunks } from '../core/hunks'
import { revertEdit } from '../core/hunks'
import { splitLines } from '../core/text'
import type { Git, GitRaw, IndexEntry } from '../git/git'
import type { Doc, Outcome } from './types'

const MOVED: Outcome = { ok: false, reason: 'moved', message: 'Change moved, try again' }

function blocked(entry: IndexEntry | null): Outcome | null {
  if (entry?.conflict) return { ok: false, reason: 'conflict', message: 'This file has a merge conflict' }
  if (entry && (entry.binary || entry.lfs))
    return { ok: false, reason: 'binary', message: 'Review this file as a whole' }
  return null
}

const fail = (err: unknown): Outcome => ({
  ok: false,
  reason: 'error',
  message: err instanceof Error ? err.message : String(err),
})

/**
 * Accepts one change: the index gets its current text with exactly this change applied.
 * The id is resolved inside the repository queue, against the index and the document as they
 * are when the action runs, so a click on a change that moved does nothing.
 */
export function acceptHunk(git: Git, rel: string, doc: Doc, id: string): Promise<Outcome> {
  return git
    .exclusive(async (raw: GitRaw) => {
      const entry = await raw.readIndex(rel)
      const stop = blocked(entry)
      if (stop) return stop
      const base = entry?.text ?? ''
      const hunk = computeHunks(base, doc.text()).find((h) => h.id === id)
      if (!hunk) return MOVED
      await raw.writeIndex(rel, applyHunkToBase(base, hunk), entry?.mode)
      return { ok: true } as Outcome
    })
    .catch(fail)
}

/** Rejects one change by editing the document back to the index's lines. Saves only a clean document. */
export function rejectHunk(git: Git, rel: string, doc: Doc, id: string): Promise<Outcome> {
  return git
    .exclusive(async (raw: GitRaw) => {
      const entry = await raw.readIndex(rel)
      const stop = blocked(entry)
      if (stop) return stop
      const hunk = computeHunks(entry?.text ?? '', doc.text()).find((h) => h.id === id)
      if (!hunk) return MOVED
      const wasDirty = doc.isDirty()
      const e = revertEdit(hunk)
      await doc.replaceLines(e.startLine, e.endLineExclusive, e.lines)
      if (!wasDirty) await doc.save()
      return { ok: true } as Outcome
    })
    .catch(fail)
}

/**
 * Accepts a whole file. With the document's text (possibly unsaved) the index gets that text;
 * without one (not open, binary, deleted) the path is staged as it is on disk.
 */
export function acceptFile(git: Git, rel: string, current?: string): Promise<Outcome> {
  return git
    .exclusive(async (raw: GitRaw) => {
      const entry = await raw.readIndex(rel)
      if (entry?.conflict) return blocked(entry)!
      if (current !== undefined && !entry?.binary && !entry?.lfs) await raw.writeIndex(rel, current, entry?.mode)
      else await raw.stagePath(rel)
      return { ok: true } as Outcome
    })
    .catch(fail)
}

/**
 * Rejects a whole file: back to the index content. A file that isn't in the index (new) returns
 * deleteFile, and the caller deletes it through the editor so the delete can be undone.
 */
export function rejectFile(git: Git, rel: string, doc?: Doc): Promise<Outcome> {
  return git
    .exclusive(async (raw: GitRaw) => {
      const entry = await raw.readIndex(rel)
      if (!entry) return { ok: true, deleteFile: true } as Outcome
      if (entry.conflict) return blocked(entry)!
      if (doc && !entry.binary && !entry.lfs) {
        const wasDirty = doc.isDirty()
        await doc.replaceLines(0, splitLines(doc.text()).length, splitLines(entry.text))
        if (!wasDirty) await doc.save()
      } else await raw.restoreFromIndex(rel)
      return { ok: true } as Outcome
    })
    .catch(fail)
}
