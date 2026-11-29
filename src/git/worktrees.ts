// Worktrees and PRs of a repository: list, status, and a cleanup that never forces. No `vscode`.
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import {
  checksLabel,
  cleanable,
  parseWorktreeList,
  prByBranch,
  worktreeStatus,
} from '../../claude-plugin/hooks/lib/git-info.js'
import { runTool } from '../review/files'

export interface PrInfo {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  headRefName: string
  headRefOid?: string
  baseRefName: string
  isDraft?: boolean
  reviewDecision?: string
  updatedAt?: string
  statusCheckRollup?: unknown[]
}

export interface WorktreeRow {
  path: string
  branch: string | null
  main: boolean
  missing: boolean
  dirty: boolean
  unpushed: boolean
  pr?: PrInfo
  status: { kind: string; label: string; number?: number }
}

const git = (cwd: string, args: string[]) => runTool('git', args, cwd)

/** The main checkout of the repository a directory belongs to. */
export async function repoRootOf(dir: string): Promise<string | null> {
  const r = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  if (r.code !== 0) return null
  return path.dirname(r.stdout.trim())
}

export interface PrList {
  all: PrInfo[]
  /** Set when gh can't be used here: not installed, not logged in, not a GitHub repo. */
  error?: string
}

export async function ghPrs(repo: string): Promise<PrList> {
  const fields = 'number,title,url,state,headRefName,headRefOid,baseRefName,isDraft,reviewDecision,updatedAt'
  const [all, open] = await Promise.all([
    runTool('gh', ['pr', 'list', '--state', 'all', '--limit', '300', '--json', fields], repo),
    runTool('gh', ['pr', 'list', '--state', 'open', '--limit', '100', '--json', fields + ',statusCheckRollup'], repo),
  ])
  for (const r of [all, open]) {
    if (r.missing) return { all: [], error: 'Install the GitHub CLI (gh) to see PRs' }
    if (r.code !== 0) {
      const msg = r.stderr.trim()
      return {
        all: [],
        error: /auth|log ?in/i.test(msg)
          ? 'Run `gh auth login` to see PRs'
          : 'gh: ' + msg.split('\n')[0]!.slice(0, 120),
      }
    }
  }
  try {
    const openList = JSON.parse(open.stdout) as PrInfo[]
    const byNum = new Map<number, PrInfo>()
    for (const p of JSON.parse(all.stdout) as PrInfo[]) byNum.set(p.number, p)
    for (const o of openList) byNum.set(o.number, o)
    return { all: [...byNum.values()] }
  } catch (err) {
    return { all: [], error: 'gh returned something unexpected: ' + String(err).slice(0, 80) }
  }
}

export function openPrs(list: PrList): PrInfo[] {
  return list.all.filter((p) => p.state === 'OPEN')
}

export function prChecks(p: PrInfo): string {
  return checksLabel(p.statusCheckRollup)
}

/** True when nothing on this branch would be lost: HEAD is already in the PR's head, its upstream, or a remote. */
async function isPushed(wt: string, pr: PrInfo | undefined): Promise<boolean> {
  if (pr?.headRefOid) {
    const r = await git(wt, ['merge-base', '--is-ancestor', 'HEAD', pr.headRefOid])
    if (r.code === 0) return true
  }
  const up = await git(wt, ['rev-list', '--count', '@{u}..HEAD'])
  if (up.code === 0) return Number(up.stdout.trim()) === 0
  const remote = await git(wt, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
  return remote.code === 0 && Number(remote.stdout.trim()) === 0
}

export async function listWorktrees(repo: string, prs: PrInfo[]): Promise<WorktreeRow[]> {
  const r = await git(repo, ['worktree', 'list', '--porcelain'])
  if (r.code !== 0) return []
  const byBranch = prByBranch(prs)
  const rows: WorktreeRow[] = []
  for (const w of parseWorktreeList(r.stdout)) {
    if (w.bare) continue
    const missing = w.prunable || !existsSync(w.path)
    const pr = w.branch ? (byBranch.get(w.branch) as PrInfo | undefined) : undefined
    let dirty = false
    let unpushed = false
    if (!missing) {
      dirty = (await git(w.path, ['status', '--porcelain'])).stdout.trim().length > 0
      unpushed = !(await isPushed(w.path, pr))
    }
    rows.push({
      path: w.path,
      branch: w.branch,
      main: rows.length === 0,
      missing,
      dirty,
      unpushed,
      pr,
      status: worktreeStatus({ prunable: missing, pr, dirty, unpushed }),
    })
  }
  return rows
}

export interface CleanupPlan {
  prune: boolean
  remove: WorktreeRow[]
  skipped: Array<{ row: WorktreeRow; reason: string }>
}

/** What Clean up would do: remove merged/closed worktrees that are clean and pushed; prune missing ones. */
export function planCleanup(rows: WorktreeRow[]): CleanupPlan {
  const plan: CleanupPlan = { prune: false, remove: [], skipped: [] }
  for (const row of rows) {
    if (row.main) continue
    if (row.missing) {
      plan.prune = true
      continue
    }
    const k = row.pr?.state
    if (k !== 'MERGED' && k !== 'CLOSED') continue
    if (row.dirty) plan.skipped.push({ row, reason: 'has uncommitted changes' })
    else if (row.unpushed) plan.skipped.push({ row, reason: 'has commits that were never pushed' })
    else plan.remove.push(row)
  }
  return plan
}

export function isCleanable(row: WorktreeRow): boolean {
  return !row.main && cleanable(row.status) && (row.missing || (!row.dirty && !row.unpushed))
}

export interface CleanupResult {
  removed: string[]
  failed: Array<{ path: string; error: string }>
  pruned: boolean
}

/** Runs a plan. Never `--force`, never `branch -D`: anything git refuses stays, with its reason. */
export async function runCleanup(repo: string, plan: CleanupPlan): Promise<CleanupResult> {
  const res: CleanupResult = { removed: [], failed: [], pruned: false }
  if (plan.prune) res.pruned = (await git(repo, ['worktree', 'prune'])).code === 0
  for (const row of plan.remove) {
    const r = await git(repo, ['worktree', 'remove', row.path])
    if (r.code !== 0) {
      res.failed.push({ path: row.path, error: r.stderr.trim().split('\n')[0] ?? 'failed' })
      continue
    }
    res.removed.push(row.path)
    if (row.branch) await git(repo, ['branch', '-d', row.branch]) // -d refuses unmerged branches: fine
  }
  return res
}
