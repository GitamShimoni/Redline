// Pure tree builders for the sidebar: plain nodes, turned into TreeItems by sidebar.ts. No `vscode`.
import { groupPrs } from '../../claude-plugin/hooks/lib/git-info.js'
import { usageLevel } from '../../claude-plugin/hooks/lib/usage.js'
import type { PrInfo, PrList, WorktreeRow } from '../git/worktrees'
import { prChecks } from '../git/worktrees'

export interface Node {
  id: string
  label: string
  description?: string
  tooltip?: string
  icon?: string
  iconColor?: string
  command?: { command: string; args: unknown[]; title?: string }
  contextValue?: string
  /** a file path: the row gets the file's icon from the icon theme */
  resourceUri?: string
  children?: Node[]
  expanded?: boolean
}

export interface SessionInput {
  root: string
  label: string
  files: Array<{ rel: string; fsPath: string; status: string; added: number; removed: number }>
  ctx: number | null
  state: 'busy' | 'idle' | 'none'
  stats: Partial<Record<'accepted' | 'rejected' | 'asked' | 'fixed' | 'prs', number>>
}

export function sessionsTree(items: SessionInput[]): Node[] {
  if (!items.length)
    return [
      {
        id: 'none',
        label: 'No worktree under review',
        description: 'Claude activates one on its first edit',
        icon: 'info',
      },
    ]
  return items.map((s) => {
    const n = s.files.length
    const bits = [n ? `${n} file${n === 1 ? '' : 's'}` : '✓ all accepted']
    if (s.ctx != null) bits.push(`ctx ${Math.round(s.ctx)}%`)
    if (s.state !== 'none') bits.push(s.state)
    const st = s.stats
    const statLine = `${st.accepted ?? 0} accepted · ${st.rejected ?? 0} rejected · ${st.asked ?? 0} asked · ${st.fixed ?? 0} fixed · ${st.prs ?? 0} PRs`
    return {
      id: 's:' + s.root,
      label: s.label,
      description: bits.join(' · '),
      tooltip: s.root + '\n' + statLine,
      icon: s.state === 'busy' ? 'loading~spin' : n ? 'circle-filled' : 'pass',
      iconColor: s.ctx != null && usageLevel(s.ctx) !== 'ok' ? usageLevel(s.ctx) : undefined,
      contextValue: n ? 'session' : 'session-done',
      expanded: n > 0,
      children: [
        ...s.files.map((f) => ({
          id: 'f:' + f.fsPath,
          label: f.rel,
          description: f.status === 'added' ? 'new' : f.status === 'deleted' ? 'deleted' : `+${f.added} −${f.removed}`,
          icon: f.status === 'added' ? 'diff-added' : f.status === 'deleted' ? 'diff-removed' : 'diff-modified',
          command: { command: 'redline.openPending', args: [f.fsPath] },
        })),
        { id: 'st:' + s.root, label: statLine, icon: 'graph' },
      ],
    }
  })
}

export interface RepoPrs {
  repo: string
  name: string
  list: PrList
  /** branch → worktree path, to jump from a PR into its worktree */
  worktrees: Map<string, string>
}

function prNode(p: PrInfo, wt: string | undefined): Node {
  const bits = [
    p.headRefName,
    prChecks(p),
    p.reviewDecision === 'APPROVED' ? 'approved' : p.reviewDecision === 'CHANGES_REQUESTED' ? 'changes requested' : '',
  ]
  return {
    id: 'pr:' + p.url,
    label: `#${p.number} ${p.title}`,
    description: bits.filter(Boolean).join(' · '),
    tooltip: p.url,
    icon: p.isDraft ? 'git-pull-request-draft' : 'git-pull-request',
    command: { command: 'redline.openUrl', args: [p.url] },
    contextValue: wt ? 'pr-with-worktree' : 'pr',
    ...(wt ? { children: undefined } : {}),
  }
}

export function prTree(repos: RepoPrs[]): Node[] {
  return repos.map((r) => {
    if (r.list.error)
      return {
        id: 'r:' + r.repo,
        label: r.name,
        expanded: true,
        children: [{ id: 'e:' + r.repo, label: r.list.error, icon: 'warning' }],
      }
    const g = groupPrs(r.list.all.filter((p) => p.state === 'OPEN'))
    const group = (key: 'main' | 'staging' | 'other', label: string): Node[] =>
      g[key].length || key !== 'other'
        ? [
            {
              id: `g:${r.repo}:${key}`,
              label,
              description: String(g[key].length),
              expanded: true,
              children: (g[key] as PrInfo[]).map((p) => prNode(p, r.worktrees.get(p.headRefName))),
            },
          ]
        : []
    return {
      id: 'r:' + r.repo,
      label: r.name,
      expanded: true,
      children: [...group('main', '→ main'), ...group('staging', '→ staging'), ...group('other', '→ other')],
    }
  })
}

export interface RepoWorktrees {
  repo: string
  name: string
  rows: WorktreeRow[]
  error?: string
}

const STATUS_ICON: Record<string, string> = {
  missing: 'trash',
  merged: 'git-merge',
  closed: 'circle-slash',
  dirty: 'edit',
  unpushed: 'cloud-upload',
  open: 'git-pull-request',
  none: 'circle-outline',
}

export function worktreeTree(repos: RepoWorktrees[], cleanable: (r: WorktreeRow) => boolean): Node[] {
  return repos.map((r) => {
    const rows = r.rows.filter((x) => !x.main)
    const n = rows.filter(cleanable).length
    return {
      id: 'wr:' + r.repo,
      label: r.name,
      description: n ? `${n} to clean up` : `${rows.length} worktree${rows.length === 1 ? '' : 's'}`,
      contextValue: n ? 'repo-cleanable' : 'repo',
      expanded: true,
      children: [
        ...(r.error ? [{ id: 'we:' + r.repo, label: r.error, icon: 'warning' }] : []),
        ...rows.map((x) => ({
          id: 'w:' + x.path,
          label: x.path.split(/[\\/]/).pop() || x.path,
          description: x.status.label + (x.branch ? ' · ' + x.branch : ''),
          tooltip: x.path,
          icon: STATUS_ICON[x.status.kind] ?? 'circle-outline',
          contextValue: cleanable(x) ? 'wt-cleanable' : x.missing ? 'wt-missing' : 'wt',
          command: x.pr ? { command: 'redline.openUrl', args: [x.pr.url] } : undefined,
        })),
      ],
    }
  })
}
