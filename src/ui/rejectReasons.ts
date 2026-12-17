// After a reject, a small "Why?" in the status bar for a few seconds. Ignore it and nothing happens.
// Click it and say why: Claude gets the reason with the next prompt, and once the same reason was given a few
// times, a quiet "Rule?" item offers to add it to CLAUDE.md so it stops coming back. Never a popup.
import * as path from 'node:path'
import * as vscode from 'vscode'
import { appendInbox, readText, writeAtomic } from '../review/files'
import {
  addReason,
  markReason,
  readReasons,
  recentReasons,
  ruleLine,
  suggestions,
  withRule,
  writeReasons,
  type Reason,
} from '../review/reasons'
import { config, type ReviewStore } from './store'

export interface Rejected {
  root: string
  rel: string
  /** Where in the file, for the note to Claude: "line 12", or "the whole file". */
  where: string
  /** The session that wrote the change: the reason goes to it only. */
  writer?: string | null
}

const rejected = new vscode.EventEmitter<Rejected>()

/** Called by the reject commands after a single (not bulk) reject went through. */
export function afterReject(r: Rejected): void {
  if (config().get<boolean>('learnFromRejects', true)) rejected.fire(r)
}

const ASK_FOR_MS = 10_000

export class RejectReasons implements vscode.Disposable {
  private why = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 48)
  private rule = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 47)
  private subs: vscode.Disposable[] = []
  private last: Rejected | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The repository whose suggested rule the "Rule?" item stands for. */
  private ruleRoot: string | undefined

  constructor(
    private store: ReviewStore,
    private log: vscode.OutputChannel,
  ) {
    this.why.text = '$(comment) Why?'
    this.why.tooltip = 'Say why you rejected that change. Claude hears it with your next prompt. Optional.'
    this.why.command = 'redline.rejectReason'
    this.rule.command = 'redline.reviewRuleSuggestion'
    this.subs.push(
      this.why,
      this.rule,
      rejected.event((r) => this.offer(r)),
      vscode.commands.registerCommand('redline.rejectReason', () => this.ask()),
      vscode.commands.registerCommand('redline.reviewRuleSuggestion', () => this.reviewRule()),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('redline.learnFromRejects') && !config().get<boolean>('learnFromRejects', true))
          this.hideAll()
      }),
    )
    void this.checkRules()
  }

  private offer(r: Rejected): void {
    this.last = r
    this.why.show()
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.why.hide(), ASK_FOR_MS)
  }

  private async irDir(root: string): Promise<string | undefined> {
    return (await this.store.model.git(root)?.irDir()) ?? undefined
  }

  /** Pick an earlier reason or type a new one. Escape: nothing is saved. */
  private async ask(): Promise<void> {
    const r = this.last
    this.why.hide()
    if (!r) return void vscode.window.setStatusBarMessage('Redline: nothing rejected just now.', 3000)
    const dir = await this.irDir(r.root)
    if (!dir) return
    const known = recentReasons(await readReasons(dir))
    const text = await pickReason(known, r.rel)
    if (!text) return
    try {
      await writeReasons(dir, addReason(await readReasons(dir), text, r.rel, new Date()))
      await appendInbox(dir, {
        kind: 'note',
        text: `\`${r.rel}\` ${r.where}, and their reason: ${text}`,
        ...(r.writer ? { sessionId: r.writer } : {}),
      })
      vscode.window.setStatusBarMessage('$(check) Claude will hear why', 2500)
    } catch (err) {
      this.log.appendLine('Saving the reason: ' + String(err))
    }
    await this.checkRules()
  }

  /** Shows "Rule?" when a repository has a reason given often enough, hides it when none has. */
  private async checkRules(): Promise<void> {
    if (!config().get<boolean>('learnFromRejects', true)) return
    for (const root of this.store.model.roots()) {
      const dir = await this.irDir(root)
      const top = dir ? suggestions(await readReasons(dir))[0] : undefined
      if (!top) continue
      this.ruleRoot = root
      this.rule.text = '$(lightbulb) Rule?'
      this.rule.tooltip = `You rejected changes for "${top.text}" ${top.count} times. Click to make it a rule for Claude.`
      return this.rule.show()
    }
    this.ruleRoot = undefined
    this.rule.hide()
  }

  private async reviewRule(): Promise<void> {
    const root = this.ruleRoot
    const dir = root && (await this.irDir(root))
    if (!root || !dir) return this.rule.hide()
    const top = suggestions(await readReasons(dir))[0]
    if (!top) return this.checkRules()
    const add = { label: '$(add) Add to CLAUDE.md', detail: ruleLine(top.text).slice(2) }
    const edit = { label: '$(edit) Edit, then add to CLAUDE.md' }
    const never = { label: '$(close) Don\u2019t suggest this again' }
    const pick = await vscode.window.showQuickPick([add, edit, never], {
      title: `Rejected ${top.count} times for the same reason`,
      placeHolder: `Make "${top.text}" a rule Claude follows in this repository?`,
    })
    if (!pick) return
    if (pick === never) {
      await writeReasons(dir, markReason(await readReasons(dir), top.text, 'dismissed'))
      return this.checkRules()
    }
    let line = ruleLine(top.text)
    if (pick === edit) {
      const typed = await vscode.window.showInputBox({ title: 'The rule for Claude', value: line.slice(2) })
      if (!typed?.trim()) return
      line = ruleLine(typed)
    }
    try {
      const file = path.join(root, 'CLAUDE.md')
      await writeAtomic(file, withRule(await readText(file), line))
      await writeReasons(dir, markReason(await readReasons(dir), top.text, 'added'))
      vscode.window.setStatusBarMessage('$(check) Added to CLAUDE.md', 3000)
    } catch (err) {
      this.log.appendLine('Adding the rule: ' + String(err))
      void vscode.window.showErrorMessage('Redline: could not write CLAUDE.md: ' + String(err))
    }
    await this.checkRules()
  }

  private hideAll(): void {
    this.why.hide()
    this.rule.hide()
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    for (const s of this.subs) s.dispose()
  }
}

/** Earlier reasons first (most given on top); typing adds the typed text as the first choice. */
async function pickReason(known: Reason[], rel: string): Promise<string | undefined> {
  const qp = vscode.window.createQuickPick()
  const base = known.map((r) => ({ label: r.text, description: `${r.count}\u00d7` }))
  qp.title = `Why did you reject this change in ${path.basename(rel)}?`
  qp.placeholder = known.length ? 'Pick a reason or type a new one' : 'Type the reason, e.g. "don\u2019t add comments"'
  qp.items = base
  qp.onDidChangeValue((v) => {
    const t = v.trim()
    qp.items =
      t && !base.some((b) => b.label.toLowerCase() === t.toLowerCase())
        ? [{ label: t, description: 'new' }, ...base]
        : base
  })
  return new Promise((resolve) => {
    let done = false
    qp.onDidAccept(() => {
      done = true
      resolve(qp.selectedItems[0]?.label ?? (qp.value.trim() || undefined))
      qp.hide()
    })
    qp.onDidHide(() => {
      if (!done) resolve(undefined)
      qp.dispose()
    })
    qp.show()
  })
}
