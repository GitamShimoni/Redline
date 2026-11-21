/**
 * Text is handled as a list of lines that keep their own terminators ("a\n", "b\r\n", "c").
 * Joining them gives back the exact bytes, so CRLF, mixed endings and a missing final
 * newline all survive accept and reject.
 */
export function splitLines(s: string): string[] {
  const out: string[] = []
  let start = 0
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) === 10) {
      out.push(s.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < s.length) out.push(s.slice(start))
  return out
}

export function joinLines(lines: readonly string[]): string {
  return lines.join('')
}

/** A line without its terminator, for display and word diffs. */
export function stripEol(line: string): string {
  return line.replace(/\r?\n$/, '')
}
