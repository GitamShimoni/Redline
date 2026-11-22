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
    const repo = t.nodes[0]!
    expect([repo.label, repo.description]).toEqual(['repo', '4 changes · 3 files'])
    const sessions = repo.children![0]!.children!
    expect(sessions.map((s) => [s.label, s.description])).toEqual([
      ['▶ “add the kling provider”', '● working · ctx 61% · 2 changes · 1 file · you are here'],
      ['“fix staging seed”', '○ idle · 1 change · 1 file'],
      ['Not from Claude (your edits, or a tool)', '1 change · 1 file'],
    ])
    const file = sessions[0]!.children![0]!
    expect(file.description).toBe('+2 −2 · 2 changes · medium risk')
    expect(file.children!.map((b) => [b.label, b.description])).toEqual([
      ['L1', '+1 −1 · A'],
      ['▶ L4', '+1 −1 · debug output · console.log(1)'],
    ])
    expect(file.children![1]!.command).toEqual({ command: 'inlineReview.openBlock', args: ['/wt/x/a.ts', h2!.id] })
  })
})
