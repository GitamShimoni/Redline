import { describe, expect, it } from 'vitest'
import { SerialQueue } from '../../src/review/queue'

const tick = () => new Promise((r) => setTimeout(r, 5))

describe('SerialQueue', () => {
  it('runs tasks one at a time, in call order', async () => {
    const q = new SerialQueue()
    const log: string[] = []
    const task = (name: string) => async () => {
      log.push(name + ' start')
      await tick()
      log.push(name + ' end')
      return name
    }
    const results = await Promise.all([q.run(task('a')), q.run(task('b'))])
    expect(results).toEqual(['a', 'b'])
    expect(log).toEqual(['a start', 'a end', 'b start', 'b end'])
  })

  it('a failed task rejects its own caller and does not stop the next', async () => {
    const q = new SerialQueue()
    const failed = q.run(async () => {
      throw new Error('boom')
    })
    const ok = q.run(async () => 'next')
    await expect(failed).rejects.toThrow('boom')
    await expect(ok).resolves.toBe('next')
  })
})
