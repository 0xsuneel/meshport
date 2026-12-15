import { describe, it, expect } from 'vitest'
import { businessTabFor } from './businessTab'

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
