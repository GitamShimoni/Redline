// Why changes were rejected, counted per repository, so a reason that keeps coming back can become a rule
// for Claude (a line in CLAUDE.md or REVIEW.md). Pure except readReasons / writeReasons.
import * as path from 'node:path'
import { WT_FILES } from '../../claude-plugin/hooks/lib/paths.js'
import { parseJson } from '../../claude-plugin/hooks/lib/jsonl.js'
import { readText, writeAtomic } from './files'

export interface Reason {
  /** As the user last typed it. */
  text: string
  count: number
  /** Repo-relative files it was given for, newest last, at most 10. */
  files: string[]
  /** ISO time it was last given. */
  last: string
  /** Made a rule already, or the user asked not to be offered it again. */
  state?: 'added' | 'dismissed'
}

export type Reasons = Record<string, Reason>

/** A reason offered as a rule once it was given this many times. */
export const RULE_AFTER = 3

export const RULES_HEADING = '## Review rules (from Redline)'

/** The same reason typed twice matches: case, spacing and closing punctuation don't count. */
export function reasonKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?]+$/, '')
    .trim()
}

export function addReason(all: Reasons, text: string, rel: string, now: Date): Reasons {
  const key = reasonKey(text)
  if (!key) return all
  const old = all[key]
  const files = [...(old?.files ?? []).filter((f) => f !== rel), rel].slice(-10)
  return {
    ...all,
    [key]: { ...old, text: text.trim(), count: (old?.count ?? 0) + 1, files, last: now.toISOString() },
  }
}

/** Reasons given often enough to offer as a rule, most given first. */
export function suggestions(all: Reasons, min = RULE_AFTER): Reason[] {
  return Object.values(all)
    .filter((r) => r.count >= min && !r.state)
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last))
}

/** Reasons to pick from when rejecting, most given first. */
export function recentReasons(all: Reasons, max = 8): Reason[] {
  return Object.values(all)
    .filter((r) => r.state !== 'dismissed')
    .sort((a, b) => b.count - a.count || b.last.localeCompare(a.last))
    .slice(0, max)
}

export function markReason(all: Reasons, text: string, state: 'added' | 'dismissed'): Reasons {
  const key = reasonKey(text)
  return all[key] ? { ...all, [key]: { ...all[key], state } } : all
}

/** The rule as one bullet: the reason as written, starting with a capital and ending with a full stop. */
export function ruleLine(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ')
  const body = t.charAt(0).toUpperCase() + t.slice(1)
  return '- ' + (/[.!?]$/.test(body) ? body : body + '.')
}

/**
 * The file's text with the rule added under Redline's heading (made at the end when missing).
 * Unchanged when the same rule is already there.
 */
export function withRule(doc: string | null, line: string): string {
  const text = doc ?? ''
  const lines = text.split(/\r?\n/)
  if (lines.some((l) => reasonKey(l.replace(/^\s*-\s*/, '')) === reasonKey(line.replace(/^- /, '')))) return text
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const at = lines.findIndex((l) => l.trim() === RULES_HEADING)
  if (at === -1) {
    const body = text.replace(/\s+$/, '')
    return (body ? body + eol + eol : '') + RULES_HEADING + eol + eol + line + eol
  }
  // After the section's last bullet (the section ends at the next heading)
  let end = at + 1
  for (let i = at + 1; i < lines.length && !/^#{1,6}\s/.test(lines[i]!); i++) if (lines[i]!.trim()) end = i + 1
  if (end === at + 1) {
    lines.splice(at + 1, 0, '', line)
  } else lines.splice(end, 0, line)
  return lines.join(eol)
}

export async function readReasons(irDir: string): Promise<Reasons> {
  return parseJson(await readText(path.join(irDir, WT_FILES.reasons)), {}) as Reasons
}

export async function writeReasons(irDir: string, all: Reasons): Promise<void> {
  await writeAtomic(path.join(irDir, WT_FILES.reasons), JSON.stringify(all, null, 1))
}
