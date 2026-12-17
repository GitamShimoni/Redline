import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Git, GitRaw } from '../../src/git/git'
import { makeRepo } from '../helpers'

describe('Git', () => {
  it('readIndex returns the staged text, not the disk', async () => {
    const r = makeRepo({ 'a.txt': 'one\n' })
    r.write('a.txt', 'two\n')
    const e = await new Git(r.root).readIndex('a.txt')
    expect(e).toMatchObject({ text: 'one\n', binary: false, conflict: false, mode: '100644' })
    expect(await new Git(r.root).readIndex('nope.txt')).toBeNull()
  })

  it('writeIndex stages exact bytes and keeps mode 100755', async () => {
    const r = makeRepo({ 'run.sh': 'echo 1\n' })
    chmodSync(path.join(r.root, 'run.sh'), 0o755)
    r.git('add', 'run.sh')
    // Windows has no exec bit on disk: set it in the index, as git does on a checkout from a Unix repo
    r.git('update-index', '--chmod=+x', 'run.sh')
    const g = new Git(r.root)
    await g.writeIndex('run.sh', 'echo 2\nno-eol')
    expect(r.git('show', ':run.sh')).toBe('echo 2\nno-eol')
    expect(r.git('ls-files', '-s', 'run.sh').split(' ')[0]).toBe('100755')
  })

  it('writeIndex respects core.autocrlf', async () => {
    const r = makeRepo({ 'a.txt': 'x\n' })
    r.git('config', 'core.autocrlf', 'true')
    await new Git(r.root).writeIndex('a.txt', 'x\r\ny\r\n')
    expect(r.git('cat-file', '-p', r.git('ls-files', '-s', 'a.txt').split(' ')[1]!)).toBe('x\ny\n')
    const e = await new Git(r.root).readIndex('a.txt')
    expect(e!.text).toBe('x\r\ny\r\n')
  })

  it('flags binary files', async () => {
    const r = makeRepo({ 'b.bin': 'a\0b' })
    expect((await new Git(r.root).readIndex('b.bin'))!.binary).toBe(true)
  })

  it('pending lists modified, added, deleted and conflict', async () => {
    const r = makeRepo({ 'm.txt': '1\n', 'd.txt': 'x\n', 'c.txt': 'base\n' })
    r.git('checkout', '-qb', 'other')
    r.write('c.txt', 'other\n')
    r.git('commit', '-qam', 'o')
    r.git('checkout', '-q', 'main')
    r.write('c.txt', 'mine\n')
    r.git('commit', '-qam', 'm')
    try {
      r.git('merge', '-q', 'other')
    } catch {
      /* conflict expected */
    }
    r.write('m.txt', '1\n2\n')
    rmSync(path.join(r.root, 'd.txt'))
    r.write('n.txt', 'new\n')
    const p = await new Git(r.root).pending()
    expect(p.map((f) => [f.rel, f.status])).toEqual([
      ['c.txt', 'conflict'],
      ['d.txt', 'deleted'],
      ['m.txt', 'modified'],
      ['n.txt', 'added'],
    ])
    expect(p.find((f) => f.rel === 'm.txt')).toMatchObject({ added: 1, removed: 0 })
    expect((await new Git(r.root).readIndex('c.txt'))!.conflict).toBe(true)
  })

  it('pending skips nested repositories and lists only real files', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    r.write('nested/x.txt', 'x\n')
    r.git('-C', 'nested', 'init', '-q')
    r.write('tmp/msg.txt', 'm\n')
    const p = await new Git(r.root).pending()
    expect(p.map((f) => f.rel)).toEqual(['tmp/msg.txt'])
  })

  it('two concurrent writeIndex calls both land', async () => {
    const r = makeRepo({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
    const g = new Git(r.root)
    await Promise.all([g.writeIndex('a.txt', 'A\n'), g.writeIndex('b.txt', 'B\n')])
    expect(r.git('show', ':a.txt')).toBe('A\n')
    expect(r.git('show', ':b.txt')).toBe('B\n')
  })

  it('setActive creates and removes the marker inside .git', async () => {
    const r = makeRepo({ 'a.txt': 'a\n' })
    const g = new Git(r.root)
    expect(await g.isActive()).toBe(false)
    await g.setActive(true)
    expect(existsSync(path.join(r.root, '.git', 'inline-review', 'active'))).toBe(true)
    expect(await g.isActive()).toBe(true)
    await g.setActive(false)
    expect(await g.isActive()).toBe(false)
    expect(r.git('status', '--porcelain')).toBe('')
  })

  it('findRoot returns null outside a repo', async () => {
    expect(await GitRaw.findRoot(mkdtempSync(path.join(tmpdir(), 'nr-')))).toBeNull()
  })
})
