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

export const MARK_PX = 30
/** The app refuses an Svg source of 131,072 characters or more. */
export const SVG_LIMIT = 120_000

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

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
    if (!/viewBox/i.test(tag) && w && h) tag = tag.replace(/<svg/i, `<svg viewBox="0 0 ${w[1]} ${h[1]}"`)
    if (!/xmlns=/i.test(tag)) tag = tag.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"')
    tag = tag.replace(/<svg/i, `<svg width="${px}" height="${px}" preserveAspectRatio="xMidYMid meet"`)
    // Scripts never run in the band; drop them so the picture stays a picture
    out = data
      .slice(open.index)
      .replace(open[0], tag)
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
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

/** A worktree pill: its color dot, name and count. */
export function pillSvg(name, count, rgb) {
  const text = name + ' ' + count
  const w = Math.round(text.length * 6.7 + 30)
  const c = `rgb(${rgb.join(',')})`
  return {
    alt: text,
    width: w,
    height: 20,
    source:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="20" viewBox="0 0 ${w} 20">` +
      `<rect width="${w}" height="20" rx="10" fill="${c}" fill-opacity=".18"/>` +
      `<circle cx="11" cy="10" r="4" fill="${c}"/>` +
      `<text x="20" y="14" font-family="-apple-system,Segoe UI,Inter,sans-serif" font-size="12" font-weight="600" fill="${c}">${esc(text)}</text></svg>`,
  }
}

/** A sweep that runs while Claude works (SMIL: runs only in an interactive Svg). */
export function sweepSvg(w = 90) {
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
  const row = []
  row.push(
    Svg && m.mark
      ? Svg({ key: 'rl-mark', alt: 'Redline', width: MARK_PX, height: MARK_PX, source: m.mark })
      : Text({ color: 'claude', bold: true, children: ['◆'] }),
  )
  if (m.state === 'editing') {
    row.push(Text({ bold: true, children: ['Claude is editing'] }))
    if (Svg) row.push(Svg({ key: 'rl-sweep', ...sweepSvg() }))
    if (m.editingFiles) row.push(Text({ dimColor: true, children: [plural(m.editingFiles, 'file') + ' so far'] }))
  } else if (m.state === 'review') {
    row.push(Text({ bold: true, children: [plural(m.files, 'file') + ' to review'] }))
    for (const w of m.worktrees)
      row.push(
        Svg
          ? Svg({ key: 'rl-wt-' + w.name, ...pillSvg(w.name, w.files, w.rgb) })
          : Text({ children: [w.emoji + ' ' + w.name + ' ' + w.files] }),
      )
    row.push(btn('rl-review', 'Review', act.review))
    row.push(btn('rl-accept', m.confirming ? `Accept ${plural(m.files, 'file')}?` : 'Accept all', act.acceptAll))
  } else {
    row.push(Text({ color: 'success', bold: true, children: ['✓ All reviewed'] }))
  }
  if (m.usage) row.push(Text({ dimColor: true, children: [m.usage] }))
  if (m.summary) row.push(btn('rl-more', m.open ? '▾' : '▸', act.toggle))
  const line = Box({
    key: 'rl-row',
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 1,
    children: row,
  })
  if (!m.open || !m.summary) return line
  return Box({
    key: 'rl-band',
    flexDirection: 'column',
    children: [line, Text({ key: 'rl-summary', dimColor: true, wrap: 'wrap', children: ['  ↳ ' + m.summary] })],
  })
}
