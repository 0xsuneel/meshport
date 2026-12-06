import { describe, expect, it, vi } from 'vitest'
vi.mock('./supabase', () => ({ supabase: {} }))
import { prizeLabel, toOffer } from './scratchCards'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const day = 86_400_000
const iso = (ms: number) => new Date(ms).toISOString()
const base = {
  id: 'pay3_week', kind: 'pay', title: 'Make 3 payments', line: 'of $1 or more', steps: 3, min_usd: 1, window_days: 7,
  prize_type: 'random', flat_usdc_cents: null, flat_points: null, usdc_min_cents: 5, usdc_max_cents: 20, lose_pct: 10,
}
const activated = (agoDays: number, extra: Record<string, unknown> = {}) => ({
  ...base, activated_at: iso(NOW - agoDays * day), expires_at: iso(NOW - agoDays * day + 7 * day),
  next_available_at: iso(NOW - agoDays * day + 7 * day), progress: 0, completed_at: null, ...extra,
})

describe('offers: once a week', () => {
  it('never activated: idle, can activate', () => {
    const o = toOffer({ ...base, activated_at: null, next_available_at: null }, NOW)
    expect(o.state).toBe('idle'); expect(o.availableAt).toBeNull()
  })
  it('running', () => {
    const o = toOffer(activated(2, { progress: 1 }), NOW)
    expect(o.state).toBe('running'); expect(o.availableAt).toBeNull()
  })
  it('finished early: done, not again until 7 days after activating', () => {
    const o = toOffer(activated(3, { progress: 3, completed_at: iso(NOW - day) }), NOW)
    expect(o.state).toBe('done'); expect(o.availableAt).toBe(iso(NOW + 4 * day))
  })
  it('finished over a week ago: can activate again', () => {
    const o = toOffer(activated(8, { progress: 3, completed_at: iso(NOW - 6 * day) }), NOW)
    expect(o.state).toBe('idle'); expect(o.availableAt).toBeNull(); expect(o.activatedAt).not.toBeNull()
  })
  it('ran out: can activate again (the week is over)', () => {
    const o = toOffer(activated(7.5, { progress: 1 }), NOW)
    expect(o.state).toBe('idle')
  })
  it('swap kind kept', () => {
    expect(toOffer({ ...base, kind: 'swap' }, NOW).kind).toBe('swap')
  })
})

describe('prize labels', () => {
  it('flat USDC, flat points, random', () => {
    expect(prizeLabel(toOffer({ ...base, prize_type: 'flat', flat_usdc_cents: 25 }, NOW).prize)).toBe('Win $0.25')
    expect(prizeLabel(toOffer({ ...base, prize_type: 'flat', flat_points: 30 }, NOW).prize)).toBe('Win 30 points')
    expect(prizeLabel(toOffer(base, NOW).prize)).toBe('Win up to $0.20')
  })
})
