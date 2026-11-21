import { execFileSync } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { listWorktrees, planCleanup, runCleanup, type PrInfo } from '../../src/git/worktrees'
import { makeRepo } from '../helpers'

const pr = (branch: string, state: PrInfo['state'], oid?: string): PrInfo => ({
  number: 1,
  title: 't',
  url: 'u',
  state,
  headRefName: branch,
  baseRefName: 'main',
  headRefOid: oid,
})

describe('worktree cleanup (real git)', () => {
  it('removes a merged clean worktree, skips dirty and unpushed, prunes missing', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    const base = path.dirname(r.root)
    const mk = (n: string) => {
      const p = path.join(base, path.basename(r.root) + '-' + n)
      r.git('worktree', 'add', '-q', p, '-b', n)
      return execFileSync('git', ['-C', p, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
    }
    const clean = mk('clean')
    const dirty = mk('dirty')
    const ahead = mk('ahead')
    const gone = mk('gone')
    writeFileSync(path.join(dirty, 'a.txt'), 'dirty\n')
    const headOf = (p: string) => execFileSync('git', ['-C', p, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const mergedAt = headOf(ahead)
    writeFileSync(path.join(ahead, 'b.txt'), 'b\n')
    execFileSync('git', ['-C', ahead, 'add', '-A'])
    execFileSync('git', ['-C', ahead, 'commit', '-qm', 'after merge'])
    rmSync(gone, { recursive: true, force: true })
    const prs = [
      pr('clean', 'MERGED', headOf(clean)),
      pr('dirty', 'MERGED', headOf(dirty)),
      pr('ahead', 'MERGED', mergedAt),
      pr('gone', 'CLOSED'),
    ]
    const rows = await listWorktrees(r.root, prs)
    expect(rows.find((x) => x.path === gone)!.status.kind).toBe('missing')
    expect(rows.find((x) => x.path === clean)!.status.kind).toBe('merged')
    const plan = planCleanup(rows)
    expect(plan.prune).toBe(true)
    expect(plan.remove.map((x) => x.path)).toEqual([clean])
    expect(plan.skipped.map((x) => [x.row.path, x.reason]).sort()).toEqual(
      [
        [dirty, 'has uncommitted changes'],
        [ahead, 'has commits that were never pushed'],
      ].sort(),
    )
    const res = await runCleanup(r.root, plan)
    expect(res.removed).toEqual([clean])
    expect(existsSync(clean)).toBe(false)
    expect(existsSync(dirty)).toBe(true)
    expect(existsSync(ahead)).toBe(true)
    expect(r.git('worktree', 'list')).not.toContain('-gone')
    expect(r.git('branch', '--list', 'clean')).toBe('')
  })
})
