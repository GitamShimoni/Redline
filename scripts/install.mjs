#!/usr/bin/env node
// One-step setup from a clone: `npm run setup` (or `node scripts/install.mjs`).
// Builds the .vsix, installs it into every VS Code / Cursor found, turns on rich mode,
// installs or updates the Claude plugin, and remembers this folder so the editor finds updates here.
// Safe to run again: that is also how you update (git pull && npm run setup).
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 20 || major === 21 || (major === 20 && minor < 19) || (major === 22 && minor < 12)) {
  console.error(`Redline setup needs Node.js 20.19+ or 22.12+ (you have ${process.versions.node}).`)
  process.exit(1)
}
// Shared with the extension; plain ES modules without a "type" field, so loaded after the version check.
// Node warns that it had to detect that: harmless, and noise in a setup log
process.removeAllListeners('warning')
const { argvPath, withProposedApi } = await import('../claude-plugin/hooks/lib/argv.js')
const { FILES, userDir } = await import('../claude-plugin/hooks/lib/paths.js')

const EXTENSION_ID = 'gitam.redline-inline-review'
const PLUGIN = 'redline@redline'
const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const home = homedir()
const win = platform() === 'win32'
const ok = (s) => console.log('  ✓ ' + s)
const warn = (s) => console.log('  ! ' + s)
const step = (s) => console.log('\n' + s)
const problems = []

/** Runs a command, printing its output; returns false (never throws) when it fails. */
function run(cmd, args, opts = {}) {
  const execOpts = { stdio: opts.quiet ? 'pipe' : 'inherit', cwd: repo, ...opts }
  try {
    if (win && /\.(cmd|bat)$/i.test(cmd)) {
      // cmd.exe /s strips one outer pair of quotes, preserving spaces in both command and args
      const q = (s) => `"${String(s).replace(/"/g, '""')}"`
      const line = [cmd, ...args].map(q).join(' ')
      execFileSync('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { ...execOpts, windowsVerbatimArguments: true })
    } else {
      execFileSync(cmd, args, execOpts)
    }
    return true
  } catch (err) {
    if (opts.quiet) return false
    warn(`${cmd} ${args.join(' ')} failed: ${err.message.split('\n')[0]}`)
    return false
  }
}

/** The first of these names found on PATH (plus the usual install folders an editor's PATH misses). */
function which(names) {
  const extra = ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin'), join(home, '.claude', 'local')]
  const dirs = [...(process.env.PATH || '').split(delimiter), ...extra]
  for (const n of names)
    for (const d of dirs)
      for (const ext of win ? ['.cmd', '.exe', ''] : [''])
        if (d && existsSync(join(d, n + ext))) return join(d, n + ext)
  return undefined
}

// ---------- 1. the .vsix ----------

step('1/4  Editor extension')
const version = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version
const vsix = join(repo, `redline-inline-review-${version}.vsix`)
// Always rebuilt: after a git pull the code can be new while the version (and so the file name) isn't
const npm = win ? 'npm.cmd' : 'npm'
const mtime = (p) => (existsSync(p) ? statSync(p).mtimeMs : 0)
// Dependencies: installed when missing, or when package-lock.json changed since the last install
if (mtime(join(repo, 'package-lock.json')) > mtime(join(repo, 'node_modules', '.package-lock.json')))
  if (!run(npm, ['ci'])) {
    console.error('\nCould not install the build tools (npm ci). Fix the error above and run `npm run setup` again.')
    process.exit(1)
  }
// Quiet when it works; when it fails, again with its output to show what went wrong
if (!run(npm, ['run', 'package'], { quiet: true }) && !run(npm, ['run', 'package'])) {
  console.error('\nCould not build the extension. Fix the error above and run `npm run setup` again.')
  process.exit(1)
}
ok(`redline-inline-review-${version}.vsix`)

// ---------- 2. install into each editor + rich mode ----------

step('2/4  Install into your editors (and turn on rich mode)')
const local = process.env.LOCALAPPDATA || ''
const programs = process.env.ProgramFiles || 'C:\\Program Files'
const places = win
  ? [
      ['Visual Studio Code', join(local, 'Programs', 'Microsoft VS Code', 'bin', 'code.cmd')],
      ['Visual Studio Code', join(programs, 'Microsoft VS Code', 'bin', 'code.cmd')],
      ['Cursor', join(local, 'Programs', 'cursor', 'resources', 'app', 'bin', 'cursor.cmd')],
    ]
  : platform() === 'darwin'
    ? [
        ['Visual Studio Code', 'Visual Studio Code.app', 'code'],
        ['Visual Studio Code - Insiders', 'Visual Studio Code - Insiders.app', 'code-insiders'],
        ['Cursor', 'Cursor.app', 'cursor'],
        ['Cursor', 'Cursor.app', 'code'],
      ].flatMap(([name, app, bin]) =>
        ['/Applications', join(home, 'Applications')].map((dir) => [
          name,
          join(dir, app, 'Contents', 'Resources', 'app', 'bin', bin),
        ]),
      )
    : []
// Then whatever is on PATH, named by where it really points (on a Mac `code` is sometimes Cursor's)
const onPath = ['code', 'code-insiders', 'cursor'].map((n) => which([n])).filter(Boolean)
const nameOf = (cli) => {
  let real = cli
  try {
    real = realpathSync(cli)
  } catch {
    real = cli
  }
  return /cursor/i.test(real)
    ? 'Cursor'
    : /insiders/i.test(real)
      ? 'Visual Studio Code - Insiders'
      : 'Visual Studio Code'
}
const apps = [...places.map(([name, cli]) => ({ name, cli })), ...onPath.map((cli) => ({ name: nameOf(cli), cli }))]
const done = new Set()
for (const app of apps) {
  if (done.has(app.name) || !app.cli || !existsSync(app.cli)) continue
  done.add(app.name)
  // Redline was gitam.redline before the Marketplace rename: two copies would register every command twice
  run(app.cli, ['--uninstall-extension', 'gitam.redline'], { quiet: true })
  if (!run(app.cli, ['--install-extension', vsix, '--force'], { quiet: true })) {
    problems.push(`Installing into ${app.name} failed: in ${app.name}, Extensions → ⋯ → Install from VSIX… → ${vsix}`)
    warn(app.name + ': install failed')
    continue
  }
  const file = argvPath(app.name, home)
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    text = ''
  }
  const next = withProposedApi(text, EXTENSION_ID)
  if (next !== text) {
    mkdirSync(dirname(file), { recursive: true })
    if (text) copyFileSync(file, file + '.redline-backup')
    writeFileSync(file, next)
  }
  ok(`${app.name}: installed, rich mode on`)
}
if (!done.size) {
  problems.push(`No VS Code or Cursor found. In your editor: Extensions → ⋯ → Install from VSIX… → ${vsix}`)
  warn('no VS Code or Cursor found')
}

// ---------- 3. the Claude plugin ----------

step('3/4  Claude plugin')
const claude = which(['claude'])
if (!claude) {
  problems.push('Claude Code is not installed (no `claude` command): install it, then run `npm run setup` again.')
  warn('no `claude` command found')
} else {
  let known = {}
  try {
    const config = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    known = JSON.parse(readFileSync(join(config, 'plugins', 'known_marketplaces.json'), 'utf8'))
  } catch {
    known = {}
  }
  // The plugin used to be called inline-review: never run the two together
  if (known['inline-review']) {
    run(claude, ['plugin', 'uninstall', 'inline-review@inline-review'], { quiet: true })
    run(claude, ['plugin', 'marketplace', 'remove', 'inline-review'], { quiet: true })
  }
  const registered = known.redline?.source?.source === 'directory' && known.redline.source.path === repo
  // Registered from somewhere else (an older clone, a git URL): point it here
  if (known.redline && !registered) run(claude, ['plugin', 'marketplace', 'remove', 'redline'], { quiet: true })
  const market = registered
    ? run(claude, ['plugin', 'marketplace', 'update', 'redline'], { quiet: true })
    : run(claude, ['plugin', 'marketplace', 'add', repo], { quiet: true })
  const plugin =
    market &&
    (run(claude, ['plugin', 'update', PLUGIN], { quiet: true }) ||
      run(claude, ['plugin', 'install', PLUGIN], { quiet: true }))
  if (plugin) ok('installed (open Claude sessions: type /reload-plugins)')
  else {
    problems.push(
      `The Claude plugin didn't install. Run: claude plugin marketplace add "${repo}" && claude plugin install ${PLUGIN}`,
    )
    warn('plugin install failed')
  }
}

// ---------- 4. remember this folder ----------

step('4/4  Updates')
try {
  const dir = userDir(home)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, FILES.source), repo + '\n')
  ok(`updates come from ${repo} (git pull && npm run setup)`)
} catch (err) {
  warn('could not save the updates folder: ' + err.message)
}

console.log('')
if (problems.length) {
  console.log('Almost done. Still to do:')
  for (const p of problems) console.log('  - ' + p)
} else console.log('Redline is set up.')
const quit = platform() === 'darwin' ? 'Cmd+Q' : 'close every window'
console.log(`\nLast step: quit your editor completely (${quit}) and open it again, so rich mode turns on.`)
