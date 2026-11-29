// Claude plan usage (5-hour and weekly limits), read from the Claude account the same way Claude Code's
// /usage does: the OAuth token Claude Code keeps (macOS Keychain "Claude Code-credentials", elsewhere
// ~/.claude/.credentials.json) and GET https://api.anthropic.com/api/oauth/usage. Works whether you use
// Claude in a terminal or in the desktop app. Opt-in (remembered in the extension's global state, not a setting): macOS asks once whether
// the editor may read that Keychain item. The token is never stored or refreshed here.
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { home } from '../review/files'
import { snapshotFromApi } from './controlsModel'
import { config, type ReviewStore } from './store'

const EVERY_MS = 3 * 60 * 1000
const URL = 'https://api.anthropic.com/api/oauth/usage'

async function readToken(): Promise<{ token?: string; expired?: boolean; denied?: boolean; error?: string }> {
  let raw: string | null = null
  let denied = false
  if (process.platform === 'darwin') {
    const res = await new Promise<{ out: string | null; denied: boolean }>((resolve) =>
      execFile(
        'security',
        ['find-generic-password', '-s', 'Claude Code-credentials', '-w'],
        { timeout: 60_000 },
        (err, out, stderr) => {
          if (!err) return resolve({ out: String(out).trim(), denied: false })
          const code = (err as { code?: unknown }).code
          const isDenied =
            Number(code) === 128 || /user interaction is not allowed|canceled|denied/i.test(String(stderr))
          resolve({ out: null, denied: isDenied })
        },
      ),
    )
    raw = res.out
    denied = res.denied
  }
  if (!raw) raw = await fs.readFile(path.join(home(), '.claude', '.credentials.json'), 'utf8').catch(() => null)
  if (!raw) {
    if (denied) return { denied: true, error: 'Keychain access denied — click to retry or turn off' }
    return { error: 'no Claude Code sign-in found on this computer (run `claude` once and log in)' }
  }
  try {
    const c = JSON.parse(raw) as { claudeAiOauth?: { accessToken?: string; expiresAt?: number } }
    const o = c.claudeAiOauth
    if (!o?.accessToken) return { error: 'Claude Code is signed in with an API key, not a Claude plan' }
    if (o.expiresAt && o.expiresAt < Date.now()) return { expired: true }
    return { token: o.accessToken }
  } catch {
    return { error: 'could not read the Claude Code sign-in' }
  }
}

export class AccountUsage implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined
  private last = 0
  private reading = false
  private pausedByDeny = false
  private subs: vscode.Disposable[] = []
  /** Why the last read failed, for the Controls panel; null when it worked */
  static problem: string | null = null

  constructor(
    private store: ReviewStore,
    private log: vscode.OutputChannel,
  ) {
    this.subs.push(
      vscode.window.onDidChangeWindowState((w) => w.focused && void this.read()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (!e.affectsConfiguration('redline.accountUsage')) return
        const setting = config().get<boolean>('accountUsage')
        if (setting === false) void AccountUsage.setOn(false).then(() => this.read(true))
        else if (setting === true) void AccountUsage.setOn(true).then(() => this.read(true))
      }),
      vscode.commands.registerCommand('redline.refreshUsage', () => this.read(true)),
    )
    this.timer = setInterval(() => void this.read(), EVERY_MS)
    void this.read()
  }

  /** The switch lives in globalState: a setting can fail to register when an editor (Cursor) keeps an old manifest */
  static memento: vscode.Memento | undefined
  static isOn(): boolean {
    const stored = AccountUsage.memento?.get<boolean>('redline.accountUsage')
    if (stored !== undefined) return stored
    return config().get<boolean>('accountUsage', false)
  }
  static async setOn(on: boolean): Promise<void> {
    await AccountUsage.memento?.update('redline.accountUsage', on)
    try {
      await config().update('accountUsage', on, vscode.ConfigurationTarget.Global)
    } catch {
      // Setting may not be registered in older manifests (e.g. Cursor before restart)
    }
  }
  private on(): boolean {
    return AccountUsage.isOn()
  }

  async read(force = false): Promise<void> {
    if (!this.on()) {
      AccountUsage.problem = null
      this.pausedByDeny = false
      if (this.store.accountUsage) this.store.setAccountUsage(null)
      return
    }
    if (this.reading) return
    // Don't re-prompt macOS Keychain on focus/timer after the user denied it; wait for an explicit click
    if (!force && this.pausedByDeny) return
    if (!force && Date.now() - this.last < 60_000) return
    this.reading = true
    this.last = Date.now()
    try {
      const t = await readToken()
      if (!t.token) {
        if (t.denied) this.pausedByDeny = true
        AccountUsage.problem = t.expired ? 'sign-in expired: use Claude Code once to renew it' : (t.error ?? 'no token')
        this.store.setAccountUsage(this.store.accountUsage) // redraw
        return
      }
      this.pausedByDeny = false
      const res = await fetch(URL, {
        headers: { Authorization: 'Bearer ' + t.token, 'anthropic-beta': 'oauth-2025-04-20' },
        signal: AbortSignal.timeout(15_000),
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const snap = snapshotFromApi((await res.json()) as never, Date.now())
      AccountUsage.problem = null
      this.store.setAccountUsage(snap)
    } catch (err) {
      AccountUsage.problem = 'could not reach Claude: ' + (err instanceof Error ? err.message : String(err))
      this.log.appendLine('Usage: ' + AccountUsage.problem)
      this.store.setAccountUsage(this.store.accountUsage)
    } finally {
      this.reading = false
    }
  }

  dispose(): void {
    clearInterval(this.timer)
    for (const s of this.subs) s.dispose()
  }
}
