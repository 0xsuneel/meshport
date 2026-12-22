// Refunds go back to the payer on the network they paid on: on Arc, from the
// USDC still on that network, or from the Arc balance over CCTP (16 Dec).
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/arc', () => ({ arcTransport: () => { throw new Error('no network in this test') } }))
vi.mock('@/blockchain/chains', () => ({ ARC_CHAIN_INLINE: {} }))
vi.mock('@/lib/describeFunctionsError', () => ({ describeFunctionsError: async () => '' }))

import { refundPayment, REFUND_ON_ITS_NETWORK, canRefundFromArc, arcRefundBurn } from './merchantRefunds'

const base = { paymentId: '1b4e28ba-2fa1-11d2-883f-0016d3cca427', customer: '0x' + '1'.repeat(40), amount: 5, reason: 'Order cancelled', signer: {} as never }

describe('refund routes', () => {
  it('a payment on another network never goes back on Arc', async () => {
    await expect(refundPayment({ ...base, chain: 'Base_Sepolia', route: 'arc' })).rejects.toThrow(REFUND_ON_ITS_NETWORK)
    await expect(refundPayment({ ...base, chain: 'Base_Sepolia', route: 'origin' as never })).rejects.toThrow(REFUND_ON_ITS_NETWORK)
    await expect(refundPayment({ ...base, chain: 'Base_Sepolia' })).rejects.toThrow(REFUND_ON_ITS_NETWORK)
  })
  it('an Arc payment is refunded on Arc, never by CCTP', async () => {
    await expect(refundPayment({ ...base, chain: 'Arc_Testnet', route: 'chain' })).rejects.toThrow(/refund it on Arc/)
    await expect(refundPayment({ ...base, chain: 'Arc_Testnet', route: 'cctp' })).rejects.toThrow(/refund it on Arc/)
  })
  it('from Arc only to EVM chains with a CCTP domain', async () => {
    expect(canRefundFromArc('Base_Sepolia')).toBe(true)
    expect(canRefundFromArc('Ethereum_Sepolia')).toBe(true)
    expect(canRefundFromArc('Arc_Testnet')).toBe(false)
    expect(canRefundFromArc('Solana_Devnet')).toBe(false)
    expect(canRefundFromArc('Nowhere_Testnet')).toBe(false)
    expect(canRefundFromArc(null)).toBe(false)
    await expect(refundPayment({ ...base, chain: 'Solana_Devnet', route: 'cctp' })).rejects.toThrow(/aren't available/)
  })
  it('burns the refund plus the fee cap, so the customer gets the refund in full', () => {
    expect(arcRefundBurn(5_000_000n, 210_000n)).toBe(5_210_000n)
    expect(() => arcRefundBurn(0n, 1n)).toThrow()
  })
})

describe('the Arc refund is the burn the server checks', () => {
  const client = readFileSync(new URL('./merchantRefunds.ts', import.meta.url), 'utf8')
  const server = readFileSync(new URL('../../supabase/functions/merchant-refund/index.ts', import.meta.url), 'utf8')
  it('burns from the business itself at standard finality', () => {
    // Not through the router: the burn must name the business as depositor.
    expect(client).toMatch(/direct: true/)
    // Standard finality from Arc: no protocol fee, attested at once.
    expect(client).toMatch(/speed: 'SLOW'/)
    // Circle's exact fee, not a padded cap: CCTP mints any unused fee to the customer.
    expect(client).toContain('refundFeeFromIris(rows, units, plan.forward, onChainMin)')
    expect(client).not.toMatch(/maxFeeFromIris/)
  })
  it('records amount - maxFee only for a burn by this business to the payer on the payment chain', () => {
    expect(server).toMatch(/route === 'cctp' && addr === TOKEN_MESSENGER/)
    expect(server).toMatch(/receipt\.from\)\.toLowerCase\(\) === merchantWallet && a\.depositor\.toLowerCase\(\) === merchantWallet/)
    expect(server).toMatch(/recipient === customerWallet/)
    expect(server).toMatch(/a\.destinationDomain === CCTP_DOMAINS\[target\.chain\]/)
    expect(server).toMatch(/Number\(a\.amount - a\.maxFee\) \/ 1e6/)
  })
})

describe('an Arc refund is a plain USDC send (no refunds contract)', () => {
  const client = readFileSync(new URL('./merchantRefunds.ts', import.meta.url), 'utf8')
  const server = readFileSync(new URL('../../supabase/functions/merchant-refund/index.ts', import.meta.url), 'utf8')
  it('the app sends USDC straight to the payer and records it as route chain', () => {
    expect(client).toContain("sendArcTx(account, p.customer as Hex, '0x', value")
    expect(client).not.toMatch(/sendArcTx\(account, REFUNDS_CONTRACT/)
  })
  it('the server reads the native Transfer from this merchant to the payer, 18 decimals', () => {
    expect(server).toMatch(/route === 'chain' && fromArc && addr === ARC_NATIVE_EMITTER/)
    expect(server).toMatch(/from === merchantWallet && to === customerWallet && String\(receipt\.from\)\.toLowerCase\(\) === merchantWallet/)
    expect(server).toMatch(/Number\(BigInt\(log\.data\)\) \/ 1e18/)
    // CCTP is still never allowed for an Arc payment.
    expect(server).toMatch(/route === 'cctp' && fromArc/)
  })
})
