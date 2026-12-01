import { describe, it, expect, vi } from 'vitest'

const rpc = vi.fn()
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }))
vi.mock('@/lib/chatService', () => ({ subscribeWithRetry: () => () => {} }))
vi.mock('@/blockchain/chains', () => ({
  externalChainKey: (id: string) => ({ 'ethereum-sepolia': 'Ethereum_Sepolia', 'polygon-amoy': 'Polygon_Sepolia', 'base-sepolia': 'Base_Sepolia' } as Record<string, string>)[id] ?? id,
}))

import { arrivalFrom, bridgeSender } from './businessArrivals'

const BIZ = '0x07e0ca5c87eccd6d205ffa3003731859838550fa'
const TX = '0x6648c4db33051eaa4549540cd9d8bac32592c6867b9b7081ac60623291de16ce'
const row = (over: Record<string, unknown> = {}) => ({
  id: 7, chain_id: 'ethereum-sepolia', event_type: 'transfer_detected', wallet_address: BIZ, tx_hash: TX.toUpperCase().replace('0X', '0x'),
  assets: ['USDC'], created_at: '2026-12-01T03:25:15Z', metadata: { to: BIZ, from: '0x0000000000000000000000000000000000000000', amount: 5, mint: true },
  ...over,
})

describe('arrivalFrom: USDC landing in the business wallet on another network', () => {
  it('a bridged payment (mint) raises an alert, keyed like the payment check (app chain id + lowercase tx)', () => {
    expect(arrivalFrom(row(), BIZ)).toEqual({ id: '7', chain: 'Ethereum_Sepolia', txHash: TX, from: '0x0000000000000000000000000000000000000000', amount: 5, createdAt: '2026-12-01T03:25:15Z', mint: true })
  })
  it('Polygon Amoy uses the same chain id as the payment check', () => {
    expect(arrivalFrom(row({ chain_id: 'polygon-amoy' }), BIZ)?.chain).toBe('Polygon_Sepolia')
  })
  it('a wallet transfer from a customer', () => {
    const a = arrivalFrom(row({ chain_id: 'base-sepolia', metadata: { from: '0xEEDF683C619E86ADC379124CDA265976370711D3', amount: 2 } }), BIZ)
    expect(a).toMatchObject({ chain: 'Base_Sepolia', from: '0xeedf683c619e86adc379124cda265976370711d3', amount: 2, mint: false })
  })
  it('not a payment: own money, Arc, other tokens, other wallets, other events', () => {
    expect(arrivalFrom(row({ metadata: { from: BIZ, amount: 5 } }), BIZ)).toBeNull()
    expect(arrivalFrom(row({ chain_id: 'arc' }), BIZ)).toBeNull()
    expect(arrivalFrom(row({ assets: ['EURC'] }), BIZ)).toBeNull()
    expect(arrivalFrom(row({ wallet_address: '0x1111111111111111111111111111111111111111' }), BIZ)).toBeNull()
    expect(arrivalFrom(row({ event_type: 'deposit_detected' }), BIZ)).toBeNull()
    expect(arrivalFrom(row({ metadata: { amount: 0 } }), BIZ)).toBeNull()
  })
})

describe('bridgeSender: who sent a bridged payment', () => {
  const mint = arrivalFrom(row(), BIZ)!
  it('names the payer from their MeshPort transfer', async () => {
    rpc.mockResolvedValueOnce({ data: { wallet: '0xeedf683c619e86adc379124cda265976370711d3', username: 'vrsun', name: 'Sunil' } })
    await expect(bridgeSender(BIZ, mint)).resolves.toEqual({ wallet: '0xeedf683c619e86adc379124cda265976370711d3', username: 'vrsun' })
    expect(rpc).toHaveBeenCalledWith('business_bridge_sender', { p_wallet: BIZ, p_chain: 'Ethereum_Sepolia', p_tx: TX, p_amount: 5 })
  })
  it('unknown, an error or too slow: no name (the card says "from a bridge")', async () => {
    rpc.mockResolvedValueOnce({ data: null })
    await expect(bridgeSender(BIZ, mint)).resolves.toBeNull()
    rpc.mockRejectedValueOnce(new Error('offline'))
    await expect(bridgeSender(BIZ, mint)).resolves.toBeNull()
    rpc.mockReturnValueOnce(new Promise(() => {}))
    await expect(bridgeSender(BIZ, mint, 20)).resolves.toBeNull()
  })
  it('a wallet transfer already names its sender: no lookup', async () => {
    rpc.mockClear()
    const direct = arrivalFrom(row({ metadata: { from: '0xeedf683c619e86adc379124cda265976370711d3', amount: 2 } }), BIZ)!
    await expect(bridgeSender(BIZ, direct)).resolves.toBeNull()
    expect(rpc).not.toHaveBeenCalled()
  })
})
