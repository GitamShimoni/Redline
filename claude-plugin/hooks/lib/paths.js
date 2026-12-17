// Where Redline keeps its shared files. Shared by the Claude Code mod and the editor extension.

/** The user-level folder: one for all repositories. */
export function userDir(home) {
  return String(home).replace(/[\\/]+$/, '') + '/.claude/inline-review'
}

export const FILES = Object.freeze({
  registry: 'registry.json',
  sessions: 'sessions',
  usage: 'usage',
  workspace: 'Review.code-workspace',
  snapshot: 'snapshot.mjs',
  previousStatusLine: 'statusline-previous.json',
  /** The kill switch: while this file exists, Redline is off everywhere (editor and Claude). */
  off: 'off',
  /** Worktree paths whose review you paused in the editor (JSON list): skipped by navigation and the banner. */
  paused: 'paused.json',
  /** The Redline folder (a clone), written by `npm run setup`: where the editor finds updates. */
  source: 'source',
})

/** Files in a worktree's own git dir (`git rev-parse --git-path inline-review/<name>`). */
export const WT_FILES = Object.freeze({
  active: 'active',
  why: 'why.jsonl',
  inbox: 'inbox.jsonl',
  outbox: 'outbox.jsonl',
  threads: 'threads.json',
  stats: 'stats.json',
})

/** A session counts as live when its heartbeat is newer than this. */
export const LIVE_SESSION_MS = 10 * 60 * 1000

/**
 * Git for Windows' sh.exe from the output of `git --exec-path`
 * (C:/Program Files/Git/mingw64/libexec/git-core → C:/Program Files/Git/bin/sh.exe). Null for any other git.
 */
export function gitShell(execPath) {
  const p = String(execPath).trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const m = /^([a-zA-Z]:\/.*)\/[^/]+\/libexec\/git-core$/.exec(p)
  return m ? m[1] + '/bin/sh.exe' : null
}

export function dirname(p) {
  const s = String(p).replace(/[\\/]+$/, '')
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  return i > 0 ? s.slice(0, i) : i === 0 ? '/' : '.'
}

export function basename(p) {
  const s = String(p).replace(/[\\/]+$/, '')
  return s.slice(Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\')) + 1)
}

/** Resolves `p` against `base` unless absolute; collapses . and .. */
export function resolvePath(base, p) {
  const t = String(p).trim()
  const abs = /^([a-zA-Z]:)?[\\/]/.test(t) ? t : String(base).replace(/[\\/]+$/, '') + '/' + t
  const norm = abs.replace(/\\/g, '/')
  const out = []
  for (const part of norm.split('/')) {
    if (part === '..') out.pop()
    else if (part !== '.' && part !== '') out.push(part)
  }
  return (norm.startsWith('/') ? '/' : '') + out.join('/')
}
