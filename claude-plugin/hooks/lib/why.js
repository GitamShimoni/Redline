// Why a line exists: the user's request and Claude's text just before the edit.

/** Claude's last text before the current tool call, from the session's messages (shapes vary by host). */
export function lastAssistantText(msgs) {
  if (!Array.isArray(msgs)) return ''
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i] || {}
    const role = m.role || m.type || (m.message && m.message.role)
    if (role !== 'assistant') continue
    const content = m.content != null ? m.content : m.message ? m.message.content : m.text
    let text = ''
    if (typeof content === 'string') text = content
    else if (Array.isArray(content))
      text = content
        .filter((b) => b && b.type === 'text' && b.text)
        .map((b) => b.text)
        .join('\n')
    if (text.trim()) return text.trim()
  }
  return ''
}

const cap = (s, n) => {
  const t = String(s || '')
  return t.length <= n ? t : t.slice(0, n - 1) + '…'
}

/**
 * @param {{ sessionId?: string | null, file: string, prompt?: string, reasoning?: string, newText?: string | null, via?: string, command?: string, now?: number }} f
 */
export function whyRecord({ sessionId, file, prompt, reasoning, newText, via, command, now }) {
  return {
    ts: now ?? Date.now(),
    sessionId: sessionId || null,
    file,
    prompt: cap(prompt, 1000),
    reasoning: cap(reasoning, 2000),
    ...(newText != null ? { newText: cap(newText, 20000) } : {}),
    ...(via ? { via, command: cap(command, 500) } : {}),
  }
}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim()

/** The record that explains a change: newest containing its added lines, else newest for the file. */
export function matchWhy(records, file, addedLines) {
  const mine = records.filter((r) => r && r.file === file)
  if (!mine.length) return null
  const wanted = addedLines.map(norm).filter((l) => l.length > 2)
  if (wanted.length) {
    for (let i = mine.length - 1; i >= 0; i--) {
      const text = mine[i].newText ? norm(mine[i].newText) : ''
      if (text && wanted.every((l) => text.includes(l))) return mine[i]
    }
    for (let i = mine.length - 1; i >= 0; i--) {
      const text = mine[i].newText ? norm(mine[i].newText) : ''
      if (text && wanted.some((l) => text.includes(l))) return mine[i]
    }
  }
  return mine[mine.length - 1]
}

export function trimRecords(records, max = 2000) {
  return records.length > max ? records.slice(records.length - max) : records
}
