import { readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import { joinLines, splitLines } from '../../src/core/text'
import { Git } from '../../src/git/git'
import { acceptFile, acceptHunk, rejectFile, rejectHunk } from '../../src/review/actions'
import type { Doc } from '../../src/review/types'
import { makeRepo } from '../helpers'

/** A document backed by a file on disk, like an open editor. */
function fakeDoc(file: string, dirty = false) {
  let text = readFileSync(file, 'utf8')
  let isDirty = dirty
  let saves = 0
  const doc: Doc & { saves: () => number; set: (s: string) => void } = {
    text: () => text,
    async replaceLines(s, e, lines) {
      const ls = splitLines(text)
      ls.splice(s, e - s, ...lines)
      text = joinLines(ls)
      isDirty = true
    },
    isDirty: () => isDirty,
    async save() {
      writeFileSync(file, text)
      isDirty = false
      saves++
    },
    saves: () => saves,
    set: (s) => {
      text = s
    },
  }
  return doc
}

const BASE = 'a\nb\nc\nd\ne\nf\ng\n'
const CUR = 'A\nb\nc\nD\ne\nf\nG\n'

function setup(base = BASE, cur = CUR) {
  const r = makeRepo({ 'f.txt': base })
  r.write('f.txt', cur)
  const file = path.join(r.root, 'f.txt')
  return { r, file, git: new Git(r.root), hunks: computeHunks(base, cur) }
}

describe('actions', () => {
  it('accept middle hunk stages only it', async () => {
    const { r, file, git, hunks } = setup()
    expect(await acceptHunk(git, 'f.txt', fakeDoc(file), hunks[1]!.id)).toEqual({ ok: true })
    expect(r.git('show', ':f.txt')).toBe('a\nb\nc\nD\ne\nf\ng\n')
    expect(readFileSync(file, 'utf8')).toBe(CUR)
  })

  it('reject middle hunk leaves the others and saves a clean doc', async () => {
    const { r, file, git, hunks } = setup()
    const doc = fakeDoc(file)
    expect(await rejectHunk(git, 'f.txt', doc, hunks[1]!.id)).toEqual({ ok: true })
    expect(readFileSync(file, 'utf8')).toBe('A\nb\nc\nd\ne\nf\nG\n')
    expect(doc.saves()).toBe(1)
    expect(r.git('show', ':f.txt')).toBe(BASE)
  })

  it('reject keeps a dirty doc unsaved', async () => {
    const { file, git, hunks } = setup()
    const doc = fakeDoc(file, true)
    await rejectHunk(git, 'f.txt', doc, hunks[0]!.id)
    expect(doc.saves()).toBe(0)
    expect(doc.text()).toBe('a\nb\nc\nD\ne\nf\nG\n')
  })

  it('stale id is a no-op', async () => {
    const { r, file, git, hunks } = setup()
    const doc = fakeDoc(file)
    doc.set(CUR.replace('D\n', 'DD\n'))
    const out = await acceptHunk(git, 'f.txt', doc, hunks[1]!.id)
    expect(out).toMatchObject({ ok: false, reason: 'moved' })
    expect(r.git('show', ':f.txt')).toBe(BASE)
    expect((await rejectHunk(git, 'f.txt', doc, hunks[1]!.id)).ok).toBe(false)
    expect(doc.text()).toBe(CUR.replace('D\n', 'DD\n'))
  })

  it('accepting hunks in sequence by id', async () => {
    const { r, file, git, hunks } = setup()
    const doc = fakeDoc(file)
    const results = await Promise.all(hunks.map((h) => acceptHunk(git, 'f.txt', doc, h.id)))
    expect(results.every((x) => x.ok)).toBe(true)
    expect(r.git('show', ':f.txt')).toBe(CUR)
  })

  it('CRLF file accept and reject are byte-exact', async () => {
    const base = 'a\r\nb\r\nc\r\nd'
    const cur = 'a\r\nB\r\nc\r\nd\r\ne'
    const { r, file, git, hunks } = setup(base, cur)
    const doc = fakeDoc(file)
    await acceptHunk(git, 'f.txt', doc, hunks[0]!.id)
    expect(r.git('show', ':f.txt')).toBe('a\r\nB\r\nc\r\nd')
    await rejectHunk(git, 'f.txt', doc, hunks[1]!.id)
    expect(readFileSync(file, 'utf8')).toBe('a\r\nB\r\nc\r\nd')
  })

  it('new file: accept stages it, reject asks the caller to delete', async () => {
    const r = makeRepo({ 'x.txt': 'x\n' })
    r.write('n.txt', 'hello\n')
    const git = new Git(r.root)
    expect(await rejectFile(git, 'n.txt')).toEqual({ ok: true, deleteFile: true })
    await acceptFile(git, 'n.txt')
    expect(r.git('show', ':n.txt')).toBe('hello\n')
  })

  it('reject file restores the index; accept file of a deleted file stages the deletion', async () => {
    const { r, file, git } = setup()
    const doc = fakeDoc(file)
    await rejectFile(git, 'f.txt', doc)
    expect(readFileSync(file, 'utf8')).toBe(BASE)
    r.git('rm', '-q', '--cached', 'f.txt')
    r.git('reset', '-q')
    expect(r.git('status', '--porcelain')).toBe('')
    const fs = await import('node:fs')
    fs.rmSync(file)
    await acceptFile(git, 'f.txt')
    expect(r.git('status', '--porcelain')).toBe('D  f.txt\n')
  })
})
