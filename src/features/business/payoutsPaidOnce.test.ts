import { describe, it, expect } from 'vitest'
import { isPaidOnce } from './payoutsScreen'

describe('Pay staff: a paid one-time payment is history, not a pay group', () => {
  it('once + paid → history', () => expect(isPaidOnce({ repeat: 'none', lastPaidAt: '2026-11-28T15:46:00Z' })).toBe(true))
  it('once, not paid yet → still a group to pay', () => expect(isPaidOnce({ repeat: 'none', lastPaidAt: null })).toBe(false))
  it('repeating groups stay, paid or not', () => expect(isPaidOnce({ repeat: 'monthly', lastPaidAt: '2026-11-28T15:46:00Z' })).toBe(false))
})
