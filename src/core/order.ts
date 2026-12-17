// The order files are reviewed in: the most important first, then on through the same part of the code before
// moving on, so the reviewer doesn't jump between unrelated folders. Pure; works on paths and line counts.
import { riskFor } from './flags'

export interface OrderFile {
  root: string
  /** Repo-relative, with / separators. */
  rel: string
  added: number
  removed: number
}

const slash = (p: string) => p.replace(/\\/g, '/')

const TEST =
  /(^|\/)(__tests__|tests?|spec|e2e|__snapshots__)\/|\.(test|spec)\.[a-z0-9]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/i
const LOW =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|cargo\.lock|poetry\.lock|gemfile\.lock|composer\.lock|go\.sum)$|\.(md|mdx|txt|rst|snap|svg|map)$|\.min\.(js|css)$|(^|\/)(dist|build|out|generated|vendor)\//i

/** 0 code, 1 tests, 2 docs, lockfiles and generated files: each kind is reviewed after the one before. */
export function fileKind(path: string): 0 | 1 | 2 {
  const rel = slash(path)
  if (LOW.test(rel)) return 2
  if (TEST.test(rel)) return 1
  return 0
}

/** How much a file deserves to be looked at first: its risk, then how big the change is. */
export function importance(f: OrderFile): number {
  const risk = riskFor(slash(f.rel), f.added, f.removed, [])
  return (risk === 'high' ? 3 : risk === 'medium' ? 2 : 1) * 10_000 + Math.min(f.added + f.removed, 9_999)
}

const dirOf = (path: string) => {
  const rel = slash(path)
  return rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : ''
}

/** How many leading folders two folders share. */
function shared(a: string, b: string): number {
  const x = a ? a.split('/') : []
  const y = b ? b.split('/') : []
  let n = 0
  while (n < x.length && n < y.length && x[n] === y[n]) n++
  return n
}

/**
 * Files to review, in order. Per worktree (worktrees keep their path order), code first, then tests, then docs
 * and lockfiles. Within each kind, files are grouped by folder: the folder holding the most important file
 * comes first, and each next folder is the closest one to the last (sharing the most leading folders), the
 * more important first when two are as close. Inside a folder, the most important file first. A file is never
 * split: its changes are reviewed top to bottom before the next file.
 */
export function reviewOrder<T extends OrderFile>(files: T[]): T[] {
  const roots = [...new Set(files.map((f) => f.root))].sort()
  const out: T[] = []
  for (const root of roots)
    for (const kind of [0, 1, 2] as const) {
      const here = files.filter((f) => f.root === root && fileKind(f.rel) === kind)
      const groups = new Map<string, T[]>()
      for (const f of here) groups.set(dirOf(f.rel), [...(groups.get(dirOf(f.rel)) ?? []), f])
      const score = new Map([...groups].map(([d, fs]) => [d, Math.max(...fs.map(importance))]))
      const byScore = (a: string, b: string) => score.get(b)! - score.get(a)! || (a < b ? -1 : a > b ? 1 : 0)
      const left = [...groups.keys()].sort(byScore)
      let last: string | undefined
      while (left.length) {
        const from = last
        const i =
          from === undefined
            ? 0
            : left.reduce((best, d, j) => (shared(d, from) > shared(left[best]!, from) ? j : best), 0)
        const dir = left.splice(i, 1)[0]!
        out.push(
          ...groups
            .get(dir)!
            .sort((a, b) => importance(b) - importance(a) || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0)),
        )
        last = dir
      }
    }
  return out
}
