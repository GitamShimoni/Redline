import { describe, expect, it } from 'vitest'
import { applyHunkToBase, computeHunks, revertEdit } from '../../src/core/hunks'
import { joinLines, splitLines } from '../../src/core/text'
import { wordDiff } from '../../src/core/words'

const L = (...xs: string[]) => xs.map((x) => x + '\n').join('')

describe('text', () => {
  it('split/join round-trips', () => {
    for (const s of ['a\nb', 'a\r\nb\r\n', '', '\n', 'x\r\ny\nz']) expect(joinLines(splitLines(s))).toBe(s)
  })
})

describe('computeHunks', () => {
  it('finds a modify and an add', () => {
    const hs = computeHunks(L('a', 'b', 'c', 'd'), L('a', 'B', 'c', 'e', 'd'))
    expect(hs.map((h) => [h.kind, h.oldStart, h.newStart])).toEqual([
      ['modify', 1, 1],
      ['add', 3, 3],
    ])
  })
  it('handles delete at end and add at start', () => {
    expect(computeHunks(L('a', 'b'), L('a'))[0]).toMatchObject({ kind: 'delete', oldStart: 1, newStart: 1 })
    expect(computeHunks(L('a'), L('z', 'a'))[0]).toMatchObject({ kind: 'add', oldStart: 0, newStart: 0 })
  })
  it('ids ignore line numbers', () => {
    const base = L('a', 'b', 'c')
    const id1 = computeHunks(base, L('a', 'B', 'c'))[0]!.id
    const shifted = L('1', '2', '3', '4', '5')
    const id2 = computeHunks(shifted + base, shifted + L('a', 'B', 'c'))[0]!.id
    expect(id1).toBe(id2)
  })
  it('duplicate hunks get distinct ids', () => {
    const block = L('k', 'x', 'k')
    const hs = computeHunks(block + block + block, L('k', 'y', 'k').repeat(3))
    expect(hs).toHaveLength(3)
    expect(new Set(hs.map((h) => h.id)).size).toBe(3)
  })
})

// Seeded random edits, including CRLF and missing final newlines
function rng(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
}
function randomCase(r: () => number): [string, string] {
  const eol = r() < 0.3 ? '\r\n' : '\n'
  const n = Math.floor(r() * 12)
  const base = Array.from({ length: n }, () => 'l' + Math.floor(r() * 5))
  const cur = [...base]
  for (let k = Math.floor(r() * 5); k > 0; k--) {
    const at = Math.floor(r() * (cur.length + 1))
    const op = r()
    if (op < 0.33) cur.splice(at, 0, 'n' + Math.floor(r() * 5))
    else if (op < 0.66) cur.splice(at, 1)
    else if (at < cur.length) cur[at] = 'm' + Math.floor(r() * 5)
  }
  const join = (xs: string[]) => xs.join(eol) + (xs.length && r() < 0.7 ? eol : '')
  return [join(base), join(cur)]
}

describe('round trips (property)', () => {
  it('accepting every hunk one by one gives the current text', () => {
    const r = rng(7)
    for (let i = 0; i < 300; i++) {
      const [base, cur] = randomCase(r)
      let b = base
      for (let guard = 0; guard < 50; guard++) {
        const hs = computeHunks(b, cur)
        if (!hs.length) break
        b = applyHunkToBase(b, hs[Math.floor(r() * hs.length)]!)
      }
      expect(b).toBe(cur)
    }
  })
  it('rejecting every hunk bottom-up gives the base', () => {
    const r = rng(11)
    for (let i = 0; i < 300; i++) {
      const [base, cur] = randomCase(r)
      const lines = splitLines(cur)
      for (const h of computeHunks(base, cur).reverse()) {
        const e = revertEdit(h)
        lines.splice(e.startLine, e.endLineExclusive - e.startLine, ...e.lines)
      }
      expect(joinLines(lines)).toBe(base)
    }
  })
})

describe('wordDiff', () => {
  it('marks the changed word', () => {
    expect(wordDiff('return 1\n', 'return 2\n')).toEqual([{ start: 7, end: 8 }])
  })
  it('is empty when only removed', () => {
    expect(wordDiff('a b', 'a')).toEqual([])
  })
})
