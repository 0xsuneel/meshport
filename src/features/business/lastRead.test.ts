import { describe, it, expect } from 'vitest'
import { lastRead, shownBalanceNotice } from './lastRead'

describe('lastRead', () => {
  it('keeps the last value per wallet, whatever the letter case', () => {
    const r = lastRead<number>()
    r.set('0xAbC', 5)
    expect(r.get('0xabc')).toBe(5)
    expect(r.get('0xdef')).toBeUndefined()
  })
  it('ignores a missing wallet', () => {
    const r = lastRead<number>()
    r.set(null, 1); r.set('', 2)
    expect(r.get(null)).toBeUndefined()
    expect(r.get(undefined)).toBeUndefined()
  })
  it('clears', () => {
    const r = lastRead<number>()
    r.set('0x1', 1); r.clear()
    expect(r.get('0x1')).toBeUndefined()
  })
})

describe('shownBalanceNotice', () => {
  it('holds the stale notice back until the read made on open has settled', () => {
    expect(shownBalanceNotice('Updated 5 min ago', false)).toBeNull()
    expect(shownBalanceNotice('Updated 5 min ago', true)).toBe('Updated 5 min ago')
    expect(shownBalanceNotice(null, true)).toBeNull()
  })
})
