/** Parses JSON Lines, skipping lines that don't parse (a write may have been cut). */
export function parseJsonl(text) {
  const out = []
  for (const line of String(text || '').split('\n')) {
    const t = line.trim()
    if (!t) continue
    try {
      const v = JSON.parse(t)
      if (v && typeof v === 'object') out.push(v)
    } catch {
      // a partial line: skip it
    }
  }
  return out
}

export function toJsonl(obj) {
  return JSON.stringify(obj) + '\n'
}

/** Parses JSON, or returns the fallback when the text is empty or broken. */
export function parseJson(text, fallback) {
  try {
    const v = JSON.parse(String(text))
    return v && typeof v === 'object' ? v : fallback
  } catch {
    return fallback
  }
}
