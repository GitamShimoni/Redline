// Messages from the editor to the Claude session that owns a worktree.
// inbox.jsonl: { id, ts, kind: 'fix' | 'pr' | 'note', text, file?, lines?, base?, threadId? }
// outbox.jsonl: { id, ts, status: 'sent' | 'noted' }

export function undelivered(inbox, outbox) {
  const done = new Set(outbox.map((o) => o.id))
  return inbox.filter((m) => m && m.id && !done.has(m.id))
}

/** The prompt a fix or PR message becomes when it is submitted to the session. */
export function messagePrompt(m) {
  if (m.kind === 'fix') {
    const where = m.file ? `\`${m.file}\`` + (m.lines ? ` lines ${m.lines}` : '') : 'the code'
    return (
      `Fix requested in the editor (Inline Review) for ${where}:\n\n${m.text}\n\n` +
      `Change only what's needed for this. Don't stage or commit; the result will be reviewed in the editor.`
    )
  }
  if (m.kind === 'pr') {
    return (
      `All changes in the worktree \`${m.worktree}\` are reviewed and staged in the editor (Inline Review). ` +
      `Commit the staged changes there (don't add or stage anything else), push the branch, and open a PR to \`${m.base}\` with gh. ` +
      `Write the PR title and description from the task's context.` +
      (m.text ? `\n\nNote from the user: ${m.text}` : '')
    )
  }
  return m.text || ''
}

/** Rejected changes, as context added to the user's next message. */
export function notesContext(notes) {
  if (!notes.length) return ''
  return (
    'Inline Review: the user rejected these changes in their editor. Do not redo them unless asked:\n- ' +
    notes.map((n) => n.text).join('\n- ')
  )
}
