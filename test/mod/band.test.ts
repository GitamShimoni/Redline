import { describe, expect, it } from 'vitest'
import { avatarSource, bandView, DEFAULT_MARK, pillSvg, summaryOf } from '../../claude-plugin/hooks/band.js'

// The props the app documents: a drawing with any other is thrown away whole
const ALLOWED: Record<string, string[]> = {
  Box: [
    'flexDirection',
    'flexGrow',
    'flexShrink',
    'flexWrap',
    'minWidth',
    'alignItems',
    'columnGap',
    'padding',
    'width',
    'children',
    'key',
  ],
  Text: ['children', 'color', 'bold', 'dimColor', 'italic', 'inverse', 'wrap', 'key'],
  Button: ['key', 'label', 'hotkey', 'plain', 'dimColor', 'variant', 'autoFocus', 'onPress', 'children'],
  Svg: ['alt', 'width', 'height', 'source', 'key', 'isInteractive'],
}
type El = { type: string; props: Record<string, unknown> }
const el = (type: string) => (props: Record<string, unknown>) => ({ type, props })
const ui = { Box: el('Box'), Text: el('Text'), Button: el('Button'), Svg: el('Svg') }
const all = (n: El): El[] => [
  n,
  ...(((n.props.children as unknown[]) ?? []).filter((c) => c && typeof c === 'object') as El[]).flatMap(all),
]
const act = { review: () => undefined, acceptAll: () => undefined, toggle: () => undefined }
const base = {
  state: 'review' as const,
  desktop: true,
  mark: avatarSource('svg', DEFAULT_MARK),
  editingFiles: 0,
  files: 4,
  worktrees: [{ name: 'api', files: 3, rgb: [245, 140, 30], emoji: '🟧' }],
  summary: 'Redesigned the checkout page to match the new Figma design.',
  open: true,
  confirming: false,
  usage: '',
}

describe('band', () => {
  it('uses only documented props, every state, both surfaces', () => {
    for (const state of ['editing', 'review', 'done'] as const)
      for (const desktop of [true, false])
        for (const open of [true, false]) {
          const tree = bandView(ui, { ...base, state, desktop, open }, act) as El
          for (const n of all(tree)) {
            for (const k of Object.keys(n.props)) expect(ALLOWED[n.type], `${n.type}.${k}`).toContain(k)
            for (const v of Object.values(n.props))
              if (typeof v === 'string') expect(v.length).toBeLessThan(n.type === 'Svg' ? 131072 : 10000)
          }
        }
    expect(bandView(ui, { ...base, state: null }, act)).toBeNull()
  })
  it('review: count, worktree pills, Review / Accept all, summary that folds', () => {
    const open = all(bandView(ui, base, act) as El)
    expect(open.filter((n) => n.type === 'Button').map((n) => n.props.label)).toEqual(['Review', 'Accept all', '▾'])
    expect(open.some((n) => n.type === 'Text' && String(n.props.children).includes('Figma'))).toBe(true)
    const closed = all(bandView(ui, { ...base, open: false, confirming: true }, act) as El)
    expect(closed.some((n) => n.type === 'Text' && String(n.props.children).includes('Figma'))).toBe(false)
    expect(closed.filter((n) => n.type === 'Button').map((n) => n.props.label)).toEqual(['Review', 'Confirm?', '▸'])
    const term = all(bandView(ui, { ...base, desktop: false }, act) as El)
    expect(term.some((n) => n.type === 'Svg')).toBe(false)
    expect(term.filter((n) => n.type === 'Button').every((n) => n.props.plain)).toBe(true)
  })
  it('narrow screens: groups actions together, truncates long worktree pills, caps pill count, sets minWidth: 0', () => {
    const many = [
      { name: 'pr-review-comment-2c3deb-very-long', files: 2, rgb: [245, 140, 30], emoji: '🟧' },
      { name: 'alpha', files: 1, rgb: [1, 2, 3], emoji: '🟦' },
      { name: 'beta', files: 3, rgb: [4, 5, 6], emoji: '🟩' },
      { name: 'gamma', files: 4, rgb: [7, 8, 9], emoji: '🟪' },
      { name: 'delta', files: 5, rgb: [10, 11, 12], emoji: '🟨' },
    ]
    const tree = bandView(ui, { ...base, worktrees: many }, act) as El
    const nodes = all(tree)
    expect(tree.props.minWidth).toBe(0)
    // Actions are grouped inside a non-shrinking rl-actions box so Review and Accept all never split across rows
    const actions = nodes.find((n) => n.props.key === 'rl-actions')
    expect(actions).toBeDefined()
    expect(actions?.props.flexShrink).toBe(0)
    // Pills sit in their own rl-meta row, capped to 3 + "+2 more"
    const meta = nodes.find((n) => n.props.key === 'rl-meta')
    expect(meta).toBeDefined()
    const pills = all(meta!).filter((n) => n.type === 'Svg')
    expect(pills).toHaveLength(4) // 3 worktrees + 1 "+2 more"
    expect(pills[0]!.props.width).toBeLessThanOrEqual(200)
    expect(pills[0]!.props.height).toBe(24)
    expect(String(pills[0]!.props.source)).toContain('… 2')
    expect(pills[3]!.props.alt).toBe('+2 more')
    // All keys are unique
    const keys = nodes.map((n) => n.props.key).filter(Boolean)
    expect(new Set(keys).size).toBe(keys.length)
  })
  it('summaries are one sentence', () => {
    expect(summaryOf('I moved the **S3 upload** into a helper. Then I added tests.\n\n```js\nx\n```')).toBe(
      'I moved the S3 upload into a helper.',
    )
    expect(summaryOf('x'.repeat(300)).length).toBe(160)
    expect(summaryOf('')).toBe('')
  })
  it('pictures: user SVG sized and sanitized, PNG wrapped, junk refused, pills escaped', () => {
    const s = avatarSource(
      'svg',
      '<?xml version="1.0"?><svg width="10" height="20" onload="alert(1)"><scr<script></script>ipt>x</script><foreignObject>bad</foreignObject><a href="javascript:alert(1)"><rect/></a><image href="https://evil.test/x.png"/></svg>',
    )!
    expect(s.startsWith('<svg width="22" height="22"')).toBe(true)
    expect(s).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(s).toContain('viewBox="0 0 10 20"')
    expect(s).not.toContain('script')
    expect(s).not.toContain('onload')
    expect(s).not.toContain('foreignObject')
    expect(s).not.toContain('javascript:')
    expect(s).not.toContain('https://evil.test')
    expect(avatarSource('png', 'iVBORw0KGgo=\n')).toContain('data:image/png;base64,iVBORw0KGgo=')
    expect(avatarSource('png', 'not base64!')).toBeNull()
    expect(avatarSource('svg', 'hello')).toBeNull()
    expect(avatarSource('png', 'A'.repeat(200000))).toBeNull()
    expect(pillSvg('<x>', 2, [1, 2, 3]).source).toContain('&lt;x&gt; 2')
  })
})
