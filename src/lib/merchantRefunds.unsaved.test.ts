// A refund that went out but couldn't be saved yet stays counted as sent, so
// the payment can't be refunded a second time meanwhile.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const invokeLinked = vi.fn()
vi.mock('@/lib/supabase', () => ({ supabase: {}, invokeLinked: (...a: unknown[]) => invokeLinked(...a) }))
vi.mock('@/lib/arc', () => ({ arcTransport: () => ({}) }))
vi.mock('@/blockchain/chains', () => ({ ARC_CHAIN_INLINE: {} }))
vi.mock('@/lib/describeFunctionsError', () => ({ describeFunctionsError: async (e: Error) => e.message }))
vi.mock('@/lib/usdcBlocklist', () => ({ isUsdcBlocked: async () => false, BLOCKED_TEXT: 'blocked' }))
vi.mock('viem', async (orig) => ({ ...(await orig<typeof import('viem')>()), createPublicClient: () => ({ getBalance: async () => 100n * 10n ** 18n }) }))

const transfer = vi.fn()
class FastCctpError extends Error { constructor(m: string, readonly kind: string) { super(m) } }
vi.mock('@/lib/fastCctp', () => ({
  transferMintPlan: async () => ({ forward: true, destMintGas: 0n }),
  irisFeeRows: async () => [{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: 200_000, high: 210_000 } }],
  rpc: async (m: string) => m === 'eth_call' ? '0x' + '0'.repeat(64) : '0x4a817c800',
  TOKEN_MESSENGER_V2: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
  fastCctpTransfer: (p: unknown) => transfer(p),
  FastCctpError,
}))

import { refundPayment, unrecordedRefund, REFUND_SENT_SAVING } from './merchantRefunds'

const PAYER = '0x' + 'd'.repeat(40)
const signer = { address: '0x' + '2'.repeat(40) } as never
const burnOut = (hash: string) => async (p: any) => { p.onStep('burn', { values: { state: 'success', txHash: hash } }); return { state: 'success', steps: [] } }
const refund = (paymentId: string) => refundPayment({ paymentId, customer: PAYER, amount: 5, reason: 'x', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })

beforeEach(() => { transfer.mockReset(); invokeLinked.mockReset() })
afterEach(() => { vi.useRealTimers() })

describe('a refund that is out but not saved yet', () => {
  it('stays counted as sent (no second refund) and is saved later in the background', async () => {
    vi.useFakeTimers()
    const ID = '2b4e28ba-2fa1-11d2-883f-0016d3cca427'
    const BURN = '0x' + 'b'.repeat(64)
    transfer.mockImplementation(burnOut(BURN))
    invokeLinked.mockResolvedValue({ data: null, error: new Error('Sign in again') })
    const first = refund(ID)
    const settled = expect(first).rejects.toThrow(REFUND_SENT_SAVING)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    await settled
    expect(unrecordedRefund(ID)).toBe(5)
    await expect(refund(ID)).rejects.toThrow(/up to \$0\.00/)
    expect(transfer).toHaveBeenCalledTimes(1)

    invokeLinked.mockResolvedValue({ data: { refund: { id: 'r2', payment_id: ID, amount: 5, reason: 'x', tx_hash: BURN, created_at: '2026-12-17T00:00:00Z', refund_chain: 'Base_Sepolia', route: 'cctp' } }, error: null })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(unrecordedRefund(ID)).toBe(0)
  })

  it("is not kept when merchant-refund refuses it (it isn't a refund of this payment)", async () => {
    const ID = '3b4e28ba-2fa1-11d2-883f-0016d3cca427'
    transfer.mockImplementation(burnOut('0x' + 'c'.repeat(64)))
    invokeLinked.mockResolvedValue({ data: { error: 'This transaction is not a refund of this payment' }, error: null })
    await expect(refund(ID)).rejects.toThrow(/not a refund of this payment/)
    expect(unrecordedRefund(ID)).toBe(0)
  })
})
