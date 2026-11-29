// The band above Claude's prompt: pure drawing, no `$`. register.js gathers the model and the actions.
//
//   [mark] Claude is editing ━━ · 2 files                        [▸]
//   [mark] 4 files to review  [api 3]       [web 1]       [Review] [Accept all] [▾]
//          ↳ Redesigned the checkout page to match the new Figma design.
//   [mark] ✓ All reviewed
//
// Only props the app documents are used (a drawing with any other is thrown away whole).

/** Redline's default mark: a red line out, two green lines in, a check. Users can replace it (avatar.svg/png/jpg). */
export const DEFAULT_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40">' +
  '<rect x="1" y="1" width="38" height="38" rx="11" fill="#2f2b27" stroke="#d97757" stroke-width="2"/>' +
  '<rect x="9" y="11" width="16" height="4" rx="2" fill="#f85149"/>' +
  '<rect x="9" y="18" width="22" height="4" rx="2" fill="#3fb950"/>' +
  '<rect x="9" y="25" width="12" height="4" rx="2" fill="#3fb950" opacity=".55"/>' +
  '<circle cx="30" cy="29" r="6.5" fill="#d97757"/>' +
  '<path d="M27 29.2l2 2 4-4.2" fill="none" stroke="#1b1410" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>'

export const MARK_PX = 22
/** The app refuses an Svg source of 131,072 characters or more. */
export const SVG_LIMIT = 120_000
/** Max characters of a worktree name shown in a pill, so long branch names never break narrow panes. */
export const MAX_PILL_NAME = 18
/** Max worktree pills drawn individually before collapsing the rest into "+N more". */
export const MAX_PILLS = 3

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const cutName = (name, max = MAX_PILL_NAME) => {
  const s = String(name || '')
  return s.length <= max ? s : s.slice(0, max - 1) + '…'
}

/** Rough pixel width for 12px semi-bold sans-serif text, accounting for wide uppercase/CJK glyphs. */
function textWidthPx(text) {
  let px = 0
  for (const ch of String(text)) {
    const code = ch.codePointAt(0) || 0
    if (code > 0x2e7f) px += 12.5
    else if (/[WM@%&#]/.test(ch)) px += 10
    else if (/[A-Z]/.test(ch)) px += 8.2
    else if (/[ilI1.,:;|!'` ]/.test(ch)) px += 4.2
    else px += 7.2
  }
  return Math.ceil(px)
}

/** Strips active content and external resource links from a user-supplied SVG. */
function sanitizeSvg(svg) {
  let prev
  let out = svg
  do {
    prev = out
    out = out
      .replace(/<script\b[^>]*\/>/gi, '')
      .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<foreignObject\b[^>]*\/>/gi, '')
      .replace(/<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi, '')
  } while (out !== prev)
  out = out
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /\s+(?:xlink:)?href\s*=\s*["']\s*(?:javascript:|vbscript:|data:\s*text\/html|https?:|\/\/)[^"']*["']/gi,
      '',
    )
  return out
}

/**
 * A user's picture as an Svg source at `px`: an SVG gets its size set (and a viewBox from its old size), a PNG/JPG
 * (base64) is wrapped in an SVG. Null when it can't be used.
 */
export function avatarSource(kind, data, px = MARK_PX) {
  if (!data) return null
  let out
  if (kind === 'svg') {
    const open = /<svg\b[^>]*>/i.exec(data)
    if (!open) return null
    let tag = open[0]
    const w = /\swidth\s*=\s*["']?([\d.]+)/i.exec(tag)
    const h = /\sheight\s*=\s*["']?([\d.]+)/i.exec(tag)
    tag = tag.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    if (!/viewBox/i.test(tag) && w && h) tag = tag.replace(/<svg/i, () => `<svg viewBox="0 0 ${w[1]} ${h[1]}"`)
    if (!/xmlns=/i.test(tag)) tag = tag.replace(/<svg/i, () => '<svg xmlns="http://www.w3.org/2000/svg"')
    tag = tag.replace(/<svg/i, () => `<svg width="${px}" height="${px}" preserveAspectRatio="xMidYMid meet"`)
    // Scripts and event handlers never run in the band; drop them so the picture stays a picture
    out = sanitizeSvg(tag + data.slice(open.index + open[0].length))
  } else {
    const mime = kind === 'png' ? 'image/png' : 'image/jpeg'
    const b64 = String(data).replace(/\s+/g, '')
    if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return null
    out =
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}">` +
      `<defs><clipPath id="r"><rect width="${px}" height="${px}" rx="${Math.round(px / 4)}"/></clipPath></defs>` +
      `<image clip-path="url(#r)" width="${px}" height="${px}" preserveAspectRatio="xMidYMid slice" href="data:${mime};base64,${b64}" xlink:href="data:${mime};base64,${b64}"/></svg>`
  }
  return out.length < SVG_LIMIT ? out : null
}

/** A worktree pill: its color dot, truncated name and count. Vertical padding is baked in so rows breathe cleanly. */
export function pillSvg(name, count, rgb) {
  const short = cutName(name)
  const text = short + ' ' + count
  const w = Math.min(200, Math.max(52, textWidthPx(text) + 28))
  const c = `rgb(${rgb.join(',')})`
  return {
    alt: name + ' ' + count,
    width: w,
    height: 24,
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="24" viewBox="0 0 ${w} 24">` +
      `<defs><clipPath id="p"><rect y="3" width="${w}" height="18" rx="9"/></clipPath></defs>` +
      `<rect y="3" width="${w}" height="18" rx="9" fill="${c}" fill-opacity=".18"/>` +
      `<circle cx="10" cy="12" r="3.5" fill="${c}"/>` +
      `<g clip-path="url(#p)"><text x="19" y="15.5" font-family="-apple-system,Segoe UI,Inter,sans-serif" font-size="11.5" font-weight="600" fill="${c}">${esc(text)}</text></g></svg>`,
  }
}

/** Compact overflow pill when more than MAX_PILLS worktrees wait for review. */
export function morePillSvg(extra) {
  const text = `+${extra} more`
  const w = Math.max(54, textWidthPx(text) + 18)
  return {
    alt: text,
    width: w,
    height: 24,
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="24" viewBox="0 0 ${w} 24">` +
      `<rect y="3" width="${w}" height="18" rx="9" fill="#8a8a8a" fill-opacity=".18"/>` +
      `<text x="9" y="15.5" font-family="-apple-system,Segoe UI,Inter,sans-serif" font-size="11.5" font-weight="600" fill="#a0a0a0">${esc(text)}</text></svg>`,
  }
}

/** A sweep that runs while Claude works (SMIL: runs only in an interactive Svg). */
export function sweepSvg(w = 64) {
  return {
    alt: 'working',
    width: w,
    height: 6,
    isInteractive: true,
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="6" viewBox="0 0 ${w} 6">` +
      `<defs><linearGradient id="g"><stop offset="0" stop-color="#d97757" stop-opacity="0"/><stop offset=".5" stop-color="#d97757"/><stop offset="1" stop-color="#d97757" stop-opacity="0"/></linearGradient>` +
      `<clipPath id="c"><rect width="${w}" height="6" rx="3"/></clipPath></defs>` +
      `<rect width="${w}" height="6" rx="3" fill="#8a8a8a" fill-opacity=".3"/>` +
      `<g clip-path="url(#c)"><rect x="-${w}" width="${Math.round(w * 0.5)}" height="6" fill="url(#g)">` +
      `<animate attributeName="x" values="-${Math.round(w * 0.5)};${w}" dur="1.4s" repeatCount="indefinite"/></rect></g></svg>`,
  }
}

/** The first sentence of what Claude said, as a one-line summary of the work. Pure. */
export function summaryOf(text, max = 160) {
  const t = String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!t) return ''
  const m = /^(.+?[.!?])(\s|$)/.exec(t)
  const s = (m ? m[1] : t).trim()
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + '…'
}

const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's')

/**
 * @param {{ Box: Function, Text: Function, Button: Function, Svg?: Function }} ui
 * @param {{
 *   state: 'editing' | 'review' | 'done' | null,
 *   desktop: boolean,
 *   mark: string | null,
 *   editingFiles: number,
 *   files: number,
 *   worktrees: Array<{ name: string, files: number, rgb: number[], emoji: string }>,
 *   summary: string,
 *   open: boolean,
 *   confirming: boolean,
 *   usage: string,
 * }} m
 * @param {{ review: Function, acceptAll: Function, toggle: Function }} act
 */
export function bandView(ui, m, act) {
  if (!m.state) return null
  const { Box, Text, Button } = ui
  const Svg = m.desktop ? ui.Svg : null
  const btn = (key, label, onPress) =>
    Button(m.desktop ? { key, label, onPress } : { key, label, onPress, plain: true })

  // Row 1: compact status on the left, grouped action buttons on the right so they never split across lines
  const status = [
    Svg && m.mark
      ? Svg({ key: 'rl-mark', alt: 'Redline', width: MARK_PX, height: MARK_PX, source: m.mark })
      : Text({ key: 'rl-mark', color: 'claude', bold: true, children: ['◆'] }),
  ]
  const actions = []

  if (m.state === 'editing') {
    status.push(Text({ key: 'rl-title', bold: true, wrap: 'truncate-end', children: ['Claude is editing'] }))
    if (Svg) status.push(Svg({ key: 'rl-sweep', ...sweepSvg() }))
    if (m.editingFiles)
      status.push(
        Text({
          key: 'rl-count',
          dimColor: true,
          wrap: 'truncate-end',
          children: ['· ' + plural(m.editingFiles, 'file')],
        }),
      )
  } else if (m.state === 'review') {
    status.push(
      Text({ key: 'rl-title', bold: true, wrap: 'truncate-end', children: [plural(m.files, 'file') + ' to review'] }),
    )
    actions.push(btn('rl-review', 'Review', act.review))
    // Keep confirmation label compact (<= "Accept all") so clicking never widens the button and shifts the layout
    actions.push(btn('rl-accept', m.confirming ? 'Confirm?' : 'Accept all', act.acceptAll))
  } else {
    status.push(
      Text({ key: 'rl-title', color: 'success', bold: true, wrap: 'truncate-end', children: ['✓ All reviewed'] }),
    )
  }
  if (m.summary) actions.push(btn('rl-more', m.open ? '▾' : '▸', act.toggle))

  const headerChildren = [
    Box({
      key: 'rl-status',
      flexDirection: 'row',
      alignItems: 'center',
      columnGap: 1,
      flexGrow: 1,
      flexShrink: 1,
      minWidth: 0,
      children: status,
    }),
  ]
  if (actions.length) {
    headerChildren.push(
      Box({
        key: 'rl-actions',
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: 1,
        flexShrink: 0,
        children: actions,
      }),
    )
  }

  const rows = [
    Box({
      key: 'rl-row',
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      columnGap: 1,
      minWidth: 0,
      flexShrink: 1,
      children: headerChildren,
    }),
  ]

  // Row 2: worktree pills (truncated + capped) and usage, separate from buttons so narrow monitors never collide
  const meta = []
  if (m.state === 'review' && m.worktrees.length) {
    const shown = m.worktrees.slice(0, MAX_PILLS)
    for (let i = 0; i < shown.length; i++) {
      const w = shown[i]
      const key = 'rl-wt-' + i + '-' + w.name
      meta.push(
        Svg
          ? Svg({ key, ...pillSvg(w.name, w.files, w.rgb) })
          : Text({ key, wrap: 'truncate-end', children: [w.emoji + ' ' + cutName(w.name) + ' ' + w.files] }),
      )
    }
    const extra = m.worktrees.length - shown.length
    if (extra > 0) {
      meta.push(
        Svg
          ? Svg({ key: 'rl-wt-more', ...morePillSvg(extra) })
          : Text({ key: 'rl-wt-more', dimColor: true, children: [`+${extra} more`] }),
      )
    }
  }
  if (m.usage) meta.push(Text({ key: 'rl-usage', dimColor: true, wrap: 'truncate-end', children: [m.usage] }))
  if (meta.length) {
    rows.push(
      Box({
        key: 'rl-meta',
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: 1,
        minWidth: 0,
        flexShrink: 1,
        children: meta,
      }),
    )
  }

  // Row 3: collapsible one-line summary
  if (m.open && m.summary) {
    rows.push(
      Box({
        key: 'rl-summary-row',
        flexDirection: 'row',
        minWidth: 0,
        flexShrink: 1,
        children: [Text({ key: 'rl-summary', dimColor: true, wrap: 'wrap', children: ['↳ ' + m.summary] })],
      }),
    )
  }

  return rows.length === 1
    ? rows[0]
    : Box({
        key: 'rl-band',
        flexDirection: 'column',
        minWidth: 0,
        flexShrink: 1,
        children: rows,
      })
}
