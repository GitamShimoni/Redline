import * as vscode from 'vscode'
import type { Hunk } from '../core/hunks'
import { paletteEntry } from '../../claude-plugin/hooks/lib/colors.js'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { FLAG_LABEL, flagsFor, riskFor } from '../core/flags'
import { stripEol } from '../core/text'
import {
  argvPath,
  bannerHtml,
  hiddenRight,
  insetHtml,
  insetLines,
  withProposedApi,
  type WaitingReview,
} from './insetModel'
import { waitingByRoot } from './plan'
import { config, enabled, type ReviewStore } from './store'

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

/** The probe's answer once it's certain: it can't change until the editor restarts. */
let probed: boolean | undefined

export function insetsProbed(): boolean | undefined {
  return probed
}

/**
 * True when this editor lets us create insets (the proposed API is switched on for us). Probed once: the probe
 * creates a real inset, which shifts the editor's layout (the scrollbars flash), and this runs on every keystroke.
 * Only a certain answer is kept: a throw that isn't "proposed API not enabled" (an editor being closed) is retried.
 */
export function insetsAvailable(): boolean {
  if (probed !== undefined) return probed
  const api = vscode.window as unknown as Partial<InsetApi>
  if (typeof api.createWebviewTextEditorInset !== 'function') return (probed = false)
  const eds = vscode.window.visibleTextEditors
  const ed = eds.find((e) => e.document.uri.scheme === 'file') ?? eds[0]
  if (!ed) return true // can't probe without an editor; try on first use
  try {
    api.createWebviewTextEditorInset(ed, 0, 1).dispose()
    return (probed = true)
  } catch (err) {
    if (/proposed/i.test(String(err))) probed = false
    return false
  }
}

/** How much of a block's right edge this editor's minimap and scrollbar cover. */
function edgeOf(ed: vscode.TextEditor): number {
  const c = vscode.workspace.getConfiguration('editor', ed.document.uri)
  return hiddenRight({
    minimap: c.get<boolean>('minimap.enabled', true),
    side: c.get<string>('minimap.side', 'right'),
    maxColumn: c.get<number>('minimap.maxColumn', 120),
    scale: c.get<number>('minimap.scale', 1),
    renderCharacters: c.get<boolean>('minimap.renderCharacters', true),
    size: c.get<string>('minimap.size', 'proportional'),
    scrollbar: c.get<number>('scrollbar.verticalScrollbarSize', 14),
  })
}

export function richMode(): boolean {
  const style = config().get<string>('style', 'auto')
  return style !== 'classic' && insetsAvailable()
}

/** Keeps one block per change in every visible editor, recreated only when that editor's changes change. */
export class Insets implements vscode.Disposable {
  private byEditor = new Map<
    vscode.TextEditor,
    { sig: string; insets: Inset[]; listeners: vscode.Disposable[]; banner?: Inset; bannerKey?: string }
  >()
  private deletedDeco = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('diffEditor.removedLineBackground'),
  })
  private subs: vscode.Disposable[]

  constructor(private store: ReviewStore) {
    this.subs = [
      store.onDidChange(() => this.drawAll()),
      vscode.window.onDidChangeVisibleTextEditors(() => this.drawAll()),
      vscode.workspace.onDidChangeConfiguration(
        (e) =>
          (e.affectsConfiguration('redline') ||
            e.affectsConfiguration('editor.minimap') ||
            e.affectsConfiguration('editor.scrollbar')) &&
          this.drawAll(),
      ),
    ]
    this.drawAll()
  }

  private drawAll(): void {
    const visible = new Set(vscode.window.visibleTextEditors)
    for (const [ed, st] of this.byEditor) {
      if (!visible.has(ed)) {
        for (const l of st.listeners) l.dispose()
        for (const i of st.insets) i.dispose()
        this.byEditor.delete(ed)
      }
    }
    for (const ed of visible) this.draw(ed)
  }

  private draw(ed: vscode.TextEditor): void {
    const on = richMode()
    // A deleted file is shown as its old text (a read-only redline-index: document): red, with one block
    const del = deletedFile(this.store, ed.document.uri)
    ed.setDecorations(this.deletedDeco, del ? [new vscode.Range(0, 0, Math.max(0, ed.document.lineCount - 1), 0)] : [])
    const rev = on && !del ? this.store.review(ed.document.uri) : undefined
    const root = del ? (on ? del.root : undefined) : rev?.root
    const rel = del?.rel ?? rev?.rel ?? ''
    // A new empty file (or a binary / too large one) has no lines to show: one block for the whole file
    const whole = !!del || (!!rev && !rev.hunks.length && WHOLE_FILE[rev.status] !== undefined)
    const note = del ? 'Deleted file' : rev ? WHOLE_FILE[rev.status] : undefined
    const hunks = whole ? [fileHunk()] : (rev?.hunks ?? [])
    const keys = this.store.reviewFiles(root).map((f) => f.fsPath)
    const fileAt: [number, number] = [keys.indexOf(del?.fsPath ?? ed.document.uri.fsPath) + 1, keys.length]
    const label = root ? this.store.labelOf(root) : ''
    const color = root ? this.store.colorOf(root) : ''
    const tabSize = typeof ed.options.tabSize === 'number' ? ed.options.tabSize : 4
    const reserveRight = edgeOf(ed)
    // Nothing to review in this file while reviews wait elsewhere: a banner above the first line to go on.
    // Not on a pending file (a conflict, or one whose review hasn't loaded yet): that one is reviewed itself
    const pendingHere = this.store.model.pendingFiles().some((f) => f.fsPath === ed.document.uri.fsPath)
    const waiting =
      on && enabled() && !hunks.length && !pendingHere && ed.document.uri.scheme === 'file' ? this.waiting() : undefined
    const banner = waiting?.reviews.length ? waiting : undefined
    const bannerKey = banner ? JSON.stringify([banner.reviews, banner.paused]) : undefined
    const sig = JSON.stringify([
      root,
      label,
      color,
      tabSize,
      reserveRight,
      del ? 'deleted' : rev?.status,
      fileAt,
      hunks.map((h) => h.id + '@' + h.newStart),
      !!banner,
    ])
    const cur = this.byEditor.get(ed)
    if (cur && cur.sig === sig) {
      // Same blocks; only the banner's counts may differ: new text in the same banner, so the code doesn't jump
      if (cur.banner && banner && bannerKey !== cur.bannerKey) {
        cur.banner.webview.html = bannerHtml(banner.reviews, {
          cspSource: cur.banner.webview.cspSource,
          paused: banner.paused,
        })
        cur.bannerKey = bannerKey
      }
      return
    }
    for (const l of cur?.listeners ?? []) l.dispose()
    for (const i of cur?.insets ?? []) i.dispose()
    const insets: Inset[] = []
    const listeners: vscode.Disposable[] = []
    if (root) {
      const api = vscode.window as unknown as InsetApi
      const rgb = paletteEntry(color).rgb
      // Commands act on the real file, also when this editor shows a deleted file's old text
      const uri = del ? vscode.Uri.file(del.fsPath).toString() : ed.document.uri.toString()
      for (const [index, h] of hunks.entries()) {
        // The block sits right above the change (the API counts lines from 0 and puts the block below that line;
        // -1 is above the first line of the file)
        const after = h.newStart - 1
        let inset: Inset
        try {
          inset = api.createWebviewTextEditorInset(ed, after, insetLines(h), { enableScripts: true })
        } catch (err) {
          if (/proposed/i.test(String(err))) probed = false
          this.store.log.appendLine('Rich mode unavailable: ' + String(err))
          break
        }
        const flags = flagsFor(h.newLines.map(stripEol), h.newStart)
        inset.webview.html = insetHtml(h, {
          label,
          rgb,
          mac: process.platform === 'darwin',
          cspSource: inset.webview.cspSource,
          risk: riskFor(rel, h.newLines.length, h.oldLines.length, flags),
          flags: [...new Set(flags.map((f) => FLAG_LABEL[f.kind]))],
          tabSize,
          reserveRight,
          ...(whole ? { note, wholeFile: true } : {}),
          nav: { change: [index + 1, hunks.length], file: fileAt[0] ? fileAt : [1, Math.max(1, fileAt[1])] },
        })
        listeners.push(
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
          }),
        )
        insets.push(inset)
      }
    }
    let bannerInset: Inset | undefined
    if (banner) {
      try {
        const api = vscode.window as unknown as InsetApi
        const inset = api.createWebviewTextEditorInset(ed, -1, 1, { enableScripts: true })
        inset.webview.html = bannerHtml(banner.reviews, { cspSource: inset.webview.cspSource, paused: banner.paused })
        listeners.push(
          inset.webview.onDidReceiveMessage((m: { cmd?: string; dy?: number; root?: string }) => {
            if (m.cmd === 'wheel') return this.scroll(ed, m.dy ?? 0)
            const cmd = {
              continue: 'redline.continueReview',
              open: 'redline.continueReview',
              pause: 'redline.pauseReview',
              choose: 'redline.chooseReviews',
            }[m.cmd ?? '']
            if (cmd) void vscode.commands.executeCommand(cmd, ...(m.root ? [m.root] : []))
          }),
        )
        insets.push(inset)
        bannerInset = inset
      } catch (err) {
        if (/proposed/i.test(String(err))) probed = false
        this.store.log.appendLine('Rich mode unavailable: ' + String(err))
      }
    }
    this.byEditor.set(ed, { sig, insets, listeners, banner: bannerInset, bannerKey })
  }

  /** Reviews waiting (worktrees with files to review, not paused), and how many are paused. */
  private waiting(): { reviews: WaitingReview[]; paused: number } {
    const { roots, paused } = waitingByRoot(this.store.model.pendingFiles(), this.store.paused)
    const reviews = roots.map(([root, files]) => ({
      root,
      label: this.store.labelOf(root),
      rgb: paletteEntry(this.store.colorOf(root)).rgb,
      files,
    }))
    return { reviews, paused }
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
    for (const st of this.byEditor.values()) {
      for (const l of st.listeners) l.dispose()
      for (const i of st.insets) i.dispose()
    }
    this.deletedDeco.dispose()
    for (const d of this.subs) d.dispose()
  }
}

const EXTENSION_ID = 'gitam.redline-inline-review'

/** Files reviewed as a whole (no lines to show), and what their block says. */
export const WHOLE_FILE: Record<string, string> = {
  added: 'New empty file',
  binary: 'Binary file',
  tooLarge: 'File too large to show',
}
/** The pending deleted file an editor shows the old text of (opened by Diff / the Review panel), if any. */
export function deletedFile(store: ReviewStore, uri: vscode.Uri) {
  if (uri.scheme !== 'redline-index') return undefined
  return store.model.pendingFiles().find((f) => f.status === 'deleted' && f.fsPath === uri.fsPath)
}
const fileHunk = (): Hunk => ({ id: '__file', kind: 'add', oldStart: 0, oldLines: [], newStart: 0, newLines: [] })

const quitHint = () => (process.platform === 'darwin' ? 'Cmd+Q' : 'close every window')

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
      if (text) await fs.writeFile(file + '.redline-backup', text)
      await fs.writeFile(file, next)
      log.appendLine('Rich mode: added ' + EXTENSION_ID + ' to ' + file)
    }
    void vscode.window.showInformationMessage(
      `Rich mode is set up. Quit ${vscode.env.appName} completely (${quitHint()}) and open it again to finish.`,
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
      `Redline: quit ${vscode.env.appName} completely (${quitHint()}) and open it again once, to bring back the Accept / Reject blocks.`,
    )
    return true
  }
  // Offer it once, the first time an editor is open and rich mode isn't available yet
  let offering = false
  const offer = async () => {
    if (offering) return
    offering = true
    try {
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
    } finally {
      offering = false
    }
  }
  ctx.subscriptions.push(vscode.window.onDidChangeActiveTextEditor(() => void offer().catch(() => undefined)))
  void offer().catch(() => undefined)
}
