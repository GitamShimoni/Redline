import { createHash } from 'node:crypto'
import { diffArrays } from 'diff'
import { joinLines, splitLines } from './text'

export type HunkKind = 'add' | 'delete' | 'modify'

/**
 * One pending change: oldLines in the index at oldStart were replaced by newLines in the
 * current text at newStart. Starts are 0-based line numbers. Lines keep their terminators.
 */
export interface Hunk {
  id: string
  kind: HunkKind
  oldStart: number
  oldLines: string[]
  newStart: number
  newLines: string[]
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 12)

/** Contiguous change blocks between the index text and the current text, with zero context. */
export function computeHunks(base: string, current: string): Hunk[] {
  const a = splitLines(base)
  const b = splitLines(current)
  const parts = diffArrays(a, b)
  const hunks: Hunk[] = []
  let oldIdx = 0
  let newIdx = 0
  let open: Omit<Hunk, 'id' | 'kind'> | null = null
  const flush = () => {
    if (!open) return
    const kind: HunkKind = open.oldLines.length === 0 ? 'add' : open.newLines.length === 0 ? 'delete' : 'modify'
    hunks.push({ id: '', kind, ...open })
    open = null
  }
  for (const part of parts) {
    const n = part.value.length
    if (!part.added && !part.removed) {
      flush()
      oldIdx += n
      newIdx += n
      continue
    }
    if (!open) open = { oldStart: oldIdx, oldLines: [], newStart: newIdx, newLines: [] }
    if (part.removed) {
      open.oldLines.push(...part.value)
      oldIdx += n
    } else {
      open.newLines.push(...part.value)
      newIdx += n
    }
  }
  flush()
  // Ids come from content and the unchanged lines around it, never from line numbers, so
  // accepting one change doesn't change the ids of the changes below it
  const seen = new Map<string, number>()
  for (const h of hunks) {
    const before = h.oldStart > 0 ? a[h.oldStart - 1] : '^'
    const after = h.oldStart + h.oldLines.length < a.length ? a[h.oldStart + h.oldLines.length] : '$'
    const key = hash([before, joinLines(h.oldLines), joinLines(h.newLines), after].join('\0'))
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    h.id = n === 0 ? key : key + '#' + n
  }
  return hunks
}

/** The index text with exactly this one change accepted. */
export function applyHunkToBase(base: string, hunk: Hunk): string {
  const a = splitLines(base)
  a.splice(hunk.oldStart, hunk.oldLines.length, ...hunk.newLines)
  return joinLines(a)
}

/** The edit to the current text that puts the index's lines back. */
export function revertEdit(hunk: Hunk): { startLine: number; endLineExclusive: number; lines: string[] } {
  return { startLine: hunk.newStart, endLineExclusive: hunk.newStart + hunk.newLines.length, lines: hunk.oldLines }
}

/** True when a change replaced exactly one line with one line: shown as a before/after on one line. */
export function isOneLineEdit(h: Hunk): boolean {
  return h.kind === 'modify' && h.oldLines.length === 1 && h.newLines.length === 1
}
