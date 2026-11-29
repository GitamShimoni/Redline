// Pure parts of rich mode (no `vscode`), unit-tested.
import { randomBytes } from 'node:crypto'
import type { Hunk } from '../core/hunks'
import { stripEol } from '../core/text'

export const MAX_REMOVED_SHOWN = 30

const svg = (d: string) =>
  `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`
const ICON = {
  up: svg('M4 10l4-4 4 4'),
  down: svg('M4 6l4 4 4-4'),
  left: svg('M10 4L6 8l4 4'),
  right: svg('M6 4l4 4-4 4'),
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** "🟦 be-kling4" → "be-kling4": the block draws the worktree's color as a dot instead. */
const plainLabel = (s: string) => s.replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, '')

const makeNonce = () => randomBytes(16).toString('base64')

/** The block's HTML: header with buttons, then the removed lines. Pure. */
export function insetHtml(
  h: Hunk,
  opts: {
    label: string
    rgb: number[]
    mac: boolean
    cspSource: string
    risk?: string
    flags?: string[]
    position?: string
    /** the editor's tab size, so removed lines with tabs line up with the code */
    tabSize?: number
    /** pixels at the right edge hidden under the minimap and scrollbar (see hiddenRight) */
    reserveRight?: number
    /** a whole-file block: what it is ("New empty file"), and file-level buttons */
    note?: string
    wholeFile?: boolean
    /** where this is: [change, of changes] in the file, [file, of files] to review */
    nav?: { change: [number, number]; file: [number, number] }
  },
): string {
  const removed = h.oldLines
  const shown = removed.slice(0, MAX_REMOVED_SHOWN)
  const more = removed.length - shown.length
  const k = (mac: string, other: string) => (opts.mac ? mac : other)
  const rows = shown
    // No sign and no padding: a removed line's text starts at the same column as the code under it,
    // so indentation (Python!) reads the same. The red stripe is drawn over the left edge, not before it.
    .map((l) => `<div class="row del">${esc(stripEol(l)) || '&nbsp;'}</div>`)
    .join('')
  const color = `rgb(${opts.rgb.join(',')})`
  const what = opts.wholeFile ? ' file' : ''
  const changeNav = opts.nav && opts.nav.change[1] > 1
  const fileNav = opts.nav && opts.nav.file[1] > 1
  const stepper = (prev: string, next: string, at: [number, number], what: string, icons: [string, string]) =>
    `<span class="seg"><button class="icon" data-cmd="${prev}" title="Previous ${what}">${icons[0]}</button>` +
    `<span class="count" title="${what} ${at[0]} of ${at[1]}">${at[0]} / ${at[1]}</span>` +
    `<button class="icon" data-cmd="${next}" title="Next ${what}">${icons[1]}</button></span>`
  const nonce = makeNonce()
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  /* Cursor-style: quiet chrome, one filled action, shortcuts shown in place. Theme colors only, so every theme fits.
     Actions sit on the right, Cursor's order. The block is as wide as the editor including the minimap, so the right
     edge keeps clear of it (reserveRight); the worktree name on the left shrinks first when space runs out. */
  :root {
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --line: var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128,128,128,.35)));
    --hover: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.18));
    --ok: var(--vscode-testing-iconPassed, #3fb950);
    --no: var(--vscode-errorForeground, #f14c4c);
    --red: var(--vscode-inputValidation-errorBorder, #d1242f);
  }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: transparent; }
  body { --rows: ${1 + shown.length + (more ? 1 : 0)}; --row: calc(100vh / var(--rows));
         font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
         font-weight: var(--vscode-editor-font-weight); tab-size: ${opts.tabSize ?? 4}; -moz-tab-size: ${opts.tabSize ?? 4}; }
  .row { height: var(--row); line-height: var(--row); white-space: pre; overflow: hidden; }
  .bar { display: flex; align-items: center; gap: 4px; padding: 0 ${(opts.reserveRight ?? 0) + 6}px 0 6px; white-space: nowrap;
         font-family: var(--vscode-font-family); font-size: 11px; color: var(--muted); }
  .bar > * { flex: none; }
  .spacer { flex: 1 1 0; }
  .who { flex: 0 1 auto; display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: ${color}; flex: none; box-shadow: 0 0 0 2px color-mix(in srgb, ${color} 25%, transparent); }
  .who .name { font-weight: 500; color: var(--fg); opacity: .85; }
  button { font: inherit; color: inherit; border: 1px solid transparent; background: transparent; cursor: pointer;
           height: min(20px, calc(var(--row) - 2px)); padding: 0 7px; border-radius: 5px;
           display: inline-flex; align-items: center; gap: 5px; transition: background .12s, border-color .12s, color .12s; }
  button:hover { background: var(--hover); color: var(--fg); }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  .text { color: var(--muted); }
  /* The two decisions: larger than the rest (the whole line's height), filled green and red */
  .accept, .reject { color: #fff; font-size: 12px; font-weight: 600; padding: 0 11px; gap: 6px;
                     height: calc(var(--row) - 1px); }
  .accept { background: color-mix(in srgb, var(--ok) 78%, #000); border-color: color-mix(in srgb, var(--ok) 60%, #000); }
  .accept:hover { background: color-mix(in srgb, var(--ok) 92%, #000); color: #fff; }
  .reject { background: color-mix(in srgb, var(--red) 88%, #000); border-color: color-mix(in srgb, var(--red) 70%, #000); }
  .reject:hover { background: var(--red); color: #fff; }
  kbd { font: inherit; font-size: 10px; opacity: .6; letter-spacing: .02em; }
  .accept kbd, .reject kbd { opacity: .8; }
  .seg { display: inline-flex; align-items: center; border: 1px solid var(--line); border-radius: 5px;
         height: min(20px, calc(var(--row) - 2px)); box-sizing: border-box; }
  .seg button { height: 100%; padding: 0 3px; border: 0; border-radius: 4px; }
  .icon svg { width: 12px; height: 12px; display: block; }
  .count { color: var(--fg); opacity: .8; font-variant-numeric: tabular-nums; padding: 0 2px; font-size: 10.5px; }
  .tag { display: inline-flex; align-items: center; gap: 4px; padding: 0 6px; border-radius: 9px; font-size: 10.5px;
         height: 16px; line-height: 16px; }
  .tag::before { content: ''; width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
  .tag.high { color: var(--no); background: color-mix(in srgb, var(--no) 14%, transparent); }
  .tag.medium, .tag.flag { color: var(--vscode-editorWarning-foreground, #cca700);
         background: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 13%, transparent); }
  .del { background: var(--vscode-diffEditor-removedLineBackground, rgba(230,70,70,.2)); color: var(--vscode-editor-foreground);
         box-shadow: inset 2px 0 0 var(--vscode-editorGutter-deletedBackground, #e05252); }
  .more { color: var(--muted); padding-left: 11px; font-family: var(--vscode-font-family); font-size: 11px; }
  @media (max-width: 760px) { kbd, .tag { display: none; } }
  @media (max-width: 560px) { .text, .who .name, .position { display: none; } }
</style></head><body>
<div class="row bar">
  <span class="who" title="${esc(plainLabel(opts.label))}"><span class="dot"></span><span class="name">${esc(plainLabel(opts.label))}</span>${opts.position ? `<span class="position">· ${esc(opts.position)}</span>` : ''}${opts.note ? `<span>· ${esc(opts.note)}</span>` : ''}</span>
  ${opts.risk && opts.risk !== 'low' ? `<span class="tag ${esc(opts.risk)}">${opts.risk === 'high' ? 'High risk' : 'Medium risk'}</span>` : ''}
  ${(opts.flags ?? []).map((f) => `<span class="tag flag">${esc(f)}</span>`).join('')}
  <span class="spacer"></span>
  ${changeNav ? stepper('prevChange', 'nextChange', opts.nav!.change, 'change', [ICON.up, ICON.down]) : ''}
  ${fileNav ? stepper('prevFile', 'nextFile', opts.nav!.file, 'file to review', [ICON.left, ICON.right]) : ''}
  ${opts.wholeFile ? '' : '<button class="text" data-cmd="ask" title="Ask Claude about this change">Ask</button><button class="text" data-cmd="why" title="Why Claude made this change">Why</button>'}
  <button class="text" data-cmd="diff" title="Open the full diff of this file">Diff</button>
  <button class="reject" data-cmd="reject" title="Put the old lines back (Cmd+Z undoes it)">Reject${what}<kbd>${k('⌥⌘N', 'Ctrl+Alt+N')}</kbd></button>
  <button class="accept" data-cmd="accept" title="Keep this change">Accept${what}<kbd>${k('⌥⌘Y', 'Ctrl+Alt+Y')}</kbd></button>
</div>
${rows}${more ? `<div class="row more">… ${more} more removed lines (Diff shows all)</div>` : ''}
${insetScript(nonce)}</body></html>`
}

/** Buttons post { cmd, root }; the mouse wheel goes to the editor. Shared by change blocks and the banner. */
const insetScript = (nonce: string) => `<script nonce="${nonce}">
  const vscode = acquireVsCodeApi()
  document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) vscode.postMessage({ cmd: b.dataset.cmd, root: b.dataset.root }) })
  // The block is a frame of its own and swallows the mouse wheel: hand it to the editor, so scrolling never sticks here
  let dy = 0, queued = false
  document.addEventListener('wheel', (e) => {
    e.preventDefault()
    dy += e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY
    if (queued) return
    queued = true
    requestAnimationFrame(() => { vscode.postMessage({ cmd: 'wheel', dy }); dy = 0; queued = false })
  }, { passive: false })
</script>`

/** One worktree's review waiting, as the continue banner shows it. */
export interface WaitingReview {
  root: string
  /** "🟦 be-kling4" */
  label: string
  rgb: number[]
  files: number
}

/**
 * The continue banner at the top of a file with nothing to review, while reviews wait elsewhere:
 * "Reviews waiting  [🟦 be-kling4 · 3 files ⏸]  [🟩 fe-x · 1 file ⏸]   Continue review ›   2 paused". Pure.
 * Buttons: continue (the next file of any review), open (that worktree's first file), pause, choose (paused ones).
 */
export function bannerHtml(reviews: WaitingReview[], opts: { cspSource: string; paused: number }): string {
  const attr = (s: string) => esc(s).replace(/"/g, '&quot;')
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  const chips = reviews
    .map(
      (r) =>
        `<span class="chip"><span class="dot" style="background: rgb(${r.rgb.join(',')})"></span>` +
        `<button class="open" data-cmd="open" data-root="${attr(r.root)}" title="Review ${attr(plainLabel(r.label))}">${esc(plainLabel(r.label))} · ${plural(r.files, 'file')}</button>` +
        `<button class="pause" data-cmd="pause" data-root="${attr(r.root)}" title="Pause this review: skipped until you resume it">⏸</button></span>`,
    )
    .join('')
  const nonce = makeNonce()
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: transparent; }
  .bar { height: 100vh; display: flex; align-items: center; gap: 6px; font-family: var(--vscode-font-family); font-size: 11px;
         padding: 0 6px 0 8px; white-space: nowrap; overflow: hidden; color: var(--vscode-descriptionForeground);
         background: var(--vscode-editorWidget-background, #252526);
         border-bottom: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128,128,128,.35))); }
  .title { margin-right: 2px; }
  .chip { display: inline-flex; align-items: center; height: 20px; box-sizing: border-box; border-radius: 5px; overflow: hidden;
          border: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128,128,128,.35))); }
  .dot { width: 7px; height: 7px; border-radius: 50%; flex: none; margin-left: 7px; }
  button { font: inherit; border: 0; cursor: pointer; height: 100%; background: transparent; color: var(--vscode-foreground);
           padding: 0 7px; display: inline-flex; align-items: center; gap: 5px; transition: background .12s; }
  button:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.18)); }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
  .pause { padding: 0 6px; opacity: .7; border-left: 1px solid var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128,128,128,.35))); }
  .go { height: 20px; border-radius: 5px; font-weight: 500; background: var(--vscode-button-background, #0e639c);
        color: var(--vscode-button-foreground, #fff); }
  .go:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
  .paused { color: var(--vscode-descriptionForeground); height: 20px; border-radius: 5px; }
  @media (max-width: 560px) { .title, .paused { display: none; } }
</style></head><body>
<div class="bar">
  <span class="title">Reviews waiting</span>
  ${chips}
  <button class="go" data-cmd="continue">Continue review ›</button>
  ${opts.paused ? `<button class="paused" data-cmd="choose" title="Choose which reviews to go through">${plural(opts.paused, 'paused review')}</button>` : ''}
</div>
${insetScript(nonce)}</body></html>`
}

/** The editor settings that decide how much of a block's right edge the minimap and scrollbar cover. */
export interface EdgeSettings {
  minimap: boolean
  side: string
  maxColumn: number
  scale: number
  renderCharacters: boolean
  size: string
  scrollbar: number
}

/**
 * Pixels at a block's right edge that the minimap and the vertical scrollbar cover (an inset spans the editor's full
 * width). Errs wide: a few spare pixels only move the buttons left; too few would hide them. Pure.
 */
export function hiddenRight(e: EdgeSettings): number {
  const bar = e.scrollbar + 4
  if (!e.minimap || e.side !== 'right') return bar
  // ~1px per column at scale 1 (2px wide when 'fill' / 'fit' scale it up), plus the minimap's own margin
  const perColumn = (e.renderCharacters ? 1 : 0.5) * e.scale * (e.size === 'proportional' ? 1 : 2)
  return bar + Math.ceil(e.maxColumn * perColumn) + 12
}

/** Height of a change's block, in editor lines: the button bar plus the removed lines. */
export function insetLines(h: Hunk): number {
  const n = Math.min(h.oldLines.length, MAX_REMOVED_SHOWN) + (h.oldLines.length > MAX_REMOVED_SHOWN ? 1 : 0)
  return 1 + n
}

// Shared with scripts/install.mjs, which switches rich mode on without the editor
export { argvPath, withProposedApi } from '../../claude-plugin/hooks/lib/argv.js'
