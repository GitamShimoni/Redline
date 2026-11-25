import * as vscode from 'vscode'
import type { Hunk } from '../core/hunks'
import { paletteEntry } from '../../claude-plugin/hooks/lib/colors.js'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { FLAG_LABEL, flagsFor, riskFor } from '../core/flags'
import { stripEol } from '../core/text'
import { argvPath, insetHtml, insetLines, withProposedApi } from './insetModel'
import { config, type ReviewStore } from './store'

/**
 * Rich mode: a real block inside the code above each change (VS Code's proposed "editorInsets" API), with
 * real buttons and the removed lines as red rows, Cursor-style. Falls back to the CodeLens row when the API
 * isn't enabled for this extension.
 */

interface InsetApi {
  createWebviewTextEditorInset(
    editor: vscode.TextEditor,
    line: number,
    height: number,
    options?: vscode.WebviewOptions,
  ): Inset
}
interface Inset {
  readonly webview: vscode.Webview
  readonly onDidDispose: vscode.Event<void>
  dispose(): void
}

/** True when this editor lets us create insets (the proposed API is switched on for us). */
export function insetsAvailable(): boolean {
  const api = vscode.window as unknown as Partial<InsetApi>
  if (typeof api.createWebviewTextEditorInset !== 'function') return false
  const ed = vscode.window.visibleTextEditors[0]
  if (!ed) return true // can't probe without an editor; try on first use
  try {
    api.createWebviewTextEditorInset(ed, 0, 1).dispose()
    return true
  } catch {
    return false
  }
}

export function richMode(): boolean {
  const style = config().get<string>('style', 'auto')
  return style !== 'classic' && insetsAvailable()
}

/** Keeps one block per change in every visible editor, recreated only when that editor's changes change. */
export class Insets implements vscode.Disposable {
  private byEditor = new Map<vscode.TextEditor, { sig: string; insets: Inset[] }>()
  private subs: vscode.Disposable[]

  constructor(private store: ReviewStore) {
    this.subs = [
      store.onDidChange(() => this.drawAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.drawAll()),
      vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('redline') && this.drawAll()),
    ]
    this.drawAll()
  }

  private drawAll(): void {
    const visible = new Set(vscode.window.visibleTextEditors)
    for (const [ed, st] of this.byEditor) {
      if (!visible.has(ed)) {
        for (const i of st.insets) i.dispose()
        this.byEditor.delete(ed)
      }
    }
    for (const ed of visible) this.draw(ed)
  }

  private draw(ed: vscode.TextEditor): void {
    const on = richMode()
    const rev = on ? this.store.review(ed.document.uri) : undefined
    // A new empty file (or a binary / too large one) has no lines to show: one block for the whole file
    const whole = !!rev && !rev.hunks.length && WHOLE_FILE[rev.status] !== undefined
    const hunks = whole ? [fileHunk()] : (rev?.hunks ?? [])
    const keys = this.store.model.pendingFiles().map((f) => f.fsPath)
    const fileAt: [number, number] = [keys.indexOf(ed.document.uri.fsPath) + 1, keys.length]
    const sig = JSON.stringify([rev?.root, rev?.status, fileAt, hunks.map((h) => h.id + '@' + h.newStart)])
    const cur = this.byEditor.get(ed)
    if (cur && cur.sig === sig) return
    for (const i of cur?.insets ?? []) i.dispose()
    const insets: Inset[] = []
    if (rev) {
      const api = vscode.window as unknown as InsetApi
      const label = this.store.labelOf(rev.root)
      const rgb = paletteEntry(this.store.colorOf(rev.root)).rgb
      const uri = ed.document.uri.toString()
      for (const [index, h] of hunks.entries()) {
        // The block sits right above the change (the API counts lines from 0 and puts the block below that line;
        // -1 is above the first line of the file)
        const after = h.newStart - 1
        let inset: Inset
        try {
          inset = api.createWebviewTextEditorInset(ed, after, insetLines(h), { enableScripts: true })
        } catch (err) {
          this.store.log.appendLine('Rich mode unavailable: ' + String(err))
          break
        }
        const flags = flagsFor(h.newLines.map(stripEol), h.newStart)
        inset.webview.html = insetHtml(h, {
          label,
          rgb,
          mac: process.platform === 'darwin',
          cspSource: inset.webview.cspSource,
          risk: riskFor(rev.rel, h.newLines.length, h.oldLines.length, flags),
          flags: [...new Set(flags.map((f) => FLAG_LABEL[f.kind]))],
          tabSize: typeof ed.options.tabSize === 'number' ? ed.options.tabSize : 4,
          ...(whole ? { note: WHOLE_FILE[rev.status], wholeFile: true } : {}),
          nav: { change: [index + 1, hunks.length], file: fileAt[0] ? fileAt : [1, Math.max(1, fileAt[1])] },
        })
        inset.webview.onDidReceiveMessage((m: { cmd?: string; dy?: number }) => {
          if (m.cmd === 'wheel') return this.scroll(ed, m.dy ?? 0)
          const step = { prevChange: -1, nextChange: 1, prevFile: -1, nextFile: 1 }[m.cmd ?? '']
          if (step)
            return void vscode.commands.executeCommand(
              m.cmd!.endsWith('File') ? 'redline.gotoFile' : 'redline.gotoChange',
              ...(m.cmd!.endsWith('File') ? [uri, step] : [uri, h.id, step]),
            )
          const cmd = (
            (whole
              ? { accept: 'redline.acceptFile', reject: 'redline.rejectFile', diff: 'redline.fullDiff' }
              : {
                  accept: 'redline.acceptHunk',
                  reject: 'redline.rejectHunk',
                  ask: 'redline.ask',
                  why: 'redline.why',
                  diff: 'redline.fullDiff',
                }) as Record<string, string>
          )[m.cmd ?? '']
          if (cmd) void vscode.commands.executeCommand(cmd, uri, whole ? undefined : h.id)
        })
        insets.push(inset)
      }
    }
    this.byEditor.set(ed, { sig, insets })
  }

  /** Scrolls an editor by a wheel's pixels (from a block, which can't pass the wheel on itself). */
  private wheelRest = 0
  private scroll(ed: vscode.TextEditor, dy: number): void {
    const conf = vscode.workspace.getConfiguration('editor', ed.document.uri)
    const size = conf.get<number>('fontSize', 14)
    const lh = conf.get<number>('lineHeight', 0)
    const line = lh > 8 ? lh : lh > 0 ? lh * size : Math.round(size * 1.5)
    this.wheelRest += dy / line
    const n = Math.trunc(this.wheelRest)
    if (!n) return
    this.wheelRest -= n
    if (vscode.window.activeTextEditor === ed)
      void vscode.commands.executeCommand('editorScroll', { to: n > 0 ? 'down' : 'up', by: 'line', value: Math.abs(n) })
    else {
      // editorScroll moves the focused editor only; this one isn't focused
      const top = Math.max(0, Math.min(ed.document.lineCount - 1, (ed.visibleRanges[0]?.start.line ?? 0) + n))
      ed.revealRange(new vscode.Range(top, 0, top, 0), vscode.TextEditorRevealType.AtTop)
    }
  }

  dispose(): void {
    for (const st of this.byEditor.values()) for (const i of st.insets) i.dispose()
    for (const d of this.subs) d.dispose()
  }
}

const EXTENSION_ID = 'gitam.redline'

/** Files reviewed as a whole (no lines to show), and what their block says. */
export const WHOLE_FILE: Record<string, string> = {
  added: 'New empty file',
  binary: 'Binary file',
  tooLarge: 'File too large to show',
}
const fileHunk = (): Hunk => ({ id: '__file', kind: 'add', oldStart: 0, oldLines: [], newStart: 0, newLines: [] })

/**
 * Rich mode needs one line in the editor's argv.json ("enable-proposed-api") and a restart. The command
 * adds it; the editor offers it once when rich mode isn't on yet.
 */
export function registerRichModeSetup(ctx: vscode.ExtensionContext, log: vscode.OutputChannel): void {
  const enable = async () => {
    const file = argvPath(vscode.env.appName, os.homedir())
    let text = ''
    try {
      text = await fs.readFile(file, 'utf8')
    } catch {
      text = ''
    }
    const next = withProposedApi(text, EXTENSION_ID)
    if (next !== text) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      if (text) await fs.writeFile(file + '.inline-review-backup', text)
      await fs.writeFile(file, next)
      log.appendLine('Rich mode: added ' + EXTENSION_ID + ' to ' + file)
    }
    void vscode.window.showInformationMessage(
      `Rich mode is set up. Quit ${vscode.env.appName} completely (Cmd+Q) and open it again to finish.`,
      { modal: true },
    )
  }
  ctx.subscriptions.push(
    vscode.commands.registerCommand('redline.enableRichMode', () =>
      enable().catch((err) => vscode.window.showErrorMessage('Redline: ' + String(err))),
    ),
  )
  // Rich mode was on for the old name (inline-review): switch it on for Redline too, then ask for one restart
  const migrate = async () => {
    const file = argvPath(vscode.env.appName, os.homedir())
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    if (!text.includes('"gitam.inline-review"') || text.includes(`"${EXTENSION_ID}"`)) return false
    await fs.writeFile(file + '.redline-backup', text)
    await fs.writeFile(file, withProposedApi(text, EXTENSION_ID))
    log.appendLine('Rich mode: carried over to ' + EXTENSION_ID + ' in ' + file)
    void vscode.window.showInformationMessage(
      `Redline: quit ${vscode.env.appName} completely (Cmd+Q) and open it again once, to bring back the Accept / Reject blocks.`,
    )
    return true
  }
  // Offer it once, the first time an editor is open and rich mode isn't available yet
  const offer = async () => {
    if (await migrate().catch(() => false)) return
    if (config().get<string>('style', 'auto') === 'classic' || ctx.globalState.get('redline.richOffered')) return
    if (!vscode.window.activeTextEditor || insetsAvailable()) return
    await ctx.globalState.update('redline.richOffered', true)
    const pick = await vscode.window.showInformationMessage(
      'Redline can show changes like Cursor: real Accept / Reject buttons and removed code as red rows, inside the file. Turn on rich mode? (one-time setup, then restart)',
      'Turn on',
      'Not now',
    )
    if (pick === 'Turn on') await enable()
  }
  ctx.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => void offer()))
  void offer()
}
