import { describe, it, expect } from 'vitest'
import { businessTabFor, accountHintFor } from './businessTab'

const notLoaded = { loaded: false, isMerchant: false, status: 'none' as const, accountType: 'personal' as const }

describe('businessTabFor', () => {
  it('opens the business app at once for a business remembered on this device, approved or not', () => {
    expect(businessTabFor(notLoaded, { approved: false, business: true })).toBe(true)
  })
  it('opens the personal app before load when the device remembers a personal account or nothing', () => {
    expect(businessTabFor(notLoaded, { approved: false, business: false })).toBe(false)
    expect(businessTabFor(notLoaded, null)).toBe(false)
    expect(businessTabFor(notLoaded, { approved: false, business: null })).toBe(false)
  })
  it('goes by the loaded account, not the hint, once it has loaded', () => {
    expect(businessTabFor({ ...notLoaded, loaded: true }, { approved: false, business: true })).toBe(false)
    expect(businessTabFor({ ...notLoaded, loaded: true, accountType: 'business', status: 'revoked' }, null)).toBe(true)
    expect(businessTabFor({ ...notLoaded, loaded: true, isMerchant: true, status: 'approved' }, null)).toBe(true)
    expect(businessTabFor({ ...notLoaded, loaded: true, status: 'pending' }, null)).toBe(true)
  })
})

describe('accountHintFor', () => {
  const w = '0xabc'
  it('uses the hint saved for this wallet', () => {
    expect(accountHintFor({ w, approved: true, business: true }, w, null)).toEqual({ approved: true, business: true })
    expect(accountHintFor({ w, approved: false, business: false }, w, 'personal')).toEqual({ approved: false, business: false })
  })
  it('falls back to the type picked on the sign-in screen when this wallet has no hint', () => {
    expect(accountHintFor(null, w, 'business')).toEqual({ approved: false, business: true })
    expect(accountHintFor({ w: '0xother', approved: true, business: true }, w, 'personal')).toEqual({ approved: false, business: false })
    expect(accountHintFor(null, '', 'business')).toEqual({ approved: false, business: true })
  })
  it('knows nothing with no hint and no pick', () => {
    expect(accountHintFor(null, w, null)).toBeNull()
    expect(accountHintFor({ w: '0xother', approved: true, business: true }, w, null)).toBeNull()
  })
  it('opens the business app at once when business was picked on sign-in', () => {
    expect(businessTabFor(notLoaded, accountHintFor(null, w, 'business'))).toBe(true)
    expect(businessTabFor(notLoaded, accountHintFor(null, w, 'personal'))).toBe(false)
  })
})
