import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import type { Block } from '../../src/review/blocks'
import { blockKey, reviewTree } from '../../src/ui/reviewTree'

const L = (...xs: string[]) => xs.map((x) => x + '\n').join('')
const [h1, h2] = computeHunks(L('a', 'b', 'c', 'd'), L('A', 'b', 'c', 'console.log(1)'))
const block = (over: Partial<Block>): Block => ({
  root: '/wt/x',
  fsPath: '/wt/x/a.ts',
  rel: 'a.ts',
  hunk: h1!,
  kind: 'change',
  added: 1,
  removed: 1,
  sessionId: 'S1',
  flags: [],
  risk: 'low',
  ...over,
})

describe('review tree', () => {
  it('says clearly when nothing is left, and offers PRs', () => {
    const t = reviewTree({
      blocks: [],
      worktrees: [{ root: '/wt/x', repoName: 'repo', label: '🟦 x' }],
      sessions: [],
      readyForPr: ['/wt/x'],
    })
    expect(t.total).toBe(0)
    expect(t.message).toContain('Nothing left to review')
    expect(t.nodes.map((n) => n.label)).toEqual(['✓ Nothing left to review', '🟦 x is ready'])
  })
  it('groups repo → worktree → session → file → change, with counts and who wrote what', () => {
    const blocks = [
      block({}),
      block({
        hunk: h2!,
        sessionId: 'S1',
        flags: [{ kind: 'debug', line: 3, text: 'console.log(1)' }],
        risk: 'medium',
      }),
      block({ fsPath: '/wt/x/b.ts', rel: 'b.ts', sessionId: 'S2' }),
      block({ fsPath: '/wt/x/c.ts', rel: 'c.ts', sessionId: null }),
    ]
    const t = reviewTree({
      blocks,
      worktrees: [{ root: '/wt/x', repoName: 'repo', label: '🟦 x' }],
      sessions: [
        { sessionId: 'S1', title: 'add the kling provider', state: 'busy', ctx: 61 },
        { sessionId: 'S2', title: 'fix staging seed', state: 'idle', ctx: null },
      ],
      current: blockKey(blocks[1]!),
      readyForPr: [],
    })
    expect(t.message).toBe('4 changes left to review in 3 files')
    // one worktree in the repo: the worktree is the top row
    const wt = t.nodes[0]!
    expect([wt.label, wt.description]).toEqual(['🟦 x', '4 changes in 3 files'])
    const sessions = wt.children!
    expect(sessions.map((s) => [s.label, s.description])).toEqual([
      ['add the kling provider', '▶ reviewing · ● working · 2 changes · ctx 61%'],
      ['fix staging seed', 'idle · 1 change'],
      ['Other changes', '1 change'],
    ])
    const file = sessions[0]!.children![0]!
    expect([file.label, file.description, file.resourceUri]).toEqual([
      'a.ts',
      '+2 −2  2 changes  ⚠ check',
      '/wt/x/a.ts',
    ])
    expect(file.children!.map((b) => [b.label, b.description, b.icon])).toEqual([
      ['A', 'L1  +1 −1', 'diff-modified'],
      ['console.log(1)', 'L4  +1 −1  ⚠ check  ⚑ debug output', 'debug-stackframe'],
    ])
    expect(file.children![1]!.command).toEqual({ command: 'redline.openBlock', args: ['/wt/x/a.ts', h2!.id] })
  })
  it('marks a paused worktree, with resume instead of pause, collapsed', () => {
    const t = reviewTree({
      blocks: [block({})],
      worktrees: [{ root: '/wt/x', repoName: 'repo', label: '🟦 x', paused: true }],
      sessions: [],
      readyForPr: [],
    })
    const wt = t.nodes[0]!
    expect([wt.description, wt.contextValue, wt.icon, wt.expanded]).toEqual([
      '⏸ paused · 1 change',
      'worktree-paused',
      'debug-pause',
      false,
    ])
  })
})
