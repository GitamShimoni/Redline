import { describe, expect, it } from 'vitest'
import { ask, buildAskPrompt } from '../../src/review/ask'

describe('ask', () => {
  it('prompt holds file, lines, diff, why, history and the question', () => {
    const p = buildAskPrompt({
      worktree: 'be-x',
      file: 'src/a.ts',
      lines: '4–6',
      diff: '- old\n+ new',
      why: { prompt: 'add retry', reasoning: 'Wrapping the call' },
      history: [{ who: 'You', text: 'why?' }],
      question: 'why null?',
    })
    for (const s of [
      'be-x',
      'src/a.ts, lines 4–6',
      '- old\n+ new',
      '"add retry"',
      '"Wrapping the call"',
      'You: why?',
      'Question: why null?',
    ])
      expect(p).toContain(s)
  })
  it('explains when claude is not installed', async () => {
    const old = process.env.PATH
    process.env.PATH = '/nonexistent'
    try {
      const r = await ask('q', { worktree: '/tmp' })
      expect(r.ok).toBe(false)
      expect(r.text).toContain("Couldn't run the `claude` command")
    } finally {
      process.env.PATH = old
    }
  })
})
