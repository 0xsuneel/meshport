import { describe, it, expect } from 'vitest'
import { lastCashOutAt, receivedSince } from './sinceCashOut'

describe('since last cash out', () => {
  it('uses the latest finished cash out only', () => {
    expect(lastCashOutAt([
      { status: 'completed', createdAt: '2026-12-01T10:00:00Z', completedAt: '2026-12-01T11:00:00Z' },
      { status: 'cancelled', createdAt: '2026-12-05T10:00:00Z' },
      { status: 'payment_sent', createdAt: '2026-12-04T10:00:00Z' },
      { status: 'released', createdAt: '2026-12-02T10:00:00Z', releasedAt: '2026-12-02T12:00:00Z' },
    ])).toBe('2026-12-02T12:00:00.000Z')
    expect(lastCashOutAt([{ status: 'expired', createdAt: '2026-12-01T10:00:00Z' }])).toBeNull()
  })

  it('adds what was kept after it, skipping held and fully refunded payments', () => {
    type P = { id: string; createdAt: string; amount: number; screenFlag?: string }
    const pays: P[] = [
      { id: 'a', createdAt: '2026-12-01T09:00:00Z', amount: 50 },
      { id: 'b', createdAt: '2026-12-03T09:00:00Z', amount: 20 },
      { id: 'c', createdAt: '2026-12-03T10:00:00Z', amount: 5, screenFlag: 'review' },
      { id: 'd', createdAt: '2026-12-04T10:00:00Z', amount: 10 },
      { id: 'e', createdAt: '2026-12-04T11:00:00Z', amount: 8 },
    ]
    const kept = (p: P) => p.id === 'd' ? 4 : p.id === 'e' ? 0 : p.amount
    expect(receivedSince(pays, '2026-12-02T12:00:00Z', kept)).toEqual({ total: 24, count: 2 })
    expect(receivedSince(pays, null, kept)).toEqual({ total: 74, count: 3 })
  })
})
