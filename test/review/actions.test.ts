import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import { joinLines, splitLines } from '../../src/core/text'
import { Git } from '../../src/git/git'
import { acceptFile, acceptHunk, rejectFile, rejectHunk, type Ctx } from '../../src/review/actions'
import { Baselines } from '../../src/review/baselines'
import { beforeText, list, markUndone, prune, record } from '../../src/review/history'
import type { Doc } from '../../src/review/types'
import { makeRepo } from '../helpers'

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
    set: (s) => (text = s),
  }
  return doc
}

const BASE = 'a\nb\nc\nd\ne\nf\ng\n'
const CUR = 'A\nb\nc\nD\ne\nf\nG\n'

async function setup(base = BASE, cur = CUR, stage = true) {
  const r = makeRepo({ 'f.txt': base })
  const git = new Git(r.root)
  const irDir = await git.irDir()
  const file = path.join(r.root, 'f.txt')
  const baselines = new Baselines(irDir)
  await baselines.add(file, base, 'S1') // what the Claude plugin does before the edit
  r.write('f.txt', cur)
  const c: Ctx = { baselines, git, irDir, file, rel: 'f.txt', sessionId: 'S1', stage }
  return { r, c, file, hunks: computeHunks(base, cur) }
}

describe('actions on baselines', () => {
  it('accept moves the baseline by one change, stages it, and leaves the file alone', async () => {
    const { r, c, file, hunks } = await setup()
    expect((await acceptHunk(c, fakeDoc(file), hunks[1]!.id)).ok).toBe(true)
    expect(await c.baselines.text(file)).toBe('a\nb\nc\nD\ne\nf\ng\n')
    expect(r.git('show', ':f.txt')).toBe('a\nb\nc\nD\ne\nf\ng\n')
    expect(readFileSync(file, 'utf8')).toBe(CUR)
  })

  it('does not stage when git already differs from the baseline (your own staged work)', async () => {
    const { r, c, file, hunks } = await setup()
    r.write('f.txt', 'mine\n')
    r.git('add', 'f.txt')
    r.write('f.txt', CUR)
    await acceptHunk(c, fakeDoc(file), hunks[0]!.id)
    expect(r.git('show', ':f.txt')).toBe('mine\n')
  })

  it('reject puts the baseline lines back and records how to undo', async () => {
    const { c, file, hunks } = await setup()
    const doc = fakeDoc(file)
    const out = await rejectHunk(c, doc, hunks[1]!.id)
    expect(out.ok).toBe(true)
    expect(readFileSync(file, 'utf8')).toBe('A\nb\nc\nd\ne\nf\nG\n')
    const [h] = await list(c.irDir)
    expect(h).toMatchObject({ action: 'reject', scope: 'change', lines: '4', sessionId: 'S1', restores: 'file' })
    expect(await beforeText(c.irDir, h!)).toBe(CUR)
  })

  it('a stale id is a no-op', async () => {
    const { c, file, hunks } = await setup()
    const doc = fakeDoc(file)
    doc.set(CUR.replace('D\n', 'DD\n'))
    expect(await acceptHunk(c, doc, hunks[1]!.id)).toMatchObject({ ok: false, reason: 'moved' })
    expect(await c.baselines.text(file)).toBe(BASE)
  })

  it('accepting every change one by one clears the file', async () => {
    const { c, file, hunks } = await setup()
    const doc = fakeDoc(file)
    for (const h of hunks) await acceptHunk(c, doc, h.id)
    expect(await c.baselines.entry(file)).toBeUndefined()
  })

  it('new files: reject asks the caller to delete; accept stages it', async () => {
    const r = makeRepo({ 'x.txt': 'x\n' })
    const git = new Git(r.root)
    const irDir = await git.irDir()
    const file = path.join(r.root, 'n.txt')
    const baselines = new Baselines(irDir)
    await baselines.add(file, null, 'S1')
    r.write('n.txt', 'hello\n')
    const c: Ctx = { baselines, git, irDir, file, rel: 'n.txt', stage: true }
    expect(await rejectFile(c, undefined, 'hello\n')).toMatchObject({ ok: true, deleteFile: true })
    await acceptFile(c, 'hello\n')
    expect(r.git('show', ':n.txt')).toBe('hello\n')
    expect(await baselines.entry(file)).toBeUndefined()
  })

  it('modified binary files: reject refuses instead of wiping to 0 bytes', async () => {
    const r = makeRepo({ 'img.bin': 'x' })
    const git = new Git(r.root)
    const irDir = await git.irDir()
    const file = path.join(r.root, 'img.bin')
    const baselines = new Baselines(irDir)
    await baselines.add(file, null, 'S1', true)
    const c: Ctx = { baselines, git, irDir, file, rel: 'img.bin', stage: false }
    const out = await rejectFile(c, undefined, 'new-binary')
    expect(out).toMatchObject({ ok: false, reason: 'binary' })
  })

  it('history prune handles undoOf records without crashing', async () => {
    const r = makeRepo({ 'f.txt': 'a\n' })
    const git = new Git(r.root)
    const irDir = await git.irDir()
    const file = path.join(r.root, 'f.txt')
    const e = await record(
      irDir,
      {
        action: 'accept',
        scope: 'file',
        file,
        rel: 'f.txt',
        lines: 'whole file',
        sessionId: 'S1',
        restores: 'baseline',
      },
      'a\n',
    )
    await markUndone(irDir, e)
    await expect(prune(irDir)).resolves.toBeUndefined()
  })

  it('history prunes itself as it records, so its snapshots stop growing', async () => {
    const r = makeRepo({ 'f.txt': 'a\n' })
    const git = new Git(r.root)
    const irDir = await git.irDir()
    const file = path.join(r.root, 'f.txt')
    for (let i = 0; i < 640; i++)
      await record(
        irDir,
        { action: 'accept', scope: 'change', file, rel: 'f.txt', lines: '1', sessionId: null, restores: 'baseline' },
        'v' + i + '\n',
      )
    expect(readdirSync(path.join(irDir, 'history')).length).toBeLessThanOrEqual(340)
    const kept = await list(irDir)
    expect(kept.length).toBeLessThanOrEqual(300)
    expect(await beforeText(irDir, kept[0]!)).toBe('v639\n')
  }, 30_000)
})
