import { describe, expect, it } from 'vitest'
import { fileKind, importance, reviewOrder, type OrderFile } from '../../src/core/order'

const f = (rel: string, added = 5, removed = 0, root = '/r'): OrderFile => ({ root, rel, added, removed })
const rels = (fs: OrderFile[]) => reviewOrder(fs).map((x) => x.rel)

describe('reviewOrder', () => {
  it('sorts code, then tests, then docs and lockfiles', () => {
    expect(fileKind('src/a.ts')).toBe(0)
    expect(fileKind('src/a.test.ts')).toBe(1)
    expect(fileKind('test/a.ts')).toBe(1)
    expect(fileKind('pkg/a_test.go')).toBe(1)
    expect(fileKind('README.md')).toBe(2)
    expect(fileKind('package-lock.json')).toBe(2)
    expect(fileKind('src\\a.spec.ts')).toBe(1)
    expect(rels([f('README.md'), f('test/a.test.ts'), f('src/a.ts'), f('package-lock.json', 900)])).toEqual([
      'src/a.ts',
      'test/a.test.ts',
      'package-lock.json',
      'README.md',
    ])
  })

  it('starts with the most important file: a risky path, then the biggest change', () => {
    expect(importance(f('src/auth/login.ts'))).toBeGreaterThan(importance(f('src/ui/button.ts', 25)))
    expect(rels([f('src/ui/button.ts', 3), f('src/auth/login.ts', 3), f('src/ui/list.ts', 20)])[0]).toBe(
      'src/auth/login.ts',
    )
  })

  it('finishes a folder, then goes to the closest folder, not the next most important one', () => {
    const order = rels([
      f('src/api/orders.ts', 25), // medium
      f('src/api/util.ts', 2),
      f('src/api/routes/list.ts', 3),
      f('web/page.ts', 28), // medium, more important than the routes file, but far away
      f('src/payments/charge.ts', 2), // high: first
    ])
    expect(order).toEqual([
      'src/payments/charge.ts',
      'src/api/orders.ts',
      'src/api/util.ts',
      'src/api/routes/list.ts',
      'web/page.ts',
    ])
  })

  it('keeps each worktree together', () => {
    const order = reviewOrder([f('b.ts', 1, 0, '/r2'), f('a.ts', 1, 0, '/r1'), f('src/auth.ts', 1, 0, '/r2')])
    expect(order.map((x) => x.root + ':' + x.rel)).toEqual(['/r1:a.ts', '/r2:src/auth.ts', '/r2:b.ts'])
  })

  it('is the same order for the same files, whatever order they came in', () => {
    const files = [f('x/a.ts', 3), f('x/b.ts', 3), f('y/c.ts', 3), f('a.ts', 3)]
    expect(rels([...files].reverse())).toEqual(rels(files))
  })
})
