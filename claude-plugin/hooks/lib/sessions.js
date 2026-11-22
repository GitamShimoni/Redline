// Which session wrote what, so parallel Claude sessions never collide. Pure.

/** Absolute paths of the files this session edited in a worktree, from its why records. */
export function filesBy(records, sessionId) {
  const out = new Set()
  if (!sessionId) return out
  for (const r of records) if (r && r.sessionId === sessionId && r.file) out.add(r.file)
  return out
}

/** The pending paths (relative to root) that this session wrote. */
export function pendingBy(pendingRel, root, mine) {
  const base = String(root).replace(/[\\/]+$/, '') + '/'
  return pendingRel.filter((rel) => mine.has(base + rel))
}

/** A message from the editor is for this session when addressed to it; unaddressed ones go to the worktree's last owner. */
export function isForMe(msg, me, ownerOfWorktree) {
  if (msg && msg.sessionId) return msg.sessionId === me
  return !!me && ownerOfWorktree === me
}

/** Commands that ship what's staged: held only for this session's own pending changes. */
const SHIPPING = ['git commit', 'git push', 'gh pr create']
export function isShipping(held) {
  return SHIPPING.includes(held)
}

/** The session that wrote most recently in a worktree among those still live, else the newest writer. */
export function newestWriter(records, live) {
  let best = null
  for (const r of records)
    if (r && r.sessionId && (!live || live.has(r.sessionId))) if (!best || r.ts >= best.ts) best = r
  return best ? best.sessionId : null
}
