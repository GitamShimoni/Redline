/** The editor document an action works on. The VS Code version wraps a TextDocument. */
export interface Doc {
  text(): string
  /** Replace lines [start, endExclusive) (each with its terminator) by `lines`. Undoable in the editor. */
  replaceLines(start: number, endExclusive: number, lines: string[]): Promise<void>
  isDirty(): boolean
  save(): Promise<void>
}

export type Outcome =
  { ok: true; deleteFile?: boolean } | { ok: false; reason: 'moved' | 'binary' | 'conflict' | 'error'; message: string }
