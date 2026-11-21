import { describe, expect, it } from 'vitest'
import { assignColor, PALETTE } from '../../claude-plugin/hooks/lib/colors.js'
import { parseJsonl } from '../../claude-plugin/hooks/lib/jsonl.js'
import { parseRegistry, removeWorktree, upsertWorktree } from '../../claude-plugin/hooks/lib/registry.js'

describe('colors', () => {
  it('assignColor is stable per path', () => {
    expect(assignColor('/a/wt/x')).toBe(assignColor('/a/wt/x'))
  })
  it('moves off used hues and wraps when all are used', () => {
    const first = assignColor('/p')
    const second = assignColor('/p', [first])
    expect(second).not.toBe(first)
    expect(
      assignColor(
        '/p',
        PALETTE.map((c) => c.name),
      ),
    ).toBe(first)
  })
})

describe('jsonl', () => {
  it('skips bad lines', () => {
    expect(parseJsonl('{"a":1}\n{bad\n\n{"b":2}')).toEqual([{ a: 1 }, { b: 2 }])
  })
})

describe('registry', () => {
  it('upsert keeps other entries and the existing color', () => {
    let r = parseRegistry('')
    r = upsertWorktree(r, { path: '/a', name: 'a' })
    r = upsertWorktree(r, { path: '/b', name: 'b' })
    const colorA = r.worktrees[0]!.color
    r = upsertWorktree(r, { path: '/a', name: 'a2', color: 'zzz' })
    expect(r.worktrees).toHaveLength(2)
    expect(r.worktrees[0]).toMatchObject({ name: 'a2', color: colorA })
    expect(r.worktrees[1]!.color).not.toBe(colorA)
  })
  it('remove drops only that path; broken files read as empty', () => {
    const r = upsertWorktree(upsertWorktree(parseRegistry('{'), { path: '/a' }), { path: '/b' })
    expect(removeWorktree(r, '/a').worktrees.map((w: { path: string }) => w.path)).toEqual(['/b'])
  })
})
