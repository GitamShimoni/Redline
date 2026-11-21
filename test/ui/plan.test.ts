import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import { hoverMarkdown, hunkCovers, nextTarget, planDecorations } from '../../src/ui/plan'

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
  it('puts the links first, then the removed code as a diff', () => {
    const h = computeHunks(L('a', 'b', 'c'), L('a', 'B'))[0]!
    const md = hoverMarkdown(h, 'file:///x.ts')
    expect(md.split('\n')[0]).toContain('command:inlineReview.acceptHunk?')
    expect(md).toContain('```diff\n- b\n- c\n+ B\n```')
    expect(md).toContain('_2 lines removed, 1 line added_')
    for (const id of ['acceptHunk', 'rejectHunk', 'showInline', 'fullDiff'])
      expect(md).toContain('command:inlineReview.' + id + '?')
    expect(md).toContain(encodeURIComponent(JSON.stringify(['file:///x.ts', h.id])))
  })
  it('has no code block for added-only changes', () => {
    const md = hoverMarkdown(computeHunks(L('a'), L('a', 'n'))[0]!, 'u')
    expect(md).not.toContain('```')
    expect(md).not.toContain('showInline')
    expect(md).toContain('_1 line added_')
  })
  it('caps removed lines at 40', () => {
    const many = Array.from({ length: 50 }, (_, i) => 'l' + i)
    expect(hoverMarkdown(computeHunks(L(...many), '')[0]!, 'u')).toContain('… 10 more')
  })
})

describe('hunkCovers', () => {
  it('covers the new lines and the removal point', () => {
    const [h] = computeHunks(L('a', 'b'), L('a', 'X', 'Y', 'b'))
    expect([0, 1, 2, 3].map((l) => hunkCovers(h!, l, 5))).toEqual([false, true, true, false])
    const [d] = computeHunks(L('a', 'b', 'c'), L('a', 'c'))
    expect(hunkCovers(d!, 1, 3)).toBe(true)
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

import { pillLine, pillParts, positionLabel } from '../../src/ui/plan'

describe('floating pills', () => {
  it('sit at the end of the last new line, or at the removal point', () => {
    const [h] = computeHunks(L('a', 'b'), L('a', 'X', 'Y', 'b'))
    expect(pillLine(h!, 5)).toBe(2)
    const [d] = computeHunks(L('a', 'b', 'c'), L('a', 'c'))
    expect(pillLine(d!, 3)).toBe(1)
  })
  it('have Accept and Reject with keys, and a removed pill only for removals', () => {
    const [h] = computeHunks(L('a', 'b', 'c'), L('a', 'X'))
    const parts = pillParts(h!, 'u', true)
    expect(parts.filter((p) => p.command).map((p) => [p.command, p.text.trim()])).toEqual([
      ['inlineReview.acceptHunk', '✓ Accept ⌥⌘Y'],
      ['inlineReview.rejectHunk', '✕ Reject ⌥⌘N'],
      ['inlineReview.showInline', '⌄ 2 removed'],
    ])
    expect(parts[0]!.args).toEqual(['u', h!.id])
    const [one] = computeHunks(L('a'), L('b'))
    expect(pillParts(one!, 'u', false).filter((p) => p.command)).toHaveLength(2)
    expect(pillParts(one!, 'u', false)[0]!.text).toContain('Ctrl+Alt+Y')
  })
  it('label the change at the cursor', () => {
    const hs = computeHunks(L('a', 'b', 'c', 'd'), L('A', 'b', 'c', 'D'))
    expect(positionLabel(hs, 3, 5)).toBe('Change 2 of 2')
    expect(positionLabel(hs, 1, 5)).toBe('2 changes')
  })
})

import { fileLabel, nextFile } from '../../src/ui/plan'

describe('file navigation', () => {
  const keys = ['a', 'b', 'c']
  it('moves between files and wraps', () => {
    expect(nextFile(keys, 'a', 1)).toBe('b')
    expect(nextFile(keys, 'c', 1)).toBe('a')
    expect(nextFile(keys, 'a', -1)).toBe('c')
    expect(nextFile(keys, 'zzz', 1)).toBe('a')
    expect(nextFile(keys, undefined, -1)).toBe('c')
    expect(nextFile([], 'a', 1)).toBeUndefined()
  })
  it('labels the position', () => {
    expect(fileLabel(keys, 'b')).toBe('File 2 of 3')
    expect(fileLabel(keys, 'x')).toBe('3 files to review')
    expect(fileLabel(['a'], undefined)).toBe('1 file to review')
  })
})
