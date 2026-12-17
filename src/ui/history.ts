// The History panel (every accept / reject, with Undo), plus "New task" and "Add review notes to CLAUDE.md".
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'
import { fileKey } from '../../claude-plugin/hooks/lib/paths.js'
import { SESSION_NOTE } from '../../claude-plugin/hooks/lib/baselines.js'
import { repoRootOf } from '../git/worktrees'
import { beforeText, list, markUndone, prune, type HistoryEntry } from '../review/history'
import type { Node } from './sidebarModel'
import { enabled, type ReviewStore } from './store'

interface Row extends HistoryEntry {
  root: string
  irDir: string
}

const ago = (ts: number): string => {
  const s = Math.round((Date.now() - ts) / 1000)
  if (s < 60) return 'now'
  if (s < 3600) return Math.round(s / 60) + 'm'
  if (s < 86400) return Math.round(s / 3600) + 'h'
  return Math.round(s / 86400) + 'd'
}

class HistoryTree implements vscode.TreeDataProvider<Node> {
  private emitter = new vscode.EventEmitter<Node | undefined>()
  readonly onDidChangeTreeData = this.emitter.event
  nodes: Node[] = []
  set(nodes: Node[]): void {
    this.nodes = nodes
    this.emitter.fire(undefined)
  }
  getChildren(n?: Node): Node[] {
    return n ? [] : this.nodes
  }
  getTreeItem(n: Node): vscode.TreeItem {
    const it = new vscode.TreeItem(n.label, vscode.TreeItemCollapsibleState.None)
    it.id = n.id
    it.description = n.description
    it.tooltip = n.tooltip
    it.contextValue = n.contextValue
    if (n.icon)
      it.iconPath = new vscode.ThemeIcon(
        n.icon,
        n.iconColor === 'ok'
          ? new vscode.ThemeColor('testing.iconPassed')
          : n.iconColor === 'high'
            ? new vscode.ThemeColor('errorForeground')
            : undefined,
      )
    if (n.command) it.command = { command: n.command.command, title: n.label, arguments: n.command.args }
    return it
  }
  dispose(): void {
    this.emitter.dispose()
  }
}

export function registerHistory(ctx: vscode.ExtensionContext, store: ReviewStore, log: vscode.OutputChannel): void {
  const model = store.model
  const tree = new HistoryTree()
  let rows: Row[] = []
  let timer: NodeJS.Timeout | undefined

  const draw = async () => {
    if (!enabled()) return tree.set([])
    const all: Row[] = []
    for (const root of model.roots().filter((r) => model.isActive(r))) {
      try {
        const irDir = await model.git(root)!.irDir()
        for (const e of await list(irDir)) all.push({ ...e, root, irDir })
      } catch (err) {
        log.appendLine('History: ' + String(err))
      }
    }
    rows = all.sort((a, b) => b.ts - a.ts).slice(0, 100)
    const many = new Set(rows.map((r) => r.root)).size > 1
    tree.set(
      rows.length
        ? rows.map((r) => ({
            id: 'h:' + r.id,
            label: path.basename(r.rel) + (r.scope === 'change' ? ' · line ' + r.lines : ''),
            description:
              (r.undone ? 'undone · ' : '') +
              (r.action === 'accept' ? 'accepted' : 'rejected') +
              ' · ' +
              ago(r.ts) +
              (many ? ' · ' + store.labelOf(r.root) : ''),
            tooltip: `${r.action === 'accept' ? 'Accepted' : 'Rejected'} ${r.scope === 'file' ? 'the whole file' : 'lines ' + r.lines} of ${r.rel}\n${new Date(r.ts).toLocaleString()}${r.undone ? '\n(undone)' : '\nUse ↶ to undo'}`,
            icon: r.undone ? 'circle-slash' : r.action === 'accept' ? 'check' : 'discard',
            iconColor: r.undone ? undefined : r.action === 'accept' ? 'ok' : 'high',
            contextValue: r.undone ? 'history-undone' : 'history',
            command: { command: 'vscode.open', args: [vscode.Uri.file(r.file)] },
          }))
        : [{ id: 'h:none', label: 'Nothing yet', description: 'accepts and rejects show up here', icon: 'history' }],
    )
  }
  const schedule = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void draw(), 300)
  }

  const view = vscode.window.createTreeView('redline.history', { treeDataProvider: tree })
  ctx.subscriptions.push(view, tree, { dispose: () => clearTimeout(timer) }, store.onDidChange(schedule))
  void draw()

  const reg = (id: string, fn: (...args: unknown[]) => unknown) =>
    ctx.subscriptions.push(
      vscode.commands.registerCommand(id, async (...args: unknown[]) => {
        try {
          await fn(...args)
        } catch (err) {
          log.appendLine(id + ': ' + String(err))
          void vscode.window.showErrorMessage('Redline: ' + (err instanceof Error ? err.message : String(err)))
        }
      }),
    )

  /** Writes a file's text through the editor when it's open (so Cmd+Z works), else on disk; null deletes it. */
  const writeFile = async (file: string, text: string | null) => {
    const uri = vscode.Uri.file(file)
    if (text === null) {
      const edit = new vscode.WorkspaceEdit()
      edit.deleteFile(uri, { ignoreIfNotExists: true })
      if (!(await vscode.workspace.applyEdit(edit)))
        throw new Error('The editor refused to delete ' + path.basename(file))
      return
    }
    const doc = vscode.workspace.textDocuments.find((d) => fileKey(d.uri.fsPath) === fileKey(file))
    if (!doc) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, text)
      return
    }
    const edit = new vscode.WorkspaceEdit()
    edit.replace(uri, new vscode.Range(new vscode.Position(0, 0), doc.lineAt(doc.lineCount - 1).range.end), text)
    if (!(await vscode.workspace.applyEdit(edit)))
      throw new Error('The editor refused to restore ' + path.basename(file))
    await doc.save()
  }

  const readNow = async (file: string): Promise<string | null> => {
    const doc = vscode.workspace.textDocuments.find((d) => fileKey(d.uri.fsPath) === fileKey(file))
    if (doc) return doc.getText()
    return fs.readFile(file, 'utf8').catch(() => null)
  }

  const undo = async (arg: unknown) => {
    const id = arg && typeof arg === 'object' && 'id' in arg ? String((arg as Node).id).replace(/^h:/, '') : ''
    const r = rows.find((x) => x.id === id)
    if (!r || r.undone) return
    // history.jsonl is a plain file: never write outside the repo it belongs to, whatever path it names
    const inside = path.relative(r.root, r.file)
    if (!inside || inside.startsWith('..') || path.isAbsolute(inside))
      return void vscode.window.showWarningMessage(`Redline: not undoing ${r.rel}: it is outside its repository.`)
    const bl = await model.baselines(r.root)
    if (!bl) return void vscode.window.showWarningMessage('Redline: that repository is no longer open.')
    const before = await beforeText(r.irDir, r)
    if (before === undefined)
      return void vscode.window.showWarningMessage(
        `Redline: cannot undo ${path.basename(r.rel)} because its saved history snapshot is missing.`,
      )
    if (r.action === 'accept') {
      // The change is up for review again: the baseline goes back to what it was before the accept
      const accepted = await bl.text(r.file)
      await bl.set(r.file, before)
      // If the accept was also staged in git, unstage it the same way (only when git still has exactly that)
      try {
        const git = model.git(r.root)
        if (git) {
          const idx = await git.readIndex(r.rel)
          const staged = idx && !idx.binary && !idx.conflict ? idx.text : null
          const now = accepted === undefined ? await readNow(r.file) : accepted
          if (staged !== null && staged === now) {
            if (before === null) await git.removeFromIndex(r.rel)
            else await git.writeIndex(r.rel, before, idx?.mode)
          }
        }
      } catch (err) {
        log.appendLine('Undo: unstaging ' + r.rel + ': ' + String(err))
      }
    } else {
      // Later edits to this file would be overwritten: ask first
      const later = rows.some((x) => x.file === r.file && x.ts > r.ts && !x.undone)
      if (later) {
        const ok = await vscode.window.showWarningMessage(
          `Undo the reject in ${r.rel}?`,
          {
            modal: true,
            detail: 'The file was changed again since. Undoing puts it back as it was before the reject.',
          },
          'Undo',
        )
        if (ok !== 'Undo') return
      }
      // The file was back to its baseline (so not tracked anymore): keep that as the baseline, then put the change back
      if ((await bl.entry(r.file)) === undefined) await bl.add(r.file, await readNow(r.file))
      await writeFile(r.file, before)
    }
    await markUndone(r.irDir, r)
    void prune(r.irDir).catch(() => undefined)
    await store.refreshRepo(r.root)
    vscode.window.setStatusBarMessage(`$(discard) Undid the ${r.action} in ${path.basename(r.rel)}`, 3000)
    await draw()
  }

  reg('redline.undoHistory', undo)
  reg('redline.refreshHistory', draw)

  /** The repository a command is about: the active editor's, else the only one, else ask. */
  const pickRepo = async (placeHolder: string): Promise<string | undefined> => {
    const ed = vscode.window.activeTextEditor
    const here = ed && model.locate(ed.document.uri.fsPath)?.root
    const mains = new Set<string>()
    for (const r of [...(here ? [here] : []), ...model.roots()]) {
      const main = await repoRootOf(r).catch(() => null)
      if (main) mains.add(main)
    }
    const list = [...mains]
    if (list.length <= 1) return list[0]
    const pick = await vscode.window.showQuickPick(
      list.map((p) => ({ label: path.basename(p), description: p, p })),
      { placeHolder },
    )
    return pick?.p
  }

  reg('redline.newTask', async () => {
    const repo = await pickRepo('New task in which repository?')
    if (!repo) return void vscode.window.showInformationMessage('Redline: no git repository in this workspace.')
    const raw = await vscode.window.showInputBox({
      prompt: `New task in ${path.basename(repo)}: Claude starts in its own worktree (.claude/worktrees/<name>)`,
      placeHolder: 'short name, e.g. fix-login',
      validateInput: (v) => {
        const s = v.trim().replace(/\s+/g, '-')
        if (!s) return undefined
        if (s.startsWith('-')) return 'Name cannot start with -'
        return /^[A-Za-z0-9._-]+$/.test(s) ? undefined : 'Letters, digits, - _ . only'
      },
    })
    if (raw === undefined) return
    const name = raw.trim().replace(/\s+/g, '-')
    const term = vscode.window.createTerminal({ name: 'Claude · ' + (name || 'new task'), cwd: repo })
    term.show()
    term.sendText(name ? `claude --worktree ${name}` : 'claude --worktree')
  })

  reg('redline.addClaudeNotes', async () => {
    const repo = await pickRepo("Add review notes to which repository's CLAUDE.md?")
    if (!repo) return
    const file = path.join(repo, 'CLAUDE.md')
    const old = await fs.readFile(file, 'utf8').catch(() => '')
    if (old.includes('Redline')) {
      await vscode.window.showTextDocument(vscode.Uri.file(file))
      return void vscode.window.setStatusBarMessage('$(check) CLAUDE.md already has the review notes', 3000)
    }
    const block = '\n## Code review\n\n' + SESSION_NOTE.replace('Redline is on:', 'This repo uses Redline:') + '\n'
    await fs.writeFile(file, (old ? old.replace(/\n*$/, '\n') : '# CLAUDE.md\n') + block)
    await vscode.window.showTextDocument(vscode.Uri.file(file))
    vscode.window.setStatusBarMessage('$(check) Added review notes to CLAUDE.md', 3000)
  })
}
