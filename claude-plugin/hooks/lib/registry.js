import { assignColor } from './colors.js'
import { parseJson } from './jsonl.js'

/**
 * The registry of worktrees under review: { worktrees: Entry[] }, Entry =
 * { path, repoRoot, repoName, name, branch, color, sessionId?, addedAt, prUrl? }.
 * Both the mod and the extension write it; each re-reads, changes its entries, and writes atomically.
 */
export function parseRegistry(text) {
  const r = parseJson(text, {})
  return { worktrees: Array.isArray(r.worktrees) ? r.worktrees.filter((w) => w && typeof w.path === 'string') : [] }
}

/** Adds or updates one worktree, keeping every other entry and the existing color. */
export function upsertWorktree(reg, entry) {
  const list = reg.worktrees.slice()
  const i = list.findIndex((w) => w.path === entry.path)
  const sessions = (old, add) => [
    ...new Set([...(old || []), ...(add || []), ...(entry.sessionId ? [entry.sessionId] : [])]),
  ]
  if (i >= 0) {
    list[i] = {
      ...list[i],
      ...entry,
      color: list[i].color || entry.color,
      sessions: sessions(list[i].sessions, entry.sessions),
    }
  } else {
    const color =
      entry.color ||
      assignColor(
        entry.path,
        list.map((w) => w.color),
      )
    list.push({ addedAt: Date.now(), ...entry, color, sessions: sessions([], entry.sessions) })
  }
  return { worktrees: list }
}

export function removeWorktree(reg, path) {
  return { worktrees: reg.worktrees.filter((w) => w.path !== path) }
}

export function findWorktree(reg, path) {
  return reg.worktrees.find((w) => w.path === path)
}
