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
