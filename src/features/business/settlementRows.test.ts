import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/cctpRecovery', () => ({ inspectCctp: vi.fn(), retryClaimRelay: vi.fn(), requestReattest: vi.fn() }))
vi.mock('./settlement', () => ({
  chainLabel: (id: string) => ({ Base_Sepolia: 'Base', Ethereum_Sepolia: 'Ethereum', Polygon_Amoy: 'Polygon' } as Record<string, string>)[id] ?? id,
}))
vi.mock('@/lib/chainLogos', () => ({ chainLogoSrc: (id: string) => `/logos/${id}.svg` }))

import { legRows, needsAttention, isStuck } from './settlementRows'
import { summarize, rowLine } from './ui/settleView'
import type { Settlement, SettlementLeg } from '@/lib/settlements'

const NOW = Date.parse('2026-12-01T10:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60000).toISOString()
const leg = (over: Partial<SettlementLeg>): SettlementLeg => ({
  id: 'l1', chain: 'Base_Sepolia', plannedAmount: 350, amount: 349.97, status: 'arrived', reasonCode: null, reason: null,
  burnTxHash: '0xb', claimId: 'c1', meshportFee: 0.03, arrivedAmount: 349.97, arcTxHash: '0xa', updatedAt: ago(1), ...over,
})
const rec = (legs: SettlementLeg[], status: Settlement['status'] = 'running'): Settlement => ({
  id: 's1', code: 'STL-20261201-7K3Q', walletAddress: '0x5', status, expectedTotal: 600, arrivedTotal: 349.97, feesTotal: 0.03,
  legsCount: legs.length, createdAt: ago(30), finishedAt: null, legs,
})

describe('settlement networks as sheet rows', () => {
  const s = rec([
    leg({}),
    leg({ id: 'l2', chain: 'Ethereum_Sepolia', amount: 250, arrivedAmount: null, arcTxHash: null, status: 'sent', burnTxHash: '0xe', claimId: 'c2', updatedAt: ago(2) }),
    leg({ id: 'l3', chain: 'Polygon_Amoy', amount: null, plannedAmount: 100, status: 'skipped', burnTxHash: null, claimId: null, arrivedAmount: null, reason: "Polygon isn't responding right now." }),
  ])
  const rows = legRows(s, [], {}, NOW)

  it('groups them: arrived, on the way, not moved - with one total', () => {
    const v = summarize(rows)
    expect(v.groups.arrived.map(r => r.label)).toEqual(['Base'])
    expect(v.groups.moving.map(r => r.label)).toEqual(['Ethereum'])
    expect(v.groups.skipped.map(r => r.label)).toEqual(['Polygon'])
    expect(v.expected).toBeCloseTo(599.97)
    expect(v.arrived).toBeCloseTo(349.97)
    expect(v.finished).toBe(false)
  })
  it('plain words, no stage icons', () => {
    expect(rowLine(rows[0])).toBe('In your Arc balance')
    expect(rowLine(rows[1])).toBe('Circle is confirming it')
    expect(rowLine(rows[2])).toBe("Polygon isn't responding right now.")
  })
  it('a network sent long ago and not on Arc is stuck: Recover', () => {
    const late = legRows(rec([leg({ status: 'sent', arrivedAmount: null, updatedAt: ago(25) })]), [], {}, NOW)[0]
    expect(late).toMatchObject({ stuck: true, recoverable: true, leftNetwork: true })
    expect(summarize([late]).groups.attention).toHaveLength(1)
    expect(rows[1].stuck).toBe(false)
  })
  it('a failed network that left its chain can be recovered; a skipped one never', () => {
    const [failed] = legRows(rec([leg({ status: 'failed', arrivedAmount: null })]), [], {}, NOW)
    expect(failed).toMatchObject({ stage: 'failed', recoverable: true })
    expect(rows[2].recoverable).toBe(false)
  })
  it('finished: every moved network arrived or failed', () => {
    expect(summarize(legRows(rec([leg({})], 'completed'), [], {}, NOW)).finished).toBe(true)
  })
  it('needs attention: running, failed or stuck - otherwise the receipt opens', () => {
    expect(needsAttention(rec([leg({})], 'completed'), NOW)).toBe(false)
    expect(needsAttention(rec([leg({})], 'running'), NOW)).toBe(true)
    expect(needsAttention(rec([leg({ status: 'failed' })], 'partial'), NOW)).toBe(true)
    expect(isStuck(leg({ status: 'sending', burnTxHash: null, updatedAt: ago(60) }), NOW)).toBe(false)
  })
})
