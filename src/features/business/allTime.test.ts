import { describe, it, expect } from 'vitest'
import { allTimeStats } from './allTime'

const at = (m: number, d: number) => new Date(2026, m, d, 12).toISOString()

describe('allTimeStats', () => {
  it('adds everything and finds the best month and day', () => {
    const r = allTimeStats([
      { amount: 10, createdAt: at(10, 3), customerUsername: 'amit', from: '0xa' },
      { amount: 30, createdAt: at(10, 3), customerUsername: 'Amit', from: '0xa' },
      { amount: 25, createdAt: at(11, 1), from: '0xB' },
      { amount: 20, createdAt: at(11, 2), from: '0xb' },
      { amount: 0, createdAt: at(11, 4), from: '0xc' },
    ], 'en-US')
    expect(r.total).toBe(85)
    expect(r.count).toBe(4)
    expect(r.customers).toBe(2)
    expect(r.since?.getMonth()).toBe(10)
    expect(r.bestMonth).toEqual({ label: 'December 2026', total: 45 })
    expect(r.bestDay).toEqual({ label: 'Nov 3, 2026', total: 40 })
  })

  it('is empty with no payments', () => {
    expect(allTimeStats([])).toEqual({ total: 0, count: 0, customers: 0, since: null, bestMonth: null, bestDay: null })
  })
})
