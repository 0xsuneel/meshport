import { describe, it, expect, vi, afterEach } from 'vitest'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const base = { srcDomain: 30, dstDomain: 26, usdc: '0x7433b41C6c5e1d58D4Da99483609520255ab661B', hookData: '0x' as const }

/** Iris stub: the allowance answer, and quotes that succeed or fail per speed. */
function iris(o: { allowance: number | null; fastOk: boolean; standardOk?: boolean }) {
  const bodies: any[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url).includes('/fastBurn/USDC/allowance')) {
      return o.allowance === null ? { ok: false, json: async () => ({}) } : { ok: true, json: async () => ({ allowance: o.allowance }) }
    }
    const body = JSON.parse(String(init?.body))
    bodies.push(body)
    const fast = body.requests.some((r: any) => r.type === 'PRE_FINALITY')
    const ok = fast ? o.fastOk : (o.standardOk ?? true)
    return ok
      ? { ok: true, json: async () => ({ signedQuote: '0xab', feeTotalAmount: fast ? '5000' : '2000', expiry: { mode: 'BLOCK_NUMBER', expiresAtBlock: 1 } }) }
      : { ok: false, json: async () => ({ error: 'not supported' }) }
  }))
  return bodies
}

describe('upfront quotes: fast where Circle allows it, standard otherwise', () => {
  it('Edge and Morph are fast sources (Circle docs: Source (Fast transfer))', async () => {
    const { FAST_SOURCES } = await import('./cctpUpfront')
    expect(FAST_SOURCES.has('Morph_Testnet')).toBe(true)
    expect(FAST_SOURCES.has('Edge_Testnet')).toBe(true)
    expect(FAST_SOURCES.has('Avalanche_Fuji')).toBe(false)
  })

  it('Morph: a fast quote when Circle gives one and the allowance covers it', async () => {
    const bodies = iris({ allowance: 1000, fastOk: true })
    const { upfrontQuote } = await import('./cctpUpfront')
    const q = await upfrontQuote({ ...base, chainKey: 'Morph_Testnet', amountUnits: 5_000_000n })
    expect(q?.fast).toBe(true)
    expect(q?.feeUnits).toBe(5000n)
    expect(bodies).toHaveLength(1)
  })

  it('Morph: Circle refuses the fast quote - a standard quote, so the payment still works', async () => {
    iris({ allowance: 1000, fastOk: false })
    const { upfrontQuote } = await import('./cctpUpfront')
    const q = await upfrontQuote({ ...base, chainKey: 'Morph_Testnet', amountUnits: 5_000_000n })
    expect(q?.fast).toBe(false)
    expect(q?.feeUnits).toBe(2000n)
  })

  it('allowance below the amount: standard (a fast fee would buy nothing)', async () => {
    iris({ allowance: 3, fastOk: true })
    const { upfrontQuote } = await import('./cctpUpfront')
    const q = await upfrontQuote({ ...base, chainKey: 'Edge_Testnet', amountUnits: 5_000_000n })
    expect(q?.fast).toBe(false)
  })

  it('allowance unknown: fast as quoted', async () => {
    iris({ allowance: null, fastOk: true })
    const { upfrontQuote } = await import('./cctpUpfront')
    const q = await upfrontQuote({ ...base, chainKey: 'Edge_Testnet', amountUnits: 5_000_000n })
    expect(q?.fast).toBe(true)
  })

  it('not a fast source: standard only, one request', async () => {
    const bodies = iris({ allowance: 1000, fastOk: true })
    const { upfrontQuote } = await import('./cctpUpfront')
    const q = await upfrontQuote({ ...base, chainKey: 'Avalanche_Fuji', amountUnits: 5_000_000n })
    expect(q?.fast).toBe(false)
    expect(bodies).toHaveLength(1)
  })
})

describe('upfront fees only where Circle deploys TokenMessengerWithFees', () => {
  it('Monad, Edge, Injective, Morph and Pharos pay through TokenMessengerV2 instead', async () => {
    const { upfrontFeesOn } = await import('./cctpUpfront')
    for (const c of ['Monad_Testnet', 'Edge_Testnet', 'Injective_Testnet', 'Morph_Testnet', 'Pharos_Testnet']) expect(upfrontFeesOn(c)).toBe(false)
    for (const c of ['Ethereum_Sepolia', 'Base_Sepolia', 'Avalanche_Fuji', 'Plume_Testnet']) expect(upfrontFeesOn(c)).toBe(true)
  })
})
