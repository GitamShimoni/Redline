import { describe, expect, it } from 'vitest'
import { prTree, sessionsTree, worktreeTree } from '../../src/ui/sidebarModel'

describe('sidebar trees', () => {
  it('gh failure yields a hint row', () => {
    const t = prTree([
      { repo: '/r', name: 'r', list: { all: [], error: 'Run `gh auth login` to see PRs' }, worktrees: new Map() },
    ])
    expect(t[0]!.children![0]!.label).toBe('Run `gh auth login` to see PRs')
  })
  it('splits open PRs into → main and → staging', () => {
    const pr = (n: number, base: string, state = 'OPEN') => ({
      number: n,
      title: 't' + n,
      url: 'u' + n,
      state,
      headRefName: 'b' + n,
      baseRefName: base,
    })
    const t = prTree([
      {
        repo: '/r',
        name: 'r',
        list: { all: [pr(1, 'main'), pr(2, 'staging'), pr(3, 'staging'), pr(4, 'main', 'MERGED')] as never },
        worktrees: new Map([['b2', '/wt/b2']]),
      },
    ])
    const groups = t[0]!.children!
    expect(groups.map((g) => [g.label, g.description])).toEqual([
      ['→ main', '1'],
      ['→ staging', '2'],
    ])
    expect(groups[1]!.children![0]!.contextValue).toBe('pr-with-worktree')
  })
  it('sessions show files, context and state', () => {
    const t = sessionsTree([
      {
        root: '/w',
        label: '🟦 w',
        files: [{ rel: 'a.ts', fsPath: '/w/a.ts', status: 'modified', added: 2, removed: 1 }],
        ctx: 61.4,
        state: 'idle',
        stats: { accepted: 3 },
      },
    ])
    expect(t[0]!.description).toBe('1 file · ctx 61% · idle')
    expect(t[0]!.children![0]!.description).toBe('+2 −1')
    expect(t[0]!.children![1]!.label).toContain('3 accepted')
    expect(sessionsTree([])[0]!.label).toBe('No worktree under review')
  })
  it('worktrees show status and how many can be cleaned', () => {
    const row = (p: string, kind: string, extra = {}) => ({
      path: p,
      branch: 'b',
      main: false,
      missing: kind === 'missing',
      dirty: false,
      unpushed: false,
      status: { kind, label: kind },
      ...extra,
    })
    const rows = [
      row('/r', 'none', { main: true }),
      row('/w/a', 'merged'),
      row('/w/b', 'dirty'),
      row('/w/c', 'missing'),
    ]
    const t = worktreeTree([{ repo: '/r', name: 'r', rows: rows as never }], (r) =>
      ['merged', 'missing'].includes(r.status.kind),
    )
    expect(t[0]!.description).toBe('2 to clean up')
    expect(t[0]!.children!.map((c) => c.contextValue)).toEqual(['wt-cleanable', 'wt', 'wt-cleanable'])
  })
})
