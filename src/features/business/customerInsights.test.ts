import { describe, it, expect } from 'vitest'
import { customerInsights, usualVisitText } from './customerInsights'

const at = (y: number, m: number, d: number, h: number) => new Date(y, m, d, h, 15).toISOString()
const now = new Date(2026, 11, 6, 12)

describe('customerInsights', () => {
  it('adds each month of the last six, oldest first, without refunds', () => {
    const r = customerInsights([
      { id: 'a', amount: 10, createdAt: at(2026, 11, 1, 9) },
      { id: 'b', amount: 5, createdAt: at(2026, 11, 2, 9) },
      { id: 'c', amount: 7, createdAt: at(2026, 6, 3, 9) },
      { id: 'd', amount: 99, createdAt: at(2026, 5, 3, 9) }, // June: older than six months
      { id: 'e', amount: 50, createdAt: at(2026, 11, 3, 9) },
    ], new Set(['e']), now, 'en-US')
    expect(r.months.map(m => m.label)).toEqual(['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
    expect(r.months.map(m => m.total)).toEqual([7, 0, 0, 0, 0, 15])
  })

  it('finds the usual day and hour only when one stands out', () => {
    // 5, 12 and 19 Dec 2026 are Saturdays.
    const sat = customerInsights([
      { id: '1', amount: 1, createdAt: at(2026, 11, 5, 18) },
      { id: '2', amount: 1, createdAt: at(2026, 11, 12, 18) },
      { id: '3', amount: 1, createdAt: at(2026, 11, 2, 9) },
    ], new Set(), now)
    expect(sat.usualDay).toBe(6)
    expect(sat.usualHour).toBe(18)
    expect(usualVisitText(sat, 'en-US')).toBe('Usually comes on Saturdays, around 6 PM')

    const tie = customerInsights([
      { id: '1', amount: 1, createdAt: at(2026, 11, 5, 18) },
      { id: '2', amount: 1, createdAt: at(2026, 11, 2, 9) },
      { id: '3', amount: 1, createdAt: at(2026, 11, 3, 10) },
    ], new Set(), now)
    expect(tie.usualDay).toBeNull()
    expect(usualVisitText(tie)).toBeNull()
  })

  it('needs at least three payments', () => {
    const r = customerInsights([
      { id: '1', amount: 1, createdAt: at(2026, 11, 5, 18) },
      { id: '2', amount: 1, createdAt: at(2026, 11, 12, 18) },
    ], new Set(), now)
    expect(r.usualDay).toBeNull()
    expect(r.usualHour).toBeNull()
  })
})
