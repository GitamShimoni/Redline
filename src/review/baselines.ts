// Baselines on disk, for one worktree (see claude-plugin/hooks/lib/baselines.js). No `vscode`.
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  addBaseline,
  baselineKey,
  dropBaseline,
  parseManifest,
  updateBaseline,
} from '../../claude-plugin/hooks/lib/baselines.js'
import { fileKey } from '../../claude-plugin/hooks/lib/paths.js'
import { readText, writeAtomic } from './files'

export interface BaselineEntry {
  key: string
  existed: boolean
  ts: number
  sessionId?: string
  binary?: boolean
}

interface Manifest {
  files: Record<string, BaselineEntry>
}

/**
 * The baselines of one worktree. Every change re-reads the manifest and writes it atomically, because the
 * Claude plugin adds baselines to the same file.
 */
export class Baselines {
  private cache: { stamp: string; manifest: Manifest } | null = null
  private chain: Promise<unknown> = Promise.resolve()

  constructor(readonly irDir: string) {}

  private get manifestPath(): string {
    return path.join(this.irDir, 'baselines.json')
  }

  private blobPath(file: string): string {
    return path.join(this.irDir, 'baselines', baselineKey(fileKey(file)))
  }

  async manifest(): Promise<Manifest> {
    let stamp = ''
    try {
      const st = await fs.stat(this.manifestPath)
      stamp = `${st.mtimeMs}:${st.size}:${st.ino}`
    } catch {
      return { files: {} }
    }
    if (this.cache && this.cache.stamp === stamp) return this.cache.manifest
    const manifest = parseManifest(await readText(this.manifestPath)) as Manifest
    this.cache = { stamp, manifest }
    return manifest
  }

  private write(fn: (m: Manifest) => Manifest): Promise<void> {
    const run = async () => {
      this.cache = null
      const next = fn(await this.manifest())
      await writeAtomic(this.manifestPath, JSON.stringify(next, null, 1))
      this.cache = null
    }
    const next = this.chain.then(run, run)
    this.chain = next.catch(() => undefined)
    return next
  }

  /** A file is looked up by its key (fileKey): on Windows the plugin writes C:/x/y, the editor has c:\\x\\y. */
  async entry(file: string): Promise<BaselineEntry | undefined> {
    return (await this.manifest()).files[fileKey(file)]
  }

  /**
   * The baseline text; null when the file didn't exist before Claude created it;
   * undefined when untracked, binary (no text snapshot), or the snapshot blob is missing.
   */
  async text(file: string): Promise<string | null | undefined> {
    const e = await this.entry(file)
    if (!e || e.binary) return undefined
    if (!e.existed) return null
    const blob = await readText(this.blobPath(file))
    return blob === null ? undefined : blob
  }

  /** Adds a baseline (first snapshot wins). text null = the file didn't exist. */
  async add(file: string, text: string | null, sessionId?: string, binary = false): Promise<void> {
    if (await this.entry(file)) return
    if (text !== null && !binary) await writeAtomic(this.blobPath(file), text)
    await this.write((m) =>
      addBaseline(m, fileKey(file), {
        existed: text !== null || binary,
        sessionId,
        ...(binary ? { binary: true } : {}),
      }),
    )
  }

  /** Moves a baseline (accept). text null = "the file doesn't exist" (a deletion accepted the other way). */
  async set(file: string, text: string | null): Promise<void> {
    if (!(await this.entry(file))) {
      await this.add(file, text)
      return
    }
    if (text !== null) await writeAtomic(this.blobPath(file), text)
    await this.write((m) => updateBaseline(m, fileKey(file), { existed: text !== null, ts: Date.now() }))
  }

  /** Forgets a file: nothing left to review there. */
  async drop(file: string): Promise<void> {
    await this.write((m) => dropBaseline(m, fileKey(file)))
    await fs.rm(this.blobPath(file), { force: true })
  }

  async dropAll(): Promise<void> {
    this.cache = null
    await fs.rm(this.manifestPath, { force: true })
    await fs.rm(path.join(this.irDir, 'baselines'), { recursive: true, force: true })
  }
}
