import { describe, it, expect } from 'vitest'
import { lastRead, shownBalanceNotice, storedGoal, rememberGoal } from './lastRead'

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

describe('storedGoal / rememberGoal', () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } } }
  it('is unknown until the goal has been read on this device', () => {
    expect(storedGoal('0xA', mem())).toBeUndefined()
  })
  it('remembers a goal per wallet, whatever the letter case', () => {
    const s = mem()
    rememberGoal('0xAbC', 150, s)
    expect(storedGoal('0xabc', s)).toBe(150)
    expect(storedGoal('0xdef', s)).toBeUndefined()
  })
  it('remembers "no goal" as null, so Home keeps the "Set a daily sales goal" line', () => {
    const s = mem()
    rememberGoal('0x1', null, s)
    expect(storedGoal('0x1', s)).toBeNull()
    rememberGoal('0x1', 0, s)
    expect(storedGoal('0x1', s)).toBeNull()
  })
  it('works with no storage or wallet', () => {
    expect(storedGoal(null, mem())).toBeUndefined()
    expect(storedGoal('0x1', null)).toBeUndefined()
    expect(() => rememberGoal('0x1', 5, null)).not.toThrow()
  })
})
