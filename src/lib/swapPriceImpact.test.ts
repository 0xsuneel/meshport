import { describe, it, expect, vi } from 'vitest'

vi.mock('@/wallet', () => ({}))
vi.mock('@/wallet/account', () => ({}))

import { priceImpactBps, referenceAmountIn } from './swapService'

describe('swap price impact', () => {
  it('compares this rate with the small reference rate', () => {
    // reference: 1 USDC -> 0.92 EURC; this: 1000 USDC -> 910 EURC (0.91 each)
    expect(priceImpactBps(1000, 910, 1, 0.92)).toBe(109) // (0.92-0.91)/0.92 = 1.09%
  })
  it('is 0 when this rate is as good or better', () => {
    expect(priceImpactBps(1000, 920, 1, 0.92)).toBe(0)
    expect(priceImpactBps(1000, 925, 1, 0.92)).toBe(0)
  })
  it('is null for an unusable quote', () => {
    expect(priceImpactBps(0, 910, 1, 0.92)).toBeNull()
    expect(priceImpactBps(1000, 0, 1, 0.92)).toBeNull()
    expect(priceImpactBps(1000, 910, 1, NaN)).toBeNull()
  })
  it('reference is about $1 of the input token, in its own decimals', () => {
    expect(referenceAmountIn('USDC', 1)).toBe('1')
    expect(referenceAmountIn('EURC', 1.08)).toBe('0.925926')
    expect(referenceAmountIn('cirBTC', 100_000)).toBe('0.00001')
    expect(referenceAmountIn('cirBTC', 0)).toBeNull()
    expect(referenceAmountIn('XYZ', 1)).toBeNull()
  })
})
