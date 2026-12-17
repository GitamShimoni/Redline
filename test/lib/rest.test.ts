import { describe, expect, it } from 'vitest'
import {
  checksLabel,
  defaultBase,
  groupPrs,
  parseWorktreeList,
  prByBranch,
  worktreeStatus,
} from '../../claude-plugin/hooks/lib/git-info.js'
import { fileKey, gitShell, nativePath } from '../../claude-plugin/hooks/lib/paths.js'
import { messagePrompt, notesContext, undelivered } from '../../claude-plugin/hooks/lib/inbox.js'
import { newestPlanSnapshot, snapshotFromStatus, usageLevel, usageText } from '../../claude-plugin/hooks/lib/usage.js'
import { lastAssistantText, matchWhy, whyRecord } from '../../claude-plugin/hooks/lib/why.js'

describe('why', () => {
  it('reads the last assistant text in either message shape', () => {
    expect(
      lastAssistantText([
        { role: 'assistant', content: [{ type: 'text', text: 'first' }] },
        { role: 'user', content: 'q' },
      ]),
    ).toBe('first')
    expect(
      lastAssistantText([
        { type: 'assistant', message: { content: [{ type: 'tool_use' }, { type: 'text', text: 'B' }] } },
      ]),
    ).toBe('B')
    expect(lastAssistantText(null)).toBe('')
  })
  it('matchWhy prefers the record containing the added lines', () => {
    const recs = [
      whyRecord({ file: '/f', prompt: 'p1', reasoning: 'r1', newText: 'const a = 1\nconst b = 2', now: 1 }),
      whyRecord({ file: '/f', prompt: 'p2', reasoning: 'r2', newText: 'other()', now: 2 }),
      whyRecord({ file: '/g', prompt: 'p3', reasoning: 'r3', newText: 'const a = 1', now: 3 }),
    ]
    expect(matchWhy(recs, '/f', ['  const a = 1'])!.prompt).toBe('p1')
    expect(matchWhy(recs, '/f', ['nothing like it'])!.prompt).toBe('p2')
    expect(matchWhy(recs, '/h', ['x'])).toBeNull()
  })
})

describe('inbox', () => {
  it('undelivered skips delivered ids', () => {
    const inbox = [
      { id: 'a', kind: 'fix', text: 'x' },
      { id: 'b', kind: 'note', text: 'y' },
    ]
    expect(undelivered(inbox, [{ id: 'a', status: 'sent' }]).map((m: { id: string }) => m.id)).toEqual(['b'])
  })
  it('builds fix and pr prompts and notes', () => {
    expect(messagePrompt({ kind: 'fix', text: 'rename it', file: 'src/a.ts', lines: '4–6' })).toContain(
      '`src/a.ts` lines 4–6',
    )
    const pr = messagePrompt({ kind: 'pr', worktree: 'be-x', base: 'staging' })
    expect(pr).toContain('`staging`')
    expect(pr).toContain("don't add or stage anything else")
    expect(notesContext([{ text: 'a' }, { text: 'b' }])).toContain('- a\n- b')
    expect(notesContext([])).toBe('')
  })
})

describe('usage', () => {
  it('reads context and rate limits, tolerates missing', () => {
    const s = snapshotFromStatus(
      {
        session_id: 's1',
        cwd: '/r',
        model: { display_name: 'Opus' },
        context_window: { used_percentage: 61.2 },
        rate_limits: { five_hour: { used_percentage: 34, resets_at: 100 }, seven_day: { used_percentage: 12 } },
      },
      5,
    )
    expect(s).toMatchObject({
      sessionId: 's1',
      contextPct: 61.2,
      fiveHourPct: 34,
      sevenDayPct: 12,
      fiveHourResetsAt: 100,
      ts: 5,
    })
    expect(snapshotFromStatus({}, 1)).toMatchObject({ contextPct: null, fiveHourPct: null })
    expect(usageText(s)).toBe('5h 34% · wk 12%')
    expect([usageLevel(50), usageLevel(70), usageLevel(95), usageLevel(null)]).toEqual(['ok', 'warn', 'high', 'none'])
    expect(
      newestPlanSnapshot([
        { ts: 9, fiveHourPct: null, sevenDayPct: null },
        { ...s, ts: 3 },
      ])!.ts,
    ).toBe(3)
  })
})

describe('git-info', () => {
  it('parses worktree list with prunable and detached', () => {
    const wl = parseWorktreeList(
      'worktree /r\nHEAD aaa\nbranch refs/heads/main\n\nworktree /w/x\nHEAD bbb\ndetached\nprunable gitdir file points to non-existent location\n',
    )
    expect(wl).toEqual([
      { path: '/r', head: 'aaa', branch: 'main', detached: false, prunable: false, bare: false },
      { path: '/w/x', head: 'bbb', branch: null, detached: true, prunable: true, bare: false },
    ])
  })
  it('status precedence', () => {
    expect(worktreeStatus({ prunable: true, pr: { state: 'MERGED', number: 1 } }).kind).toBe('missing')
    expect(worktreeStatus({ pr: { state: 'MERGED', number: 1 }, dirty: true }).kind).toBe('merged')
    expect(worktreeStatus({ pr: { state: 'CLOSED', number: 1 } }).kind).toBe('closed')
    expect(worktreeStatus({ dirty: true, pr: { state: 'OPEN', number: 2 } }).kind).toBe('dirty')
    expect(worktreeStatus({ unpushed: true }).kind).toBe('unpushed')
    expect(worktreeStatus({ pr: { state: 'OPEN', number: 2 } }).label).toBe('PR open #2')
    expect(worktreeStatus({}).label).toBe('no PR')
  })
  it('groups PRs and picks bases', () => {
    const g = groupPrs([{ baseRefName: 'main' }, { baseRefName: 'staging' }, { baseRefName: 'feat/x' }])
    expect([g.main.length, g.staging.length, g.other.length]).toEqual([1, 1, 1])
    expect(defaultBase('be-kling4-staging')).toBe('staging')
    expect(defaultBase('be-kling4')).toBe('main')
    expect(
      prByBranch([
        { headRefName: 'x', state: 'CLOSED', updatedAt: '1' },
        { headRefName: 'x', state: 'MERGED', updatedAt: '2' },
      ]).get('x').state,
    ).toBe('MERGED')
    expect(checksLabel([{ conclusion: 'SUCCESS' }, { conclusion: 'FAILURE' }])).toBe('✗ checks')
    expect(checksLabel([{ conclusion: 'SUCCESS' }])).toBe('✓ checks')
  })
})

describe('gitShell', () => {
  it("finds Git for Windows' sh.exe from git --exec-path", () => {
    expect(gitShell('C:/Program Files/Git/mingw64/libexec/git-core\n')).toBe('C:/Program Files/Git/bin/sh.exe')
    expect(gitShell('C:\\Users\\me\\AppData\\Local\\Programs\\Git\\clangarm64\\libexec\\git-core')).toBe(
      'C:/Users/me/AppData/Local/Programs/Git/bin/sh.exe',
    )
  })

  it('is null for git on macOS and Linux, and for nothing', () => {
    expect(gitShell('/usr/lib/git-core')).toBeNull()
    expect(gitShell('/opt/homebrew/opt/git/libexec/git-core')).toBeNull()
    expect(gitShell('')).toBeNull()
  })
})

describe('fileKey / nativePath', () => {
  it('writes a Windows path one way for the plugin and the editor, and leaves other paths alone', () => {
    expect(fileKey('c:\\Users\\me\\repo\\a.ts')).toBe('C:/Users/me/repo/a.ts')
    expect(fileKey('C:/Users/me/repo/a.ts')).toBe('C:/Users/me/repo/a.ts')
    expect(nativePath('C:/Users/me/repo/a.ts')).toBe('c:\\Users\\me\\repo\\a.ts')
    expect(fileKey('/home/me/a\\b.ts')).toBe('/home/me/a\\b.ts')
    expect(nativePath('/home/me/a.ts')).toBe('/home/me/a.ts')
  })
})
