import { describe, expect, it } from 'vitest'
import { computeHunks } from '../../src/core/hunks'
import { argvPath, insetHtml, insetLines, withProposedApi } from '../../src/ui/insetModel'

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
    expect(html).toContain('✓ Accept file')
    expect(html).not.toContain('data-cmd="ask"')
    expect(insetLines(h)).toBe(1)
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
})

describe('controls', () => {
  it('reads versions', async () => {
    const { installedPluginVersion, newestVsix, newerVersion } = await import('../../src/ui/controlsModel')
    expect(newerVersion('0.10.0', '0.9.1')).toBe(true)
    expect(newerVersion('0.9.1', '0.9.1')).toBe(false)
    expect(newestVsix(['redline-0.9.0.vsix', 'redline-0.10.0.vsix', 'x.vsix'])?.version).toBe('0.10.0')
    expect(
      installedPluginVersion(JSON.stringify({ version: 2, plugins: { 'redline@redline': [{ version: '0.5.0' }] } })),
    ).toBe('0.5.0')
    expect(installedPluginVersion('{"plugins":{}}')).toBeUndefined()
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
