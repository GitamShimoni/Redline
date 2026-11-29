import { diffWordsWithSpace } from 'diff'
import { stripEol } from './text'

export interface CharRange {
  start: number
  end: number
}

/** Ranges in newLine (without its terminator) that differ from oldLine. Skips very long (minified) lines. */
export function wordDiff(oldLine: string, newLine: string): CharRange[] {
  const a = stripEol(oldLine)
  const b = stripEol(newLine)
  if (a.length > 2000 || b.length > 2000) return []
  const ranges: CharRange[] = []
  let at = 0
  for (const part of diffWordsWithSpace(a, b)) {
    if (part.removed) continue
    const end = at + part.value.length
    if (part.added) {
      const last = ranges[ranges.length - 1]
      if (last && last.end === at) last.end = end
      else ranges.push({ start: at, end })
    }
    at = end
  }
  return ranges
}
