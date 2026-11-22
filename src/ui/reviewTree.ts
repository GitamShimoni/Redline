// The Review panel's tree: repository → worktree → session → file → change. Pure (no `vscode`).
import { FLAG_LABEL, type Risk } from '../core/flags'
import type { Block } from '../review/blocks'
import type { Node } from './sidebarModel'

export interface WorktreeInfo {
  root: string
  repoName: string
  /** "🟦 be-kling4" */
  label: string
}

export interface SessionInfo {
  sessionId: string
  title?: string
  state: 'busy' | 'idle' | 'gone'
  ctx: number | null
}

export interface ReviewInput {
  blocks: Block[]
  worktrees: WorktreeInfo[]
  sessions: SessionInfo[]
  /** "uri-ish" key of the block under the cursor: fsPath + ':' + hunk id */
  current?: string
  /** worktrees with nothing pending but something accepted, ready for a PR */
  readyForPr: string[]
}

const RISK_ICON: Record<Risk, string> = { high: 'error', medium: 'warning', low: 'circle-small-filled' }
const RISK_COLOR: Record<Risk, string | undefined> = { high: 'high', medium: 'warn', low: undefined }
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export const blockKey = (b: Block) => b.fsPath + ':' + (b.hunk ? b.hunk.id : b.kind)

function counts(bs: Block[]): string {
  const files = new Set(bs.map((b) => b.fsPath)).size
  return `${plural(bs.length, 'change')} · ${plural(files, 'file')}`
}

function worst(bs: Block[]): Risk {
  return bs.some((b) => b.risk === 'high') ? 'high' : bs.some((b) => b.risk === 'medium') ? 'medium' : 'low'
}

function blockNode(b: Block, current?: string): Node {
  const h = b.hunk
  const lines = h
    ? h.newLines.length > 1
      ? `L${h.newStart + 1}–${h.newStart + h.newLines.length}`
      : `L${h.newStart + 1}`
    : b.kind === 'deleted'
      ? 'file deleted'
      : b.kind === 'conflict'
        ? 'merge conflict'
        : 'whole file'
  const flags = [...new Set(b.flags.map((f) => FLAG_LABEL[f.kind]))]
  const first = h ? (h.newLines[0] ?? h.oldLines[0] ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) : ''
  const here = current === blockKey(b)
  return {
    id: 'b:' + blockKey(b),
    label: (here ? '▶ ' : '') + lines,
    description: [`+${b.added} −${b.removed}`, ...flags, first].filter(Boolean).join(' · '),
    tooltip: [b.rel + ' ' + lines, `risk: ${b.risk}`, ...b.flags.map((f) => `⚑ ${FLAG_LABEL[f.kind]}: ${f.text}`)].join(
      '\n',
    ),
    icon: RISK_ICON[b.risk],
    iconColor: RISK_COLOR[b.risk],
    contextValue: h ? 'block' : 'block-file',
    command: { command: 'inlineReview.openBlock', args: [b.fsPath, h ? h.id : null] },
  }
}

function group<T>(xs: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x])
  return m
}

export function reviewTree(input: ReviewInput): { nodes: Node[]; message: string; total: number } {
  const { blocks, current } = input
  const total = blocks.length
  if (!total) {
    const ready = input.readyForPr
    return {
      total: 0,
      message: '✓ Nothing left to review. Every change is accepted or rejected.',
      nodes: [
        {
          id: 'done',
          label: '✓ Nothing left to review',
          description: 'all changes are accepted or rejected',
          icon: 'pass-filled',
          iconColor: 'ok',
        },
        ...ready.map((root) => {
          const wt = input.worktrees.find((w) => w.root === root)
          return {
            id: 'pr:' + root,
            label: (wt?.label ?? root) + ' is ready',
            description: 'click to open a PR',
            icon: 'git-pull-request',
            contextValue: 'ready',
            command: { command: 'inlineReview.openPr', args: [root] },
          }
        }),
      ],
    }
  }
  const files = new Set(blocks.map((b) => b.fsPath)).size
  const currentSession = blocks.find((b) => blockKey(b) === current)?.sessionId
  const repoNodes: Node[] = []
  const byRepo = group(blocks, (b) => input.worktrees.find((w) => w.root === b.root)?.repoName ?? b.root)
  for (const [repo, rb] of byRepo) {
    const wtNodes: Node[] = []
    for (const [root, wb] of group(rb, (b) => b.root)) {
      const wt = input.worktrees.find((w) => w.root === root)
      const sessionNodes: Node[] = []
      for (const [sid, sb] of group(wb, (b) => b.sessionId ?? '')) {
        const s = input.sessions.find((x) => x.sessionId === sid)
        const title = sid
          ? s?.title
            ? `“${s.title}”`
            : 'Claude session ' + sid.slice(0, 8)
          : 'Not from Claude (your edits, or a tool)'
        const state = !sid ? '' : s?.state === 'busy' ? '● working' : s?.state === 'idle' ? '○ idle' : '◌ closed'
        const ctx = s?.ctx != null ? `ctx ${Math.round(s.ctx)}%` : ''
        const here = sid && sid === currentSession
        const fileNodes: Node[] = []
        for (const [fsPath, fb] of group(sb, (b) => b.fsPath)) {
          const add = fb.reduce((n, b) => n + b.added, 0)
          const rem = fb.reduce((n, b) => n + b.removed, 0)
          const risk = worst(fb)
          fileNodes.push({
            id: `f:${sid}:${fsPath}`,
            label: fb[0]!.rel,
            description: [
              `+${add} −${rem}`,
              plural(fb.length, 'change'),
              risk !== 'low' ? (risk === 'high' ? '⚠ high risk' : 'medium risk') : '',
            ]
              .filter(Boolean)
              .join(' · '),
            icon: RISK_ICON[risk],
            iconColor: RISK_COLOR[risk],
            contextValue: 'file',
            // Open by default so every change is one click away (collapsed only in very large reviews)
            expanded: total <= 60 || fb.some((b) => blockKey(b) === current),
            children: fb.map((b) => blockNode(b, current)),
          })
        }
        sessionNodes.push({
          id: `s:${root}:${sid}`,
          label: (here ? '▶ ' : '') + title,
          description: [state, ctx, counts(sb), here ? 'you are here' : ''].filter(Boolean).join(' · '),
          tooltip: sid
            ? `Claude session ${sid}\n${s?.title ?? ''}`
            : 'Changes no Claude session recorded: your own edits, or a tool or shell command.',
          icon: sid ? 'comment-discussion' : 'person',
          contextValue: sid ? 'session' : 'session-unknown',
          expanded: true,
          children: fileNodes,
        })
      }
      wtNodes.push({
        id: 'w:' + root,
        label: wt?.label ?? root,
        description: counts(wb),
        tooltip: root,
        icon: 'git-branch',
        contextValue: 'worktree',
        expanded: true,
        children: sessionNodes,
      })
    }
    repoNodes.push({
      id: 'r:' + repo,
      label: repo,
      description: counts(rb),
      icon: 'repo',
      expanded: true,
      children: wtNodes,
    })
  }
  return { total, message: `${plural(total, 'change')} left to review in ${plural(files, 'file')}`, nodes: repoNodes }
}
