// One-at-a-time runner. No `vscode`.

/**
 * Runs tasks one after another, in call order. A failed task doesn't stop the next one.
 * Accept and reject read the baseline, decide, then write it: two of them running at once
 * (a double click, a held key) would each start from the same old baseline and one would be lost.
 */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn)
    this.tail = next.catch(() => undefined)
    return next
  }
}
