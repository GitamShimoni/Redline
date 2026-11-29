// Pure helpers for the editor UI: no `vscode` import, so they're unit-tested directly.
import { isOneLineEdit, type Hunk } from '../core/hunks'
import { stripEol } from '../core/text'
import { wordDiff, type CharRange } from '../core/words'

export const GHOST_MAX = 80
export const HOVER_MAX_LINES = 40

export interface DecorationPlan {
  /** Whole lines added or changed (0-based). */
  added: number[]
  words: Array<{ line: number } & CharRange>
  ghosts: Array<{ line: number; text: string }>
  /** Where lines were removed: a dashed line above `line`, or below it when `below` (removed at the end). */
  seams: Array<{ line: number; below: boolean }>
}

export function cut(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

/** The whole-line, word, ghost and seam marks for one file's changes. */
export function planDecorations(hunks: Hunk[], lineCount: number, ghost: boolean): DecorationPlan {
  const plan: DecorationPlan = { added: [], words: [], ghosts: [], seams: [] }
  const last = Math.max(0, lineCount - 1)
  for (const h of hunks) {
    for (let i = 0; i < h.newLines.length; i++) plan.added.push(h.newStart + i)
    if (isOneLineEdit(h)) {
      for (const r of wordDiff(h.oldLines[0]!, h.newLines[0]!)) plan.words.push({ line: h.newStart, ...r })
      if (ghost)
        plan.ghosts.push({ line: h.newStart, text: '⟵ was: ' + cut(stripEol(h.oldLines[0]!).trim(), GHOST_MAX) })
    } else if (h.oldLines.length) {
      const below = h.newStart > last || (h.kind === 'delete' && h.newStart >= lineCount)
      plan.seams.push({ line: Math.min(h.newStart, last), below })
    }
  }
  return plan
}

/** The line a change's buttons and hover sit on. */
export function anchorLine(h: Hunk, lineCount: number): number {
  return Math.min(h.newStart, Math.max(0, lineCount - 1))
}

const commandLink = (label: string, id: string, args: unknown[]) =>
  `[${label}](command:${id}?${encodeURIComponent(JSON.stringify(args))})`

export interface WhyInfo {
  prompt?: string
  reasoning?: string
  via?: string
  command?: string
}

const quote = (s: string, max: number) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : t.slice(0, max - 1) + '…'
}

/** Markdown-safe text: no links, no HTML, no fences from Claude's words. */
const safe = (s: string) => s.replace(/[\\`*_[\]<>#|]/g, (c) => '\\' + c)

/**
 * The hover card on a change: worktree label, why it exists, the buttons, then any removed
 * lines as a diff block.
 */
export function hoverMarkdown(h: Hunk, uri: string, opts: { label?: string; why?: WhyInfo | null } = {}): string {
  const removed = h.oldLines.length
  const added = h.newLines.length
  const size =
    (removed ? `${removed} line${removed === 1 ? '' : 's'} removed` : '') +
    (removed && added ? ', ' : '') +
    (added ? `${added} line${added === 1 ? '' : 's'} added` : '')
  const out = [(opts.label ? `**${safe(opts.label)}** · ` : '') + '_' + size + '_']
  const why = opts.why
  if (why === null) out.push('', '_No record: changed outside Claude._')
  else if (why) {
    if (why.prompt) out.push('', `**You asked:** "${safe(quote(why.prompt, 300))}"`)
    if (why.reasoning) out.push('', `**Claude:** "${safe(quote(why.reasoning, 500))}"`)
    if (why.via === 'shell' && why.command)
      out.push('', `**Via shell:** \`${quote(why.command, 120).replace(/`/g, "'")}\``)
  }
  const links = [
    commandLink('$(check) Accept', 'redline.acceptHunk', [uri, h.id]),
    commandLink('$(close) Reject', 'redline.rejectHunk', [uri, h.id]),
    commandLink('$(comment-discussion) Ask', 'redline.ask', [uri, h.id]),
    ...(removed && !isOneLineEdit(h)
      ? [commandLink('$(chevron-down) Show removed', 'redline.showInline', [uri, h.id])]
      : []),
    commandLink('$(diff) Diff', 'redline.fullDiff', [uri]),
  ]
  out.push('', links.join(' &nbsp;&nbsp; '))
  if (removed) {
    const shown = h.oldLines.slice(0, HOVER_MAX_LINES)
    const body = [
      ...shown.map((l) => '- ' + stripEol(l)),
      ...(removed > shown.length ? ['  … ' + (removed - shown.length) + ' more'] : []),
      ...h.newLines.slice(0, HOVER_MAX_LINES).map((l) => '+ ' + stripEol(l)),
    ]
    const ticks = body.flatMap((l) => l.match(/`{3,}/g) ?? [])
    const fence = '`'.repeat(Math.max(3, ...ticks.map((t) => t.length + 1)))
    out.push('', fence + 'diff', ...body, fence)
  }
  return out.join('\n')
}

/** True when `line` is on one of the change's lines, or where its removed lines were. */
export function hunkCovers(h: Hunk, line: number, lineCount: number): boolean {
  return (line >= h.newStart && line < h.newStart + h.newLines.length) || anchorLine(h, lineCount) === line
}

/** "🟦 be-kling4" for a worktree. */
export function worktreeLabel(emoji: string, name: string): string {
  return emoji + ' ' + name
}

/** "Change 2 of 5" for the change at the cursor, or "5 changes" when the cursor isn't in one. */
export function positionLabel(hunks: Hunk[], line: number, lineCount: number): string {
  const i = hunks.findIndex(
    (h) =>
      (line >= h.newStart && line < h.newStart + Math.max(1, h.newLines.length)) || anchorLine(h, lineCount) === line,
  )
  const n = hunks.length
  return i >= 0 ? `Change ${i + 1} of ${n}` : `${n} change${n === 1 ? '' : 's'}`
}

export interface NavFile {
  key: string
  /** Lines of its changes, in order; empty for a file that has no line view (deleted, binary). */
  lines: number[]
}

export interface NavTarget {
  key: string
  line: number
}

/** The next (or previous) change after the cursor, across files in order, wrapping around. */
export function nextTarget(files: NavFile[], current: NavTarget | null, dir: 1 | -1): NavTarget | null {
  const all: NavTarget[] = []
  for (const f of files) {
    if (!f.lines.length) all.push({ key: f.key, line: 0 })
    for (const line of f.lines) all.push({ key: f.key, line })
  }
  if (!all.length) return null
  const order = (t: NavTarget) => files.findIndex((f) => f.key === t.key)
  if (!current) return dir === 1 ? all[0]! : all[all.length - 1]!
  const cf = files.findIndex((f) => f.key === current.key)
  const cmp = (t: NavTarget) => order(t) - cf || t.line - current.line
  if (dir === 1) return all.find((t) => (cf < 0 ? false : cmp(t) > 0)) ?? all[0]!
  for (let i = all.length - 1; i >= 0; i--) if (cf >= 0 && cmp(all[i]!) < 0) return all[i]!
  return all[all.length - 1]!
}

/** The next (or previous) file to review after `current`, wrapping; the first (or last) when current isn't one of them. */
export function nextFile(keys: string[], current: string | undefined, dir: 1 | -1): string | undefined {
  if (!keys.length) return undefined
  const i = current === undefined ? -1 : keys.indexOf(current)
  if (i < 0) return dir === 1 ? keys[0] : keys[keys.length - 1]
  return keys[(i + dir + keys.length) % keys.length]
}

/** "File 2 of 3", or "3 files to review" when the current file isn't one of them. */
export function fileLabel(keys: string[], current: string | undefined): string {
  const i = current === undefined ? -1 : keys.indexOf(current)
  return i >= 0 ? `File ${i + 1} of ${keys.length}` : `${keys.length} file${keys.length === 1 ? '' : 's'} to review`
}

/** Pending files to step through: paused worktrees are left out, except `current` (the one you're reviewing). */
export function reviewable<T extends { root: string }>(files: T[], paused: ReadonlySet<string>, current?: string): T[] {
  return files.filter((f) => !paused.has(f.root) || f.root === current)
}

/** Files waiting per worktree (not paused), in order, and how many worktrees with files waiting are paused. */
export function waitingByRoot(
  files: Array<{ root: string }>,
  paused: ReadonlySet<string>,
): { roots: Array<[string, number]>; paused: number } {
  const counts = new Map<string, number>()
  const off = new Set<string>()
  for (const f of files)
    if (paused.has(f.root)) off.add(f.root)
    else counts.set(f.root, (counts.get(f.root) ?? 0) + 1)
  return { roots: [...counts], paused: off.size }
}

/** The paused list (paused.json) as written: worktree paths; anything else is dropped. */
export function parsePaused(text: string | null): string[] {
  try {
    const v: unknown = JSON.parse(text ?? '[]')
    return Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string'))] : []
  } catch {
    return []
  }
}

/** The paused list with `roots` paused (on) or resumed (off). */
export function withPaused(list: string[], roots: string[], on: boolean): string[] {
  const out = new Set(list)
  for (const r of roots) {
    if (on) out.add(r)
    else out.delete(r)
  }
  return [...out]
}
