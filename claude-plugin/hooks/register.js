// Inline Review for Claude Code: the session side of the editor review.
//   - activates review in a worktree on Claude's first edit there (never stages anything)
//   - records why each edit was made (your request + Claude's text before the edit)
//   - holds git commands that would stage, commit, push or open a PR while changes are pending
//   - delivers Fix / Open PR requests from the editor into this session, and rejected-change notes
//   - heartbeats (busy/idle) and the band above the prompt
//
// Mods rule: `$` may only be used in functions declared at the top level of this file.
// Every hook catches its own failures and calls next, so Claude's turn is never blocked by us.

import { bandText, summarize } from './summary.js'
import { gateMessage, heldCommand, commandTargetDir } from './lib/gate.js'
import { lastAssistantText, whyRecord } from './lib/why.js'
import { messagePrompt, notesContext, undelivered } from './lib/inbox.js'
import { parseJson, parseJsonl, toJsonl } from './lib/jsonl.js'
import { parseRegistry, upsertWorktree } from './lib/registry.js'
import { paletteEntry } from './lib/colors.js'
import { FILES, WT_FILES, basename, dirname, resolvePath, userDir } from './lib/paths.js'
import { workspaceJson } from './lib/workspace.js'
import { usageText } from './lib/usage.js'
import { filesBy, isForMe, isShipping, pendingBy } from './lib/sessions.js'

const POLL_MS = 2000
const HEARTBEAT_MS = 60_000
const WHY_MAX_LINES = 2000
const OWN_PROMPT = /^(Fix requested in the editor \(Inline Review\)|All changes in the worktree )/

const S = {
  home: '',
  sessionId: null,
  cwd: '',
  /** Where Claude's Bash shell is now (it keeps the directory between calls). */
  shellCwd: '',
  editor: 'code',
  gateOff: false,
  busy: false,
  prompt: '',
  /** root → { root, gitDir, commonDir, irDir, linked, active } */
  wts: new Map(),
  /** worktree roots this session edited */
  mine: new Set(),
  /** main checkouts Claude edited where review is off: root → name (shown on the band with a Start button) */
  off: new Map(),
  /** root → pending summary */
  pending: new Map(),
  usage: null,
  lastBeat: 0,
  ticking: false,
}

// ---------- low-level ----------

function logError($, where, err) {
  try {
    $.ui.log('inline-review: ' + where + ': ' + (err && err.message ? err.message : String(err)))
  } catch {
    // logging must never throw
  }
}

async function run($, argv, init) {
  try {
    const r = await $.process.run(argv, init)
    return r && r.exitCode === 0 ? String(r.stdout) : null
  } catch (err) {
    logError($, argv.slice(0, 2).join(' '), err)
    return null
  }
}

async function readFile($, p) {
  try {
    const r = await $.fs.read(p)
    if (r == null) return null
    return typeof r === 'string' ? r : typeof r.text === 'string' ? r.text : null
  } catch {
    return null
  }
}

/** Atomic: a temp file, then mv over the target. */
async function writeFile($, p, text) {
  await run($, ['mkdir', '-p', dirname(p)])
  const tmp = p + '.' + Date.now() + '.tmp'
  await $.fs.write(tmp, text)
  await run($, ['mv', '-f', tmp, p])
}

/** Appends a JSON line. Only why.jsonl is trimmed: the outbox must keep every delivered id. */
async function appendLine($, p, obj, max = 0) {
  const cur = (await readFile($, p)) || ''
  let lines = cur.split('\n').filter(Boolean)
  if (max && lines.length > max) lines = lines.slice(lines.length - max)
  await writeFile($, p, (lines.length ? lines.join('\n') + '\n' : '') + toJsonl(obj))
}

// ---------- the kill switch (shared with the editor extension) ----------

let offCache = { at: 0, value: false }

/** True while ~/.claude/inline-review/off exists. Read at most every 2 s. */
async function isOff($) {
  if (!S.home) return false
  if (Date.now() - offCache.at < 2000) return offCache.value
  offCache = { at: Date.now(), value: (await readFile($, userDir(S.home) + '/' + FILES.off)) != null }
  return offCache.value
}

async function setOff($, off) {
  const p = userDir(S.home) + '/' + FILES.off
  if (off) await writeFile($, p, new Date().toISOString() + ' (turned off in Claude)\n')
  else await run($, ['rm', '-f', p])
  offCache = { at: Date.now(), value: off }
  $.ui.invalidate('ui.render')
}

// ---------- worktrees ----------

/** Git facts about the worktree a directory is in, cached by root. Null outside git. */
async function worktreeOf($, dir) {
  const out = await run($, [
    'git',
    '-C',
    dir,
    'rev-parse',
    '--show-toplevel',
    '--absolute-git-dir',
    '--git-common-dir',
    '--git-path',
    'inline-review',
  ])
  if (!out) return null
  const [top, gitDir, common, ir] = out.split('\n').map((s) => s.trim())
  if (!top) return null
  const cached = S.wts.get(top)
  if (cached) return cached
  const commonDir = resolvePath(dir, common)
  const wt = { root: top, gitDir, commonDir, irDir: resolvePath(dir, ir), linked: gitDir !== commonDir, active: false }
  wt.active = (await readFile($, wt.irDir + '/' + WT_FILES.active)) != null
  S.wts.set(top, wt)
  return wt
}

async function refreshActive($, wt) {
  wt.active = (await readFile($, wt.irDir + '/' + WT_FILES.active)) != null
  return wt.active
}

async function updateRegistry($, fn) {
  const p = userDir(S.home) + '/' + FILES.registry
  const reg = fn(parseRegistry(await readFile($, p)))
  await writeFile($, p, JSON.stringify(reg, null, 2))
  return reg
}

/** Turns review on in a worktree Claude just started editing. Writes the marker only: never stages. */
async function activate($, wt) {
  await writeFile(
    $,
    wt.irDir + '/' + WT_FILES.active,
    new Date().toISOString() + ' (Claude session ' + S.sessionId + ')\n',
  )
  wt.active = true
  await registerWorktree($, wt)
}

async function registerWorktree($, wt) {
  const branch = ((await run($, ['git', '-C', wt.root, 'rev-parse', '--abbrev-ref', 'HEAD'])) || '').trim()
  const repoRoot = dirname(wt.commonDir)
  const reg = await updateRegistry($, (r) =>
    upsertWorktree(r, {
      path: wt.root,
      repoRoot,
      repoName: basename(repoRoot),
      name: basename(wt.root),
      branch: branch && branch !== 'HEAD' ? branch : undefined,
      sessionId: S.sessionId || undefined,
      sessions: S.sessionId ? [S.sessionId] : [],
    }),
  )
  await writeWorkspace($, reg)
}

/** Keeps the Review window's workspace file in step with the registry. */
async function writeWorkspace($, reg) {
  const live = []
  for (const e of reg.worktrees) if ((await run($, ['test', '-d', e.path])) !== null) live.push(e)
  await writeFile($, userDir(S.home) + '/' + FILES.workspace, JSON.stringify(workspaceJson(live), null, 2))
}

/** The pending files in a worktree that THIS session wrote (from its why records), not other sessions'. */
async function myPendingIn($, wt) {
  const p = S.pending.get(wt.root) || (await pendingOf($, wt))
  const mine = filesBy(parseJsonl(await readFile($, wt.irDir + '/' + WT_FILES.why)), S.sessionId)
  return pendingBy(p.paths || [], wt.root, mine)
}

/** The worktree's last owner in the registry (for messages from older editors that name no session). */
async function ownerOf($, root) {
  const reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
  const e = reg.worktrees.find((w) => w.path === root)
  return e ? e.sessionId : null
}

async function pendingOf($, wt) {
  const [numstat, untracked] = await Promise.all([
    run($, ['git', '-C', wt.root, 'diff', '--numstat', '-z']),
    run($, ['git', '-C', wt.root, 'ls-files', '--others', '--exclude-standard', '-z']),
  ])
  const s = summarize(numstat || '', untracked || '')
  S.pending.set(wt.root, s)
  return s
}

/** The worktrees this session works in: edited here, or listed with this session in the registry. */
async function myWorktrees($) {
  const reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
  for (const e of reg.worktrees)
    if (S.sessionId && (e.sessionId === S.sessionId || (e.sessions || []).includes(S.sessionId))) S.mine.add(e.path)
  const out = []
  for (const root of S.mine) {
    const wt = await worktreeOf($, root)
    if (wt && (await refreshActive($, wt))) out.push(wt)
  }
  return out
}

async function refresh($) {
  try {
    for (const wt of await myWorktrees($)) await pendingOf($, wt)
    if (S.sessionId) {
      const u = parseJson(await readFile($, userDir(S.home) + '/' + FILES.usage + '/' + S.sessionId + '.json'), null)
      S.usage = u
    }
  } catch (err) {
    logError($, 'refreshing', err)
  } finally {
    $.ui.invalidate('ui.render')
  }
}

// ---------- why ----------

async function recordWhy($, wt, file, newText, extra) {
  let reasoning = ''
  try {
    reasoning = lastAssistantText(await $.session.messages())
  } catch (err) {
    logError($, 'reading the session', err)
  }
  await appendLine(
    $,
    wt.irDir + '/' + WT_FILES.why,
    whyRecord({ sessionId: S.sessionId, file, prompt: S.prompt, reasoning, newText, ...(extra || {}) }),
    WHY_MAX_LINES,
  )
}

// ---------- heartbeat and inbox ----------

async function heartbeat($) {
  if (!S.sessionId) return
  S.lastBeat = Date.now()
  await writeFile(
    $,
    userDir(S.home) + '/' + FILES.sessions + '/' + S.sessionId + '.json',
    JSON.stringify({
      sessionId: S.sessionId,
      cwd: S.cwd,
      worktrees: [...S.mine],
      state: S.busy ? 'busy' : 'idle',
      ts: Date.now(),
    }),
  )
}

/** Sends the next Fix / Open PR request from the editor into this session, when it is idle. At most once per id. */
async function deliverInbox($) {
  if (S.busy) return
  for (const wt of await myWorktrees($)) {
    const inbox = parseJsonl(await readFile($, wt.irDir + '/' + WT_FILES.inbox))
    const outbox = parseJsonl(await readFile($, wt.irDir + '/' + WT_FILES.outbox))
    const owner = await ownerOf($, wt.root)
    const next = undelivered(inbox, outbox).find(
      (m) => (m.kind === 'fix' || m.kind === 'pr') && isForMe(m, S.sessionId, owner),
    )
    if (!next) continue
    await appendLine($, wt.irDir + '/' + WT_FILES.outbox, { id: next.id, ts: Date.now(), status: 'sent' })
    S.busy = true
    // Not awaited (it may resolve only when the turn ends); a failure must not leave the session "busy" forever
    const unbusy = (err) => {
      S.busy = false
      logError($, 'submitting the request', err)
    }
    try {
      Promise.resolve($.prompt.submit({ text: messagePrompt({ worktree: basename(wt.root), ...next }) })).catch(unbusy)
    } catch (err) {
      unbusy(err)
      return
    }
    $.ui.toast(
      next.kind === 'fix' ? 'Inline Review: fix request sent to Claude' : 'Inline Review: asked Claude to open the PR',
    )
    return
  }
}

/** Rejected-change notes become context on the user's next message. */
async function takeNotes($) {
  const notes = []
  for (const wt of await myWorktrees($)) {
    const inbox = parseJsonl(await readFile($, wt.irDir + '/' + WT_FILES.inbox))
    const outbox = parseJsonl(await readFile($, wt.irDir + '/' + WT_FILES.outbox))
    const owner = await ownerOf($, wt.root)
    for (const n of undelivered(inbox, outbox).filter((m) => m.kind === 'note' && isForMe(m, S.sessionId, owner))) {
      notes.push(n)
      await appendLine($, wt.irDir + '/' + WT_FILES.outbox, { id: n.id, ts: Date.now(), status: 'noted' })
    }
  }
  return notesContext(notes)
}

function tick($) {
  $.clock.after(POLL_MS, async () => {
    try {
      if (await isOff($)) return tick($)
      await deliverInbox($)
      if (Date.now() - S.lastBeat > HEARTBEAT_MS) {
        await heartbeat($)
        await refresh($)
      }
    } catch (err) {
      logError($, 'polling the inbox', err)
    }
    tick($)
  })
}

// ---------- editor ----------

async function openInEditor($) {
  const ws = userDir(S.home) + '/' + FILES.workspace
  const reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
  if (reg.worktrees.length) {
    await writeWorkspace($, reg)
    const r = await $.process.run([S.editor, ws], { timeoutMs: 15000 }).catch(() => null)
    if (r && r.exitCode === 0) return
  }
  $.ui.toast(
    `Could not open the editor. Put the "${S.editor}" command on PATH, or run /inline-review editor cursor|code.`,
  )
}

// ---------- hooks ----------

async function start($) {
  S.home = ((await run($, ['sh', '-c', 'printf %s "$HOME"'])) || '').trim()
  S.cwd = ((await run($, ['pwd'])) || '').trim()
  try {
    S.sessionId = (await $.session.id()) || null
  } catch {
    S.sessionId = null
  }
  try {
    const e = await $.store.get('editor')
    if (e === 'code' || e === 'cursor') S.editor = e
  } catch (err) {
    logError($, 'settings', err)
  }
  try {
    await $.command.register({
      name: 'inline-review',
      description: 'Review in your editor: status, open, editor code|cursor, gate on|off',
      argumentHint: '[off|on|open|start|editor code|editor cursor|gate on|gate off]',
      immediate: true,
    })
  } catch (err) {
    logError($, 'registering /inline-review', err)
  }
  await heartbeat($)
  await refresh($)
  if (!S.ticking) {
    S.ticking = true
    try {
      tick($)
    } catch (err) {
      logError($, 'starting the timer', err)
    }
  }
}

async function afterEdit($, file, newText) {
  const wt = await worktreeOf($, dirname(file))
  if (!wt) return
  if (!(await refreshActive($, wt))) {
    if (!wt.linked) {
      // A main checkout: it may hold the user's own work, so review isn't turned on silently. Say so instead.
      if (!S.off.has(wt.root)) {
        S.off.set(wt.root, basename(wt.root))
        $.ui.toast(
          `Review is off in ${basename(wt.root)}. Press "Review in editor" above the prompt to review Claude's changes there.`,
        )
      }
      $.ui.invalidate('ui.render')
      return
    }
    await activate($, wt)
  } else if (!S.mine.has(wt.root)) await registerWorktree($, wt)
  S.mine.add(wt.root)
  await recordWhy($, wt, file, newText)
  await pendingOf($, wt)
  $.ui.invalidate('ui.render')
}

/** Turns review on in a main checkout from the band: nothing is staged, so every uncommitted change is up for review. */
async function reviewHere($, root) {
  const wt = await worktreeOf($, root)
  if (!wt) return
  if (!(await refreshActive($, wt))) await activate($, wt)
  S.off.delete(root)
  S.mine.add(root)
  await pendingOf($, wt)
  $.ui.invalidate('ui.render')
  await openInEditor($)
}

async function gate($, e) {
  const held = heldCommand(e.command)
  if (!held || S.gateOff) return null
  // `cd ~/x && git commit`: git -C gets no shell expansion, so resolve ~ here or the gate is skipped.
  // Claude's Bash keeps its directory between calls, so a bare command runs where the last `cd` left it.
  const dir = commandTargetDir(e.command, S.shellCwd || S.cwd).replace(/^~(?=\/|$)/, S.home)
  const candidates = [await worktreeOf($, dir)]
  // Erring toward holding: with no cd / -C in the command, also check this session's worktrees
  if (!/(^|[\s;&|(])cd\s|\s-C\s/.test(e.command || ''))
    for (const root of S.mine) candidates.push(await worktreeOf($, root))
  for (const wt of candidates) {
    if (!wt || !(await refreshActive($, wt))) continue
    const p = await pendingOf($, wt)
    if (!p.files) continue
    // Committing / pushing ships only what's staged: another session's pending work doesn't block this one.
    // Staging commands (add, stash, reset…) touch everyone's changes, so any pending change holds them.
    const n = isShipping(held) && S.sessionId ? (await myPendingIn($, wt)).length : p.files
    if (!n) continue
    $.ui.invalidate('ui.render')
    return { deny: gateMessage(n, held) }
  }
  return null
}

/** Follows top-level `cd` in Claude's Bash commands: its shell keeps the directory between calls. */
function followCd(cmd) {
  const c = String(cmd || '')
  if (!/(^|&&|;)\s*cd\s/.test(c)) return
  S.shellCwd = commandTargetDir(c, S.shellCwd || S.cwd).replace(/^~(?=\/|$)/, S.home)
}

async function runCommand($, e) {
  const arg = String(e.args || '')
    .trim()
    .toLowerCase()
  const m = /^editor (code|cursor)$/.exec(arg)
  if (m) {
    S.editor = m[1]
    await $.store.set('editor', S.editor)
    return { text: 'Inline Review opens the review window with: ' + S.editor + '.' }
  }
  if (arg === 'off') {
    await setOff($, true)
    return {
      text: 'Inline Review is off everywhere: no gate, no review, nothing above the prompt, and nothing in the editor. /inline-review on turns it back on.',
    }
  }
  if (arg === 'on') {
    await setOff($, false)
    await refresh($)
    return { text: 'Inline Review is on again.' }
  }
  if (await isOff($)) return { text: 'Inline Review is off. /inline-review on turns it back on.' }
  if (arg === 'gate off' || arg === 'gate on') {
    S.gateOff = arg === 'gate off'
    $.ui.invalidate('ui.render')
    return {
      text: S.gateOff ? 'Gate off for this session: Claude may commit and push unreviewed changes.' : 'Gate on.',
    }
  }
  if (arg === 'open') {
    await openInEditor($)
    return {}
  }
  if (arg === 'start') {
    const wt = await worktreeOf($, S.shellCwd || S.cwd)
    if (!wt) return { text: 'Not in a git repository.' }
    await reviewHere($, wt.root)
    return {
      text: `Review is on in ${basename(wt.root)}. Every uncommitted change there is up for review in your editor.`,
    }
  }
  await refresh($)
  const parts = [...S.pending.entries()].filter(([, s]) => s.files)
  if (!parts.length) return { text: 'Nothing to review in this session’s worktrees.' }
  return { text: parts.map(([root, s]) => basename(root) + ': ' + bandText(s)).join('\n') }
}

async function band($, e) {
  const reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
  const parts = []
  let files = 0
  for (const [root, s] of S.pending) {
    if (!s.files || !S.mine.has(root)) continue
    const wt = await worktreeOf($, root)
    const n = wt && S.sessionId ? (await myPendingIn($, wt)).length : s.files
    if (!n) continue
    const entry = reg.worktrees.find((w) => w.path === root)
    parts.push(paletteEntry(entry && entry.color).emoji + ' ' + basename(root) + ' ' + n)
    files += n
  }
  const u = S.usage
  const usage = u ? (u.contextPct != null ? 'ctx ' + Math.round(u.contextPct) + '% · ' : '') + usageText(u) : ''
  for (const root of [...S.off.keys()]) {
    const wt = await worktreeOf($, root)
    if (wt && (await refreshActive($, wt))) S.off.delete(root)
  }
  if (!files && !usage && !S.gateOff && !S.off.size) return null
  const { Box, Text, Button } = $.ui.resolve(e)
  const desktop = e.surface !== 'terminal'
  const btn = (key, label, onPress) => Button(desktop ? { key, label, onPress } : { key, label, onPress, plain: true })
  const children = []
  for (const [root, name] of S.off) {
    children.push(Text({ color: 'yellow', children: [name + ': review is off'] }))
    children.push(
      btn('ir-start-' + name, 'Review in editor', () => {
        reviewHere($, root).catch((err) => logError($, 'start review', err))
      }),
    )
  }
  if (files) children.push(Text({ children: [parts.join('  ') + ' to review'] }))
  if (S.gateOff) children.push(Text({ color: 'yellow', children: ['gate off'] }))
  if (usage) children.push(Text({ dimColor: true, children: [usage] }))
  if (files) {
    const open = () => {
      openInEditor($).catch((err) => logError($, 'open', err))
    }
    children.push(btn('ir-open', 'Open in editor', open))
  }
  return Box({
    flexDirection: 'row',
    columnGap: 1,
    children: [Text({ color: 'blue', bold: true, children: ['◇'] }), ...children],
  })
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    try {
      await start($)
    } catch (err) {
      logError($, 'starting', err)
    }
    return next(e)
  })

  on('tool.call', { tool: ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const result = await next(e)
    if (await isOff($).catch(() => false)) return result
    try {
      const file = e.file_path || e.notebook_path
      const ok = result && !result.deny && !result.isError
      if (file && ok) {
        const text =
          e.new_string ??
          e.content ??
          e.new_source ??
          (Array.isArray(e.edits) ? e.edits.map((x) => x.new_string).join('\n') : '')
        await afterEdit($, file, text)
      }
    } catch (err) {
      logError($, 'after an edit', err)
    }
    return result
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    let held = null
    try {
      if (!(await isOff($))) held = await gate($, e)
    } catch (err) {
      logError($, 'the gate', err)
    }
    if (held) return held
    const result = await next(e)
    try {
      if (result && !result.isError) followCd(e.command)
    } catch (err) {
      logError($, 'following cd', err)
    }
    return result
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      S.busy = true
      heartbeat($).catch((err) => logError($, 'heartbeat', err))
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) return result
    try {
      S.busy = false
      if (await isOff($)) return result
      await heartbeat($)
      await refresh($)
      let files = 0
      for (const root of S.mine) {
        const wt = await worktreeOf($, root)
        if (wt && wt.active)
          files += S.sessionId ? (await myPendingIn($, wt)).length : (S.pending.get(root) || { files: 0 }).files
      }
      if (files && !e.isAborted) $.ui.toast(`${files} file${files === 1 ? '' : 's'} to review in your editor`)
    } catch (err) {
      logError($, 'after the turn', err)
    }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    try {
      if (e.text && !OWN_PROMPT.test(e.text)) S.prompt = e.text
      if (await isOff($)) return next(e)
      const notes = await takeNotes($)
      if (notes) return next({ ...e, context: [...(e.context ?? []), notes] })
    } catch (err) {
      logError($, 'reading notes', err)
    }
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
      if (!(await isOff($))) line = await band($, e)
    } catch (err) {
      logError($, 'drawing', err)
    }
    if (!line) return next(e)
    const below = await next(e)
    return below ? $.ui.resolve(e).Box({ flexDirection: 'column', children: [line, below] }) : line
  })
}
