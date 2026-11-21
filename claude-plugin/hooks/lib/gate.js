// The review gate: git commands that would ship or stage unreviewed changes are held.

const SPLIT = /&&|\|\||;|\||\n|\$\(|`/

/** Words of a shell segment, without quotes; good enough to recognise git invocations. */
function words(segment) {
  return (segment.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^["']|["']$/g, ''))
}

/** Unwraps `bash -c "…"`, `sh -lc '…'`, `env X=1 …`, so the inner command is checked too. */
function expand(cmd) {
  const out = [cmd]
  const re = /\b(?:ba|z)?sh\s+-[a-z]*c\s+("([^"]*)"|'([^']*)')/g
  let m
  while ((m = re.exec(cmd))) out.push(m[2] ?? m[3] ?? '')
  return out.join('\n')
}

/** Strips git's global options (-C dir, -c k=v, --git-dir=…) and returns [subcommand, ...args]. */
function gitArgs(ws) {
  let i = ws.indexOf('git')
  if (i < 0) return null
  i++
  while (i < ws.length && ws[i].startsWith('-')) {
    if (ws[i] === '-C' || ws[i] === '-c') i += 2
    else i++
  }
  return ws.slice(i)
}

/**
 * The held command in a shell command line, or null. Checks every segment of && / ; / | chains and
 * the inside of bash -c strings. Errs toward holding (spec §6.1).
 */
export function heldCommand(cmd) {
  const text = expand(String(cmd || ''))
  for (const seg of text.split(SPLIT)) {
    const ws = words(seg.trim()).filter((w) => !/^[A-Z_][A-Z0-9_]*=/.test(w))
    if (!ws.length) continue
    const gi = ws.indexOf('gh')
    if (gi >= 0 && ws[gi + 1] === 'pr' && ws[gi + 2] === 'create') return 'gh pr create'
    const g = gitArgs(ws)
    if (!g || !g.length) continue
    const [sub, ...rest] = g
    if (sub === 'stash' && ['list', 'show'].includes(rest[0])) continue
    if (['commit', 'push', 'add', 'rm', 'mv', 'stash', 'reset', 'restore', 'update-index'].includes(sub))
      return 'git ' + sub
    if (sub === 'apply' && rest.includes('--cached')) return 'git apply --cached'
    if (sub === 'checkout' && rest.includes('--')) return 'git checkout --'
  }
  // Last resort, erring toward holding: a shipping command hidden in quotes or an odd wrapper
  if (/\bgit\b[^\n]*\b(commit|push)\b/.test(text)) return /\bpush\b/.test(text) ? 'git push' : 'git commit'
  if (/\bgh\s+pr\s+create\b/.test(text)) return 'gh pr create'
  return null
}

/** The directory a command acts in: the last `cd X` before git, or `git -C X`, else cwd. */
export function commandTargetDir(cmd, cwd) {
  const text = expand(String(cmd || ''))
  let dir = null
  for (const seg of text.split(SPLIT)) {
    const ws = words(seg.trim())
    if (ws[0] === 'cd' && ws[1]) dir = join(dir || cwd, ws[1])
    const c = ws.indexOf('-C')
    if (ws.includes('git') && c >= 0 && ws[c + 1]) return join(dir || cwd, ws[c + 1])
  }
  return dir || cwd
}

function join(base, p) {
  if (p.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(p)) return normalize(p)
  if (p.startsWith('~')) return p
  return normalize(String(base).replace(/[\\/]+$/, '') + '/' + p)
}

function normalize(p) {
  const out = []
  for (const part of p.split('/')) {
    if (part === '..') out.pop()
    else if (part !== '.' && part !== '') out.push(part)
  }
  return (p.startsWith('/') ? '/' : '') + out.join('/')
}

export function gateMessage(n, held) {
  return (
    `The user is reviewing changes in this worktree in their editor (${n} file${n === 1 ? '' : 's'} pending), ` +
    `so "${held}" is held. Don't commit, stage, push or open a PR yet, and don't retry this command; ` +
    `carry on with other work or wait. The user will tell you when the changes are accepted.`
  )
}
