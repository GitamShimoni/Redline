import { describe, expect, it } from 'vitest'
import { flagsFor, riskFor } from '../../src/core/flags'

describe('red flags', () => {
  it('finds secrets, debug output, TODOs, swallowed errors and commented-out code', () => {
    const lines = [
      'const key = "AKIAABCDEFGHIJKLMNOP"',
      '  console.log(user)',
      '  debugger',
      '// TODO: handle retries',
      'try { go() } catch (e) {}',
      '// const old = compute(x);',
      'const apiKey = "sk_live_0123456789abcdefABCD"',
      'const total = sum(items)',
      '// explains why we sum',
    ]
    expect(flagsFor(lines, 10).map((f) => [f.kind, f.line])).toEqual([
      ['secret', 10],
      ['debug', 11],
      ['debug', 12],
      ['todo', 13],
      ['swallowed', 14],
      ['commented', 15],
      ['secret', 16],
    ])
  })
  it('rates risk', () => {
    expect(riskFor('src/a.ts', 2, 0, [])).toBe('low')
    expect(riskFor('src/auth/login.ts', 2, 0, [])).toBe('high')
    expect(riskFor('db/migrations/001.sql', 2, 0, [])).toBe('high')
    expect(riskFor('src/a.ts', 2, 0, [{ kind: 'secret', line: 0, text: '' }])).toBe('high')
    expect(riskFor('src/a.ts', 2, 0, [{ kind: 'debug', line: 0, text: '' }])).toBe('medium')
    expect(riskFor('src/a.ts', 20, 15, [])).toBe('medium')
    expect(riskFor('src/a.ts', 1, 45, [])).toBe('high')
    expect(riskFor('src/tokenizer.ts', 1, 0, [])).toBe('low')
  })
})
