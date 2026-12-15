import { describe, it, expect, beforeEach } from 'vitest'
import { autoSettleDue, noteWaiting, AUTO_SETTLE_AFTER_MS } from './autoSettle'

const now = 1_800_000_000_000
const day = AUTO_SETTLE_AFTER_MS

describe('autoSettleDue', () => {
  it('settles $1 or more that has waited 12 hours', () => {
    expect(autoSettleDue([{ id: 'Base_Sepolia', balance: 1 }], { Base_Sepolia: now - day }, now)).toBe(true)
  })
  it('waits under 12 hours', () => {
    expect(autoSettleDue([{ id: 'Base_Sepolia', balance: 4 }], { Base_Sepolia: now - day + 60_000 }, now)).toBe(false)
  })
  it('settles $5 or more at once', () => {
    expect(autoSettleDue([{ id: 'Base_Sepolia', balance: 5 }], {}, now)).toBe(true)
    expect(autoSettleDue([{ id: 'Base_Sepolia', balance: 4.99 }], { Base_Sepolia: now - 60_000 }, now)).toBe(false)
  })
  it('leaves less than $1', () => {
    expect(autoSettleDue([{ id: 'Base_Sepolia', balance: 0.99 }], { Base_Sepolia: now - 3 * day }, now)).toBe(false)
  })
  it('needs to know how long it waited', () => {
    expect(autoSettleDue([{ id: 'Base_Sepolia', balance: 4 }], {}, now)).toBe(false)
  })
})

describe('noteWaiting', () => {
  beforeEach(() => {
    const m = new Map<string, string>()
    ;(globalThis as any).localStorage = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
  })
  it('keeps the first time a chain was seen, and forgets it once emptied', () => {
    expect(noteWaiting('0xAb', [{ id: 'Base_Sepolia', balance: 2 }], now)).toEqual({ Base_Sepolia: now })
    expect(noteWaiting('0xab', [{ id: 'Base_Sepolia', balance: 3 }], now + 10)).toEqual({ Base_Sepolia: now })
    expect(noteWaiting('0xab', [{ id: 'Base_Sepolia', balance: 0 }], now + 20)).toEqual({})
  })
})
