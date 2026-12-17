import * as vscode from 'vscode'
import type { Hunk } from '../core/hunks'
import { acceptFile, acceptHunk, rejectFile, rejectHunk, type Ctx } from '../review/actions'
import type { FileReview, RepoFile } from '../review/model'
import { SerialQueue } from '../review/queue'
import type { Doc, Outcome } from '../review/types'
import { IndexContent } from './editorUi'
import { anchorLine, nextFile, nextTarget, type NavFile } from './plan'
import { config, enabled, type ReviewStore } from './store'
import { stripEol } from '../core/text'
import { upsertWorktree } from '../../claude-plugin/hooks/lib/registry.js'
import { appendInbox, bumpStat, updateRegistry, type StatKey } from '../review/files'

/** The Doc the actions use, over a VS Code document: edits go through WorkspaceEdit, so Cmd+Z undoes them. */
export function vscodeDoc(doc: vscode.TextDocument): Doc {
  return {
    text: () => doc.getText(),
    async replaceLines(start, endExclusive, lines) {
      const end =
        endExclusive < doc.lineCount ? new vscode.Position(endExclusive, 0) : doc.lineAt(doc.lineCount - 1).range.end
      const edit = new vscode.WorkspaceEdit()
      edit.replace(doc.uri, new vscode.Range(new vscode.Position(start, 0), end), lines.join(''))
      if (!(await vscode.workspace.applyEdit(edit))) throw new Error('The editor refused the edit')
    },
    isDirty: () => doc.isDirty,
    async save() {
      await doc.save()
    },
  }
}

const toUri = (u: unknown): vscode.Uri | undefined =>
  u instanceof vscode.Uri ? u : typeof u === 'string' ? vscode.Uri.parse(u) : undefined

export function registerCommands(ctx: vscode.ExtensionContext, store: ReviewStore, log: vscode.OutputChannel): void {
  const model = store.model

  const report = (out: Outcome) => {
    if (out.ok) return
    if (out.reason === 'moved') vscode.window.setStatusBarMessage('$(info) ' + out.message, 3000)
    else if (out.reason === 'error') {
      log.appendLine(out.message)
      void vscode.window.showErrorMessage('Redline: ' + out.message)
    } else void vscode.window.showInformationMessage('Redline: ' + out.message)
  }

  const refreshAfter = async (root: string) => {
    await store.refreshRepo(root)
  }

  /** The document and the change a hunk command is about: explicit args, or the change at the cursor. */
  const target = async (
    uriArg: unknown,
    id: unknown,
  ): Promise<{ doc: vscode.TextDocument; rev: FileReview; hunk: Hunk } | undefined> => {
    const uri = toUri(uriArg) ?? vscode.window.activeTextEditor?.document.uri
    if (!uri) return undefined
    const doc = await vscode.workspace.openTextDocument(uri)
    await store.refreshDoc(doc)
    const rev = store.review(uri)
    if (!rev) return undefined
    let hunk = typeof id === 'string' ? rev.hunks.find((h) => h.id === id) : undefined
    if (!hunk && typeof id !== 'string') {
      const line = vscode.window.activeTextEditor?.selection.active.line ?? 0
      hunk =
        rev.hunks.find((h) => line >= h.newStart && line < h.newStart + Math.max(1, h.newLines.length)) ??
        rev.hunks.find((h) => anchorLine(h, doc.lineCount) === line)
    }
    if (!hunk) {
      vscode.window.setStatusBarMessage('$(info) No change here', 2500)
      return undefined
    }
    return { doc, rev, hunk }
  }

  /** The repository a command is about: the active editor's, else the only one, else ask. */
  const pickRoot = async (onlyActive: boolean): Promise<string | undefined> => {
    const ed = vscode.window.activeTextEditor
    const here = ed && model.locate(ed.document.uri.fsPath)?.root
    const roots = model.roots().filter((r) => !onlyActive || model.isActive(r))
    if (here && roots.includes(here)) return here
    if (roots.length <= 1) return roots[0]
    return vscode.window.showQuickPick(roots, { placeHolder: 'Which repository?' })
  }

  const fileArgs = async (arg: unknown): Promise<{ root: string; rel: string; uri: vscode.Uri } | undefined> => {
    const uri =
      toUri(arg) ??
      (arg && typeof arg === 'object' && 'fsPath' in arg
        ? vscode.Uri.file(String((arg as RepoFile).fsPath))
        : undefined) ??
      vscode.window.activeTextEditor?.document.uri
    if (!uri) return undefined
    const at = model.locate(uri.fsPath)
    return at && model.isActive(at.root) ? { ...at, uri } : undefined
  }

  const openDocFor = (uri: vscode.Uri) =>
    vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString())

  /** The worktree a file (a uri string; default: the active editor's) belongs to. */
  const rootOf = (key?: string) => {
    const at = key ?? vscode.window.activeTextEditor?.document.uri.toString()
    return at ? model.locate(vscode.Uri.parse(at).fsPath)?.root : undefined
  }

  /** Files to step through, in order: paused worktrees are left out, except the one `at` is in. */
  const pendingKeys = (at?: string) => store.reviewFiles(rootOf(at)).map((f) => vscode.Uri.file(f.fsPath).toString())

  const reveal = (ed: vscode.TextEditor, line: number) => {
    const pos = new vscode.Position(line, 0)
    ed.selection = new vscode.Selection(pos, pos)
    ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
  }

  /** Opens a pending file at its first change (a deleted file shows its accepted version). */
  const openAtFirstChange = async (key: string): Promise<boolean> => {
    const uri = vscode.Uri.parse(key)
    const f = model.pendingFiles().find((p) => vscode.Uri.file(p.fsPath).toString() === key)
    if (f?.status === 'deleted') {
      await fullDiff(uri)
      return true
    }
    let doc: vscode.TextDocument
    try {
      doc = await vscode.workspace.openTextDocument(uri)
    } catch (err) {
      // Gone since the list was read (a temp file): refresh so it drops out, and say so
      log.appendLine('Could not open ' + uri.fsPath + ': ' + String(err))
      if (f) await store.refreshRepo(f.root)
      return false
    }
    const ed = await vscode.window.showTextDocument(doc, { preview: false })
    await store.refreshDoc(doc)
    const first = store.review(uri)?.hunks[0]
    reveal(ed, first ? anchorLine(first, doc.lineCount) : 0)
    return true
  }

  /** Re-reads every active repository, so lists and buttons never act on a stale picture. */
  const fresh = async () => {
    for (const r of model.roots().filter((x) => model.isActive(x))) await store.refreshRepo(r)
  }

  const goFile = async (dir: 1 | -1, fromKey?: string) => {
    await fresh()
    // Try each file at most once: one that can't be opened is skipped, never retried in a loop
    const start = fromKey ?? vscode.window.activeTextEditor?.document.uri.toString()
    let from = start
    for (let tries = pendingKeys(start).length; tries > 0; tries--) {
      const key = nextFile(pendingKeys(start), from, dir)
      if (!key) break
      if (await openAtFirstChange(key)) return
      from = key
    }
    if (!pendingKeys(start).length) vscode.window.setStatusBarMessage('$(check) Nothing left to review', 3000)
  }

  /**
   * After an accept or reject in the editor: go to the next change in this file, or, when the
   * file is done, to the next file to review (Cursor-style). keysBefore is the list as it was
   * before the action, so "next" means the file after this one.
   */
  const advance = async (uri: vscode.Uri, keysBefore: string[]) => {
    const key = uri.toString()
    const rev = store.review(uri)
    const ed = vscode.window.activeTextEditor
    if (rev?.hunks.length) {
      if (!ed || ed.document.uri.toString() !== key) return
      const line = ed.selection.active.line
      const next = rev.hunks.find((h) => anchorLine(h, ed.document.lineCount) >= line) ?? rev.hunks[0]!
      return reveal(ed, anchorLine(next, ed.document.lineCount))
    }
    if (!config().get<boolean>('autoAdvance', true)) return
    const left = new Set(pendingKeys(key))
    if (!left.size) {
      const paused = enabled() ? new Set(model.pendingFiles().map((f) => f.root)).size : 0
      return void vscode.window.setStatusBarMessage(
        '$(check) All changes reviewed' +
          (paused ? ` · ${paused} paused review${paused === 1 ? '' : 's'} waiting` : ''),
        3000,
      )
    }
    const i = keysBefore.indexOf(key)
    const order = i >= 0 ? [...keysBefore.slice(i + 1), ...keysBefore.slice(0, i)] : keysBefore
    // This worktree's files first (a worktree under .claude/worktrees sorts in among its repo's files), then the rest
    const here = rootOf(key)
    const same = (k: string) => rootOf(k) === here
    const next = [...order.filter((x) => left.has(x)), ...left]
    for (const k of [...next.filter(same), ...next.filter((k) => !same(k))]) if (await openAtFirstChange(k)) return
  }

  /** Runs a file action from the editor, then moves on to the next file when this one is done. */
  const withAdvance = async (arg: vscode.Uri | undefined, fn: () => Promise<boolean>) => {
    const uri = arg ?? vscode.window.activeTextEditor?.document.uri
    const before = pendingKeys(uri?.toString())
    const done = await fn()
    if (uri && done !== false) await advance(uri, before)
  }

  /** Counters, and for a reject a note so Claude doesn't redo it (delivered with the next prompt). */
  const recordOutcome = async (root: string, key: StatKey, note?: string, sessionId?: string | null) => {
    try {
      const dir = await model.git(root)?.irDir()
      if (!dir) return
      await bumpStat(dir, key)
      if (note) await appendInbox(dir, { kind: 'note', text: note, ...(sessionId ? { sessionId } : {}) })
    } catch (err) {
      log.appendLine('Recording the outcome: ' + String(err))
    }
  }

  /** What an action needs to know about a file: its baseline store, git, and who wrote the change. */
  const ctxFor = async (root: string, fsPath: string, rel: string, sessionId?: string | null): Promise<Ctx> => {
    const git = model.git(root)!
    return {
      baselines: (await model.baselines(root))!,
      git,
      irDir: await git.irDir(),
      file: fsPath,
      rel,
      sessionId: sessionId ?? null,
      stage: config().get<boolean>('stageOnAccept', true),
    }
  }

  /** The file's text now: the open document's, else the disk's, null when it's gone. */
  const currentText = async (uri: vscode.Uri): Promise<string | null> => {
    const doc = openDocFor(uri)
    if (doc) return doc.getText()
    try {
      return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri))
    } catch {
      return null
    }
  }

  const doAcceptFile = async (arg: unknown): Promise<boolean> => {
    const f = await fileArgs(arg)
    if (!f) return false
    const writer = await store.writerOf(f.root, f.uri.fsPath, [])
    const out = await acceptFile(await ctxFor(f.root, f.uri.fsPath, f.rel, writer), await currentText(f.uri))
    report(out)
    if (out.ok) await recordOutcome(f.root, 'accepted')
    await refreshAfter(f.root)
    return out.ok
  }

  const doRejectFile = async (arg: unknown, confirmed = false): Promise<boolean> => {
    const f = await fileArgs(arg)
    if (!f) return false
    // A file Claude created is deleted by a reject: ask before rejectFile writes its History entry, so a
    // cancelled delete leaves no "rejected" row behind (and no Undo that would rewrite the file)
    const created = (await (await model.baselines(f.root))?.entry(f.uri.fsPath))?.existed === false
    if (created && !confirmed) {
      const ok =
        (await vscode.window.showWarningMessage(
          `Delete new file ${f.rel}?`,
          { modal: true, detail: 'You can undo this with Cmd+Z / Ctrl+Z.' },
          'Delete',
        )) === 'Delete'
      if (!ok) return false
    }
    const doc = openDocFor(f.uri)
    const writer = await store.writerOf(f.root, f.uri.fsPath, [])
    const out = await rejectFile(
      await ctxFor(f.root, f.uri.fsPath, f.rel, writer),
      doc ? vscodeDoc(doc) : undefined,
      await currentText(f.uri),
    )
    if (out.ok && out.restoreText !== undefined) {
      await vscode.workspace.fs.writeFile(f.uri, new TextEncoder().encode(out.restoreText))
      // A deleted file was shown as its old text: show the restored file instead
      if (vscode.window.activeTextEditor?.document.uri.scheme === IndexContent.scheme)
        await vscode.window.showTextDocument(f.uri, { preview: false })
    } else if (out.ok && out.deleteFile) {
      const edit = new vscode.WorkspaceEdit()
      edit.deleteFile(f.uri, { ignoreIfNotExists: true })
      if (!(await vscode.workspace.applyEdit(edit))) {
        report({ ok: false, reason: 'error', message: `The editor refused to delete ${f.rel}` })
        return false
      }
    } else report(out)
    // Only after the delete was confirmed: a cancelled reject must not tell Claude it was rejected
    if (out.ok)
      await recordOutcome(
        f.root,
        'rejected',
        `the whole of \`${f.rel}\` (it was reset to the accepted version)`,
        writer,
      )
    await refreshAfter(f.root)
    return out.ok
  }

  const start = async (rootArg?: string) => {
    const root = rootArg ?? (await pickRoot(false))
    if (!root) return void vscode.window.showInformationMessage('Redline: no git repository in this workspace.')
    const pending = await model.uncommitted(root)
    const name = vscode.workspace.asRelativePath(root, false) || root
    let reviewUncommitted = false
    if (pending) {
      const n = `${pending} uncommitted file${pending === 1 ? '' : 's'}`
      const review = `Review these ${pending}`
      const fresh = 'Start fresh'
      const go = await vscode.window.showInformationMessage(
        `Start review in ${name}?`,
        {
          modal: true,
          detail:
            `${name} has ${n} right now.\n\n` +
            `"${review}": they all show up for review now (choose this when Claude already made changes).\n` +
            `"${fresh}": they count as accepted, and only changes from now on show up.`,
        },
        review,
        fresh,
      )
      if (!go) return
      reviewUncommitted = go === review
    }
    await model.start(root, reviewUncommitted)
    await updateRegistry((r) => upsertWorktree(r, { path: root, name: root.split(/[\\/]/).pop() }))
    await store.refreshShared()
    await store.refreshRepo(root)
    vscode.window.setStatusBarMessage('$(check) Redline is on in ' + name, 3000)
  }

  const navFiles = async (): Promise<Array<NavFile & { uri: vscode.Uri }>> => {
    const out: Array<NavFile & { uri: vscode.Uri }> = []
    for (const f of store.reviewFiles(rootOf())) {
      const uri = vscode.Uri.file(f.fsPath)
      if (f.status === 'deleted' || f.binary || f.status === 'conflict') {
        out.push({ key: uri.toString(), lines: [], uri })
        continue
      }
      try {
        const doc = await vscode.workspace.openTextDocument(uri)
        await store.refreshDoc(doc)
        out.push({
          key: uri.toString(),
          lines: (store.review(uri)?.hunks ?? []).map((h) => anchorLine(h, doc.lineCount)),
          uri,
        })
      } catch {
        out.push({ key: uri.toString(), lines: [], uri })
      }
    }
    return out
  }

  const go = async (dir: 1 | -1) => {
    await fresh()
    const files = await navFiles()
    const ed = vscode.window.activeTextEditor
    const t = nextTarget(files, ed ? { key: ed.document.uri.toString(), line: ed.selection.active.line } : null, dir)
    if (!t) return
    const file = files.find((f) => f.key === t.key)!
    const deleted =
      model.pendingFiles().find((p) => vscode.Uri.file(p.fsPath).toString() === t.key)?.status === 'deleted'
    if (deleted) return fullDiff(file.uri)
    const editor = await vscode.window.showTextDocument(file.uri, { preview: false })
    const pos = new vscode.Position(t.line, 0)
    editor.selection = new vscode.Selection(pos, pos)
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport)
  }

  const showList = async () => {
    await fresh()
    type Item = vscode.QuickPickItem & { file?: RepoFile; action?: 'acceptAll' | 'rejectAll' }
    const btn = (icon: string, tooltip: string) => ({ iconPath: new vscode.ThemeIcon(icon), tooltip })
    const accept = btn('check', 'Accept file')
    const reject = btn('close', 'Reject file')
    const diff = btn('diff', 'Full diff')
    const files = model.pendingFiles()
    if (!files.length) return void vscode.window.showInformationMessage('Redline: nothing to review.')
    const qp = vscode.window.createQuickPick<Item>()
    qp.placeholder = 'Changes to review'
    qp.items = [
      { label: '$(check-all) Accept all', action: 'acceptAll' },
      { label: '$(discard) Reject all', action: 'rejectAll' },
      { label: '', kind: vscode.QuickPickItemKind.Separator },
      ...files.map((f) => ({
        label: f.rel,
        description:
          f.status === 'added'
            ? 'new'
            : f.status === 'deleted'
              ? 'deleted'
              : f.status === 'conflict'
                ? 'conflict'
                : f.binary
                  ? 'binary'
                  : `+${f.added} −${f.removed}`,
        file: f,
        buttons: f.status === 'conflict' ? [] : [accept, reject, diff],
      })),
    ]
    qp.onDidTriggerItemButton(async (e) => {
      const f = e.item.file
      if (!f) return
      if (e.button === accept) await doAcceptFile(f)
      else if (e.button === reject) await doRejectFile(f)
      else await fullDiff(vscode.Uri.file(f.fsPath))
      qp.hide()
    })
    qp.onDidAccept(async () => {
      const it = qp.selectedItems[0]
      qp.hide()
      if (!it) return
      if (it.action === 'acceptAll') return acceptAll()
      if (it.action === 'rejectAll') return rejectAll()
      if (!it.file) return
      if (it.file.status === 'deleted') return fullDiff(vscode.Uri.file(it.file.fsPath))
      await vscode.window.showTextDocument(vscode.Uri.file(it.file.fsPath), { preview: false })
      const rev = store.review(vscode.Uri.file(it.file.fsPath))
      const first = rev?.hunks[0]
      const ed = vscode.window.activeTextEditor
      if (first && ed) {
        const pos = new vscode.Position(anchorLine(first, ed.document.lineCount), 0)
        ed.selection = new vscode.Selection(pos, pos)
        ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter)
      }
    })
    qp.onDidHide(() => qp.dispose())
    qp.show()
  }

  const acceptAll = () =>
    store.quietly(async () => {
      const files = model.pendingFiles().filter((f) => f.status !== 'conflict')
      for (const f of files) {
        const uri = vscode.Uri.file(f.fsPath)
        const writer = await store.writerOf(f.root, f.fsPath, [])
        const out = await acceptFile(await ctxFor(f.root, f.fsPath, f.rel, writer), await currentText(uri))
        report(out)
        if (out.ok) await recordOutcome(f.root, 'accepted')
      }
      for (const r of new Set(files.map((f) => f.root))) await refreshAfter(r)
    })

  const rejectAll = async () => {
    const files = model.pendingFiles().filter((f) => f.status !== 'conflict')
    if (!files.length) return
    const ok = await vscode.window.showWarningMessage(
      `Reject all changes in ${files.length} file${files.length === 1 ? '' : 's'}?`,
      {
        modal: true,
        detail: 'Every file goes back to its accepted version. New files are deleted. Undo is in History.',
      },
      'Reject all',
    )
    if (ok !== 'Reject all') return
    await store.quietly(async () => {
      for (const f of files) await doRejectFile(f, true)
    })
  }

  const fullDiff = async (arg?: unknown) => {
    const uri = toUri(arg) ?? vscode.window.activeTextEditor?.document.uri
    const at = uri && model.locate(uri.fsPath)
    if (!uri || !at) return
    const left = IndexContent.uri(at.root, at.rel, uri.fsPath)
    const exists = await vscode.workspace.fs.stat(uri).then(
      () => true,
      () => false,
    )
    const name = at.rel.split('/').pop()
    if (!exists) return void vscode.window.showTextDocument(left, { preview: true })
    await vscode.commands.executeCommand('vscode.diff', left, uri, `${name} (accepted ↔ pending)`, { preview: true })
  }

  const showInline = async (uriArg: unknown, id: unknown) => {
    const t = await target(uriArg, id)
    if (!t) return
    const ed = await vscode.window.showTextDocument(t.doc, { preview: false })
    // The built-in quick-diff peek shows the next change after the cursor, against the staged version
    const line = t.hunk.newStart === 0 ? t.doc.lineCount - 1 : t.hunk.newStart - 1
    const pos = new vscode.Position(Math.max(0, line), 0)
    ed.selection = new vscode.Selection(pos, pos)
    try {
      await vscode.commands.executeCommand('editor.action.dirtydiff.next')
    } catch (err) {
      log.appendLine('Show inline fell back to the hover: ' + String(err))
      const at = new vscode.Position(anchorLine(t.hunk, t.doc.lineCount), 0)
      ed.selection = new vscode.Selection(at, at)
      await vscode.commands.executeCommand('editor.action.showHover')
    }
  }

  // Accepts and rejects run one at a time: each reads the baseline (or the document), decides, then writes.
  // None of these calls another of them through executeCommand, or it would wait for itself.
  const actions = new SerialQueue()
  const SERIAL = new Set([
    'redline.acceptHunk',
    'redline.rejectHunk',
    'redline.acceptFile',
    'redline.rejectFile',
    'redline.acceptAll',
    'redline.rejectAll',
  ])

  const reg = (id: string, fn: (...args: unknown[]) => unknown) =>
    ctx.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        try {
          if (SERIAL.has(id)) await actions.run(async () => fn(...args))
          else await fn(...args)
        } catch (err) {
          log.appendLine(id + ': ' + String(err))
          void vscode.window.showErrorMessage('Redline: ' + (err instanceof Error ? err.message : String(err)))
        }
      }),
    )

  reg('redline.start', (root) => start(typeof root === 'string' ? root : undefined))
  reg('redline.stop', async () => {
    const root = await pickRoot(true)
    if (!root) return
    await model.stop(root)
    await store.refreshRepo(root)
  })
  reg('redline.acceptBaseline', async () => {
    const root = await pickRoot(true)
    if (root) await start(root)
  })
  /** A file reviewed as a whole (new empty, binary, too large): the change-level keys act on the file. */
  const wholeFile = (u: unknown): vscode.Uri | undefined => {
    const uri = toUri(u) ?? vscode.window.activeTextEditor?.document.uri
    const rev = uri && store.review(uri)
    return rev && !rev.hunks.length && ['added', 'binary', 'tooLarge'].includes(rev.status) ? uri : undefined
  }

  reg('redline.acceptHunk', async (u, id, opts) => {
    const quiet = !!(opts as { quiet?: boolean } | undefined)?.quiet
    const whole = wholeFile(u)
    if (whole) return quiet ? void (await doAcceptFile(whole)) : withAdvance(whole, () => doAcceptFile(whole))
    const t = await target(u, id)
    if (!t) return
    const before = pendingKeys(t.doc.uri.toString())
    const writer = await store.writerOf(t.rev.root, t.doc.uri.fsPath, t.hunk.newLines.map(stripEol))
    const c = await ctxFor(t.rev.root, t.doc.uri.fsPath, t.rev.rel, writer)
    const out = await acceptHunk(c, vscodeDoc(t.doc), t.hunk.id)
    if (out.ok) await recordOutcome(t.rev.root, 'accepted')
    report(out)
    await refreshAfter(t.rev.root)
    if (out.ok && !quiet) await advance(t.doc.uri, before)
  })
  reg('redline.rejectHunk', async (u, id, opts) => {
    const quiet = !!(opts as { quiet?: boolean } | undefined)?.quiet
    const whole = wholeFile(u)
    if (whole) return quiet ? void (await doRejectFile(whole, true)) : withAdvance(whole, () => doRejectFile(whole))
    const t = await target(u, id)
    if (!t) return
    // Rejecting the only change of a new file is rejecting the file: it's deleted (after a confirm)
    if (t.rev.status === 'added' && t.rev.hunks.length === 1)
      return quiet
        ? void (await doRejectFile(t.doc.uri, true)) // part of a bulk reject the user already confirmed
        : withAdvance(t.doc.uri, () => doRejectFile(t.doc.uri))
    const before = pendingKeys(t.doc.uri.toString())
    const first = stripEol(t.hunk.newLines[0] ?? t.hunk.oldLines[0] ?? '')
      .trim()
      .slice(0, 80)
    // Who wrote it, read before the reject changes the file: the note goes to that session only
    const writer = await store.writerOf(t.rev.root, t.doc.uri.fsPath, t.hunk.newLines.map(stripEol))
    const c = await ctxFor(t.rev.root, t.doc.uri.fsPath, t.rev.rel, writer)
    const out = await rejectHunk(c, vscodeDoc(t.doc), t.hunk.id)
    if (out.ok)
      await recordOutcome(
        t.rev.root,
        'rejected',
        `\`${t.rev.rel}\` line ${t.hunk.newStart + 1} (${first || 'a removal'})`,
        writer,
      )
    report(out)
    await refreshAfter(t.rev.root)
    if (out.ok && !quiet) await advance(t.doc.uri, before)
  })
  // Quiet calls (a panel row's bulk accept / reject) are awaited too: the action queue and store.quietly() only
  // hold while the promise runs, so a dropped promise let the next action and the redraw start mid-write
  reg('redline.acceptFile', async (u, opts) => {
    if ((opts as { quiet?: boolean } | undefined)?.quiet) await doAcceptFile(u)
    else await withAdvance(toUri(u), () => doAcceptFile(u))
  })
  reg('redline.rejectFile', async (u, opts) => {
    const o = opts as { quiet?: boolean; confirmed?: boolean } | undefined
    if (o?.quiet) await doRejectFile(u, !!o.confirmed)
    else await withAdvance(toUri(u), () => doRejectFile(u, !!o?.confirmed))
  })
  reg('redline.nextFile', () => goFile(1))
  // From a change's block: the editor may not be focused (the click was in the block), so the file is passed
  reg('redline.gotoFile', (u, dir) => goFile(dir === -1 ? -1 : 1, toUri(u)?.toString()))
  reg('redline.gotoChange', async (u, id, dir) => {
    const uri = toUri(u)
    if (!uri) return
    const rev = store.review(uri)
    const hunks = rev?.hunks ?? []
    const i = hunks.findIndex((h) => h.id === id)
    const j = i + (dir === -1 ? -1 : 1)
    if (i < 0 || j < 0 || j >= hunks.length) return goFile(dir === -1 ? -1 : 1, uri.toString())
    const ed = await vscode.window.showTextDocument(uri, { preview: false })
    reveal(ed, anchorLine(hunks[j]!, ed.document.lineCount))
  })
  reg('redline.prevFile', () => goFile(-1))
  // From the continue banner: the first file of one worktree's review, or of any review when no root is given
  reg('redline.continueReview', async (root) => {
    await fresh()
    const keys = store
      .reviewFiles(typeof root === 'string' ? root : undefined)
      .filter((f) => typeof root !== 'string' || f.root === root)
      .map((f) => vscode.Uri.file(f.fsPath).toString())
    for (const k of keys) if (await openAtFirstChange(k)) return
    vscode.window.setStatusBarMessage('$(check) Nothing left to review there', 3000)
  })
  reg('redline.acceptAll', acceptAll)
  reg('redline.rejectAll', rejectAll)
  reg('redline.next', () => go(1))
  reg('redline.prev', () => go(-1))
  reg('redline.list', showList)
  reg('redline.fullDiff', (u) => fullDiff(u))
  reg('redline.showInline', (u, id) => showInline(u, id))
}
