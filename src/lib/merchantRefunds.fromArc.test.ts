// A refund from Arc: quoted, burned once, recorded as soon as the burn is out.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const invokeLinked = vi.fn()
vi.mock('@/lib/supabase', () => ({ supabase: {}, invokeLinked: (...a: unknown[]) => invokeLinked(...a) }))
vi.mock('@/lib/arc', () => ({ arcTransport: () => ({}) }))
vi.mock('@/blockchain/chains', () => ({ ARC_CHAIN_INLINE: {} }))
vi.mock('@/lib/describeFunctionsError', () => ({ describeFunctionsError: async (e: Error) => e.message }))
vi.mock('@/lib/usdcBlocklist', () => ({ isUsdcBlocked: async () => false, BLOCKED_TEXT: 'blocked' }))
vi.mock('viem', async (orig) => ({ ...(await orig<typeof import('viem')>()), createPublicClient: () => ({ getBalance: async () => balance }) }))
let balance = 100n * 10n ** 18n

const transfer = vi.fn()
class FastCctpError extends Error { constructor(m: string, readonly kind: string) { super(m) } }
vi.mock('@/lib/fastCctp', () => ({
  transferMintPlan: async () => ({ forward: true, destMintGas: 0n }),
  irisFeeRows: async () => [{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { med: 200_000, high: 210_000 } }],
  maxFeeFromIris: () => 201_000n,
  rpc: async () => '0x4a817c800',
  fastCctpTransfer: (p: unknown) => transfer(p),
  FastCctpError,
}))

import { refundPayment, unrecordedArcRefund } from './merchantRefunds'

const ID = '1b4e28ba-2fa1-11d2-883f-0016d3cca427'
const PAYER = '0x' + 'd'.repeat(40)
const BURN = '0x' + 'a'.repeat(64)
const signer = { address: '0x' + '2'.repeat(40) } as never
const refundRow = { id: 'r1', payment_id: ID, amount: 5, reason: 'x', tx_hash: BURN, created_at: '2026-12-16T00:00:00Z', refund_chain: 'Base_Sepolia', route: 'cctp' }

beforeEach(() => { transfer.mockReset(); invokeLinked.mockReset(); balance = 100n * 10n ** 18n })

describe('refund from Arc to the payer chain', () => {
  it('burns refund + fee to the payer on their chain, from the business, and records it', async () => {
    transfer.mockImplementation(async (p: any) => { p.onStep('burn', { values: { state: 'success', txHash: BURN } }); return { state: 'success', steps: [] } })
    invokeLinked.mockResolvedValue({ data: { refund: refundRow }, error: null })
    const r = await refundPayment({ paymentId: ID, customer: PAYER, amount: 5, reason: 'Order cancelled', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })
    expect(r.route).toBe('cctp')
    const p = transfer.mock.calls[0][0]
    expect(p).toMatchObject({ destination: 'Base_Sepolia', recipient: PAYER, amount: '5.201000', maxFee: '0.201000', speed: 'SLOW', useForwarder: true, direct: true })
    expect(invokeLinked).toHaveBeenCalledWith('merchant-refund', expect.objectContaining({ action: 'record', paymentId: ID, txHash: BURN, route: 'cctp', amount: 5 }))
    expect(unrecordedArcRefund(ID)).toBe(0)
  })

  it('still records a refund whose delivery is only "on its way"', async () => {
    transfer.mockImplementation(async (p: any) => { p.onStep('burn', { values: { state: 'success', txHash: BURN } }); throw new FastCctpError('still confirming', 'settling') })
    invokeLinked.mockResolvedValue({ data: { refund: refundRow }, error: null })
    await expect(refundPayment({ paymentId: ID, customer: PAYER, amount: 5, reason: 'x', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })).resolves.toMatchObject({ id: 'r1' })
  })

  it('nothing is recorded when the burn never went out', async () => {
    transfer.mockRejectedValue(new FastCctpError('Arc rejected this transfer. Nothing was sent.', 'rejected'))
    await expect(refundPayment({ paymentId: ID, customer: PAYER, amount: 5, reason: 'x', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })).rejects.toThrow(/Nothing was sent/)
    expect(invokeLinked).not.toHaveBeenCalled()
  })

  it('refuses before burning when Arc can not cover the refund and the fee', async () => {
    balance = 5n * 10n ** 18n
    await expect(refundPayment({ paymentId: ID, customer: PAYER, amount: 5, reason: 'x', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })).rejects.toThrow(/Not enough USDC on Arc/)
    expect(transfer).not.toHaveBeenCalled()
  })

  it('a second refund while the first is still being recorded can not go over the payment', async () => {
    let release!: () => void
    transfer.mockImplementation(async (p: any) => { p.onStep('burn', { values: { state: 'success', txHash: BURN } }); return { state: 'success', steps: [] } })
    invokeLinked.mockImplementation(() => new Promise(r => { release = () => r({ data: { refund: refundRow }, error: null }) }))
    const first = refundPayment({ paymentId: ID, customer: PAYER, amount: 5, reason: 'x', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })
    await vi.waitFor(() => expect(unrecordedArcRefund(ID)).toBe(5))
    await expect(refundPayment({ paymentId: ID, customer: PAYER, amount: 1, reason: 'x', signer, route: 'cctp', chain: 'Base_Sepolia', remaining: 5 })).rejects.toThrow(/up to \$0\.00/)
    release()
    await first
  })
})
