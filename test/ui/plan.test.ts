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
  it('shows the label, the buttons, then the removed code', () => {
    const h = computeHunks(L('a', 'b', 'c'), L('a', 'B'))[0]!
    const md = hoverMarkdown(h, 'file:///x.ts', { label: '🟦 be-x' })
    expect(md.split('\n')[0]).toBe('**🟦 be-x** · _2 lines removed, 1 line added_')
    expect(md).toContain('```diff\n- b\n- c\n+ B\n```')
    for (const id of ['acceptHunk', 'rejectHunk', 'ask', 'showInline', 'fullDiff'])
      expect(md).toContain('command:redline.' + id + '?')
    expect(md).toContain(encodeURIComponent(JSON.stringify(['file:///x.ts', h.id])))
  })
  it("shows the request and Claude's reasoning, escaped", () => {
    const h = computeHunks(L('a'), L('a', 'n'))[0]!
    const md = hoverMarkdown(h, 'u', {
      why: { prompt: 'add the [kling] provider', reasoning: 'Registering   it\nnow' },
    })
    expect(md).toContain('**You asked:** "add the \\[kling\\] provider"')
    expect(md).toContain('**Claude:** "Registering it now"')
    expect(md).not.toContain('```')
    expect(hoverMarkdown(h, 'u', { why: null })).toContain('changed outside Claude')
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

import { positionLabel } from '../../src/ui/plan'

describe('positionLabel', () => {
  it('labels the change at the cursor', () => {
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

describe('paused reviews', () => {
  const files = [
    { root: '/a', rel: 'x' },
    { root: '/b', rel: 'y' },
    { root: '/a', rel: 'z' },
    { root: '/c', rel: 'w' },
  ]
  it('skips paused worktrees, except the one you are in', async () => {
    const { reviewable } = await import('../../src/ui/plan')
    expect(reviewable(files, new Set(['/a'])).map((f) => f.rel)).toEqual(['y', 'w'])
    expect(reviewable(files, new Set(['/a']), '/a').map((f) => f.rel)).toEqual(['x', 'y', 'z', 'w'])
    expect(reviewable(files, new Set()).length).toBe(4)
  })
  it('counts files waiting per worktree, and paused worktrees', async () => {
    const { waitingByRoot } = await import('../../src/ui/plan')
    expect(waitingByRoot(files, new Set(['/b', '/gone']))).toEqual({
      roots: [
        ['/a', 2],
        ['/c', 1],
      ],
      paused: 1,
    })
  })
  it('reads and changes the paused list', async () => {
    const { parsePaused, withPaused } = await import('../../src/ui/plan')
    expect(parsePaused(null)).toEqual([])
    expect(parsePaused('{')).toEqual([])
    expect(parsePaused('{"a":1}')).toEqual([])
    expect(parsePaused('["/a", 3, "/a", "/b"]')).toEqual(['/a', '/b'])
    expect(withPaused(['/a'], ['/b', '/a'], true)).toEqual(['/a', '/b'])
    expect(withPaused(['/a', '/b'], ['/a', '/x'], false)).toEqual(['/b'])
  })
})
