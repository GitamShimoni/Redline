// npm run ship: publishes this branch to the Redline source folder (~/Documents/redline, the single source of truth).
//
// 1. This worktree must be committed, and the source folder's main checkout must be clean.
// 2. Merges this branch into main there (stops on a conflict, leaving main as it was).
// 3. Runs the checks, bumps the patch version (and the Claude plugin's, when the plugin changed), commits it.
// 4. Builds redline-inline-review-<version>.vsix there, where Controls → "Editor extension: update" picks it up.
//
// REDLINE_HOME overrides the folder. Nothing is pushed.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

const MAIN = (process.env.REDLINE_HOME || '~/Documents/redline').replace(/^~(?=\/|$)/, os.homedir())

const run = (cmd, args, cwd, quiet = false) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit' }) ?? ''
const git = (cwd, ...args) => run('git', args, cwd, true).trim()
const fail = (msg) => {
  console.error('\n✗ ' + msg)
  process.exit(1)
}

const here = git(process.cwd(), 'rev-parse', '--show-toplevel')
const branch = git(here, 'rev-parse', '--abbrev-ref', 'HEAD')
if (!existsSync(path.join(MAIN, '.git'))) fail(`No Redline checkout at ${MAIN} (set REDLINE_HOME).`)
if (git(here, 'status', '--porcelain')) fail(`Uncommitted changes in ${here}: commit them first.`)
if (git(MAIN, 'rev-parse', '--abbrev-ref', 'HEAD') !== 'main') fail(`${MAIN} is not on main.`)
const dirty = git(MAIN, 'status', '--porcelain')
if (dirty) fail(`${MAIN} has uncommitted work (another session?). Commit it there first:\n${dirty}`)

const before = git(MAIN, 'rev-parse', 'HEAD')
if (path.resolve(here) !== path.resolve(MAIN)) {
  console.log(`→ merging ${branch} into main at ${MAIN}`)
  try {
    run('git', ['merge', '--no-edit', branch], MAIN)
  } catch {
    run('git', ['merge', '--abort'], MAIN, true)
    fail(`Merging ${branch} into main conflicts. Merge main into ${branch} here, resolve, commit, and ship again.`)
  }
}

if (!existsSync(path.join(MAIN, 'node_modules'))) run('npm', ['ci'], MAIN)
console.log('→ checks')
try {
  run('npm', ['run', 'check'], MAIN)
} catch {
  run('git', ['reset', '--hard', before], MAIN, true)
  fail('Checks failed after the merge: main was put back as it was.')
}

const bump = (file) => {
  const p = path.join(MAIN, file)
  const json = JSON.parse(readFileSync(p, 'utf8'))
  const [a, b, c] = String(json.version).split('.').map(Number)
  json.version = `${a}.${b}.${c + 1}`
  writeFileSync(p, JSON.stringify(json, null, 2) + '\n')
  return json.version
}
const version = bump('package.json')
const pluginChanged = git(MAIN, 'diff', '--name-only', before, 'HEAD', '--', 'claude-plugin') !== ''
const pluginVersion = pluginChanged ? bump('claude-plugin/.claude-plugin/plugin.json') : null
run('npx', ['prettier', '--write', 'package.json', 'claude-plugin/.claude-plugin/plugin.json'], MAIN, true)
run('npm', ['install', '--package-lock-only', '--ignore-scripts'], MAIN, true)
git(MAIN, 'add', 'package.json', 'package-lock.json', 'claude-plugin/.claude-plugin/plugin.json')
git(MAIN, 'commit', '-m', `release: ${version}` + (pluginVersion ? ` (plugin ${pluginVersion})` : ''))

console.log('→ packaging')
run('npm', ['run', 'package'], MAIN)
console.log(
  `\n✓ Redline ${version} is in ${MAIN}` +
    (pluginVersion ? `, Claude plugin ${pluginVersion}` : '') +
    '.\n  Install: Redline sidebar → Controls → Editor extension: update' +
    (pluginVersion ? ', then Claude plugin: update.' : '.'),
)
