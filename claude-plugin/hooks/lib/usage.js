// Plan usage and context, from the JSON Claude Code pipes to its status-line command.

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null)

export function snapshotFromStatus(status, now = Date.now()) {
  const s = status && typeof status === 'object' ? status : {}
  const rl = s.rate_limits || {}
  const ws = s.workspace || {}
  return {
    ts: now,
    sessionId: s.session_id || null,
    cwd: s.cwd || ws.current_dir || null,
    worktree: ws.git_worktree || null,
    model: (s.model && (s.model.display_name || s.model.id)) || null,
    contextPct: num(s.context_window && s.context_window.used_percentage),
    fiveHourPct: num(rl.five_hour && rl.five_hour.used_percentage),
    fiveHourResetsAt: num(rl.five_hour && rl.five_hour.resets_at),
    sevenDayPct: num(rl.seven_day && rl.seven_day.used_percentage),
    sevenDayResetsAt: num(rl.seven_day && rl.seven_day.resets_at),
  }
}

export function usageLevel(pct) {
  if (pct == null) return 'none'
  return pct >= 90 ? 'high' : pct >= 70 ? 'warn' : 'ok'
}

const pct = (v) => (v == null ? '—' : Math.round(v) + '%')

/** "5h 34% · wk 12%" from the newest snapshot that has plan numbers. */
export function usageText(snap) {
  if (!snap) return '5h — · wk —'
  return `5h ${pct(snap.fiveHourPct)} · wk ${pct(snap.sevenDayPct)}`
}

/** The newest snapshot with plan numbers (they are account-wide), from several sessions' files. */
export function newestPlanSnapshot(snaps) {
  return (
    snaps.filter((s) => s && (s.fiveHourPct != null || s.sevenDayPct != null)).sort((a, b) => b.ts - a.ts)[0] || null
  )
}
