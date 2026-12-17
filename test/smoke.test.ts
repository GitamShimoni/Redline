import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'

const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
// Every command the code registers, read from the sources
const ui = path.join(__dirname, '..', 'src', 'ui')
const source = [
  'commands.ts',
  'cockpit.ts',
  'insets.ts',
  'history.ts',
  'controls.ts',
  'previewGuard.ts',
  'rejectReasons.ts',
  'accountUsage.ts',
]
  .map((f) => readFileSync(path.join(ui, f), 'utf8'))
  .join('\n')
const ids = [...new Set([...source.matchAll(/(?:reg|registerCommand)\('(redline\.[A-Za-z.]+)'/g)].map((m) => m[1]!))]

describe('manifest', () => {
  it('declares every command the extension registers', () => {
    const declared = pkg.contributes.commands.map((c: { command: string }) => c.command)
    expect(declared.sort()).toEqual([...ids].sort())
  })
})
