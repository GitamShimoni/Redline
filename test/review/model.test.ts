import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ReviewModel } from '../../src/review/model'
import { makeRepo } from '../helpers'

const MB = 1024 * 1024

describe('ReviewModel', () => {
  it('inactive repo yields no reviews', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    r.write('a.txt', 'b\n')
    const m = new ReviewModel()
    await m.addRepo(r.root)
    expect(m.pendingFiles()).toEqual([])
    expect(await m.review(path.join(r.root, 'a.txt'), 'b\n', MB)).toBeUndefined()
    expect(r.git('status', '--porcelain')).toBe(' M a.txt\n')
  })

  it('start stages everything and activates', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    r.write('a.txt', 'b\n')
    r.write('n.txt', 'n\n')
    const m = new ReviewModel()
    await m.addRepo(r.root)
    await m.start(r.root)
    expect(m.isActive(r.root)).toBe(true)
    expect(m.pendingFiles()).toEqual([])
    r.write('a.txt', 'c\n')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles().map((f) => f.rel)).toEqual(['a.txt'])
    const rev = await m.review(path.join(r.root, 'a.txt'), 'c\n', MB)
    expect(rev).toMatchObject({ status: 'modified', rel: 'a.txt' })
    expect(rev!.hunks).toHaveLength(1)
  })

  it('stop keeps git untouched', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    const m = new ReviewModel()
    await m.addRepo(r.root)
    await m.start(r.root)
    r.write('a.txt', 'z\n')
    await m.stop(r.root)
    expect(m.isActive(r.root)).toBe(false)
    expect(r.git('status', '--porcelain')).toBe(' M a.txt\n')
  })

  it('refresh after an external git add drops the file', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    const m = new ReviewModel()
    await m.addRepo(r.root)
    await m.start(r.root)
    r.write('a.txt', 'z\n')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toHaveLength(1)
    r.git('add', 'a.txt')
    await m.refreshRepo(r.root)
    expect(m.pendingFiles()).toHaveLength(0)
    expect((await m.review(path.join(r.root, 'a.txt'), 'z\n', MB))!.status).toBe('clean')
  })

  it('an older refresh never overwrites a newer one', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    const m = new ReviewModel()
    await m.addRepo(r.root)
    await m.start(r.root)
    r.write('tmp.txt', 't\n')
    const older = m.refreshRepo(r.root)
    const fs = await import('node:fs')
    fs.rmSync(path.join(r.root, 'tmp.txt'))
    const newer = m.refreshRepo(r.root)
    await Promise.all([newer, older])
    expect(m.pendingFiles()).toEqual([])
  })

  it('new files are one added change; big files are file-level only', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    const m = new ReviewModel()
    await m.addRepo(r.root)
    await m.start(r.root)
    r.write('n.txt', 'x\ny\n')
    await m.refreshRepo(r.root)
    const rev = await m.review(path.join(r.root, 'n.txt'), 'x\ny\n', MB)
    expect(rev).toMatchObject({ status: 'added' })
    expect(rev!.hunks[0]).toMatchObject({ kind: 'add', newStart: 0 })
    expect((await m.review(path.join(r.root, 'a.txt'), 'x'.repeat(50), 10))!.status).toBe('tooLarge')
  })

  it('locate picks the innermost repo and uses forward slashes', async () => {
    const m = new ReviewModel()
    const r = makeRepo({ 'sub/b.txt': 'b\n' })
    await m.addRepo(r.root)
    expect(m.locate(path.join(r.root, 'sub', 'b.txt'))).toEqual({ root: r.root, rel: 'sub/b.txt' })
    expect(m.locate('/elsewhere/x')).toBeUndefined()
  })
})
