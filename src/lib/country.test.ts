import { describe, expect, it, vi } from 'vitest'
vi.mock('./supabase', () => ({ supabase: {} }))
import { COUNTRY_CODES, countryFlag, countryOptions, filterCountries, isCountryCode } from './country'
import { requestCountry } from '../../api/_lib/geo'

describe('country list', () => {
  it('every assigned code, once', () => {
    expect(COUNTRY_CODES.length).toBe(249)
    expect(new Set(COUNTRY_CODES).size).toBe(249)
    expect(isCountryCode('IN')).toBe(true)
    expect(isCountryCode('XX')).toBe(false)
    expect(isCountryCode('in')).toBe(false)
  })
  it('suggested country first, then by name', () => {
    const list = countryOptions('IN')
    expect(list[0].code).toBe('IN')
    expect(list).toHaveLength(249)
  })
  it('search by name or code', () => {
    const list = countryOptions(null)
    expect(filterCountries(list, 'indi').map(c => c.code)).toContain('IN')
    expect(filterCountries(list, 'us').map(c => c.code)).toContain('US')
    expect(filterCountries(list, '')).toHaveLength(249)
  })
  it('flag', () => { expect(countryFlag('IN')).toBe('🇮🇳') })
})

describe('request country (api/geo)', () => {
  it('reads Vercel\'s header; unknown is null', () => {
    expect(requestCountry('in')).toBe('IN')
    expect(requestCountry(['SG'])).toBe('SG')
    expect(requestCountry('XX')).toBeNull()
    expect(requestCountry(undefined)).toBeNull()
    expect(requestCountry('T1')).toBeNull()
  })
})
