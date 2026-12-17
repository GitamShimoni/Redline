import { mkdtemp, rm } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  RULES_HEADING,
  addReason,
  markReason,
  readReasons,
  reasonKey,
  recentReasons,
  ruleLine,
  suggestions,
  withRule,
  writeReasons,
  type Reasons,
} from '../../src/review/reasons'

const now = new Date('2026-12-17T10:00:00Z')
const give = (r: Reasons, text: string, n: number, rel = 'a.ts') => {
  for (let i = 0; i < n; i++) r = addReason(r, text, rel, now)
  return r
}

describe('reasons', () => {
  it('counts the same reason however it is typed', () => {
    expect(reasonKey('  No  comments. ')).toBe('no comments')
    let r = addReason({}, 'No comments', 'a.ts', now)
    r = addReason(r, 'no   comments!', 'b.ts', now)
    r = addReason(r, 'no comments', 'a.ts', now)
    expect(Object.keys(r)).toEqual(['no comments'])
    expect(r['no comments']).toMatchObject({ count: 3, files: ['b.ts', 'a.ts'], text: 'no comments' })
  })

  it('ignores an empty reason', () => {
    expect(addReason({}, '  . ', 'a.ts', now)).toEqual({})
  })

  it('suggests a rule only after it was given often enough, and never once handled', () => {
    let r = give({}, 'no comments', 2)
    r = give(r, 'use async/await', 4)
    expect(suggestions(r).map((s) => s.text)).toEqual(['use async/await'])
    r = give(r, 'no comments', 1)
    expect(suggestions(r).map((s) => s.text)).toEqual(['use async/await', 'no comments'])
    r = markReason(r, 'Use async/await', 'added')
    r = markReason(r, 'no comments', 'dismissed')
    expect(suggestions(r)).toEqual([])
    // A dismissed reason isn't offered when rejecting either; one made a rule still is
    expect(recentReasons(r).map((s) => s.text)).toEqual(['use async/await'])
  })

  it('writes the rule as one sentence', () => {
    expect(ruleLine(' no   comments')).toBe('- No comments.')
    expect(ruleLine('Why?')).toBe('- Why?')
  })

  it('adds the rule under its heading, once', () => {
    const fresh = withRule(null, '- No comments.')
    expect(fresh).toBe(`${RULES_HEADING}\n\n- No comments.\n`)
    const doc = '# Project\n\nUse pnpm.\n'
    const one = withRule(doc, '- No comments.')
    expect(one).toBe(`# Project\n\nUse pnpm.\n\n${RULES_HEADING}\n\n- No comments.\n`)
    expect(withRule(one, '- no comments')).toBe(one)
    const two = withRule(one + '\n## Later\n\nText\n', '- Keep imports sorted.')
    expect(two).toBe(
      `# Project\n\nUse pnpm.\n\n${RULES_HEADING}\n\n- No comments.\n- Keep imports sorted.\n\n## Later\n\nText\n`,
    )
  })

  it('keeps Windows line endings', () => {
    expect(withRule('# P\r\n', '- A.')).toBe(`# P\r\n\r\n${RULES_HEADING}\r\n\r\n- A.\r\n`)
  })

  it('reads back what it wrote, and an empty folder as no reasons', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'reasons-'))
    try {
      expect(await readReasons(dir)).toEqual({})
      const r = give({}, 'no comments', 2)
      await writeReasons(dir, r)
      expect(await readReasons(dir)).toEqual(r)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
