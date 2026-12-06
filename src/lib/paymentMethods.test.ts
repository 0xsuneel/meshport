import { describe, expect, it } from 'vitest'
import {
  PAYMENT_METHOD_TYPES, bankCode, fieldsFor, methodNamesForCountry, methodsForCountry, regionForCountry, visibleDetails,
} from './paymentMethods'
import { isCountryCode } from './country'

describe('payment methods by country', () => {
  it('puts the country’s own methods first, then the global ones', () => {
    const { popular, others } = methodsForCountry('IN')
    expect(popular.map(t => t.id).slice(0, 4)).toEqual(['UPI', 'IMPS', 'PhonePe', 'Paytm'])
    expect(popular.map(t => t.id)).toEqual(expect.arrayContaining(['Bank Transfer', 'Wise', 'PayPal']))
    expect(others.map(t => t.id)).toContain('Pix')
    expect(others.map(t => t.id)).not.toContain('UPI')
  })

  it('never hides a method: popular + others is every method once', () => {
    for (const c of ['IN', 'US', 'BR', 'DE', 'KE', null, 'zz']) {
      const names = methodNamesForCountry(c)
      expect(names).toHaveLength(PAYMENT_METHOD_TYPES.length)
      expect(new Set(names).size).toBe(names.length)
    }
  })

  it('with no country, global methods lead', () => {
    expect(methodsForCountry(null).popular.every(t => !t.countries)).toBe(true)
  })

  it('names each country’s bank code', () => {
    expect(bankCode('IN').label).toBe('IFSC')
    expect(bankCode('US').label).toMatch(/Routing/)
    expect(bankCode('GB').label).toBe('Sort code')
    expect(bankCode('DE').accountLabel).toBe('IBAN')
    expect(bankCode('KE').label).toMatch(/SWIFT/)
  })

  it('keeps the stored keys whatever the labels', () => {
    const bank = PAYMENT_METHOD_TYPES.find(t => t.id === 'Bank Transfer')!
    for (const c of ['IN', 'US', 'GB', 'FR', 'NG', null]) expect(fieldsFor(bank, c).map(f => f.key)).toEqual(['account', 'ifsc', 'bank'])
  })

  it('lists only real country codes and unique ids', () => {
    expect(new Set(PAYMENT_METHOD_TYPES.map(t => t.id)).size).toBe(PAYMENT_METHOD_TYPES.length)
    for (const t of PAYMENT_METHOD_TYPES) for (const c of t.countries ?? []) expect(isCountryCode(c)).toBe(true)
  })

  it('labels a saved bank code by its country and hides the note', () => {
    expect(visibleDetails({ account: '123', ifsc: '12-34-56', code_label: 'Sort code' })).toEqual([
      { key: 'account', label: 'Account no.', value: '123' },
      { key: 'ifsc', label: 'Sort code', value: '12-34-56' },
    ])
    expect(visibleDetails({ ifsc: 'HDFC0001234' })[0].label).toBe('IFSC / SWIFT')
  })

  it('maps a country to its P2P region', () => {
    expect(regionForCountry('IN')).toBe('India')
    expect(regionForCountry('FR')).toBe('European Union')
    expect(regionForCountry('KE')).toBe('Global')
    expect(regionForCountry(null)).toBe('Global')
  })
})
