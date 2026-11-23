import { describe, expect, it } from 'vitest'
import {
  addBaseline,
  baselineKey,
  dropBaseline,
  parseManifest,
  reviewableText,
  updateBaseline,
} from '../../claude-plugin/hooks/lib/baselines.js'

describe('baselines manifest', () => {
  it('keys are stable, distinct, filename-safe', () => {
    expect(baselineKey('/a/b.ts')).toBe(baselineKey('/a/b.ts'))
    expect(baselineKey('/a/b.ts')).not.toBe(baselineKey('/a/c.ts'))
    expect(baselineKey('/a/b.ts')).toMatch(/^[0-9a-f]{16}$/)
  })
  it('the first snapshot wins; update and drop touch one file', () => {
    let m = parseManifest('{bad')
    m = addBaseline(m, '/x', { existed: true, sessionId: 'A' })
    m = addBaseline(m, '/x', { existed: false, sessionId: 'B' })
    expect(m.files['/x']).toMatchObject({ existed: true, sessionId: 'A' })
    m = addBaseline(m, '/y', { existed: false })
    m = updateBaseline(m, '/x', { ts: 5 })
    expect(m.files['/x'].ts).toBe(5)
    expect(Object.keys(dropBaseline(m, '/x').files)).toEqual(['/y'])
  })
  it('knows reviewable text', () => {
    expect(reviewableText('a\nb')).toBe(true)
    expect(reviewableText('a\u0000b')).toBe(false)
    expect(reviewableText('x'.repeat(20), 10)).toBe(false)
  })
})
