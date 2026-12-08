// Refunds go back only as a direct transfer on the network the customer paid
// on - never a bridge (CCTP) or a swap (7 Dec).
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/arc', () => ({ arcTransport: () => { throw new Error('no network in this test') } }))
vi.mock('@/blockchain/chains', () => ({ ARC_CHAIN_INLINE: {} }))
vi.mock('@/lib/describeFunctionsError', () => ({ describeFunctionsError: async () => '' }))

import { refundPayment, REFUND_ON_ITS_NETWORK } from './merchantRefunds'

const base = { paymentId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427', customer: '0x' + '1'.repeat(40), amount: 5, reason: 'Order cancelled', signer: {} as never }

describe('refunds are direct transfers only', () => {
  it('a payment on another network is never refunded through Arc or a bridge', async () => {
    await expect(refundPayment({ ...base, chain: 'Base_Sepolia', route: 'arc' })).rejects.toThrow(REFUND_ON_ITS_NETWORK)
    await expect(refundPayment({ ...base, chain: 'Base_Sepolia', route: 'origin' as never })).rejects.toThrow(REFUND_ON_ITS_NETWORK)
    await expect(refundPayment({ ...base, chain: 'Base_Sepolia' })).rejects.toThrow(REFUND_ON_ITS_NETWORK)
  })
  it('an Arc payment is refunded on Arc', async () => {
    await expect(refundPayment({ ...base, chain: 'Arc_Testnet', route: 'chain' })).rejects.toThrow(/refund it on Arc/)
  })
  it('the app no longer has a bridge refund path', () => {
    const src = readFileSync(new URL('./merchantRefunds.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/depositForBurn|TokenMessenger|'origin'/i)
  })
  it('the server refuses to record a bridge refund', () => {
    const src = readFileSync(new URL('../../supabase/functions/merchant-refund/index.ts', import.meta.url), 'utf8')
    expect(src).toMatch(/if \(b\.route === 'cctp'\) return jsonFor\(req, \{ error: 'Refunds go back as a direct transfer/)
    expect(src).not.toMatch(/DepositForBurn/)
  })
})
