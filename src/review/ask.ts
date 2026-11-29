// Asking Claude about a change: a forked copy of the session that made it, or Haiku from the code.
import { runTool } from './files'

export interface AskInput {
  worktree: string
  file: string
  lines: string
  diff: string
  why?: { prompt?: string; reasoning?: string } | null
  history: Array<{ who: string; text: string }>
  question: string
}

export function buildAskPrompt(a: AskInput): string {
  // Choose a fence longer than any backtick run in the diff so Markdown files never break out of the block
  const ticks = a.diff.match(/`{3,}/g) ?? []
  const fence = '`'.repeat(Math.max(3, ...ticks.map((t) => t.length + 1)))
  const parts = [
    `The user is reviewing a change you made, in their editor, and has a question. Answer it briefly and concretely. Don't edit any files.`,
    ``,
    `Worktree: ${a.worktree}`,
    `File: ${a.file}, lines ${a.lines}`,
    ``,
    'The change (- removed, + added):',
    fence + 'diff',
    a.diff,
    fence,
  ]
  if (a.why?.prompt) parts.push('', `The user's request at the time: "${a.why.prompt}"`)
  if (a.why?.reasoning) parts.push(`What you said just before the edit: "${a.why.reasoning}"`)
  if (a.history.length) parts.push('', 'Earlier in this thread:', ...a.history.map((h) => `${h.who}: ${h.text}`))
  parts.push('', `Question: ${a.question}`)
  return parts.join('\n')
}

export interface AskResult {
  ok: boolean
  text: string
  from: 'session' | 'haiku'
}

function parse(stdout: string): { text: string; error: boolean } {
  try {
    const j = JSON.parse(stdout)
    return { text: String(j.result ?? ''), error: !!j.is_error }
  } catch {
    return { text: stdout.trim(), error: false }
  }
}

/**
 * Runs `claude -p`. With a session id: --resume <id> --fork-session from the session's own cwd,
 * so the answer knows why; read-only tools only. Without one (or if that fails): Haiku from the code.
 */
export async function ask(
  prompt: string,
  opts: { sessionId?: string; sessionCwd?: string; worktree: string; timeoutMs?: number; claude?: string },
): Promise<AskResult> {
  const claude = opts.claude ?? 'claude'
  const common = ['-p', '--output-format', 'json', '--allowedTools', 'Read,Grep,Glob']
  const timeoutMs = opts.timeoutMs ?? 120_000
  if (opts.sessionId) {
    const r = await runTool(
      claude,
      [...common, '--resume', opts.sessionId, '--fork-session'],
      opts.sessionCwd || opts.worktree,
      {
        input: prompt,
        timeoutMs,
      },
    )
    if (r.missing) return { ok: false, from: 'session', text: missingClaude() }
    const p = parse(r.stdout)
    if (r.code === 0 && !p.error && p.text) return { ok: true, from: 'session', text: p.text }
  }
  const r = await runTool(claude, [...common, '--model', 'haiku'], opts.worktree, { input: prompt, timeoutMs })
  if (r.missing) return { ok: false, from: 'haiku', text: missingClaude() }
  const p = parse(r.stdout)
  if (r.code === 0 && !p.error && p.text) return { ok: true, from: 'haiku', text: p.text }
  return {
    ok: false,
    from: 'haiku',
    text: 'Claude could not answer: ' + (p.text || r.stderr || 'exit ' + r.code).slice(0, 400),
  }
}

const missingClaude = () =>
  "Couldn't run the `claude` command. Install Claude Code's CLI (or put it on PATH: ~/.local/bin, /opt/homebrew/bin) so the editor can ask Claude."
