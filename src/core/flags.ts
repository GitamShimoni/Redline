// Red flags and risk for one change, Overwatch-style. Pure; works on the added lines and the file path.

export type FlagKind = 'secret' | 'debug' | 'todo' | 'swallowed' | 'commented'
export interface Flag {
  kind: FlagKind
  /** 0-based line in the current file */
  line: number
  text: string
}
export type Risk = 'high' | 'medium' | 'low'

export const FLAG_LABEL: Record<FlagKind, string> = {
  secret: 'possible secret',
  debug: 'debug output',
  todo: 'new TODO',
  swallowed: 'error swallowed',
  commented: 'commented-out code',
}

const SECRET = [
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(sk|pk|rk)_(live|test)_[0-9a-zA-Z]{16,}/,
  /\bsk-(?:ant|proj)-[0-9a-zA-Z_-]{20,}/,
  /\bgh[pousr]_[0-9A-Za-z]{30,}/,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}/,
  /\b(api[_-]?key|secret|token|passwd|password|private[_-]?key)\b["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i,
]
const DEBUG = [
  /\bconsole\.(log|debug|trace|dir)\s*\(/,
  /^\s*debugger\s*;?\s*$/,
  /^\s*print\s*\(/,
  /\bpdb\.set_trace\(\)|\bbreakpoint\(\)/,
  /\bSystem\.out\.println\(/,
  /\bvar_dump\(|\bdd\(/,
]
const TODO = /\b(TODO|FIXME|XXX|HACK)\b/
const SWALLOWED = [
  /catch\s*(\([^)]*\))?\s*\{\s*\}/,
  /^\s*except(\s+\w+(\s+as\s+\w+)?)?\s*:\s*pass\b/,
  /\.catch\(\s*\(\s*\)\s*=>\s*\{\s*\}\s*\)/,
]
const COMMENTED_CODE = /^\s*(\/\/|#)\s*(const|let|var|return|if|for|while|function|import|await|def|class)\b.*[;:{(=]/

/** The red flags in a change's added lines. Line scanning is linear (no backtracking-heavy patterns). */
export function flagsFor(addedLines: string[], firstLine: number): Flag[] {
  const out: Flag[] = []
  addedLines.forEach((raw, i) => {
    const l = raw.replace(/\r?\n$/, '')
    if (l.length > 2000) return
    const at = firstLine + i
    const add = (kind: FlagKind) => out.push({ kind, line: at, text: l.trim().slice(0, 120) })
    if (SECRET.some((r) => r.test(l))) add('secret')
    else if (DEBUG.some((r) => r.test(l))) add('debug')
    else if (TODO.test(l)) add('todo')
    else if (SWALLOWED.some((r) => r.test(l))) add('swallowed')
    else if (COMMENTED_CODE.test(l)) add('commented')
  })
  return out
}

const SENSITIVE_PATH =
  /(^|\/)(\.env(\.|$)|.*secret|.*credential|.*passw|id_rsa|id_ed25519|.*\.pem$|.*\.key$|auth|login|session|permission|payment|billing|stripe|checkout|migrations?\/|.*\.sql$|\.github\/workflows\/|dockerfile|docker-compose|terraform|.*\.tf$|k8s|helm|serverless\.ya?ml|package\.json$|.*lock(file)?$)/i

/**
 * Risk of a change: high for possible secrets, sensitive files (auth, payments, migrations, CI, infra,
 * dependencies) or large deletions; medium for other flags or sizeable changes; otherwise low.
 */
export function riskFor(rel: string, added: number, removed: number, flags: Flag[]): Risk {
  if (flags.some((f) => f.kind === 'secret')) return 'high'
  if (SENSITIVE_PATH.test(rel.toLowerCase())) return 'high'
  if (removed >= 40) return 'high'
  if (flags.length || added + removed >= 30) return 'medium'
  return 'low'
}
