import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
const ids = [
  'start',
  'stop',
  'acceptBaseline',
  'acceptHunk',
  'rejectHunk',
  'acceptFile',
  'rejectFile',
  'acceptAll',
  'rejectAll',
  'next',
  'prev',
  'list',
  'fullDiff',
  'showInline',
].map((s) => 'inlineReview.' + s)

describe('manifest', () => {
  it('declares every command the extension registers', () => {
    const declared = pkg.contributes.commands.map((c: { command: string }) => c.command)
    expect(declared.sort()).toEqual([...ids].sort())
  })
})
