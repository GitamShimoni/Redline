import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'

export function makeRepo(files: Record<string, string> = {}): {
  root: string
  git: (...a: string[]) => string
  write: (rel: string, s: string) => void
} {
  const root = mkdtempSync(path.join(tmpdir(), 'ir-'))
  const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  git('config', 'core.autocrlf', 'false')
  const write = (rel: string, s: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), s)
  }
  for (const [k, v] of Object.entries(files)) write(k, v)
  if (Object.keys(files).length) {
    git('add', '-A')
    git('commit', '-qm', 'init')
  }
  return { root, git, write }
}
