import * as path from 'node:path'
import * as vscode from 'vscode'
import { matchWhy } from '../../claude-plugin/hooks/lib/why.js'
import { WT_FILES } from '../../claude-plugin/hooks/lib/paths.js'
import { parseJson } from '../../claude-plugin/hooks/lib/jsonl.js'
import type { Hunk } from '../core/hunks'
import { stripEol } from '../core/text'
import { ask, buildAskPrompt } from '../review/ask'
import { appendInbox, bumpStat, readOutbox, readText, readWhy, writeAtomic } from '../review/files'
import type { ReviewStore } from './store'

interface SavedComment {
  who: string
  text: string
  trusted?: boolean
}
interface SavedThread {
  id: string
  file: string
  start: number
  end: number
  comments: SavedComment[]
  fixes: Array<{ id: string; ts: number; sessionId?: string; state: 'queued' | 'sent' | 'done' | 'no-session' }>
}

class Note implements vscode.Comment {
  mode = vscode.CommentMode.Preview
  body: vscode.MarkdownString
  author: vscode.CommentAuthorInformation
  constructor(
    who: string,
    text: string,
    trusted = false,
    readonly label?: string,
  ) {
    this.author = { name: who }
    this.body = new vscode.MarkdownString(text, true)
    // Only trust Redline's own generated action links, never untrusted model or user text
    if (trusted) this.body.isTrusted = { enabledCommands: ['redline.startSession'] }
  }
}

interface Live {
  saved: SavedThread
  thread: vscode.CommentThread
  root: string
}

/**
 * Ask / Fix threads under a change, Overwatch-style but in the file: VS Code's comment threads.
 * Ask → a forked copy of the session that made the change answers (Haiku from the code as fallback).
 * Fix → a message to the live session that owns the worktree; its result is a new change to review.
 */
export class Threads implements vscode.Disposable {
  private ctl = vscode.comments.createCommentController('redline', 'Redline')
  private live = new Map<vscode.CommentThread, Live>()
  private loaded = new Set<string>()
  private updatingFixes = false
  private subs: vscode.Disposable[] = []

  constructor(private store: ReviewStore) {
    this.ctl.options = {
      prompt: 'Ask about this change, or describe a fix…',
      placeHolder: 'Ask (why…?) or Fix (rename…, handle…)',
    }
    this.subs.push(
      store.onDidChangeShared(() => void this.updateFixes().catch(() => undefined)),
      vscode.workspace.onDidOpenTextDocument((d) => void this.restore(d).catch(() => undefined)),
    )
    for (const d of vscode.workspace.textDocuments) void this.restore(d).catch(() => undefined)
  }

  private async irDir(root: string): Promise<string | undefined> {
    return this.store.model.git(root)?.irDir()
  }

  private async loadAll(root: string): Promise<SavedThread[]> {
    const dir = await this.irDir(root)
    if (!dir) return []
    const v = parseJson(await readText(path.join(dir, WT_FILES.threads)), { threads: [] }) as {
      threads?: SavedThread[]
    }
    return Array.isArray(v.threads) ? v.threads : []
  }

  private async save(root: string): Promise<void> {
    const dir = await this.irDir(root)
    if (!dir) return
    const mine = [...this.live.values()].filter((l) => l.root === root).map((l) => l.saved)
    const others = (await this.loadAll(root)).filter((t) => !mine.some((m) => m.id === t.id))
    await writeAtomic(path.join(dir, WT_FILES.threads), JSON.stringify({ threads: [...others, ...mine] }))
  }

  /** Threads saved for this file come back when it opens. */
  private async restore(doc: vscode.TextDocument): Promise<void> {
    if (doc.uri.scheme !== 'file' || this.loaded.has(doc.uri.fsPath)) return
    const at = this.store.model.locate(doc.uri.fsPath)
    if (!at || !this.store.model.isActive(at.root)) return
    this.loaded.add(doc.uri.fsPath)
    for (const t of (await this.loadAll(at.root)).filter((x) => x.file === doc.uri.fsPath))
      this.show(doc.uri, at.root, t)
  }

  private show(uri: vscode.Uri, root: string, saved: SavedThread, expand = false): Live {
    // The box opens under the range's last line: anchor it on the first line, so a long change
    // doesn't put it a screen away from the Ask button that opened it
    const range = new vscode.Range(saved.start, 0, saved.start, 0)
    const thread = this.ctl.createCommentThread(
      uri,
      range,
      saved.comments.map((c) => new Note(c.who, c.text, !!c.trusted)),
    )
    thread.label = `${this.store.labelOf(root)} · lines ${saved.start + 1}–${saved.end + 1}`
    thread.canReply = true
    thread.contextValue = 'redline'
    thread.collapsibleState = expand
      ? vscode.CommentThreadCollapsibleState.Expanded
      : vscode.CommentThreadCollapsibleState.Collapsed
    const l = { saved, thread, root }
    this.live.set(thread, l)
    return l
  }

  /** Opens a thread on a change (or on the selected lines). */
  async open(doc: vscode.TextDocument, root: string, hunk: Hunk | undefined, sel?: vscode.Selection): Promise<void> {
    const start = sel && !sel.isEmpty ? sel.start.line : hunk ? hunk.newStart : (sel?.active.line ?? 0)
    const end =
      sel && !sel.isEmpty ? sel.end.line : hunk ? hunk.newStart + Math.max(0, hunk.newLines.length - 1) : start
    const existing = [...this.live.values()].find((l) => l.saved.file === doc.uri.fsPath && l.saved.start === start)
    if (existing) {
      // Setting Expanded on a thread the user folded doesn't always reopen it: draw it again, open
      this.live.delete(existing.thread)
      existing.thread.dispose()
      this.show(doc.uri, root, existing.saved, true)
      return this.reveal(doc, start)
    }
    const saved: SavedThread = {
      id: Date.now().toString(36),
      file: doc.uri.fsPath,
      start,
      end: Math.min(end, doc.lineCount - 1),
      comments: [],
      fixes: [],
    }
    this.show(doc.uri, root, saved, true)
    this.reveal(doc, start)
  }

  /** Scrolls the box into view: it opens under `line`. */
  private reveal(doc: vscode.TextDocument, line: number): void {
    const ed = vscode.window.visibleTextEditors.find((e) => e.document.uri.toString() === doc.uri.toString())
    ed?.revealRange(
      new vscode.Range(line, 0, Math.min(line + 10, doc.lineCount - 1), 0),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport,
    )
  }

  private push(l: Live, who: string, text: string, trusted = false): number {
    const idx = l.saved.comments.push({ who, text, ...(trusted ? { trusted: true } : {}) }) - 1
    l.thread.comments = [...l.thread.comments, new Note(who, text, trusted)]
    return idx
  }

  private replaceAt(l: Live, idx: number, who: string, text: string): void {
    l.saved.comments[idx] = { who, text }
    const next = [...l.thread.comments]
    next[idx] = new Note(who, text)
    l.thread.comments = next
  }

  private context(l: Live, doc: vscode.TextDocument) {
    const lines = `${l.saved.start + 1}–${l.saved.end + 1}`
    const rev = this.store.review(doc.uri)
    const hunk = rev?.hunks.find(
      (h) => h.newStart <= l.saved.end && h.newStart + Math.max(1, h.newLines.length) > l.saved.start,
    )
    const diff = hunk
      ? [...hunk.oldLines.map((x) => '- ' + stripEol(x)), ...hunk.newLines.map((x) => '+ ' + stripEol(x))].join('\n')
      : doc.getText(new vscode.Range(l.saved.start, 0, l.saved.end + 1, 0))
    return { lines, hunk, diff, rel: this.store.model.locate(doc.uri.fsPath)?.rel ?? doc.uri.fsPath }
  }

  async ask(reply: vscode.CommentReply): Promise<void> {
    const l = this.live.get(reply.thread)
    if (!l || !reply.text.trim()) return
    const doc = await vscode.workspace.openTextDocument(reply.thread.uri)
    const c = this.context(l, doc)
    const history = l.saved.comments.map((x) => ({ who: x.who, text: x.text }))
    this.push(l, 'You', reply.text)
    const pendingIdx = this.push(l, 'Claude', '_thinking…_')
    try {
      let why: { prompt?: string; reasoning?: string } | null = null
      const git = this.store.model.git(l.root)
      if (git && c.hunk) why = matchWhy(await readWhy(await git.irDir()), doc.uri.fsPath, c.hunk.newLines.map(stripEol))
      // Ask the session that wrote this change (it knows why); otherwise the newest one in the worktree
      const writer = (why as { sessionId?: string } | null)?.sessionId
      const session =
        (writer && this.store.sessions.find((b) => b.sessionId === writer)) || this.store.lastSession(l.root)
      const prompt = buildAskPrompt({
        worktree: l.root,
        file: c.rel,
        lines: c.lines,
        diff: c.diff,
        why,
        history,
        question: reply.text,
      })
      const r = await ask(prompt, { sessionId: session?.sessionId, sessionCwd: session?.cwd, worktree: l.root })
      this.replaceAt(l, pendingIdx, r.from === 'session' ? 'Claude (from the session)' : 'Haiku (code only)', r.text)
      if (git) await bumpStat(await git.irDir(), 'asked')
      await this.save(l.root)
    } catch (err) {
      this.replaceAt(
        l,
        pendingIdx,
        'Redline',
        'Could not ask Claude: ' + (err instanceof Error ? err.message : String(err)),
      )
      await this.save(l.root).catch(() => undefined)
    }
  }

  async fix(reply: vscode.CommentReply): Promise<void> {
    const l = this.live.get(reply.thread)
    if (!l || !reply.text.trim()) return
    const doc = await vscode.workspace.openTextDocument(reply.thread.uri)
    const c = this.context(l, doc)
    const git = this.store.model.git(l.root)
    if (!git) return
    const dir = await git.irDir()
    this.push(l, 'You (fix)', reply.text)
    // The fix goes to the session that wrote this change, when it's still running; else any live session there
    const writer = c.hunk ? await this.store.writerOf(l.root, doc.uri.fsPath, c.hunk.newLines.map(stripEol)) : null
    const live = this.store.liveBeat(writer) ?? this.store.liveSession(l.root)
    if (!live) {
      l.saved.fixes.push({ id: '', ts: Date.now(), state: 'no-session' })
      this.push(l, 'Redline', this.noSessionText(l.root), true)
      await this.save(l.root)
      return
    }
    const msg = await appendInbox(dir, {
      kind: 'fix',
      text: reply.text,
      file: c.rel,
      lines: c.lines,
      threadId: l.saved.id,
      sessionId: live.sessionId,
    })
    l.saved.fixes.push({ id: msg.id, ts: msg.ts, sessionId: live.sessionId, state: 'queued' })
    this.push(
      l,
      'Redline',
      `⏳ queued for ${this.store.labelOf(l.root)}` + (live.state === 'busy' ? ' · Claude is busy, it runs next' : ''),
    )
    await bumpStat(dir, 'fixed')
    await this.save(l.root)
  }

  private noSessionText(root: string): string {
    const args = encodeURIComponent(JSON.stringify([root]))
    return `No live Claude session works in ${this.store.labelOf(root)} right now. [Start a session here](command:redline.startSession?${args}) and send the fix again.`
  }

  /** Moves fix statuses along: queued → sent (the mod delivered it) → done (the session went idle after). */
  private async updateFixes(): Promise<void> {
    if (this.updatingFixes) return
    this.updatingFixes = true
    try {
      const byRoot = new Map<string, Live[]>()
      for (const l of this.live.values())
        if (l.saved.fixes.some((f) => f.state === 'queued' || f.state === 'sent'))
          byRoot.set(l.root, [...(byRoot.get(l.root) ?? []), l])
      for (const [root, lives] of byRoot) {
        const git = this.store.model.git(root)
        if (!git) continue
        const outbox = await readOutbox(await git.irDir())
        let changed = false
        for (const l of lives) {
          for (const f of l.saved.fixes) {
            const sent = outbox.find((o) => o.id === f.id)
            const beat =
              (f.sessionId && this.store.sessions.find((b) => b.sessionId === f.sessionId)) ||
              this.store.lastSession(root)
            if (f.state === 'queued' && sent) {
              f.state = 'sent'
              f.ts = sent.ts
              this.push(l, 'Redline', `➜ sent to ${this.store.labelOf(root)}: Claude is working on it`)
              changed = true
            } else if (f.state === 'sent' && beat && beat.state === 'idle' && beat.ts > f.ts + 1000) {
              f.state = 'done'
              this.push(l, 'Redline', '✓ done: review the new change below')
              changed = true
            }
          }
        }
        if (changed) await this.save(root)
      }
    } finally {
      this.updatingFixes = false
    }
  }

  dispose(): void {
    this.ctl.dispose()
    for (const d of this.subs) d.dispose()
  }
}
