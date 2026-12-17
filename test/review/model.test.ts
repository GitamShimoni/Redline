import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ReviewModel } from '../../src/review/model'
import { makeRepo } from '../helpers'
import { fileKey } from '../../claude-plugin/hooks/lib/paths.js'

const MB = 1024 * 1024

async function withBaseline(files: Record<string, string>) {
  const r = makeRepo(files)
  const m = new ReviewModel()
  await m.addRepo(r.root)
  const bl = (await m.baselines(r.root))!
  return { r, m, bl }
}

describe('ReviewModel on baselines', () => {
  it('your own uncommitted work never shows up: only changes after the baseline', async () => {
    const { r, m, bl } = await withBaseline({ 'a.txt': 'a\n' })
    r.write('a.txt', 'mine\n') // your work in progress
    await bl.add(path.join(r.root, 'a.txt'), 'mine\n', 'S1') // Claude is about to edit
    r.write('a.txt', 'mine\nclaude\n')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles().map((f) => [f.rel, f.added, f.removed])).toEqual([['a.txt', 1, 0]])
    const rev = await m.review(path.join(r.root, 'a.txt'), 'mine\nclaude\n', MB)
    expect(rev!.hunks.map((h) => h.newLines)).toEqual([['claude\n']])
  })

  it('files without a baseline are not under review; files back to their baseline are forgotten', async () => {
    const { r, m, bl } = await withBaseline({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    r.write('b.txt', 'changed by you\n')
    await bl.add(path.join(r.root, 'a.txt'), 'a\n')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toEqual([])
    expect(await bl.entry(path.join(r.root, 'a.txt'))).toBeUndefined()
    expect(await m.review(path.join(r.root, 'b.txt'), 'changed by you\n', MB)).toBeUndefined()
  })

  it('a file back to its baseline keeps it while open in the editor, so Cmd+Z after a reject shows the change again', async () => {
    const { r, m, bl } = await withBaseline({ 'a.txt': 'a\n' })
    const file = path.join(r.root, 'a.txt')
    await bl.add(file, 'a\n')
    m.keepSettled = (p) => fileKey(p) === fileKey(file)
    await m.refreshRepo(r.root)
    expect(await bl.entry(file)).toBeDefined()
    // Cmd+Z puts Claude's line back in the open document
    expect((await m.review(file, 'a\nclaude\n', MB))?.hunks).toHaveLength(1)
    m.keepSettled = () => false // closed
    await m.refreshRepo(r.root)
    expect(await bl.entry(file)).toBeUndefined()
  })

  it('Claude adds and edits, then reverts (git restore, rm): nothing is left to review', async () => {
    const { r, m, bl } = await withBaseline({ 'a.txt': 'a\n' })
    const a = path.join(r.root, 'a.txt')
    const n = path.join(r.root, 'new.txt')
    await bl.add(a, 'a\n')
    r.write('a.txt', 'a\nclaude\n')
    await bl.add(n, null)
    r.write('new.txt', 'n\n')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toHaveLength(2)
    r.git('restore', 'a.txt')
    const fs = await import('node:fs')
    fs.rmSync(n)
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toEqual([])
  })

  it('a worktree folder that was removed is forgotten, not shown as every file deleted', async () => {
    const { r, m, bl } = await withBaseline({ 'a.txt': 'a\n' })
    await bl.add(path.join(r.root, 'a.txt'), 'a\n')
    r.write('a.txt', 'b\n')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toHaveLength(1)
    const fs = await import('node:fs')
    fs.rmSync(r.root, { recursive: true, force: true })
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toEqual([])
    expect(m.roots()).not.toContain(r.root)
  })

  it('new and deleted files', async () => {
    const { r, m, bl } = await withBaseline({ 'gone.txt': 'g\n' })
    await bl.add(path.join(r.root, 'new.txt'), null)
    r.write('new.txt', 'n\n')
    await bl.add(path.join(r.root, 'gone.txt'), 'g\n')
    const fs = await import('node:fs')
    fs.rmSync(path.join(r.root, 'gone.txt'))
    await m.refreshRepo(r.root)
    expect(m.pendingFiles().map((f) => [f.rel, f.status])).toEqual([
      ['gone.txt', 'deleted'],
      ['new.txt', 'added'],
    ])
  })

  it('a deleted file counts its baseline lines as removed', async () => {
    const { r, m, bl } = await withBaseline({ 'gone.txt': 'a\nb\n' })
    await bl.add(path.join(r.root, 'gone.txt'), 'a\nb\n')
    const fs = await import('node:fs')
    fs.rmSync(path.join(r.root, 'gone.txt'))
    await m.refreshRepo(r.root)
    expect(m.pendingFiles().map((f) => [f.rel, f.removed])).toEqual([['gone.txt', 2]])
  })

  it('a file over maxBytes is listed without diffing it', async () => {
    const { r, m, bl } = await withBaseline({ 'big.txt': 'a\n' })
    await bl.add(path.join(r.root, 'big.txt'), 'a\n')
    r.write('big.txt', 'a\nmore\n')
    m.maxBytes = 3
    await m.refreshRepo(r.root)
    expect(m.pendingFiles().map((f) => [f.rel, f.status, f.added, f.removed])).toEqual([['big.txt', 'modified', 0, 0]])
  })

  it('works in a main checkout with no worktree, and stop forgets everything', async () => {
    const { r, m, bl } = await withBaseline({ 'a.txt': 'a\n' })
    await bl.add(path.join(r.root, 'a.txt'), 'a\n')
    r.write('a.txt', 'b\n')
    await m.refreshRepo(r.root)
    expect(m.isActive(r.root)).toBe(true)
    await m.stop(r.root)
    expect(m.pendingFiles()).toEqual([])
    expect(r.git('status', '--porcelain')).toBe(' M a.txt\n')
  })

  it('start with "review uncommitted" turns current changes into reviewable ones', async () => {
    const { r, m } = await withBaseline({ 'a.txt': 'a\n' })
    r.write('a.txt', 'b\n')
    r.write('n.txt', 'n\n')
    await m.start(r.root, true)
    expect(m.pendingFiles().map((f) => [f.rel, f.status])).toEqual([
      ['a.txt', 'modified'],
      ['n.txt', 'added'],
    ])
  })
})
