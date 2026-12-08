// Settle all: once a network's USDC is burned, nothing after it may report
// that network as failed or skipped (business-accounts review, 7 Dec).
import { describe, it, expect, vi, beforeEach } from 'vitest'

const bring = vi.fn()
const fileClaim = vi.fn()
vi.mock('./gaslessBridge', () => ({ canBringOverCctp: () => true, bringFundsGasless: (...a: unknown[]) => bring(...a) }))
vi.mock('./claimService', () => ({ submitClaimAfterBurn: (...a: unknown[]) => fileClaim(...a) }))

import { merchantClaimAll, type ClaimAllLeg } from './ubClaim'

const HASH = '0x' + 'b'.repeat(64)
async function run() {
  const legs: ClaimAllLeg[] = []
  const steps: Array<{ state: string; msg: string }> = []
  const r = await merchantClaimAll({
    walletAddress: '0xbiz', signer: {} as never, chains: [{ chainId: 'Base_Sepolia', balance: 10 }],
    onLeg: l => { legs.push(l) }, onStep: s => { steps.push({ state: s.state, msg: s.msg }) },
  })
  return { r, legs, steps }
}

describe('merchantClaimAll after the burn', () => {
  beforeEach(() => { bring.mockReset(); fileClaim.mockReset() })

  it('claim filed: sent by hash first, then with its claim', async () => {
    bring.mockResolvedValue({ txHash: HASH, fee: 0.1 })
    fileClaim.mockResolvedValue({ success: true, claimId: 'c1' })
    const { r, legs, steps } = await run()
    expect(legs.map(l => l.kind)).toEqual(['sending', 'sent', 'sent'])
    expect(legs[1]).toMatchObject({ burnHash: HASH, amount: 9.9, fee: 0.1 })
    expect(legs[2]).toMatchObject({ claimId: 'c1' })
    expect(steps[steps.length - 1]?.state).toBe('done')
    expect(r).toEqual({ cctp: 10, failed: [] })
  })

  it('claim filing fails: still sent, never an error or skip', async () => {
    bring.mockResolvedValue({ txHash: HASH, fee: 0.1 })
    fileClaim.mockResolvedValue({ success: false, error: 'Failed to submit claim' })
    const { r, legs, steps } = await run()
    expect(legs.map(l => l.kind)).toEqual(['sending', 'sent'])
    expect(steps[steps.length - 1]).toEqual({ state: 'done', msg: 'Sent - it will show in history shortly' })
    expect(r.failed).toEqual([])
  })

  it('claim filing throws: still sent', async () => {
    bring.mockResolvedValue({ txHash: HASH, fee: 0.1 })
    fileClaim.mockRejectedValue(new Error('offline'))
    const { legs, steps } = await run()
    expect(legs.some(l => l.kind === 'error')).toBe(false)
    expect(steps[steps.length - 1]?.state).toBe('done')
  })

  it('the burn itself fails: an error leg (money never left)', async () => {
    bring.mockRejectedValue(new Error('Router reverted'))
    const { r, legs } = await run()
    expect(legs.map(l => l.kind)).toEqual(['sending', 'error'])
    expect(fileClaim).not.toHaveBeenCalled()
    expect(r).toEqual({ cctp: 0, failed: ['Base_Sepolia'] })
  })
})
