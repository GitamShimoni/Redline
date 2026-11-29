// Worktrees and PRs: parsing and status, without running anything.

/** `git worktree list --porcelain` → [{ path, head, branch, detached, prunable, bare }]. */
export function parseWorktreeList(text) {
  const out = []
  let cur = null
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), head: null, branch: null, detached: false, prunable: false, bare: false }
      out.push(cur)
    } else if (!cur) continue
    else if (line.startsWith('HEAD ')) cur.head = line.slice(5)
    else if (line.startsWith('branch ')) cur.branch = line.slice(7).replace(/^refs\/heads\//, '')
    else if (line === 'detached') cur.detached = true
    else if (line === 'bare') cur.bare = true
    else if (line.startsWith('prunable')) cur.prunable = true
  }
  return out
}

/**
 * One label per worktree, most important first:
 * missing > merged > closed > dirty > unpushed > pr > none.
 * info: { prunable, pr?: { state, number }, dirty, unpushed }
 */
export function worktreeStatus(info) {
  if (info.prunable) return { kind: 'missing', label: 'missing folder' }
  const pr = info.pr
  if (pr && pr.state === 'MERGED') return { kind: 'merged', label: 'merged ✓', number: pr.number }
  if (pr && pr.state === 'CLOSED') return { kind: 'closed', label: 'closed', number: pr.number }
  if (info.dirty) return { kind: 'dirty', label: 'dirty' }
  if (info.unpushed) return { kind: 'unpushed', label: 'unpushed' }
  if (pr && pr.state === 'OPEN') return { kind: 'open', label: 'PR open #' + pr.number, number: pr.number }
  return { kind: 'none', label: 'no PR' }
}

/** Cleanup is offered only for these, and only when clean and pushed. */
export function cleanable(status) {
  return status.kind === 'merged' || status.kind === 'closed' || status.kind === 'missing'
}

/** The newest PR per head branch, always preferring an OPEN PR over an older merged/closed one with the same branch name. */
export function prByBranch(prs) {
  const map = new Map()
  for (const p of prs || []) {
    const prev = map.get(p.headRefName)
    if (!prev) {
      map.set(p.headRefName, p)
      continue
    }
    const pOpen = p.state === 'OPEN'
    const prevOpen = prev.state === 'OPEN'
    if (pOpen !== prevOpen) {
      if (pOpen) map.set(p.headRefName, p)
    } else if ((p.updatedAt || '') > (prev.updatedAt || '')) {
      map.set(p.headRefName, p)
    }
  }
  return map
}

export function groupPrs(prs) {
  const g = { main: [], staging: [], other: [] }
  for (const p of prs || []) {
    const base = p.baseRefName
    if (base === 'main' || base === 'master') g.main.push(p)
    else if (base === 'staging' || base === 'develop' || base === 'dev') g.staging.push(p)
    else g.other.push(p)
  }
  return g
}

export function defaultBase(name) {
  return /(^|[-_/])(staging|stg|develop|dev)$/i.test(String(name || '')) ? 'staging' : 'main'
}

/** Checks rollup → '✓ checks' / '✗ checks' / '… checks' / ''. */
export function checksLabel(rollup) {
  if (!Array.isArray(rollup) || !rollup.length) return ''
  const states = rollup.map((c) => (c.conclusion || c.state || c.status || '').toUpperCase())
  if (states.some((s) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED'].includes(s)))
    return '✗ checks'
  if (states.some((s) => ['PENDING', 'IN_PROGRESS', 'QUEUED', 'EXPECTED', ''].includes(s))) return '… checks'
  return '✓ checks'
}
