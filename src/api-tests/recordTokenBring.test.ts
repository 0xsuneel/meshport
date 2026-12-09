// An EURC / cirBTC Bring's History line, from the relay that sent it (9 Dec).
import { describe, it, expect, vi } from 'vitest'

vi.stubEnv('SUPABASE_URL', 'https://db.example')
vi.stubEnv('SUPABASE_ANON_KEY', 'anon')
const { recordTokenBring, tokenBringRow } = await import('../../api/_lib/recordTokenBring')

const TX = '0xABCDEF0000000000000000000000000000000000000000000000000000000001'
const MINT = '0x' + '2'.repeat(64)
const bring = {
  authorization: 'Bearer jwt', wallet: '0x0BAF9B2C44F377208B3C5F833AFBAB8414D69D5D', chainKey: 'Ethereum_Sepolia', domain: 0,
  symbol: 'EURC', decimals: 6, txHash: TX, receiveUnits: 1_950_000n, feeUnits: 50_000n,
}
const ok = (body: unknown = {}) => new Response(JSON.stringify(body), { status: 200 })

describe('recordTokenBring', () => {
  it('writes the line the app writes', () => {
    const row = tokenBringRow(bring)
    expect(row).toMatchObject({
      wallet_address: bring.wallet.toLowerCase(), tx_hash: TX.toLowerCase(), activity_type: 'claim', amount: 1.95,
      token_symbol: 'EURC', source_chain: 'Ethereum_Sepolia', destination_chain: 'Arc_Testnet', status: 'pending',
      explorer_url: `https://sepolia.etherscan.io/tx/${TX.toLowerCase()}`,
      metadata: { route: 'cctpx', claimed_amount: 1.95, meshport_fee: 0.05 },
    })
  })

  it('once confirmed: writes it, then completes it when Circle delivers on Arc', async () => {
    const calls: Array<[string, RequestInit | undefined]> = []
    let iris = 0
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push([url, init])
      if (url.includes('/v2/messages/')) return ok({ messages: [++iris < 2 ? { forwardState: 'PENDING' } : { forwardState: 'COMPLETE', forwardTxHash: MINT }] })
      return ok()
    })
    await recordTokenBring(bring, async () => true, Date.now() + 5_000, f as any, 1)
    const writes = calls.filter(([u]) => u.startsWith('https://db.example'))
    expect(writes[0][0]).toContain('/rest/v1/activity?on_conflict=tx_hash,wallet_address')
    expect(writes[0][1]?.method).toBe('POST')
    expect((writes[0][1]?.headers as Record<string, string>).Authorization).toBe('Bearer jwt')
    expect(writes[1][1]?.method).toBe('PATCH')
    expect(writes[1][0]).toContain('status=eq.pending')
    expect(JSON.parse(String(writes[1][1]?.body))).toEqual({ status: 'completed', destination_tx_hash: MINT })
  })

  it('writes nothing for a transfer that did not confirm, and never throws', async () => {
    const f = vi.fn(async () => ok())
    await recordTokenBring(bring, async () => false, Date.now() + 1_000, f as any, 1)
    expect(f).not.toHaveBeenCalled()
    const bad = vi.fn(async () => { throw new Error('offline') })
    await expect(recordTokenBring(bring, async () => true, Date.now() + 10, bad as any, 1)).resolves.toBeUndefined()
  })
})
