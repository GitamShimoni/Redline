import { describe, expect, it } from 'vitest'
import { bandText, firstChangedLine, resolveGitPath, summarize, userText } from '../../claude-plugin/hooks/summary.js'

describe('mod summary', () => {
  it('counts files from numstat and untracked, binary once', () => {
    const s = summarize('3\t1\tb.ts\0-\t-\timg.png\0', 'a/new.ts\0')
    expect(s).toEqual({ files: 3, added: 3, removed: 1, first: 'a/new.ts', paths: ['a/new.ts', 'b.ts', 'img.png'] })
    expect(summarize('', '')).toEqual({ files: 0, added: 0, removed: 0, first: null, paths: [] })
  })
  it('says files and lines, singular and plural', () => {
    expect(bandText({ files: 1, added: 0, removed: 0 })).toBe('1 file to review in your editor')
    expect(bandText({ files: 3, added: 12, removed: 4 })).toBe('3 files to review in your editor · +12 −4')
  })
  it('finds the first changed line', () => {
    expect(firstChangedLine('diff --git a/x b/x\n@@ -10,2 +12,3 @@ fn\n-a\n+b\n')).toBe(12)
    expect(firstChangedLine('')).toBe(1)
    expect(firstChangedLine('@@ -1 +0,0 @@\n-a\n')).toBe(1)
  })
  it('resolves git paths', () => {
    expect(resolveGitPath('/r', '.git/inline-review/active\n')).toBe('/r/.git/inline-review/active')
    expect(resolveGitPath('/r', '/wt/.git/worktrees/x/inline-review/active')).toBe(
      '/wt/.git/worktrees/x/inline-review/active',
    )
  })
  it('keeps only what the person typed, without the system-reminder blocks Claude Desktop puts in front', () => {
    const desktop =
      '<system-reminder>\nYou are operating in a git worktree.\n</system-reminder>\n<system-reminder>more</system-reminder>\nfix the title bug'
    expect(userText(desktop)).toBe('fix the title bug')
    expect(userText('plain prompt')).toBe('plain prompt')
    expect(userText('<system-reminder>only a reminder</system-reminder>')).toBe('')
    expect(userText('<system-reminder>cut off before its end')).toBe('')
  })
})
