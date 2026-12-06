import { describe, expect, it } from 'vitest'
import { paymentsDateParam } from './BizPaymentsView'

describe('Payments date on open', () => {
  it('opens on All time unless a date is asked for', () => {
    expect(paymentsDateParam(null)).toBe('all')
    expect(paymentsDateParam(undefined)).toBe('all')
    expect(paymentsDateParam('nonsense')).toBe('all')
    expect(paymentsDateParam('today')).toBe('today')
    expect(paymentsDateParam('week')).toBe('week')
  })
})

import { formatWhen } from './types'
describe('formatWhen', () => {
  const now = new Date(2026, 11, 6, 18, 0)
  it('says the day unless it is today', () => {
    expect(formatWhen(new Date(2026, 11, 6, 14, 5).toISOString(), now)).not.toMatch(/Yesterday|Dec/)
    expect(formatWhen(new Date(2026, 11, 5, 14, 5).toISOString(), now)).toMatch(/^Yesterday /)
    expect(formatWhen(new Date(2026, 11, 3, 14, 5).toISOString(), now)).toMatch(/3/)
    expect(formatWhen(new Date(2025, 11, 3, 14, 5).toISOString(), now)).toMatch(/2025/)
  })
})
