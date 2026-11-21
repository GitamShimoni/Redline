import { diffWordsWithSpace } from 'diff'
import { stripEol } from './text'

export interface CharRange {
  start: number
  end: number
}

/** Ranges in newLine (without its terminator) that differ from oldLine. */
export function wordDiff(oldLine: string, newLine: string): CharRange[] {
  const ranges: CharRange[] = []
  let at = 0
  for (const part of diffWordsWithSpace(stripEol(oldLine), stripEol(newLine))) {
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
