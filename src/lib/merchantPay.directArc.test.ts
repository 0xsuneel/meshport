import { describe, it, expect, vi, afterEach } from 'vitest'
import { quoteDirectToArc } from './merchantPay'

afterEach(() => vi.unstubAllGlobals())

const fees = (rows: any[]) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => rows })))
const fwd = { low: 50_000, med: 60_000, high: 80_000 }

describe('paying a business on Arc from Morph (no upfront fees there)', () => {
  it('Fast Transfer when Circle prices it: fee capped in the burn', async () => {
    fees([{ finalityThreshold: 1000, minimumFee: 4, forwardFee: fwd }, { finalityThreshold: 2000, minimumFee: 0, forwardFee: fwd }])
    const q = await quoteDirectToArc('Morph_Testnet', 10, null, '0x7433b41C6c5e1d58D4Da99483609520255ab661B')
    expect(q?.upfront).toBeUndefined()
    expect(q?.fast).toBe(true)
    // 10 USDC * 4 bps = 4_000 units, * 1.2 headroom; + the med forward fee
    expect(q?.maxFee).toBe(64_800n)
    expect(q?.totalUnits).toBe(10_064_800n)
  })

  it('no fast row from Circle: standard, so the payment still goes through', async () => {
    fees([{ finalityThreshold: 2000, minimumFee: 0, forwardFee: fwd }])
    const q = await quoteDirectToArc('Morph_Testnet', 10, null, '0x7433b41C6c5e1d58D4Da99483609520255ab661B')
    expect(q?.fast).toBe(false)
    expect(q?.maxFee).toBe(60_000n)
  })
})
