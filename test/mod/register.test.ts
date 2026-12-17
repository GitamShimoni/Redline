import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { describe, expect, it } from 'vitest'
import { makeRepo } from '../helpers'
import { fileKey } from '../../claude-plugin/hooks/lib/paths.js'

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
  type El = { type: string; props: Record<string, unknown> }
  const el = (type: string) => (props: Record<string, unknown>) => ({ type, props })
  const elements = { Box: el('Box'), Text: el('Text'), Button: el('Button'), Svg: el('Svg') }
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
    ui: {
      toast: (t: string) => toasts.push(t),
      invalidate: () => undefined,
      log: () => undefined,
      resolve: () => elements,
    },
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
  /** Every node of a drawing, depth first. */
  const nodes = (n: unknown): El[] => {
    if (!n || typeof n !== 'object') return []
    const e = n as El
    const kids = (e.props?.children as unknown[]) ?? []
    return [e, ...kids.flatMap(nodes)]
  }
  const render = async (surface = 'desktop') =>
    nodes(await fire('ui.render', { component: 'AbovePrompt', surface }, () => null))
  return { fire, tick, submitted, toasts, render }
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

  it('turns review on in a main checkout too, and your own earlier work stays out of it', async () => {
    const { home, r } = setup()
    writeFileSync(path.join(r.root, 'a.txt'), 'mine\n') // your uncommitted work
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    await h.fire(
      'tool.call',
      { tool: 'Write', file_path: path.join(r.root, 'a.txt'), content: 'mine\nclaude\n' },
      (x) => (writeFileSync(path.join(r.root, 'a.txt'), 'mine\nclaude\n'), x ?? {}),
    )
    expect(existsSync(path.join(r.root, '.git', 'inline-review', 'active'))).toBe(true)
    const manifest = JSON.parse(readFileSync(path.join(r.root, '.git', 'inline-review', 'baselines.json'), 'utf8'))
    const entry = manifest.files[fileKey(path.join(r.root, 'a.txt'))]
    expect(entry).toMatchObject({ existed: true, sessionId: 'sess-1' })
    expect(readFileSync(path.join(r.root, '.git', 'inline-review', 'baselines', entry.key), 'utf8')).toBe('mine\n')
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
    expect(out.context?.join('\n')).toContain('rejected line 1')
    const again = (await h.fire('prompt.submit', { text: 'more' })) as { context?: string[] }
    expect(again.context).toBeUndefined()
  })
})

describe('changes made by shell commands', () => {
  it('a file changed by a Bash command during the turn gets its turn-start state as baseline', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    // first, a normal edit so the session works in this worktree
    await h.fire(
      'tool.call',
      { tool: 'Write', file_path: path.join(wt, 'b.txt'), content: 'b\n' },
      (x) => (writeFileSync(path.join(wt, 'b.txt'), 'b\n'), x ?? {}),
    )
    await h.fire('turn.complete', {})
    await h.fire('turn.start', {})
    await h.fire(
      'tool.call',
      { tool: 'Bash', command: 'sed -i s/a/A/ a.txt' },
      (x) => (writeFileSync(path.join(wt, 'a.txt'), 'A\n'), x ?? {}),
    )
    await h.fire('turn.complete', {})
    const ir = path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review')
    const manifest = JSON.parse(readFileSync(path.join(ir, 'baselines.json'), 'utf8'))
    const e = manifest.files[fileKey(path.join(wt, 'a.txt'))]
    expect(e).toMatchObject({ existed: true })
    expect(readFileSync(path.join(ir, 'baselines', e.key), 'utf8')).toBe('a\n')
    expect(readFileSync(path.join(ir, 'why.jsonl'), 'utf8')).toContain('"via":"shell"')
  })
  it('the first message gets the review note, once', async () => {
    const { home, r } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    const first = (await h.fire('prompt.submit', { text: 'hi' })) as { context?: string[] }
    expect(first.context?.[0]).toContain('Redline is on')
    const second = (await h.fire('prompt.submit', { text: 'again' })) as { context?: string[] }
    expect(second.context).toBeUndefined()
  })
})

describe('the kill switch', () => {
  it('/redline off stops everything; on brings it back', async () => {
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
  it('each session gets only its own messages', async () => {
    const { home, r, wt } = setup()
    const a = await host(home, r.root, 'A')
    const b = await host(home, r.root, 'B')
    await a.fire('session.start', {})
    await b.fire('session.start', {})
    writeFileSync(path.join(wt, 'a.txt'), 'by A\n')
    await a.fire('tool.call', { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'by A' })
    writeFileSync(path.join(wt, 'b.txt'), 'by B\n')
    await b.fire('tool.call', { tool: 'Write', file_path: path.join(wt, 'b.txt'), content: 'by B' })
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
    const ctxA = ((await a.fire('prompt.submit', { text: 'x' })) as { context?: string[] }).context ?? []
    expect(ctxA.join('\n')).not.toContain('note for B')
    const ctxB = ((await b.fire('prompt.submit', { text: 'y' })) as { context?: string[] }).context ?? []
    expect(ctxB.join('\n')).toContain('note for B')
    // the registry remembers both sessions
    const reg = JSON.parse(readFileSync(path.join(home, '.claude/inline-review/registry.json'), 'utf8'))
    expect(reg.worktrees[0].sessions.sort()).toEqual(['A', 'B'])
  })
})

describe('the band above the prompt', () => {
  it('shows what waits for review with a summary, and Accept all asks once, then accepts (undoable)', async () => {
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    await h.fire('turn.start', {})
    await h.fire(
      'tool.call',
      { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'claude' },
      (x) => (writeFileSync(path.join(wt, 'a.txt'), 'claude\n'), x ?? {}),
    )
    let band = await h.render()
    expect(band.some((n) => n.type === 'Text' && String(n.props.children) === 'Claude is editing')).toBe(true)
    await h.fire('turn.complete', {})
    band = await h.render()
    const texts = band.filter((n) => n.type === 'Text').map((n) => String(n.props.children))
    expect(texts).toContain('1 file to review')
    expect(texts.some((t) => t.includes('Adding the helper.'))).toBe(true)
    expect(band.some((n) => n.type === 'Svg' && n.props.alt === 'Redline')).toBe(true)
    const press = async (label: string) => {
      const b = (await h.render()).find((n) => n.type === 'Button' && String(n.props.label).startsWith(label))!
      expect(b).toBeDefined()
      ;(b.props.onPress as () => void)()
      await new Promise((res) => setTimeout(res, 300))
    }
    await press('Accept all')
    const ir = path.join(r.root, '.git', 'worktrees', path.basename(wt), 'inline-review')
    expect(Object.keys(JSON.parse(readFileSync(path.join(ir, 'baselines.json'), 'utf8')).files)).toHaveLength(1)
    await press('Confirm?')
    expect(Object.keys(JSON.parse(readFileSync(path.join(ir, 'baselines.json'), 'utf8')).files)).toHaveLength(0)
    const hist = readFileSync(path.join(ir, 'history.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(hist[0]).toMatchObject({ action: 'accept', scope: 'file', rel: 'a.txt', hadText: true, sessionId: 'sess-1' })
    expect(readFileSync(path.join(ir, 'history', hist[0].id), 'utf8')).toBe('a\n')
    expect(h.toasts.some((t) => t.startsWith('Accepted 1 file'))).toBe(true)
    const done = (await h.render()).filter((n) => n.type === 'Text').map((n) => String(n.props.children))
    expect(done).toContain('✓ All reviewed')
  })
  it('the terminal gets text, not pictures; a custom avatar.svg replaces the mark', async () => {
    const { home, r, wt } = setup()
    mkdirSync(path.join(home, '.claude/inline-review'), { recursive: true })
    writeFileSync(
      path.join(home, '.claude/inline-review/avatar.svg'),
      '<svg width="64" height="64"><circle r="30" cx="32" cy="32"/></svg>',
    )
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    await h.fire(
      'tool.call',
      { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'claude' },
      (x) => (writeFileSync(path.join(wt, 'a.txt'), 'claude\n'), x ?? {}),
    )
    await h.fire('turn.complete', {})
    expect((await h.render('terminal')).some((n) => n.type === 'Svg')).toBe(false)
    const mark = (await h.render()).find((n) => n.type === 'Svg' && n.props.alt === 'Redline')!
    expect(String(mark.props.source)).toContain('viewBox="0 0 64 64"')
    expect(String(mark.props.source)).toContain('<circle')
  })
  it("stacks over the host's own content without layout props Claude Code refuses around it", async () => {
    // Claude Code drops the whole band when the host's node (an engine node) sits under a Box with minWidth
    const { home, r, wt } = setup()
    const h = await host(home, r.root)
    await h.fire('session.start', {})
    await h.fire(
      'tool.call',
      { tool: 'Edit', file_path: path.join(wt, 'a.txt'), new_string: 'claude' },
      (x) => (writeFileSync(path.join(wt, 'a.txt'), 'claude\n'), x ?? {}),
    )
    await h.fire('turn.complete', {})
    const engine = { type: 'engine', ref: 1 }
    const out = (await h.fire('ui.render', { component: 'AbovePrompt', surface: 'desktop' }, () => engine)) as {
      type: string
      props: Record<string, unknown>
    }
    expect(out.type).toBe('Box')
    expect((out.props.children as unknown[]).at(-1)).toBe(engine)
    expect(out.props).not.toHaveProperty('minWidth')
    expect(out.props).not.toHaveProperty('flexShrink')
  })
})
