// Redline for Claude Code: the session side of the editor review.
//   - activates review in a worktree on Claude's first edit there (never stages anything)
//   - records why each edit was made (your request + Claude's text before the edit)
//   - delivers Fix / Open PR requests from the editor into this session, and rejected-change notes
//   - heartbeats (busy/idle) and the band above the prompt
//
// Mods rule: `$` may only be used in functions declared at the top level of this file.
// Every hook catches its own failures and calls next, so Claude's turn is never blocked by us.

import { bandText, userText } from './summary.js'
import { avatarSource, bandView, DEFAULT_MARK, summaryOf } from './band.js'
import { lastAssistantText, whyRecord } from './lib/why.js'
import { messagePrompt, notesContext, undelivered } from './lib/inbox.js'
import { parseJson, parseJsonl, toJsonl } from './lib/jsonl.js'
import { parseRegistry, upsertWorktree } from './lib/registry.js'
import { paletteEntry } from './lib/colors.js'
import { FILES, WT_FILES, basename, dirname, fileKey, gitShell, resolvePath, userDir } from './lib/paths.js'
import { workspaceJson } from './lib/workspace.js'
import { usageText } from './lib/usage.js'
import { filesBy, isForMe } from './lib/sessions.js'
import { addBaseline, baselineKey, dropBaseline, parseManifest, reviewableText, SESSION_NOTE } from './lib/baselines.js'

const POLL_MS = 2000
const HEARTBEAT_MS = 60_000
const PENDING_MS = 6000
const MARK_MS = 15_000
const CONFIRM_MS = 5000
const WHY_MAX_LINES = 2000
const OWN_PROMPT = /^(Fix requested in the editor \(Redline\)|All changes in the worktree )/

const S = {
  home: '',
  sessionId: null,
  cwd: '',
  /** Editor to open when clicking Review: 'code' or 'cursor'. */
  editor: 'code',
  /** macOS (apps open by name with `open -a`); null until checked */
  darwin: null,
  /** Windows (Git for Windows' shell; editors start through cmd) */
  win: false,
  /** the POSIX shell every file command runs in; null until found */
  sh: null,
  busy: false,
  prompt: '',
  /** The session's first request: how the editor names this session. */
  title: '',
  /** root → { root, gitDir, commonDir, irDir, linked, active } */
  wts: new Map(),
  /** worktree roots this session edited */
  mine: new Set(),
  /** the state at the start of the current turn, to find changes made by shell commands */
  turn: null,
  /** the review note was given to Claude in this session */
  noted: false,
  /** root → pending summary */
  pending: new Map(),
  /** root → pending count for THIS session (precomputed in refresh/afterEdit so ui.render stays fast) */
  myCounts: new Map(),
  /** cached registry snapshot for ui.render */
  reg: { worktrees: [] },
  usage: null,
  /** files Claude edited in the current turn */
  turnFiles: new Set(),
  /** one line on what Claude did, from its last reply */
  summary: '',
  /** the band shows the summary line */
  open: true,
  /** Accept all was pressed once: the next press within a few seconds accepts */
  confirmUntil: 0,
  /** re-entrancy guard for Accept all */
  accepting: false,
  /** something was waiting for review in this session (so "all reviewed" means something) */
  hadPending: false,
  /** the band picture: { source, at } */
  mark: null,
  lastPending: 0,
  lastBeat: 0,
  ticking: false,
}

const safeId = (id) => String(id).replace(/[^\w.-]/g, '_')

// ---------- low-level ----------

function logError($, where, err) {
  try {
    $.ui.log('redline: ' + where + ': ' + (err && err.message ? err.message : String(err)))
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

/**
 * A POSIX shell: `sh` on macOS and Linux. On Windows `sh` is often not on PATH, so it is the sh.exe that
 * ships with Git for Windows (Redline needs git anyway), found from `git --exec-path`.
 */
async function shell($) {
  if (S.sh) return S.sh
  if ((await run($, ['sh', '-c', 'exit 0'])) !== null) return (S.sh = 'sh')
  const found = gitShell((await run($, ['git', '--exec-path'])) || '')
  if (found && (await run($, [found, '-c', 'exit 0'])) !== null) return (S.sh = found)
  return 'sh'
}

/** Runs a shell script with its arguments as "$1", "$2", …: stdout, or null if it failed. */
async function sh($, script, ...args) {
  return run($, [await shell($), '-c', script, '_', ...args])
}

/** Atomic: a temp file, then mv over the target. */
async function writeFile($, p, text) {
  await sh($, 'mkdir -p "$1"', dirname(p))
  const tmp = p + '.' + Date.now() + '.' + Math.random().toString(36).slice(2, 8) + '.tmp'
  await $.fs.write(tmp, text)
  await sh($, 'mv -f "$1" "$2"', tmp, p)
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
  else await sh($, 'rm -f "$1"', p)
  offCache = { at: Date.now(), value: off }
  $.ui.invalidate('ui.render')
}

// ---------- worktrees ----------

/** Git facts about the worktree a directory is in, cached by root. Null outside git. */
async function worktreeOf($, dir) {
  // A worktree root asked again (every poll and redraw): no git process
  const known = S.wts.get(dir)
  if (known) return known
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

/**
 * Saves what a file looks like before Claude first changes it: its baseline. Everything after that is up for
 * review, and nothing before it (your own uncommitted work stays out). The first snapshot wins.
 */
async function snapshot($, wt, file, text) {
  const mp = wt.irDir + '/baselines.json'
  const manifest = parseManifest(await readFile($, mp))
  if (manifest.files[file]) return
  const binary = text !== null && !reviewableText(text)
  if (text !== null && !binary) await writeFile($, wt.irDir + '/baselines/' + baselineKey(file), text)
  // Re-read just before writing: the editor writes this file too
  const fresh = parseManifest(await readFile($, mp))
  await writeFile(
    $,
    mp,
    JSON.stringify(
      addBaseline(fresh, file, {
        existed: text !== null,
        sessionId: S.sessionId || undefined,
        ...(binary ? { binary: true } : {}),
      }),
      null,
      1,
    ),
  )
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
  for (const e of reg.worktrees) if ((await sh($, 'test -d "$1"', e.path)) !== null) live.push(e)
  await writeFile($, userDir(S.home) + '/' + FILES.workspace, JSON.stringify(workspaceJson(live), null, 2))
}

/** The pending files in a worktree that THIS session wrote (from its why records), not other sessions'. */
async function myPendingIn($, wt, fresh = false) {
  const p = fresh ? await pendingOf($, wt) : S.pending.get(wt.root) || (await pendingOf($, wt))
  const mine = filesBy(parseJsonl(await readFile($, wt.irDir + '/' + WT_FILES.why)), S.sessionId)
  return (p.paths || []).filter((f) => mine.has(f))
}

/** The worktree's last owner in the registry (for messages from older editors that name no session). */
async function ownerOf($, root) {
  const reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
  const e = reg.worktrees.find((w) => w.path === root)
  return e ? e.sessionId : null
}

/** What's left to review in a worktree: every file with a baseline that differs from the file now. */
async function pendingOf($, wt) {
  const manifest = parseManifest(await readFile($, wt.irDir + '/baselines.json'))
  const paths = []
  for (const [file, e] of Object.entries(manifest.files)) {
    const now = await readFile($, file)
    // The key is recomputed from the path, never read from the manifest: a crafted key can't point outside baselines/
    const base = e.existed ? await readFile($, wt.irDir + '/baselines/' + baselineKey(file)) : null
    if (now === null && !e.existed) continue
    if (e.binary || now !== base) paths.push(file)
  }
  const s = { files: paths.length, added: 0, removed: 0, paths, first: paths[0] || null }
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
    S.reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
    const active = await myWorktrees($)
    const activeRoots = new Set(active.map((w) => w.root))
    // Drop deactivated or removed worktrees so the band never sticks on stale counts
    for (const root of [...S.pending.keys()]) {
      if (!activeRoots.has(root)) {
        S.pending.delete(root)
        S.myCounts.delete(root)
      }
    }
    for (const wt of active) {
      const p = await pendingOf($, wt)
      S.myCounts.set(wt.root, S.sessionId ? (await myPendingIn($, wt)).length : p.files)
    }
    if (S.sessionId) {
      const u = parseJson(
        await readFile($, userDir(S.home) + '/' + FILES.usage + '/' + safeId(S.sessionId) + '.json'),
        null,
      )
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
    userDir(S.home) + '/' + FILES.sessions + '/' + safeId(S.sessionId) + '.json',
    JSON.stringify({
      sessionId: S.sessionId,
      cwd: S.cwd,
      worktrees: [...S.mine],
      title: S.title,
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
    $.ui.toast(next.kind === 'fix' ? 'Redline: fix request sent to Claude' : 'Redline: asked Claude to open the PR')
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
      } else if (!S.busy && Date.now() - S.lastPending > PENDING_MS) {
        // Accepts and rejects in the editor show up here within seconds
        S.lastPending = Date.now()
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
    // On a Mac, open the app by name: the `code` command on PATH is often Cursor's (Cursor can install one)
    const app = S.editor === 'cursor' ? 'Cursor' : 'Visual Studio Code'
    if (S.darwin === null) await detectOs($)
    const mac = S.darwin ? await $.process.run(['open', '-a', app, ws], { timeoutMs: 15000 }).catch(() => null) : null
    if (mac && mac.exitCode === 0) return
    // On Windows `code` and `cursor` are .cmd scripts, which only cmd can start
    const argv = S.win ? ['cmd', '/d', '/c', S.editor, ws] : [S.editor, ws]
    const r = await $.process.run(argv, { timeoutMs: 15000 }).catch(() => null)
    if (r && r.exitCode === 0) return
  }
  $.ui.toast(`Could not open the editor. Put the "${S.editor}" command on PATH, or run /redline editor cursor|code.`)
}

// ---------- hooks ----------

async function detectOs($) {
  const os = ((await sh($, 'uname -s')) || '').trim()
  S.darwin = os === 'Darwin'
  S.win = /MINGW|MSYS|CYGWIN|Windows/i.test(os)
}

async function start($) {
  await detectOs($)
  // Git for Windows' shell names folders /c/Users/…; cygpath -m gives C:/Users/…, which Windows programs read
  const native = S.win ? 'cygpath -m' : 'printf %s'
  S.home = ((await sh($, native + ' "$HOME"')) || '').trim()
  S.cwd = ((await sh($, native + ' "$PWD"')) || '').trim()
  try {
    S.sessionId = (await $.session.id()) || null
  } catch {
    S.sessionId = null
  }
  try {
    const e = await $.store.get('editor')
    if (e === 'code' || e === 'cursor') S.editor = e
    const open = await $.store.get('details')
    if (typeof open === 'boolean') S.open = open
  } catch (err) {
    logError($, 'settings', err)
  }
  try {
    S.summary = summaryOf(lastAssistantText(await $.session.messages()))
  } catch (err) {
    logError($, 'reading the session', err)
  }
  try {
    await $.command.register({
      name: 'redline',
      description: 'Review in your editor: status, open, start, on|off, editor code|cursor',
      argumentHint: '[off|on|open|start|editor code|editor cursor]',
      immediate: true,
    })
  } catch (err) {
    logError($, 'registering /redline', err)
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

async function beforeEdit($, file) {
  const wt = await worktreeOf($, dirname(file))
  if (!wt) return
  await snapshot($, wt, file, await readFile($, file))
}

async function afterEdit($, file, newText) {
  const wt = await worktreeOf($, dirname(file))
  if (!wt) return
  // Baselines keep your own work out of the review, so review turns on in any repo Claude edits
  if (!(await refreshActive($, wt))) await activate($, wt)
  else if (!S.mine.has(wt.root)) await registerWorktree($, wt)
  S.mine.add(wt.root)
  S.turnFiles.add(file)
  await recordWhy($, wt, file, newText)
  const p = await pendingOf($, wt)
  S.myCounts.set(wt.root, S.sessionId ? (await myPendingIn($, wt)).length : p.files)
  S.reg = parseRegistry(await readFile($, userDir(S.home) + '/' + FILES.registry))
  $.ui.invalidate('ui.render')
}

// ---------- changes made by shell commands (codegen, sed, scripts) ----------

/** At the start of a turn: the state of every repo this session works in, to find shell-made changes later. */
async function turnSnapshot($) {
  S.turn = { ranBash: false, repos: new Map() }
  const roots = new Set([...S.mine])
  const cwd = await worktreeOf($, S.cwd)
  if (cwd) roots.add(cwd.root)
  for (const root of roots) {
    const tree = ((await run($, ['git', '-C', root, 'write-tree'])) || '').trim()
    // If write-tree fails (e.g. unmerged conflict), skip shell absorption for this repo rather than assuming before=null
    if (!tree) continue
    const status = (await run($, ['git', '-C', root, 'status', '--porcelain', '-z', '-uall'])) || ''
    const allDirty = statusPaths(status)
    const dirty = new Map()
    const dirtySkipped = new Set()
    for (let i = 0; i < allDirty.length; i++) {
      const rel = allDirty[i]
      if (i >= 300) {
        dirtySkipped.add(rel)
        continue
      }
      const text = await readFile($, root + '/' + rel)
      if (text === null || reviewableText(text)) dirty.set(rel, text)
      else dirtySkipped.add(rel)
    }
    S.turn.repos.set(root, { tree, dirty, dirtySkipped })
  }
}

function statusPaths(z) {
  const out = []
  const parts = z.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]
    if (rec.length < 4) continue
    out.push(rec.slice(3))
    if (rec[0] === 'R' || rec[0] === 'C') i++ // renames carry the old path next
  }
  return out
}

/** At the end of a turn that ran shell commands: files they changed get a baseline (their state at turn start). */
async function absorbShellChanges($) {
  const t = S.turn
  S.turn = null
  if (!t || !t.ranBash) return
  for (const [root, start] of t.repos) {
    const wt = await worktreeOf($, root)
    if (!wt) continue
    const manifest = parseManifest(await readFile($, wt.irDir + '/baselines.json'))
    const status = (await run($, ['git', '-C', root, 'status', '--porcelain', '-z', '-uall'])) || ''
    const paths = new Set([...statusPaths(status), ...start.dirty.keys()])
    let changed = 0
    for (const rel of paths) {
      if (start.dirtySkipped && start.dirtySkipped.has(rel)) continue
      const file = fileKey(root + '/' + rel)
      if (manifest.files[file]) continue
      const before = start.dirty.has(rel)
        ? start.dirty.get(rel)
        : await run($, ['git', '-C', root, 'show', start.tree + ':' + rel])
      const now = await readFile($, file)
      if (before === now) continue
      await snapshot($, wt, file, before)
      await recordWhy($, wt, file, null, { via: 'shell' })
      S.turnFiles.add(file)
      changed++
    }
    if (changed) {
      if (!(await refreshActive($, wt))) await activate($, wt)
      S.mine.add(wt.root)
      await pendingOf($, wt)
    }
  }
}

/** /redline start: turns review on in the session's repo (changes from now on). */
async function reviewHere($, root) {
  const wt = await worktreeOf($, root)
  if (!wt) return
  if (!(await refreshActive($, wt))) await activate($, wt)
  S.mine.add(root)
  $.ui.invalidate('ui.render')
}

async function runCommand($, e) {
  const arg = String(e.args || '')
    .trim()
    .toLowerCase()
  const m = /^editor (code|cursor)$/.exec(arg)
  if (m) {
    S.editor = m[1]
    await $.store.set('editor', S.editor)
    return { text: 'Redline opens the review window with: ' + S.editor + '.' }
  }
  if (arg === 'off') {
    await setOff($, true)
    return {
      text: 'Redline is off everywhere: no review, nothing above the prompt, and nothing in the editor. /redline on turns it back on.',
    }
  }
  if (arg === 'on') {
    await setOff($, false)
    await refresh($)
    return { text: 'Redline is on again.' }
  }
  if (await isOff($)) return { text: 'Redline is off. /redline on turns it back on.' }
  if (arg === 'open') {
    await openInEditor($)
    return {}
  }
  if (arg === 'start') {
    const wt = await worktreeOf($, S.cwd)
    if (!wt) return { text: 'Not in a git repository.' }
    await reviewHere($, wt.root)
    return {
      text: `Review is on in ${basename(wt.root)}. Changes Claude makes from now on will show up in your editor.`,
    }
  }
  await refresh($)
  const parts = [...S.pending.entries()].filter(([, s]) => s.files)
  if (!parts.length) return { text: 'Nothing to review in this session’s worktrees.' }
  return { text: parts.map(([root, s]) => basename(root) + ': ' + bandText(s)).join('\n') }
}

/** The band picture: the user's avatar.svg / .png / .jpg in ~/.claude/inline-review, else Redline's mark. */
async function loadMark($) {
  if (S.mark && Date.now() - S.mark.at < MARK_MS) return S.mark.source
  const dir = userDir(S.home)
  let source = avatarSource('svg', await readFile($, dir + '/avatar.svg'))
  if (!source) {
    const out = await sh(
      $,
      'cd "$1" 2>/dev/null || exit 0; for f in avatar.png avatar.jpg avatar.jpeg; do if [ -f "$f" ]; then echo "$f"; base64 < "$f" | tr -d "\\n"; exit 0; fi; done',
      dir,
    )
    if (out && out.includes('\n')) {
      const [name, data] = [out.slice(0, out.indexOf('\n')), out.slice(out.indexOf('\n') + 1)]
      source = avatarSource(name.endsWith('.png') ? 'png' : 'jpg', data)
    }
  }
  S.mark = { source: source || avatarSource('svg', DEFAULT_MARK), at: Date.now() }
  return S.mark.source
}

/** Accept all: every file this session changed is accepted as it is now (the editor's History can undo it). */
async function acceptAllMine($) {
  let n = 0
  for (const wt of await myWorktrees($)) {
    const files = await myPendingIn($, wt, true)
    if (!files.length) continue
    const mp = wt.irDir + '/baselines.json'
    let manifest = parseManifest(await readFile($, mp))
    const droppedKeys = []
    for (const file of files) {
      const e = manifest.files[file]
      if (!e) continue
      const base = e.existed && !e.binary ? await readFile($, wt.irDir + '/baselines/' + baselineKey(file)) : null
      if (!e.binary) {
        const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
        if (base !== null) await writeFile($, wt.irDir + '/history/' + id, base)
        await appendLine($, wt.irDir + '/history.jsonl', {
          id,
          ts: Date.now(),
          action: 'accept',
          scope: 'file',
          file,
          rel: file.startsWith(wt.root + '/') ? file.slice(wt.root.length + 1) : basename(file),
          lines: 'whole file',
          sessionId: S.sessionId,
          restores: 'baseline',
          hadText: base !== null,
        })
      }
      droppedKeys.push(baselineKey(file))
      manifest = dropBaseline(manifest, file)
      n++
    }
    // Re-read just before writing: the editor writes this file too
    let fresh = parseManifest(await readFile($, mp))
    for (const file of files) fresh = dropBaseline(fresh, file)
    await writeFile($, mp, JSON.stringify(fresh, null, 1))
    for (const key of droppedKeys) await sh($, 'rm -f "$1"', wt.irDir + '/baselines/' + key)
    const p = await pendingOf($, wt)
    S.myCounts.set(wt.root, S.sessionId ? (await myPendingIn($, wt)).length : p.files)
  }
  return n
}

async function pressAcceptAll($) {
  if (S.accepting) return
  if (Date.now() > S.confirmUntil) {
    S.confirmUntil = Date.now() + CONFIRM_MS
    $.clock.after(CONFIRM_MS + 50, async () => $.ui.invalidate('ui.render'))
    $.ui.invalidate('ui.render')
    return
  }
  S.confirmUntil = 0
  S.accepting = true
  try {
    const n = await acceptAllMine($)
    $.ui.toast(n ? `Accepted ${n} file${n === 1 ? '' : 's'} (undo in the editor's History)` : 'Nothing to accept')
  } finally {
    S.accepting = false
    $.ui.invalidate('ui.render')
  }
}

async function toggleDetails($) {
  S.open = !S.open
  $.ui.invalidate('ui.render')
  await $.store.set('details', S.open).catch((err) => logError($, 'settings', err))
}

async function band($, e) {
  const reg = S.reg || { worktrees: [] }
  const worktrees = []
  let files = 0
  for (const [root, s] of S.pending) {
    if (!s.files || !S.mine.has(root)) continue
    const wt = S.wts.get(root)
    if (!wt || !wt.active) continue
    const n = S.myCounts.has(root) ? S.myCounts.get(root) : s.files
    if (!n) continue
    const entry = reg.worktrees.find((w) => w.path === root)
    const color = paletteEntry(entry && entry.color)
    worktrees.push({ name: (entry && entry.name) || basename(root), files: n, rgb: color.rgb, emoji: color.emoji })
    files += n
  }
  if (files) S.hadPending = true
  const editing = S.busy && S.turnFiles.size > 0
  const state = editing ? 'editing' : files ? 'review' : S.hadPending ? 'done' : null
  if (!state) return null
  const u = S.usage
  const hasPlan = u && (u.fiveHourPct != null || u.sevenDayPct != null)
  const usageBits = []
  if (u && u.contextPct != null) usageBits.push('ctx ' + Math.round(u.contextPct) + '%')
  if (hasPlan) usageBits.push(usageText(u))
  const usage = usageBits.join(' · ')
  const desktop = e.surface !== 'terminal'
  const summary = editing
    ? S.prompt
      ? 'Working on: ' + summaryOf(S.prompt, 110)
      : ''
    : state === 'review'
      ? S.summary
      : ''
  const safe = (fn) => () => {
    fn().catch((err) => logError($, 'band', err))
  }
  return bandView(
    $.ui.resolve(e),
    {
      state,
      desktop,
      mark: desktop ? await loadMark($) : null,
      editingFiles: S.turnFiles.size,
      files,
      worktrees,
      summary,
      open: S.open,
      confirming: Date.now() < S.confirmUntil,
      usage,
    },
    {
      review: safe(() => openInEditor($)),
      acceptAll: safe(() => pressAcceptAll($)),
      toggle: safe(() => toggleDetails($)),
    },
  )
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
    const off = await isOff($).catch(() => false)
    if (!off) {
      try {
        const raw = e.file_path || e.notebook_path
        const file = raw && fileKey(raw)
        if (file) await beforeEdit($, file)
      } catch (err) {
        logError($, 'before an edit', err)
      }
    }
    const result = await next(e)
    if (off) return result
    try {
      const raw = e.file_path || e.notebook_path
      const file = raw && fileKey(raw)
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
    if (S.turn) S.turn.ranBash = true
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) {
      S.busy = true
      S.turnFiles = new Set()
      if (![...S.pending.values()].some((p) => p.files)) S.hadPending = false
      $.ui.invalidate('ui.render')
      heartbeat($).catch((err) => logError($, 'heartbeat', err))
      try {
        if (!(await isOff($))) await turnSnapshot($)
      } catch (err) {
        logError($, 'turn snapshot', err)
      }
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId) return result
    try {
      S.busy = false
      if (await isOff($)) return result
      await absorbShellChanges($)
      try {
        const said = summaryOf(lastAssistantText(await $.session.messages()), 120)
        if (said && S.turnFiles.size) S.summary = said
      } catch (err) {
        logError($, 'reading the session', err)
      }
      await heartbeat($)
      await refresh($)
      let files = 0
      for (const root of S.mine) {
        const wt = await worktreeOf($, root)
        if (wt && wt.active) files += S.myCounts.get(root) || 0
      }
      if (files && !e.isAborted) $.ui.toast(`${files} file${files === 1 ? '' : 's'} to review in your editor`)
    } catch (err) {
      logError($, 'after the turn', err)
    }
    return result
  })

  on('prompt.submit', async ($, e, next) => {
    try {
      const typed = userText(e.text)
      if (typed && !OWN_PROMPT.test(typed)) {
        S.prompt = typed
        if (!S.title) {
          S.title = typed.replace(/\s+/g, ' ').trim().slice(0, 80)
          heartbeat($).catch((err) => logError($, 'heartbeat', err))
        }
      }
      if (await isOff($)) return next(e)
      const context = []
      if (!S.noted) {
        S.noted = true
        context.push(SESSION_NOTE)
      }
      const notes = await takeNotes($)
      if (notes) context.push(notes)
      if (context.length) return next({ ...e, context: [...(e.context ?? []), ...context] })
    } catch (err) {
      logError($, 'reading notes', err)
    }
    return next(e)
  })

  on('command.run', { command: 'redline' }, async ($, e) => {
    try {
      return await runCommand($, e)
    } catch (err) {
      logError($, '/redline', err)
      return { text: 'Redline could not run: ' + (err && err.message ? err.message : String(err)) }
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
    // No layout props beyond the direction: Claude Code refuses (and drops) a tree with the host's own
    // node under a Box that has minWidth, which hid the band in Claude Desktop
    return below ? $.ui.resolve(e).Box({ flexDirection: 'column', children: [line, below] }) : line
  })
}
