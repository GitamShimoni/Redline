import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import { argvPath, bannerHtml, hiddenRight, insetHtml, insetLines, withProposedApi } from '../../src/ui/insetModel'

const L = (...xs: string[]) => xs.map((x) => x + '\n').join('')

describe('rich mode', () => {
  it('block = button bar + removed rows, escaped', () => {
    const [h] = computeHunks(L('a', '<b>', 'c'), L('a', 'X'))
    expect(insetLines(h!)).toBe(3)
    const html = insetHtml(h!, { label: '🟦 wt', rgb: [1, 2, 3], mac: true, cspSource: '' })
    expect(html).toContain('data-cmd="accept"')
    expect(html).toContain('⌥⌘Y')
    expect(html).toContain('&lt;b&gt;')
    expect(html).not.toContain('<b>')
  })
  it('a whole-file block (new empty file) has file buttons and says what it is', () => {
    const h = { id: '__file', kind: 'add' as const, oldStart: 0, oldLines: [], newStart: 0, newLines: [] }
    const html = insetHtml(h, {
      label: 'wt',
      rgb: [1, 2, 3],
      mac: true,
      cspSource: '',
      note: 'New empty file',
      wholeFile: true,
    })
    expect(html).toContain('New empty file')
    expect(html).toContain('Accept file')
    expect(html).not.toContain('data-cmd="ask"')
    expect(insetLines(h)).toBe(1)
  })
  it('the block has change and file arrows with counts, and hands the mouse wheel to the editor', () => {
    const [h] = computeHunks(L('a'), L('b'))
    const html = insetHtml(h!, {
      label: 'wt',
      rgb: [1, 2, 3],
      mac: true,
      cspSource: '',
      nav: { change: [7, 13], file: [2, 2] },
    })
    expect(html).toContain('7 / 13')
    expect(html).toContain('2 / 2')
    for (const c of ['prevChange', 'nextChange', 'prevFile', 'nextFile']) expect(html).toContain(`data-cmd="${c}"`)
    expect(html).toContain("cmd: 'wheel'")
    const single = insetHtml(h!, {
      label: 'wt',
      rgb: [1, 2, 3],
      mac: true,
      cspSource: '',
      nav: { change: [1, 1], file: [1, 1] },
    })
    expect(single).not.toContain('data-cmd="nextChange"')
  })
  it('keeps the right edge clear of the minimap and scrollbar', () => {
    const base = {
      minimap: true,
      side: 'right',
      maxColumn: 120,
      scale: 1,
      renderCharacters: true,
      size: 'proportional',
      scrollbar: 14,
    }
    expect(hiddenRight(base)).toBe(150)
    expect(hiddenRight({ ...base, minimap: false })).toBe(18)
    expect(hiddenRight({ ...base, side: 'left' })).toBe(18)
    expect(hiddenRight({ ...base, scale: 2 })).toBeGreaterThan(hiddenRight(base))
    const [h] = computeHunks(L('a'), L('b'))
    expect(insetHtml(h!, { label: 'wt', rgb: [1, 2, 3], mac: true, cspSource: '', reserveRight: 150 })).toContain(
      'padding: 0 156px 0 6px',
    )
  })
  it('finds the right argv.json', () => {
    expect(argvPath('Cursor', '/h')).toBe('/h/.cursor/argv.json')
    expect(argvPath('Visual Studio Code', '/h')).toBe('/h/.vscode/argv.json')
    expect(argvPath('Visual Studio Code - Insiders', '/h')).toBe('/h/.vscode-insiders/argv.json')
  })
  it('adds the extension to argv.json, keeping comments and other keys', () => {
    const vs =
      '// This configuration file allows you to pass permanent command line arguments\n{\n\t// comment\n\t"enable-crash-reporter": true,\n\t"crash-reporter-id": "abc"\n}\n'
    const out = withProposedApi(vs, 'gitam.redline')
    expect(out).toContain('"crash-reporter-id": "abc",\n\t"enable-proposed-api": ["gitam.redline"]\n}')
    expect(out).toContain('// comment')
    expect(withProposedApi(out, 'gitam.redline')).toBe(out)
    expect(withProposedApi('{ "enable-proposed-api": ["x.y"] }', 'gitam.redline')).toBe(
      '{ "enable-proposed-api": ["x.y", "gitam.redline"] }',
    )
    expect(withProposedApi('', 'gitam.redline')).toBe('{\n\t"enable-proposed-api": ["gitam.redline"]\n}\n')
    expect(withProposedApi('{\n}\n', 'a.b')).toBe('{\n\t"enable-proposed-api": ["a.b"]\n}\n')
  })
  it('stays valid JSON when a value holds // or the file ends in a comment', () => {
    const json = (t: string) => JSON.parse(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))
    const url = withProposedApi('{\n\t"proxy-server": "http://proxy:8080"\n}\n', 'a.b')
    expect(json(url)).toEqual({ 'proxy-server': 'http://proxy:8080', 'enable-proposed-api': ['a.b'] })
    const tail = withProposedApi('{\n\t"x": 1 /* last */\n\t// done\n}\n', 'a.b')
    expect(json(tail)).toEqual({ x: 1, 'enable-proposed-api': ['a.b'] })
    expect(json(withProposedApi('{\n\t"x": 1,\n\t// note\n}\n', 'a.b')).x).toBe(1)
    // Commented-out enable-proposed-api or extension id must not fool the editor
    const commented = '{\n\t// "enable-proposed-api": ["gitam.redline"]\n\t"enable-crash-reporter": true\n}\n'
    expect(json(withProposedApi(commented, 'gitam.redline'))['enable-proposed-api']).toEqual(['gitam.redline'])
    // Existing array with trailing comma stays valid JSON
    const trailing = '{\n\t"enable-proposed-api": ["x.y",]\n}\n'
    expect(withProposedApi(trailing, 'gitam.redline')).toContain('"x.y", "gitam.redline"')
  })
  it('uses a CSP script nonce instead of unsafe-inline', () => {
    const [h] = computeHunks(L('a'), L('b'))
    const html = insetHtml(h!, { label: 'wt', rgb: [1, 2, 3], mac: true, cspSource: '' })
    expect(html).not.toContain("script-src 'unsafe-inline'")
    const m = /script-src 'nonce-([^']+)'/.exec(html)
    expect(m).not.toBeNull()
    expect(html).toContain(`<script nonce="${m![1]}">`)
  })
})

describe('controls', () => {
  it('reads versions', async () => {
    const { installedPluginVersion, newestVsix, newerVersion } = await import('../../src/ui/controlsModel')
    expect(newerVersion('0.10.0', '0.9.1')).toBe(true)
    expect(newerVersion('0.9.1', '0.9.1')).toBe(false)
    expect(
      newestVsix(['redline-inline-review-0.9.0.vsix', 'redline-inline-review-0.10.0.vsix', 'redline-0.11.0.vsix'])
        ?.version,
    ).toBe('0.10.0')
    expect(
      installedPluginVersion(JSON.stringify({ version: 2, plugins: { 'redline@redline': [{ version: '0.5.0' }] } })),
    ).toBe('0.5.0')
    expect(installedPluginVersion('{"plugins":{}}')).toBeUndefined()
    const { latestPlugin } = await import('../../src/ui/controlsModel')
    expect(latestPlugin(null, '1.0.9')).toBe('1.0.9')
    expect(latestPlugin('1.0.8', null)).toBe('1.0.8')
    expect(latestPlugin('1.0.8', '1.0.9')).toBe('1.0.9')
    expect(latestPlugin('1.0.10', '1.0.9')).toBe('1.0.10')
    expect(latestPlugin(null, null)).toBeNull()
    const { snapshotFromApi } = await import('../../src/ui/controlsModel')
    expect(
      snapshotFromApi({ five_hour: { utilization: 35, resets_at: '2026-02-06T22:00:00+00:00' }, seven_day: null }, 1),
    ).toEqual({
      sessionId: 'account',
      ts: 1,
      fiveHourPct: 35,
      sevenDayPct: null,
      fiveHourResetsAt: 1770415200,
      sevenDayResetsAt: null,
    })
  })
})

describe('continue banner', () => {
  it('lists waiting reviews with open and pause, a continue button, and the paused count', () => {
    const html = bannerHtml(
      [
        { root: '/wt/"a"', label: '🟦 <a>', rgb: [1, 2, 3], files: 3 },
        { root: '/wt/b', label: '🟩 b', rgb: [4, 5, 6], files: 1 },
      ],
      { cspSource: '', paused: 2 },
    )
    expect(html).toContain('data-cmd="continue"')
    expect(html).toContain('>&lt;a&gt; · 3 files')
    expect(html).toContain('>b · 1 file<')
    expect(html).toContain('data-cmd="pause" data-root="/wt/&quot;a&quot;"')
    expect(html).toContain('2 paused reviews')
    expect(html).not.toContain('<a>')
  })
  it('has no paused button when nothing is paused', () => {
    const html = bannerHtml([{ root: '/wt/b', label: 'b', rgb: [1, 2, 3], files: 1 }], { cspSource: '', paused: 0 })
    expect(html).not.toContain('data-cmd="choose"')
  })
})
