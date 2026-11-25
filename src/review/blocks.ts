// Every change left to review, across all worktrees, with who wrote it, its risk and red flags. No `vscode`.
import { promises as fs } from 'node:fs'
import { matchWhy } from '../../claude-plugin/hooks/lib/why.js'
import { flagsFor, riskFor, type Flag, type Risk } from '../core/flags'
import type { Hunk } from '../core/hunks'
import { stripEol } from '../core/text'
import { readWhy } from './files'
import type { ReviewModel, RepoFile } from './model'

export interface Block {
  root: string
  fsPath: string
  rel: string
  /** null for a whole-file change (deleted, binary, too large) */
  hunk: Hunk | null
  kind: 'change' | 'deleted' | 'binary' | 'conflict' | 'empty'
  added: number
  removed: number
  sessionId: string | null
  flags: Flag[]
  risk: Risk
}

/**
 * Computes the blocks. getText returns an open editor's (possibly unsaved) text; otherwise the file is read
 * from disk. Files beyond `maxFiles` are listed as whole-file blocks so the panel stays fast.
 */
export async function computeBlocks(
  model: ReviewModel,
  getText: (fsPath: string) => string | undefined,
  maxBytes: number,
  maxFiles = 300,
): Promise<Block[]> {
  const out: Block[] = []
  const whyByRoot = new Map<string, Awaited<ReturnType<typeof readWhy>>>()
  const why = async (root: string) => {
    if (!whyByRoot.has(root)) {
      const git = model.git(root)
      whyByRoot.set(root, git ? await readWhy(await git.irDir()) : [])
    }
    return whyByRoot.get(root)!
  }
  const files = model.pendingFiles()
  for (const [i, f] of files.entries()) {
    const records = await why(f.root)
    const writer = (lines: string[]) =>
      (matchWhy(records, f.fsPath, lines) as { sessionId?: string | null } | null)?.sessionId ?? null
    const whole = (kind: Block['kind']): Block => ({
      root: f.root,
      fsPath: f.fsPath,
      rel: f.rel,
      hunk: null,
      kind,
      added: f.added,
      removed: f.removed,
      sessionId: writer([]),
      flags: [],
      risk: riskFor(f.rel, f.added, f.removed, []),
    })
    if (f.status === 'deleted') {
      out.push(whole('deleted'))
      continue
    }
    if (f.status === 'conflict') {
      out.push(whole('conflict'))
      continue
    }
    if (f.binary || i >= maxFiles) {
      out.push(whole('binary'))
      continue
    }
    const text = getText(f.fsPath) ?? (await readFileText(f))
    if (text === null) continue
    const rev = await model.review(f.fsPath, text, maxBytes)
    if (!rev) continue
    if (rev.status === 'binary' || rev.status === 'tooLarge') {
      out.push(whole('binary'))
      continue
    }
    if (!rev.hunks.length && rev.status === 'added') {
      out.push(whole('empty')) // a new empty file: nothing to show line by line, still to review
      continue
    }
    for (const h of rev.hunks) {
      const added = h.newLines.map(stripEol)
      const flags = flagsFor(added, h.newStart)
      out.push({
        root: f.root,
        fsPath: f.fsPath,
        rel: f.rel,
        hunk: h,
        kind: 'change',
        added: h.newLines.length,
        removed: h.oldLines.length,
        sessionId: writer(added),
        flags,
        risk: riskFor(f.rel, h.newLines.length, h.oldLines.length, flags),
      })
    }
  }
  return out
}

async function readFileText(f: RepoFile): Promise<string | null> {
  try {
    return await fs.readFile(f.fsPath, 'utf8')
  } catch {
    return null
  }
}
