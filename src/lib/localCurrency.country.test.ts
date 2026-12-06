import { afterEach, beforeAll, describe, expect, it } from 'vitest'

// A Map-backed localStorage (the tests run without a browser).
beforeAll(() => {
  const m = new Map<string, string>()
  ;(globalThis as any).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) }, clear: () => m.clear() }
})
import { businessCurrency } from './localCurrency'

describe('businessCurrency', () => {
  afterEach(() => localStorage.clear())
  it('uses the chosen country when no currency was picked', () => {
    localStorage.setItem('mp:country', 'IN')
    expect(businessCurrency()).toBe('INR')
    localStorage.setItem('mp:country', 'DE')
    expect(businessCurrency()).toBe('EUR')
  })
  it('keeps a currency the business picked', () => {
    localStorage.setItem('mp:country', 'IN')
    localStorage.setItem('meshport_business_currency', 'USD')
    expect(businessCurrency()).toBe('USD')
  })
})
