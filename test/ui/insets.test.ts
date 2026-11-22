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
  it('finds the right argv.json', () => {
    expect(argvPath('Cursor', '/h')).toBe('/h/.cursor/argv.json')
    expect(argvPath('Visual Studio Code', '/h')).toBe('/h/.vscode/argv.json')
    expect(argvPath('Visual Studio Code - Insiders', '/h')).toBe('/h/.vscode-insiders/argv.json')
  })
  it('adds the extension to argv.json, keeping comments and other keys', () => {
    const vs =
      '// This configuration file allows you to pass permanent command line arguments\n{\n\t// comment\n\t"enable-crash-reporter": true,\n\t"crash-reporter-id": "abc"\n}\n'
    const out = withProposedApi(vs, 'gitam.inline-review')
    expect(out).toContain('"crash-reporter-id": "abc",\n\t"enable-proposed-api": ["gitam.inline-review"]\n}')
    expect(out).toContain('// comment')
    expect(withProposedApi(out, 'gitam.inline-review')).toBe(out)
    expect(withProposedApi('{ "enable-proposed-api": ["x.y"] }', 'gitam.inline-review')).toBe(
      '{ "enable-proposed-api": ["x.y", "gitam.inline-review"] }',
    )
    expect(withProposedApi('', 'gitam.inline-review')).toBe('{\n\t"enable-proposed-api": ["gitam.inline-review"]\n}\n')
    expect(withProposedApi('{\n}\n', 'a.b')).toBe('{\n\t"enable-proposed-api": ["a.b"]\n}\n')
  })
})
