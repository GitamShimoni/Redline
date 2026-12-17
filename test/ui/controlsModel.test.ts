import { describe, expect, it } from 'vitest'
import { RATE_AFTER, showRate, storeFor } from '../../src/ui/controlsModel'

describe('rating line', () => {
  it('sends VS Code to the Marketplace and every other editor to Open VSX', () => {
    expect(storeFor('Visual Studio Code').url).toContain('marketplace.visualstudio.com')
    expect(storeFor('Visual Studio Code - Insiders').name).toBe('the Marketplace')
    expect(storeFor('Cursor').url).toContain('open-vsx.org')
    expect(storeFor('Windsurf').name).toBe('Open VSX')
    expect(storeFor('VSCodium').name).toBe('Open VSX')
  })

  it('shows only after enough reviews, and never once answered', () => {
    expect(showRate(RATE_AFTER - 1, false)).toBe(false)
    expect(showRate(RATE_AFTER, false)).toBe(true)
    expect(showRate(500, true)).toBe(false)
  })
})
