// Inline Review indicator for Claude Code. It only tells you a review is waiting; the review
// itself happens in VS Code / Cursor with the Inline Review extension.
//
// Mods rule: `$` may only be used in functions declared at the top level of this file.
// Every hook catches its own failures and goes on, so Claude's turn is never blocked.

import { bandText, firstChangedLine, resolveGitPath, summarize } from './summary.js'

const S = {
  root: /** @type {string | null} */ (null),
  active: false,
  summary: { files: 0, added: 0, removed: 0, first: /** @type {string | null} */ (null) },
  editor: 'code',
}

async function git($, args) {
  const r = await $.process.run(['git', ...(S.root ? ['-C', S.root] : []), ...args])
  return r && r.exitCode === 0 ? String(r.stdout) : null
}

async function isActive($) {
  const p = await git($, ['rev-parse', '--git-path', 'inline-review/active'])
  if (!p) return false
  try {
    const r = await $.fs.read(resolveGitPath(S.root, p))
    return r != null
  } catch {
    return false
  }
}

/** Re-reads the repo, whether review is on there, and what's pending. */
async function refresh($) {
  try {
    S.root = null
    const top = await git($, ['rev-parse', '--show-toplevel'])
    S.root = top ? top.trim() : null
    S.active = !!S.root && (await isActive($))
    if (!S.active) {
      S.summary = { files: 0, added: 0, removed: 0, first: null }
      return
    }
    const [numstat, untracked] = await Promise.all([
      git($, ['diff', '--numstat', '-z']),
      git($, ['ls-files', '--others', '--exclude-standard', '-z']),
    ])
    S.summary = summarize(numstat || '', untracked || '')
  } catch (err) {
    logError($, 'refreshing', err)
  } finally {
    $.ui.invalidate('ui.render')
  }
}

function logError($, where, err) {
  try {
    $.ui.log('inline-review: ' + where + ': ' + (err && err.message ? err.message : String(err)))
  } catch {
    // logging must never throw
  }
}

/** Opens the first pending file at its first change: the editor bridge if connected, else the editor's CLI. */
async function openInEditor($) {
  await refresh($)
  if (!S.summary.first || !S.root) return $.ui.toast('Nothing to review.')
  const filePath = S.root + '/' + S.summary.first
  const line = firstChangedLine((await git($, ['diff', '-U0', '--', S.summary.first])) || '')
  try {
    const r = await $.mcp.call('ide', 'openFile', { filePath, preview: false, makeFrontmost: true })
    if (r && !r.isError) return
  } catch (err) {
    logError($, 'editor bridge', err)
  }
  try {
    const r = await $.process.run([S.editor, '-r', '-g', filePath + ':' + line], { timeoutMs: 15000 })
    if (r && r.exitCode === 0) return
  } catch (err) {
    logError($, 'editor command', err)
  }
  $.ui.toast(
    `Could not open the editor. Put the "${S.editor}" command on PATH, or run /inline-review editor cursor|code.`,
  )
}

async function loadSettings($) {
  try {
    const e = await $.store.get('editor')
    if (e === 'code' || e === 'cursor') S.editor = e
  } catch (err) {
    logError($, 'loading settings', err)
  }
}

async function registerCommand($) {
  try {
    await $.command.register({
      name: 'inline-review',
      description: 'Changes waiting for review in your editor (Inline Review)',
      argumentHint: '[open|editor code|editor cursor]',
      immediate: true,
    })
  } catch (err) {
    logError($, 'registering /inline-review', err)
  }
}

async function runCommand($, e) {
  const arg = String(e.args || '')
    .trim()
    .toLowerCase()
  const m = /^editor (code|cursor)$/.exec(arg)
  if (m) {
    S.editor = m[1]
    await $.store.set('editor', S.editor)
    return { text: 'Inline Review opens files with: ' + S.editor + '.' }
  }
  if (arg === 'open') {
    await openInEditor($)
    return {}
  }
  await refresh($)
  if (!S.root) return { text: 'Not in a git repository.' }
  if (!S.active)
    return {
      text: 'Inline Review is off in this repository. In VS Code or Cursor, run "Inline Review: Start review here".',
    }
  return { text: S.summary.files ? bandText(S.summary) + '.' : 'Nothing to review.' }
}

function band($, e) {
  if (!S.active || !S.summary.files) return null
  const { Box, Text, Button } = $.ui.resolve(e)
  const desktop = e.surface !== 'terminal'
  const open = () => {
    openInEditor($).catch((err) => logError($, 'open', err))
  }
  const btn = Button(
    desktop
      ? { key: 'ir-open', label: 'Open in editor', onPress: open }
      : { key: 'ir-open', label: 'Open in editor', onPress: open, plain: true },
  )
  return Box({
    flexDirection: 'row',
    columnGap: 1,
    children: [Text({ color: 'blue', bold: true, children: ['◇'] }), Text({ children: [bandText(S.summary)] }), btn],
  })
}

async function afterTurn($, e) {
  if (e.agentId) return
  await refresh($)
  if (S.active && S.summary.files && !e.isAborted) {
    $.ui.toast(bandText(S.summary))
  }
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    await loadSettings($)
    await registerCommand($)
    await refresh($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    try {
      await afterTurn($, e)
    } catch (err) {
      logError($, 'after the turn', err)
    }
    return result
  })

  // A prompt is a good moment to notice reviews done in the editor since the last turn
  on('prompt.submit', async ($, e, next) => {
    refresh($).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'inline-review' }, async ($, e) => {
    try {
      return await runCommand($, e)
    } catch (err) {
      logError($, '/inline-review', err)
      return { text: 'Inline Review could not run: ' + (err && err.message ? err.message : String(err)) }
    }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    let line = null
    try {
      line = band($, e)
    } catch (err) {
      logError($, 'drawing', err)
    }
    if (!line) return next(e)
    const below = await next(e)
    return below ? $.ui.resolve(e).Box({ flexDirection: 'column', children: [line, below] }) : line
  })
}
