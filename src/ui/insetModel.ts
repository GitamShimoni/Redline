// Pure parts of rich mode (no `vscode`), unit-tested.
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

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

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
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  /* Cursor-style: quiet chrome, one filled action, shortcuts shown in place. Theme colors only, so every theme fits. */
  :root {
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --line: var(--vscode-widget-border, var(--vscode-editorWidget-border, rgba(128,128,128,.35)));
    --hover: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.18));
    --ok: var(--vscode-testing-iconPassed, #3fb950);
    --no: var(--vscode-errorForeground, #f14c4c);
  }
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: transparent; }
  body { --rows: ${1 + shown.length + (more ? 1 : 0)}; --row: calc(100vh / var(--rows));
         font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
         font-weight: var(--vscode-editor-font-weight); tab-size: ${opts.tabSize ?? 4}; -moz-tab-size: ${opts.tabSize ?? 4}; }
  .row { height: var(--row); line-height: var(--row); white-space: pre; overflow: hidden; }
  .bar { display: flex; align-items: center; gap: 4px; padding: 0 6px 0 2px; white-space: nowrap;
         font-family: var(--vscode-font-family); font-size: 11px; color: var(--muted); }
  .who { display: inline-flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: ${color}; flex: none; box-shadow: 0 0 0 2px color-mix(in srgb, ${color} 25%, transparent); }
  .who .name { font-weight: 500; color: var(--fg); opacity: .85; }
  .spacer { flex: 1; }
  button { font: inherit; color: inherit; border: 1px solid transparent; background: transparent; cursor: pointer;
           height: min(20px, calc(var(--row) - 2px)); padding: 0 7px; border-radius: 5px;
           display: inline-flex; align-items: center; gap: 5px; transition: background .12s, border-color .12s, color .12s; }
  button:hover { background: var(--hover); color: var(--fg); }
  button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
  .text { color: var(--muted); }
  .reject { color: var(--fg); border-color: var(--line); }
  .reject:hover { border-color: color-mix(in srgb, var(--no) 60%, transparent); background: color-mix(in srgb, var(--no) 14%, transparent); }
  .accept { color: #fff; font-weight: 500; background: color-mix(in srgb, var(--ok) 78%, #000);
            border-color: color-mix(in srgb, var(--ok) 60%, #000); }
  .accept:hover { background: color-mix(in srgb, var(--ok) 90%, #000); color: #fff; }
  kbd { font: inherit; font-size: 10px; opacity: .6; letter-spacing: .02em; }
  .accept kbd { opacity: .8; }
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
  <span class="who" title="${esc(opts.label)}"><span class="dot"></span><span class="name">${esc(opts.label)}</span>${opts.position ? `<span class="position">· ${esc(opts.position)}</span>` : ''}${opts.note ? `<span>· ${esc(opts.note)}</span>` : ''}</span>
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
<script>
  const vscode = acquireVsCodeApi()
  document.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) vscode.postMessage({ cmd: b.dataset.cmd }) })
  // The block is a frame of its own and swallows the mouse wheel: hand it to the editor, so scrolling never sticks here
  let dy = 0, queued = false
  document.addEventListener('wheel', (e) => {
    e.preventDefault()
    dy += e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY
    if (queued) return
    queued = true
    requestAnimationFrame(() => { vscode.postMessage({ cmd: 'wheel', dy }); dy = 0; queued = false })
  }, { passive: false })
</script></body></html>`
}

/** Height of a change's block, in editor lines: the button bar plus the removed lines. */
export function insetLines(h: Hunk): number {
  const n = Math.min(h.oldLines.length, MAX_REMOVED_SHOWN) + (h.oldLines.length > MAX_REMOVED_SHOWN ? 1 : 0)
  return 1 + n
}

/** The editor's runtime-arguments file (where proposed APIs are switched on), by app. */
export function argvPath(appName: string, home: string): string {
  const dir = /cursor/i.test(appName) ? '.cursor' : /insiders/i.test(appName) ? '.vscode-insiders' : '.vscode'
  return home + '/' + dir + '/argv.json'
}

/**
 * argv.json with our extension added to "enable-proposed-api". The file is JSON with comments, so it's
 * edited as text: extend the existing list, or add the key before the last brace. Pure.
 */
export function withProposedApi(text: string, id: string): string {
  if (text.includes(`"${id}"`)) return text
  const list = /("enable-proposed-api"\s*:\s*\[)([^\]]*)\]/.exec(text)
  if (list) {
    const inner = list[2]!.trim()
    return text.replace(list[0], `${list[1]}${inner ? inner + ', ' : ''}"${id}"]`)
  }
  const body = text.trim() ? text : '{\n}\n'
  const end = body.lastIndexOf('}')
  const before = body.slice(0, end).replace(/\s*$/, '')
  const needsComma =
    /[}\]"\d\w]\s*$/.test(before.replace(/\/\/[^\n]*$/gm, '').trimEnd()) && !before.trimEnd().endsWith('{')
  return before + (needsComma ? ',' : '') + `\n\t"enable-proposed-api": ["${id}"]\n` + body.slice(end)
}
