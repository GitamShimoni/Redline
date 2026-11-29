import { applyHunkToBase, computeHunks, revertEdit } from '../core/hunks'
import { joinLines, splitLines } from '../core/text'
import type { Baselines } from './baselines'
import type { Git, GitRaw } from '../git/git'
import { record, type HistoryEntry } from './history'
import type { Doc, Outcome } from './types'

const MOVED: Outcome = { ok: false, reason: 'moved', message: 'Change moved, try again' }
const fail = (err: unknown): Outcome => ({
  ok: false,
  reason: 'error',
  message: err instanceof Error ? err.message : String(err),
})

export interface Ctx {
  baselines: Baselines
  git: Git
  irDir: string
  /** absolute path of the file */
  file: string
  rel: string
  /** the session that wrote the change, for the history */
  sessionId?: string | null
  /** also stage accepted changes in git (only when git's staged version is the baseline) */
  stage?: boolean
}

/** Stages the accepted text when git's staged version is exactly the old baseline; otherwise leaves git alone. */
async function stageIfClean(raw: GitRaw, c: Ctx, oldBase: string | null, newBase: string | null): Promise<void> {
  if (!c.stage) return
  try {
    const entry = await raw.readIndex(c.rel)
    const staged = entry && !entry.binary && !entry.conflict ? entry.text : null
    if (staged !== oldBase) return
    if (newBase === null) await raw.removeFromIndex(c.rel)
    else await raw.writeIndex(c.rel, newBase, entry?.mode)
  } catch {
    // staging is a convenience: never fail the accept over it
  }
}

const linesOf = (start: number, n: number) => (n > 1 ? `${start + 1}–${start + n}` : `${start + 1}`)

/** Accepts one change: the baseline moves forward by exactly this change. The file isn't touched. */
export async function acceptHunk(c: Ctx, doc: Doc, id: string): Promise<Outcome & { entry?: HistoryEntry }> {
  try {
    return await c.git.exclusive(async (raw) => {
      const base = await c.baselines.text(c.file)
      if (base === undefined) return MOVED
      const current = doc.text()
      const hunk = computeHunks(base ?? '', current).find((h) => h.id === id)
      if (!hunk) return MOVED
      const next = applyHunkToBase(base ?? '', hunk)
      const entry = await record(
        c.irDir,
        {
          action: 'accept',
          scope: 'change',
          file: c.file,
          rel: c.rel,
          lines: linesOf(hunk.newStart, hunk.newLines.length),
          sessionId: c.sessionId ?? null,
          restores: 'baseline',
        },
        base,
      )
      await c.baselines.set(c.file, next)
      await stageIfClean(raw, c, base, next)
      if (next === current) await c.baselines.drop(c.file)
      return { ok: true, entry }
    })
  } catch (err) {
    return fail(err)
  }
}

/** Rejects one change: the editor puts the baseline's lines back (Cmd+Z undoes it). Saves only a clean document. */
export async function rejectHunk(c: Ctx, doc: Doc, id: string): Promise<Outcome & { entry?: HistoryEntry }> {
  try {
    const base = await c.baselines.text(c.file)
    if (base === undefined) return MOVED
    const before = doc.text()
    const hunk = computeHunks(base ?? '', before).find((h) => h.id === id)
    if (!hunk) return MOVED
    const entry = await record(
      c.irDir,
      {
        action: 'reject',
        scope: 'change',
        file: c.file,
        rel: c.rel,
        lines: linesOf(hunk.newStart, hunk.newLines.length),
        sessionId: c.sessionId ?? null,
        restores: 'file',
      },
      before,
    )
    const wasDirty = doc.isDirty()
    const e = revertEdit(hunk)
    await doc.replaceLines(e.startLine, e.endLineExclusive, e.lines)
    if (!wasDirty) await doc.save()
    return { ok: true, entry }
  } catch (err) {
    return fail(err)
  }
}

/** Accepts a whole file as it is now (current = null: it was deleted, and that's accepted). */
export async function acceptFile(c: Ctx, current: string | null): Promise<Outcome & { entry?: HistoryEntry }> {
  try {
    return await c.git.exclusive(async (raw) => {
      const e = await c.baselines.entry(c.file)
      if (!e) return { ok: true }
      const base = await c.baselines.text(c.file)
      let entry: HistoryEntry | undefined
      if (!e.binary && base !== undefined) {
        entry = await record(
          c.irDir,
          {
            action: 'accept',
            scope: 'file',
            file: c.file,
            rel: c.rel,
            lines: 'whole file',
            sessionId: c.sessionId ?? null,
            restores: 'baseline',
          },
          base,
        )
        await stageIfClean(raw, c, base, current)
      }
      await c.baselines.drop(c.file)
      return { ok: true, entry }
    })
  } catch (err) {
    return fail(err)
  }
}

/**
 * Rejects a whole file: back to its baseline. Returns deleteFile when the file didn't exist before (the caller
 * deletes it through the editor, undoably) and restoreText when it was deleted (the caller recreates it).
 */
export async function rejectFile(
  c: Ctx,
  doc: Doc | undefined,
  current: string | null,
): Promise<Outcome & { entry?: HistoryEntry; deleteFile?: boolean; restoreText?: string }> {
  try {
    const e = await c.baselines.entry(c.file)
    if (!e) return { ok: true }
    if (e.binary) {
      if (!e.existed) return { ok: true, deleteFile: true }
      return {
        ok: false,
        reason: 'binary',
        message: 'Cannot restore a modified binary file automatically (use git checkout to revert it)',
      }
    }
    const base = await c.baselines.text(c.file)
    if (base === undefined)
      return { ok: false, reason: 'error', message: 'Baseline snapshot is missing; cannot safely restore this file' }
    const entry = await record(
      c.irDir,
      {
        action: 'reject',
        scope: 'file',
        file: c.file,
        rel: c.rel,
        lines: 'whole file',
        sessionId: c.sessionId ?? null,
        restores: 'file',
      },
      current,
    )
    if (base === null) return { ok: true, entry, deleteFile: true }
    if (current === null) return { ok: true, entry, restoreText: base }
    if (doc) {
      const wasDirty = doc.isDirty()
      await doc.replaceLines(0, splitLines(doc.text()).length, splitLines(base))
      if (!wasDirty) await doc.save()
      return { ok: true, entry }
    }
    return { ok: true, entry, restoreText: joinLines(splitLines(base)) }
  } catch (err) {
    return fail(err)
  }
}
