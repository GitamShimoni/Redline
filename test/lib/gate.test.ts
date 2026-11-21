import { describe, expect, it } from 'vitest'
import { commandTargetDir, heldCommand } from '../../claude-plugin/hooks/lib/gate.js'

const held: Array<[string, string]> = [
  ['git commit -m "x"', 'git commit'],
  ['git commit --amend --no-edit', 'git commit'],
  ['cd ../wt/a && git add -A && git commit -m x', 'git add'],
  ['git -C /x/wt push origin HEAD', 'git push'],
  ['git -c user.name=x commit -m y', 'git commit'],
  ['bash -lc "git commit -m wip"', 'git commit'],
  ["sh -c 'git push'", 'git push'],
  ['gh pr create --fill --base staging', 'gh pr create'],
  ['GH_TOKEN=x gh pr create', 'gh pr create'],
  ['git stash', 'git stash'],
  ['git stash push -m x', 'git stash'],
  ['git checkout -- a.ts', 'git checkout --'],
  ['git checkout HEAD~1 -- src/a.ts', 'git checkout --'],
  ['git restore --staged .', 'git restore'],
  ['git restore src/a.ts', 'git restore'],
  ['git reset --soft HEAD~1', 'git reset'],
  ['git rm --cached x', 'git rm'],
  ['git mv a b', 'git mv'],
  ['git update-index --add --cacheinfo 100644,abc,x', 'git update-index'],
  ['git apply --cached p.diff', 'git apply --cached'],
  ['npm test; git add .', 'git add'],
  ['echo "git commit -m x"', 'git commit'],
  ['git status && git push', 'git push'],
  ['FOO=1 git commit -m x', 'git commit'],
]
const free = [
  'git status',
  'git diff --cached',
  'git log --oneline -5',
  'git checkout -b feat/new',
  'git switch main',
  'npm test',
  'gh pr list --state open',
  'gh pr view 12',
  'git worktree add ../wt/x -b x',
  'git fetch origin',
  'git stash list',
  'git show HEAD:README.md',
  'ls -la',
]

describe('heldCommand', () => {
  for (const [cmd, kind] of held) it('holds: ' + cmd, () => expect(heldCommand(cmd)).toBe(kind))
  for (const cmd of free) it('lets through: ' + cmd, () => expect(heldCommand(cmd)).toBeNull())
})

describe('commandTargetDir', () => {
  it('follows cd and -C', () => {
    expect(commandTargetDir('cd ../wt/a && git commit', '/r/main')).toBe('/r/wt/a')
    expect(commandTargetDir('git -C /x/wt push', '/r')).toBe('/x/wt')
    expect(commandTargetDir('cd /abs && cd sub && git add .', '/r')).toBe('/abs/sub')
    expect(commandTargetDir('git commit', '/r')).toBe('/r')
  })
})
