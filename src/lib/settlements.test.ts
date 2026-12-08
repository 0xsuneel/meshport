import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/chatService', () => ({ subscribeWithRetry: () => () => {} }))

import { planLegs, skipReason, skipCodeFor, openLegsAfterError, settlementHeadline, settlementCounts, type Settlement, type SettlementLeg } from './settlements'

const leg = (chain: string, status: SettlementLeg['status'], extra: Partial<SettlementLeg> = {}): SettlementLeg => ({
  id: chain, chain, plannedAmount: 100, amount: 100, status, reasonCode: null, reason: null, burnTxHash: null, claimId: null,
  meshportFee: null, arrivedAmount: status === 'arrived' ? 100 : null, arcTxHash: null, updatedAt: '', ...extra,
})
const record = (status: Settlement['status'], legs: SettlementLeg[], arrivedTotal = 0, expectedTotal = 0): Settlement => ({
  id: 's', code: 'STL-20261201-ABCD', walletAddress: '0xbiz', status, expectedTotal, arrivedTotal, feesTotal: 0,
  legsCount: legs.length, createdAt: '2026-12-01T10:00:00Z', finishedAt: null, legs,
})

describe('planLegs (checks before signing)', () => {
  const chains = [
    { id: 'Base_Sepolia', label: 'Base', balance: 350 },
    { id: 'Polygon_Amoy', label: 'Polygon', balance: 100 },
    { id: 'Sei_Testnet', label: 'Sei', balance: 5 },
  ]
  it('uses the fresh balance, rounded down to 6 decimals', () => {
    const plan = planLegs(chains, { Base_Sepolia: 349.1234567, Polygon_Amoy: 100, Sei_Testnet: 5 }, 1)
    expect(plan[0]).toEqual({ chain: 'Base_Sepolia', amount: 349.123456 })
    expect(plan.every(l => !l.skip)).toBe(true)
  })
  it('skips a network that did not answer, keeping its money where it is', () => {
    const plan = planLegs(chains, { Base_Sepolia: 350, Polygon_Amoy: null, Sei_Testnet: 5 }, 1)
    expect(plan[1].skip?.code).toBe('network_slow')
    expect(plan[1].skip?.reason).toBe("Polygon isn't responding right now. Your $100.00 is still on Polygon.")
  })
  it('skips a network whose balance is now too small', () => {
    const plan = planLegs(chains, { Base_Sepolia: 350, Polygon_Amoy: 100, Sei_Testnet: 0.4 }, 1)
    expect(plan[2]).toMatchObject({ amount: 0.4, skip: { code: 'too_small' } })
    expect(plan[2].skip?.reason).toBe('$0.40 on Sei is too small to settle after fees.')
  })
})

describe('skipCodeFor (an error before the burn)', () => {
  it.each([
    ['Signature expired (validBefore)', 'signature_expired'],
    ['transfer amount exceeds balance', 'balance_changed'],
    ['Failed to fetch', 'network_slow'],
    ['RPC timeout', 'network_slow'],
    ['Router reverted', 'rejected'],
  ])('%s → %s', (msg, code) => expect(skipCodeFor(new Error(msg))).toBe(code))

  it('never says "no fee" when the transfer may have left', () => {
    expect(skipCodeFor(new Error('Not confirmed yet - it may still complete. Check Activity before retrying.'))).toBe('not_confirmed')
    expect(skipCodeFor(new Error('timeout waiting for 0x' + 'a'.repeat(64)))).toBe('not_confirmed')
    expect(skipReason('not_confirmed', 'Base', 10)).not.toMatch(/no fee/i)
  })
  it('a rejected transfer is never charged', () => {
    expect(skipReason('rejected', 'Polygon', 100)).toBe('Polygon rejected the transfer. No fee was charged.')
  })
})

describe('closing a Settle all that errored (review 7 Dec)', () => {
  const ids = new Map([['Base_Sepolia', 'l1'], ['Polygon_Amoy', 'l2'], ['Avalanche_Fuji', 'l3'], ['Ink_Testnet', 'l4']])
  it('closes every leg still open, so no 15-minute "already running" lockout', () => {
    const state = new Map<string, 'sending' | 'done'>([['Polygon_Amoy', 'done'], ['Avalanche_Fuji', 'sending']])
    expect(openLegsAfterError(ids, state)).toEqual([
      { chain: 'Base_Sepolia', code: 'not_started' },
      { chain: 'Avalanche_Fuji', code: 'not_confirmed' },
      { chain: 'Ink_Testnet', code: 'not_started' },
    ])
  })
  it('nothing to close when every leg reported', () => {
    expect(openLegsAfterError(ids, new Map([...ids.keys()].map(k => [k, 'done' as const])))).toEqual([])
  })
  it('a leg that may have left is never told its money is still there', () => {
    const r = skipReason('not_confirmed', 'Base', 10)
    expect(r).not.toMatch(/checked again next time|still on Base\.|no fee/i)
    expect(r).toMatch(/arrives on Arc/)
  })
  it('a leg that never started says its money is still there', () => {
    expect(skipReason('not_started', 'Ink', 12.5)).toBe("Ink wasn't started. Your $12.50 is still on Ink.")
  })
})

describe('headlines', () => {
  it('running', () => {
    const s = record('running', [leg('Base_Sepolia', 'sent'), leg('Polygon_Amoy', 'skipped')], 0, 350)
    expect(settlementHeadline(s)).toBe('Settling $350.00 from 1 network')
  })
  it('all arrived', () => {
    const s = record('completed', [leg('Base_Sepolia', 'arrived'), leg('Ethereum_Sepolia', 'arrived')], 599.8)
    expect(settlementHeadline(s)).toBe('Settled $599.80 from 2 networks')
  })
  it('some skipped', () => {
    const s = record('completed', [leg('Base_Sepolia', 'arrived'), leg('Ethereum_Sepolia', 'arrived'), leg('Solana_Devnet', 'arrived'), leg('Polygon_Amoy', 'skipped')], 899.92)
    expect(settlementHeadline(s)).toBe('Settled $899.92 from 3 of 4 networks')
    expect(settlementCounts(s)).toEqual({ networks: 4, moved: 3, arrived: 3, skipped: 1, failed: 0 })
  })
  it('nothing moved', () => {
    expect(settlementHeadline(record('failed', [leg('Base_Sepolia', 'skipped')]))).toBe('Nothing was settled')
  })
})
