import { describe, it, expect, vi } from 'vitest'
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
import { rateAskDecision, RATE_AGAIN_AFTER } from './shopBits'

describe('asking for a rating after paying', () => {
  const day = 86_400_000, t0 = Date.parse('2026-12-07T10:00:00Z')
  it('asks the first time', () => {
    expect(rateAskDecision(null, t0)).toEqual({ ask: true, next: { last: t0, pays: 0 } })
  })
  it('then not on every payment - again after 3 more', () => {
    let s = rateAskDecision(null, t0).next
    const asks: boolean[] = []
    for (let i = 1; i <= RATE_AGAIN_AFTER.payments; i++) { const d = rateAskDecision(s, t0 + i * 1000); asks.push(d.ask); s = d.next }
    expect(asks).toEqual([false, false, true])
  })
  it('or after 30 days', () => {
    expect(rateAskDecision({ last: t0, pays: 0 }, t0 + 29 * day).ask).toBe(false)
    expect(rateAskDecision({ last: t0, pays: 0 }, t0 + 30 * day).ask).toBe(true)
  })
})
