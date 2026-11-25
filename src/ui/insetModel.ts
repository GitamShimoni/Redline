// Pure parts of rich mode (no `vscode`), unit-tested.
import type { Hunk } from '../core/hunks'
import { stripEol } from '../core/text'

export const MAX_REMOVED_SHOWN = 30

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
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<style>
  html, body { margin: 0; padding: 0; height: 100%; overflow: hidden; background: transparent; }
  body { --rows: ${1 + shown.length + (more ? 1 : 0)}; font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size);
         font-weight: var(--vscode-editor-font-weight); tab-size: ${opts.tabSize ?? 4}; -moz-tab-size: ${opts.tabSize ?? 4}; }
  .row { height: calc(100vh / var(--rows)); line-height: calc(100vh / var(--rows)); white-space: pre; overflow: hidden; }
  .bar { display: flex; align-items: center; gap: 6px; font-family: var(--vscode-font-family); font-size: 12px;
         border-left: 3px solid ${color}; padding-left: 8px; }
  .chip { color: var(--vscode-descriptionForeground); margin-right: 4px; }
  button { font: inherit; font-size: 12px; border: 0; border-radius: 4px; padding: 1px 10px; cursor: pointer; line-height: 18px; }
  .accept { background: var(--vscode-testing-iconPassed, #2ea043); color: #fff; font-weight: 600; }
  .reject { background: var(--vscode-inputValidation-errorBorder, #d1242f); color: #fff; font-weight: 600; }
  .ghost { background: transparent; color: var(--vscode-textLink-foreground); padding: 1px 6px; }
  button:hover { filter: brightness(1.15); }
  .key { opacity: .75; font-weight: 400; margin-left: 4px; }
  .nav { display: inline-flex; align-items: center; gap: 2px; margin: 0 4px; padding: 0 4px; border-radius: 6px;
         background: var(--vscode-editorWidget-background, #252526); border: 1px solid var(--vscode-editorWidget-border, #454545); line-height: 18px; }
  .nav:empty { display: none; }
  .step { background: transparent; color: var(--vscode-foreground); padding: 0 6px; font-size: 13px; line-height: 18px; }
  .step:hover { background: var(--vscode-toolbar-hoverBackground, rgba(128,128,128,.2)); filter: none; }
  .count { color: var(--vscode-foreground); font-variant-numeric: tabular-nums; padding: 0 2px; white-space: nowrap; }
  .count .of { opacity: .7; }
  @media (max-width: 720px) { .key { display: none; } }
  @media (max-width: 560px) { .ghost, .risk, .flag, .chip { display: none; } }
  .sep { width: 1px; align-self: stretch; margin: 3px 4px; background: var(--vscode-editorWidget-border, #454545); }
  .del { background: var(--vscode-diffEditor-removedLineBackground, rgba(230,70,70,.2)); color: var(--vscode-editor-foreground);
         box-shadow: inset 2px 0 0 var(--vscode-editorGutter-deletedBackground, #e05252); }
  .more { color: var(--vscode-descriptionForeground); padding-left: 11px; }
  .risk, .flag { font-size: 11px; border-radius: 3px; padding: 0 6px; line-height: 16px; white-space: nowrap; }
  .risk.high { background: var(--vscode-inputValidation-errorBackground, #5a1d1d); color: var(--vscode-errorForeground, #f48771); }
  .risk.medium, .flag { background: var(--vscode-inputValidation-warningBackground, #352a05); color: var(--vscode-editorWarning-foreground, #cca700); }
</style></head><body>
<div class="row bar">
  <span class="chip">${esc(opts.label)}${opts.position ? ' · ' + esc(opts.position) : ''}</span>
  ${opts.note ? `<span class="chip">${esc(opts.note)}</span>` : ''}
  <button class="accept" data-cmd="accept">✓ Accept${opts.wholeFile ? ' file' : ''}<span class="key">${k('⌥⌘Y', 'Ctrl+Alt+Y')}</span></button>
  <button class="reject" data-cmd="reject">✕ Reject${opts.wholeFile ? ' file' : ''}<span class="key">${k('⌥⌘N', 'Ctrl+Alt+N')}</span></button>
  ${
    opts.nav
      ? `<span class="nav">` +
        (opts.nav.change[1] > 1
          ? `<button class="step" data-cmd="prevChange" title="Previous change">⌃</button><span class="count">${opts.nav.change[0]} / ${opts.nav.change[1]}</span><button class="step" data-cmd="nextChange" title="Next change">⌄</button>`
          : '') +
        (opts.nav.change[1] > 1 && opts.nav.file[1] > 1 ? '<span class="sep"></span>' : '') +
        (opts.nav.file[1] > 1
          ? `<button class="step" data-cmd="prevFile" title="Previous file to review">‹</button><span class="count">${opts.nav.file[0]} / ${opts.nav.file[1]}</span><button class="step" data-cmd="nextFile" title="Next file to review">›</button>`
          : '') +
        `</span>`
      : ''
  }

  ${opts.wholeFile ? '' : '<button class="ghost" data-cmd="ask">Ask</button>\n  <button class="ghost" data-cmd="why">Why</button>'}
  <button class="ghost" data-cmd="diff">Diff</button>
  ${opts.risk && opts.risk !== 'low' ? `<span class="risk ${esc(opts.risk)}">${opts.risk === 'high' ? '⚠ High risk' : 'Medium risk'}</span>` : ''}
  ${(opts.flags ?? []).map((f) => `<span class="flag">⚑ ${esc(f)}</span>`).join('')}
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
