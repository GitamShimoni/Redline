import { describe, expect, it, vi } from 'vitest'
import { ask, buildAskPrompt } from '../../src/review/ask'

// runTool adds the usual install folders back to PATH, so a missing `claude` is simulated here
vi.mock('../../src/review/files', async (orig) => ({
  ...(await orig<typeof import('../../src/review/files')>()),
  runTool: async () => ({ code: -1, stdout: '', stderr: 'spawn claude ENOENT', missing: true }),
}))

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
    // A path that can't exist: emptying PATH isn't enough, the usual install folders are added back
    const r = await ask('q', { worktree: '/tmp', claude: '/nonexistent/claude' })
    expect(r.ok).toBe(false)
    expect(r.text).toContain("Couldn't run the `claude` command")
  })
})
