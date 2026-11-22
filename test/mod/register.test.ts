import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeRepo } from '../helpers'

type Handler = ($: unknown, e: Record<string, unknown>, next: (e: unknown) => unknown) => unknown

/** A fake Claude Code host: real git and files, recorded prompts and toasts. */
async function host(home: string, cwd: string, sessionId = 'sess-1') {
  const mod = await import('../../claude-plugin/hooks/register.js?' + Math.random())
  const handlers: Array<{ name: string; filter?: Record<string, unknown>; fn: Handler }> = []
  mod.register((name: string, a: unknown, b?: unknown) => {
    handlers.push(b ? { name, filter: a as Record<string, unknown>, fn: b as Handler } : { name, fn: a as Handler })
  })
  const submitted: string[] = []
  const toasts: string[] = []
  const timers: Array<() => Promise<void>> = []
  const $ = {
    process: {
      run: async (argv: string[], init?: { stdin?: string }) => {
        const r = spawnSync(argv[0]!, argv.slice(1), {
          cwd,
          input: init?.stdin,
          encoding: 'utf8',
          env: { ...process.env, HOME: home },
        })
        return { exitCode: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
      },
    },
    fs: {
      read: async (p: string) => readFileSync(p, 'utf8'),
      write: async (p: string, t: string) => writeFileSync(p, t),
    },
    session: {
      id: async () => sessionId,
      messages: async () => [{ role: 'assistant', content: [{ type: 'text', text: 'Adding the helper.' }] }],
    },
    clock: { after: (_ms: number, fn: () => Promise<void>) => timers.push(fn) },
    store: { get: async () => null, set: async () => undefined },
    command: { register: async () => undefined },
    prompt: { submit: (p: { text: string }) => submitted.push(p.text) },
    ui: { toast: (t: string) => toasts.push(t), invalidate: () => undefined, log: () => undefined },
  }
  const fire = async (name: string, e: Record<string, unknown>, next: (e: unknown) => unknown = (x) => x ?? {}) => {
    let out: unknown = undefined
    for (const h of handlers.filter((x) => x.name === name)) {
      const tools = h.filter?.tool
      if (tools && !(Array.isArray(tools) ? tools : [tools]).includes(e.tool as string)) continue
      out = await h.fn($, e, next)
    }
    return out
  }
  const tick = async () => {
    const fns = timers.splice(0)
    for (const f of fns) await f()
  }
  return { fire, tick, submitted, toasts }
}

function setup() {
  const home = mkdtempSync(path.join(tmpdir(), 'home-'))
  const r = makeRepo({ 'a.txt': 'a\n' })
  const wt = path.join(path.dirname(r.root), path.basename(r.root) + '-wt')
  r.git('worktree', 'add', '-q', wt, '-b', 'feat-x')
  const real = (p: string) =>
    execFileSync('git', ['-C', p, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  return { home, r, wt: real(wt) }
}

describe('the Claude Code mod (fake host, real git)', () => {
  it('activates a worktree on the first edit, records why, registers it, and never stages', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    await h.fire('prompt.submit', { text: 'add a helper' })
    writeFileSync(path.join(wt, 'a.txt'), 'a\nhelper\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'helper' })
    const ir = path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review')
    expect(existsSync(path.join(ir, 'active'))).toBe(true)
    const why = readFileSync(path.join(ir, 'why.jsonl'), 'utf8')
    expect(JSON.parse(why.trim())).toMatchObject({
      prompt: 'add a helper',
      reasoning: 'Adding the helper.',
      newText: 'helper',
      sessionId: 'sess-1',
    })
    const reg = JSON.parse(readFileSync(path.join(home, '.claude/inline-review/registry.json'), 'utf8'))
    expect(reg.worktrees[0]).toMatchObject({ path: wt, name: path.basename(wt), branch: 'feat-x', sessionId: 'sess-1' })
    expect(existsSync(path.join(home, '.claude/inline-review/Review.code-workspace'))).toBe(true)
    expect(execFileSync('git', ['-C', wt, 'diff', '--cached', '--name-only'], { encoding: 'utf8' })).toBe('')
  })

  it('does not auto-activate a main checkout', async () => {
    const { home, r } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    writeFileSync(path.join(r.root, 'a.txt'), 'b\n')
    await h.fire('tool.call', { tool: 'Write', file_path: path.join(r.root, 'a.txt'), content: 'b\n' })
    expect(existsSync(path.join(r.root, '.git', 'inline-review', 'active'))).toBe(false)
  })

  it('holds git add / commit while changes are pending, and lets them through after', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    writeFileSync(path.join(wt, 'a.txt'), 'changed\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'changed' })
    const held = (await h.fire('tool.call', {
      tool: 'Bash',
      command: `cd ${wt} && git add -A && git commit -m x`,
    })) as { deny?: string }
    expect(held.deny).toContain('1 file pending')
    expect(await h.fire('tool.call', { tool: 'Bash', command: `cd ${wt} && git status` })).toEqual({
      tool: 'Bash',
      command: `cd ${wt} && git status`,
    })
    execFileSync('git', ['-C', wt, 'add', '-A'])
    const ok = (await h.fire('tool.call', { tool: 'Bash', command: `git -C ${wt} commit -m x` })) as { deny?: string }
    expect(ok.deny).toBeUndefined()
  })

  it('delivers a Fix from the inbox once, when idle, and rejected notes as context', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    writeFileSync(path.join(wt, 'a.txt'), 'changed\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'changed' })
    const ir = path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review')
    mkdirSync(ir, { recursive: true })
    appendFileSync(
      path.join(ir, 'inbox.jsonl'),
      JSON.stringify({ id: 'f1', ts: 1, kind: 'fix', text: 'rename it', file: 'a.txt', lines: '1' }) + '\n',
    )
    appendFileSync(
      path.join(ir, 'inbox.jsonl'),
      JSON.stringify({ id: 'n1', ts: 2, kind: 'note', text: 'rejected line 1' }) + '\n',
    )
    await h.tick()
    await h.tick()
    expect(h.submitted).toHaveLength(1)
    expect(h.submitted[0]).toContain('rename it')
    await h.fire('turn.complete', {})
    await h.tick()
    expect(h.submitted).toHaveLength(1)
    const out = (await h.fire('prompt.submit', { text: 'next' })) as { context?: string[] }
    expect(out.context?.[0]).toContain('rejected line 1')
    const again = (await h.fire('prompt.submit', { text: 'more' })) as { context?: string[] }
    expect(again.context).toBeUndefined()
  })
})

describe('the gate follows Claude’s shell', () => {
  it('holds a bare commit after an earlier `cd` into the worktree', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    writeFileSync(path.join(wt, 'a.txt'), 'changed\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'changed' })
    await h.fire('tool.call', { tool: 'Bash', command: `cd ${wt}` })
    const held = (await h.fire('tool.call', { tool: 'Bash', command: 'git commit -am x' })) as { deny?: string }
    expect(held.deny).toContain('pending')
  })
})

describe('a main checkout Claude edits', () => {
  it('says review is off, and /inline-review start turns it on without staging', async () => {
    const { home, r } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    writeFileSync(path.join(r.root, 'a.txt'), 'claude\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(r.root, 'a.txt'), new_string: 'claude' })
    expect(h.toasts.some((t) => t.includes('Review is off in'))).toBe(true)
    const out = (await h.fire('command.run', { args: 'start' })) as { text: string }
    expect(out.text).toContain('Review is on in')
    expect(existsSync(path.join(r.root, '.git', 'inline-review', 'active'))).toBe(true)
    expect(execFileSync('git', ['-C', r.root, 'diff', '--cached', '--name-only'], { encoding: 'utf8' })).toBe('')
    const reg = JSON.parse(readFileSync(path.join(home, '.claude/inline-review/registry.json'), 'utf8'))
    expect(reg.worktrees.map((w: { path: string }) => w.path)).toContain(r.root)
  })
})

describe('the kill switch', () => {
  it('/inline-review off stops everything; on brings it back', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    const off = (await h.fire('command.run', { args: 'off' })) as { text: string }
    expect(off.text).toContain('off everywhere')
    expect(existsSync(path.join(home, '.claude/inline-review/off'))).toBe(true)
    writeFileSync(path.join(wt, 'a.txt'), 'changed\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'changed' })
    const ir = path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review')
    expect(existsSync(path.join(ir, 'active'))).toBe(false)
    const cmd = { tool: 'Bash', command: `cd ${wt} && git add -A && git commit -m x` }
    expect(await h.fire('tool.call', cmd)).toEqual(cmd)
    const on = (await h.fire('command.run', { args: 'on' })) as { text: string }
    expect(on.text).toContain('on again')
    expect(existsSync(path.join(home, '.claude/inline-review/off'))).toBe(false)
  })
  it('a switch file written by the editor turns the plugin off too', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    mkdirSync(path.join(home, '.claude/inline-review'), { recursive: true })
    writeFileSync(path.join(home, '.claude/inline-review/off'), 'x')
    await new Promise((res) => setTimeout(res, 2100))
    writeFileSync(path.join(wt, 'a.txt'), 'changed\n')
    await h.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'changed' })
    expect(existsSync(path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review', 'active'))).toBe(false)
  })
})

describe('two sessions in one worktree', () => {
  it('each session is held only for its own changes, and gets only its own messages', async () => {
    const { home, r, wt } = setup()
    const a = await host(home, r.root, 'A')
    const b = await host(home, r.root, 'B')
    await a.fire('session.start', {})
    await b.fire('session.start', {})
    writeFileSync(path.join(wt, 'a.txt'), 'by A\n')
    await a.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'by A' })
    writeFileSync(path.join(wt, 'b.txt'), 'by B\n')
    await b.fire('tool.call', { tool: 'Write', file_path: path.join(wt, 'b.txt'), content: 'by B' })
    const commit = { tool: 'Bash', command: `git -C ${wt} commit -m x` }
    // B's own file is pending: B's commit is held
    expect(((await b.fire('tool.call', commit)) as { deny?: string }).deny).toContain('1 file pending')
    // The user accepts B's file: B may commit, although A's change is still pending
    execFileSync('git', ['-C', wt, 'add', 'b.txt'])
    expect(((await b.fire('tool.call', commit)) as { deny?: string }).deny).toBeUndefined()
    // …but B may not stage everything (that would accept A's change unreviewed)
    expect(
      ((await b.fire('tool.call', { tool: 'Bash', command: `git -C ${wt} add -A` })) as { deny?: string }).deny,
    ).toContain('pending')
    // A is still held for its own change
    expect(((await a.fire('tool.call', commit)) as { deny?: string }).deny).toContain('1 file pending')

    // Messages addressed to one session reach only that session
    const ir = path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review')
    appendFileSync(
      path.join(ir, 'inbox.jsonl'),
      JSON.stringify({ id: 'f1', ts: 1, kind: 'fix', text: 'fix for A', sessionId: 'A' }) + '\n',
    )
    appendFileSync(
      path.join(ir, 'inbox.jsonl'),
      JSON.stringify({ id: 'n1', ts: 2, kind: 'note', text: 'note for B', sessionId: 'B' }) + '\n',
    )
    await b.tick()
    expect(b.submitted).toEqual([])
    await a.tick()
    expect(a.submitted).toHaveLength(1)
    expect(a.submitted[0]).toContain('fix for A')
    expect(((await a.fire('prompt.submit', { text: 'x' })) as { context?: string[] }).context).toBeUndefined()
    expect(((await b.fire('prompt.submit', { text: 'y' })) as { context?: string[] }).context?.[0]).toContain(
      'note for B',
    )
    // the registry remembers both sessions
    const reg = JSON.parse(readFileSync(path.join(home, '.claude/inline-review/registry.json'), 'utf8'))
    expect(reg.worktrees[0].sessions.sort()).toEqual(['A', 'B'])
  })
})
