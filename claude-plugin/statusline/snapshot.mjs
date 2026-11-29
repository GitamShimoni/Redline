// Claude Code status-line command for Redline.
// Saves context % and plan usage per session to ~/.claude/inline-review/usage/<session>.json, then
// prints your previous status line (if you had one) or a short default. Claude Code runs this on every update.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { FILES, userDir } from '../hooks/lib/paths.js'
import { snapshotFromStatus, usageText } from '../hooks/lib/usage.js'

let input = ''
try {
  input = readFileSync(0, 'utf8')
} catch {
  input = ''
}
let status = {}
try {
  status = JSON.parse(input)
} catch {
  status = {}
}

const dir = userDir(homedir())
const snap = snapshotFromStatus(status)
if (snap.sessionId) {
  try {
    const d = join(dir, FILES.usage)
    mkdirSync(d, { recursive: true })
    const file = join(d, String(snap.sessionId).replace(/[^\w.-]/g, '_') + '.json')
    const tmp = file + '.' + process.pid + '.tmp'
    writeFileSync(tmp, JSON.stringify(snap))
    renameSync(tmp, file)
  } catch {
    // never break the status line
  }
}

let previous = null
try {
  previous = JSON.parse(readFileSync(join(dir, FILES.previousStatusLine), 'utf8')).command || null
} catch {
  previous = null
}

if (previous) {
  const r =
    process.platform === 'win32'
      ? spawnSync(previous, { input, encoding: 'utf8', timeout: 5000, shell: true })
      : spawnSync('/bin/sh', ['-c', previous], { input, encoding: 'utf8', timeout: 5000 })
  process.stdout.write(r.stdout || '')
} else {
  const ctx = snap.contextPct != null ? `ctx ${Math.round(snap.contextPct)}% · ` : ''
  process.stdout.write(`${snap.model ? snap.model + ' · ' : ''}${ctx}${usageText(snap)}`)
}
