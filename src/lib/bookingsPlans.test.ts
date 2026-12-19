import { describe, it, expect } from 'vitest'
import { clashOf, takenAt, upcomingToday, type Booking } from './bookings'
import { nextDate, dueMembers, dueTotal, monthlyValue, type PlanMember } from './plans'

const t = (h: number, m = 0, d = 19) => new Date(2026, 11, d, h, m)
const bk = (id: string, s: Date, e: Date, over: Partial<Booking> = {}): Booking => ({ id, storeId: null, customerId: null, customerName: id, contact: null, itemId: null,
  itemName: 'Haircut', startsAt: s.toISOString(), endsAt: e.toISOString(), party: 1, staffName: 'Anita', note: null, price: 18, status: 'booked', saleId: null, ...over })

describe('bookings', () => {
  const list = [bk('A', t(15), t(15, 30)), bk('B', t(16), t(16, 30), { staffName: 'Sam' }), bk('C', t(15), t(15, 30), { staffName: 'Sam', status: 'cancelled' })]
  it('stops double-booking a staff member', () => {
    expect(clashOf(list, { start: t(15, 15), end: t(15, 45), itemId: null, staffName: 'anita', party: 1, capacity: null })).toBe('Anita already has A then')
    expect(clashOf(list, { start: t(15, 30), end: t(16), itemId: null, staffName: 'Anita', party: 1, capacity: null })).toBeNull()
    expect(clashOf(list, { start: t(15), end: t(15, 30), itemId: null, staffName: 'Sam', party: 1, capacity: null })).toBeNull()
  })
  it('counts rooms against capacity over nights', () => {
    const rooms = [bk('r1', t(14, 0, 19), t(11, 0, 21), { itemId: 'deluxe', staffName: null }), bk('r2', t(14, 0, 20), t(11, 0, 22), { itemId: 'deluxe', staffName: null, party: 2 })]
    expect(takenAt(rooms, 'deluxe', t(14, 0, 20), t(11, 0, 21))).toBe(3)
    expect(clashOf(rooms, { start: t(14, 0, 20), end: t(11, 0, 21), itemId: 'deluxe', staffName: null, party: 1, capacity: 3 })).toBe('Only 0 of 3 left then')
    expect(clashOf(rooms, { start: t(14, 0, 22), end: t(11, 0, 23), itemId: 'deluxe', staffName: null, party: 1, capacity: 3 })).toBeNull()
  })
  it('lists what is left today', () => expect(upcomingToday(list, t(15, 40)).map(b => b.id)).toEqual(['B']))
})

describe('plans', () => {
  it('moves the due date on', () => {
    expect(nextDate('2026-01-31', 'month')).toBe('2026-02-28')
    expect(nextDate('2026-12-15', 'month')).toBe('2027-01-15')
    expect(nextDate('2026-12-29', 'week')).toBe('2027-01-05')
  })
  const m = (id: string, nextDue: string, amount: number, over: Partial<PlanMember> = {}): PlanMember => ({ id, customerId: 'c', itemId: null, planName: 'Fee', amount, every: 'month', nextDue, active: true, lastChargedOn: null, ...over })
  const list = [m('a', '2026-12-01', 30), m('b', '2026-12-19', 20), m('c', '2026-12-20', 50), m('d', '2026-11-01', 99, { active: false }), m('e', '2027-01-01', 10, { every: 'week' })]
  it('finds what is due', () => {
    expect(dueMembers(list, t(9)).map(x => x.id)).toEqual(['a', 'b'])
    expect(dueTotal(list, t(9))).toBe(50)
  })
  it('values plans per month', () => expect(monthlyValue(list)).toBe(143.33))
})
