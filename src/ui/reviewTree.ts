// The Review panel's tree: repository → worktree → session → file → change. Pure (no `vscode`).
import { FLAG_LABEL, type Risk } from '../core/flags'
import type { Block } from '../review/blocks'
import type { Node } from './sidebarModel'

export interface WorktreeInfo {
  root: string
  repoName: string
  /** "🟦 be-kling4" */
  label: string
  /** paused: its changes still show, but navigation and the continue banner skip it */
  paused?: boolean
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

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

export const blockKey = (b: Block) => b.fsPath + ':' + (b.hunk ? b.hunk.id : b.kind)

function counts(bs: Block[]): string {
  const files = new Set(bs.map((b) => b.fsPath)).size
  return files > 1 ? `${plural(bs.length, 'change')} in ${plural(files, 'file')}` : plural(bs.length, 'change')
}

function worst(bs: Block[]): Risk {
  return bs.some((b) => b.risk === 'high') ? 'high' : bs.some((b) => b.risk === 'medium') ? 'medium' : 'low'
}

const RISK_TEXT: Record<Risk, string> = { high: '⚠ high risk', medium: '⚠ check', low: '' }

/** The line a change is best recognised by: its first non-empty new line, else what it removed. */
function snippet(b: Block): string {
  const h = b.hunk
  if (!h)
    return b.kind === 'deleted'
      ? 'File deleted'
      : b.kind === 'conflict'
        ? 'Merge conflict'
        : b.kind === 'empty'
          ? 'New empty file'
          : 'Whole file'
  const clean = (l: string) => l.trim().replace(/\s+/g, ' ')
  const added = h.newLines.map(clean).find(Boolean)
  if (added) return added.slice(0, 70)
  const removed = h.oldLines.map(clean).find(Boolean)
  return removed ? 'Removed: ' + removed.slice(0, 60) : 'Blank lines'
}

function blockNode(b: Block, current?: string): Node {
  const h = b.hunk
  const lines = h
    ? h.newLines.length > 1
      ? `L${h.newStart + 1}–${h.newStart + h.newLines.length}`
      : `L${h.newStart + 1}`
    : ''
  const flags = [...new Set(b.flags.map((f) => FLAG_LABEL[f.kind]))]
  const here = current === blockKey(b)
  const kind = b.removed && !b.added ? 'del' : b.added && !b.removed ? 'add' : 'mod'
  return {
    id: 'b:' + blockKey(b),
    label: snippet(b),
    description: [lines, `+${b.added} −${b.removed}`, RISK_TEXT[b.risk], ...flags.map((f) => '⚑ ' + f)]
      .filter(Boolean)
      .join('  '),
    tooltip: [
      `${b.rel} ${lines}  (+${b.added} −${b.removed})`,
      b.risk !== 'low' ? `Risk: ${b.risk}` : '',
      ...b.flags.map((f) => `⚑ ${FLAG_LABEL[f.kind]}: ${f.text}`),
      here ? 'You are here' : '',
    ]
      .filter(Boolean)
      .join('\n'),
    icon: here ? 'debug-stackframe' : kind === 'add' ? 'diff-added' : kind === 'del' ? 'diff-removed' : 'diff-modified',
    iconColor: here ? 'warn' : b.risk === 'high' ? 'high' : kind,
    contextValue: h ? 'block' : 'block-file',
    command: { command: 'redline.openBlock', args: [b.fsPath, h ? h.id : null] },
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
            command: { command: 'redline.openPr', args: [root] },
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
        const raw = s?.title?.replace(/\s+/g, ' ').trim()
        const title = sid
          ? raw
            ? raw.length > 48
              ? raw.slice(0, 47) + '…'
              : raw
            : 'Claude session ' + sid.slice(0, 8)
          : 'Other changes'
        const state = !sid ? '' : s?.state === 'busy' ? '● working' : s?.state === 'idle' ? 'idle' : 'closed'
        const ctx = s?.ctx != null ? `ctx ${Math.round(s.ctx)}%` : ''
        const here = sid && sid === currentSession
        const fileNodes: Node[] = []
        for (const [fsPath, fb] of group(sb, (b) => b.fsPath)) {
          const add = fb.reduce((n, b) => n + b.added, 0)
          const rem = fb.reduce((n, b) => n + b.removed, 0)
          const rel = fb[0]!.rel
          const cut = rel.lastIndexOf('/')
          const dir = cut > 0 ? rel.slice(0, cut) : ''
          fileNodes.push({
            id: `f:${sid}:${fsPath}`,
            label: rel.slice(cut + 1),
            description: [
              `+${add} −${rem}`,
              fb.length > 1 ? plural(fb.length, 'change') : '',
              RISK_TEXT[worst(fb)],
              dir,
            ]
              .filter(Boolean)
              .join('  '),
            tooltip: `${rel}\n+${add} −${rem} in ${plural(fb.length, 'change')}`,
            resourceUri: fsPath,
            contextValue: 'file',
            // Open by default so every change is one click away (collapsed only in very large reviews)
            expanded: total <= 60 || fb.some((b) => blockKey(b) === current),
            children: fb.map((b) => blockNode(b, current)),
          })
        }
        sessionNodes.push({
          id: `s:${root}:${sid}`,
          label: title,
          description: [here ? '▶ reviewing' : '', state, counts(sb), ctx].filter(Boolean).join(' · '),
          tooltip: sid
            ? `Claude session ${sid}\n${s?.title ?? ''}`
            : 'Changes no Claude session recorded: your own edits, or a tool or shell command.',
          icon: sid ? (s?.state === 'busy' ? 'loading~spin' : 'sparkle') : 'person',
          iconColor: here ? 'warn' : undefined,
          contextValue: sid ? 'session' : 'session-unknown',
          expanded: true,
          children: fileNodes,
        })
      }
      wtNodes.push({
        id: 'w:' + root,
        label: wt?.label ?? root,
        description: (wt?.paused ? '⏸ paused · ' : '') + counts(wb),
        tooltip: root + (wt?.paused ? '\nPaused: skipped by next / previous file and auto-advance' : ''),
        icon: wt?.paused ? 'debug-pause' : 'git-branch',
        contextValue: wt?.paused ? 'worktree-paused' : 'worktree',
        expanded: !wt?.paused,
        children: sessionNodes,
      })
    }
    // One worktree in a repository: no separate repository row
    if (wtNodes.length === 1) {
      const w = wtNodes[0]!
      repoNodes.push({ ...w, tooltip: `${repo}\n${w.tooltip}` })
    } else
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
