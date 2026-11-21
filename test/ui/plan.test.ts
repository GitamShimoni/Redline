import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import { hoverMarkdown, nextTarget, planDecorations } from '../../src/ui/plan'

const L = (...xs: string[]) => xs.map((x) => x + '\n').join('')

describe('planDecorations', () => {
  it('a one-line edit gets a word range and a ghost', () => {
    const hs = computeHunks(L('return 1'), L('return 2'))
    const p = planDecorations(hs, 2, true)
    expect(p.added).toEqual([0])
    expect(p.words).toEqual([{ line: 0, start: 7, end: 8 }])
    expect(p.ghosts).toEqual([{ line: 0, text: '⟵ was: return 1' }])
    expect(p.seams).toEqual([])
  })
  it('cuts long ghosts to 80 characters', () => {
    const long = 'x'.repeat(100)
    const p = planDecorations(computeHunks(L(long), L('y')), 2, true)
    expect(p.ghosts[0]!.text).toBe('⟵ was: ' + 'x'.repeat(79) + '…')
  })
  it('a pure delete gets a seam, clamped at the end', () => {
    expect(planDecorations(computeHunks(L('a', 'b', 'c'), L('a', 'c')), 3, true).seams).toEqual([
      { line: 1, below: false },
    ])
    expect(planDecorations(computeHunks('a\nb', 'a\n'), 2, true).seams).toEqual([{ line: 1, below: false }])
    expect(planDecorations(computeHunks(L('a', 'b'), 'a'), 1, true).seams).toHaveLength(1)
  })
  it('a multi-line modify gets added lines and a seam, no ghost', () => {
    const p = planDecorations(computeHunks(L('a', 'b', 'c'), L('a', 'X', 'Y', 'Z')), 5, true)
    expect(p.added).toEqual([1, 2, 3])
    expect(p.ghosts).toEqual([])
    expect(p.seams).toEqual([{ line: 1, below: false }])
  })
  it('ghost=false shows no ghosts', () => {
    expect(planDecorations(computeHunks(L('a'), L('b')), 2, false).ghosts).toEqual([])
  })
})

describe('hoverMarkdown', () => {
  it('shows a diff block and the four links', () => {
    const h = computeHunks(L('a', 'b', 'c'), L('a', 'B'))[0]!
    const md = hoverMarkdown(h, 'file:///x.ts')
    expect(md).toContain('```diff\n- b\n- c\n+ B\n```')
    expect(md).toContain('**2 lines removed**, 1 added')
    for (const id of ['acceptHunk', 'rejectHunk', 'showInline', 'fullDiff'])
      expect(md).toContain('command:inlineReview.' + id + '?')
    expect(md).toContain(encodeURIComponent(JSON.stringify(['file:///x.ts', h.id])))
  })
  it('caps removed lines at 40', () => {
    const many = Array.from({ length: 50 }, (_, i) => 'l' + i)
    const md = hoverMarkdown(computeHunks(L(...many), '')[0]!, 'u')
    expect(md).toContain('… 10 more')
    expect(md).not.toContain('Show inline](command:inlineReview.acceptHunk')
  })
})

describe('nextTarget', () => {
  const files = [
    { key: 'a', lines: [3, 9] },
    { key: 'b', lines: [] },
    { key: 'c', lines: [1] },
  ]
  it('walks in order and wraps', () => {
    expect(nextTarget(files, null, 1)).toEqual({ key: 'a', line: 3 })
    expect(nextTarget(files, { key: 'a', line: 3 }, 1)).toEqual({ key: 'a', line: 9 })
    expect(nextTarget(files, { key: 'a', line: 9 }, 1)).toEqual({ key: 'b', line: 0 })
    expect(nextTarget(files, { key: 'c', line: 1 }, 1)).toEqual({ key: 'a', line: 3 })
  })
  it('goes back and wraps', () => {
    expect(nextTarget(files, { key: 'a', line: 3 }, -1)).toEqual({ key: 'c', line: 1 })
    expect(nextTarget(files, { key: 'c', line: 1 }, -1)).toEqual({ key: 'b', line: 0 })
  })
  it('from a file with no changes starts at the first', () => {
    expect(nextTarget(files, { key: 'zzz', line: 0 }, 1)).toEqual({ key: 'a', line: 3 })
    expect(nextTarget([], null, 1)).toBeNull()
  })
})
