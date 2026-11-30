// Pure helpers for the indicator mod: no `$`, so they can be imported and unit-tested.

/**
 * Pending files from `git diff --numstat -z` and `git ls-files --others --exclude-standard -z`.
 * @param {string} numstat
 * @param {string} untracked
 * @returns {{ files: number, added: number, removed: number, first: string | null }}
 */
export function summarize(numstat, untracked) {
  const paths = new Set()
  let added = 0
  let removed = 0
  for (const rec of numstat.split('\0').filter(Boolean)) {
    const [a, r, rel] = rec.split('\t')
    if (!rel) continue
    paths.add(rel)
    if (a !== '-') {
      added += Number(a) || 0
      removed += Number(r) || 0
    }
  }
  for (const rel of untracked.split('\0').filter(Boolean)) paths.add(rel)
  const sorted = [...paths].sort()
  return { files: sorted.length, added, removed, first: sorted[0] ?? null, paths: sorted }
}

/** "◇ 3 files to review · +12 −4" */
export function bandText(s) {
  const lines = s.added || s.removed ? ` · +${s.added} −${s.removed}` : ''
  return `${s.files} file${s.files === 1 ? '' : 's'} to review in your editor${lines}`
}

/** The first changed line (1-based) in `git diff -U0` output, or 1. */
export function firstChangedLine(diffU0) {
  const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/m.exec(diffU0)
  return m ? Math.max(1, Number(m[1])) : 1
}

/**
 * What the person typed: a prompt without the `<system-reminder>` blocks Claude Desktop puts in front of it
 * (an unclosed block runs to the end). Trimmed; '' when nothing else is left.
 * @param {string} text
 */
export function userText(text) {
  return String(text ?? '')
    .replace(/<system-reminder>[\s\S]*?(<\/system-reminder>|$)/g, '')
    .trim()
}

/** Resolves git's --git-path answer (relative to the repo root unless absolute). */
export function resolveGitPath(root, p) {
  const t = p.trim()
  return /^([a-zA-Z]:)?[\\/]/.test(t) ? t : root.replace(/[\\/]+$/, '') + '/' + t
}
