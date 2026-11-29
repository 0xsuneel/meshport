import { describe, it, expect } from 'vitest'
import { addDays, payTerms, calcSalary, openAdvance, periodStart, dayPayOn, suggestsHalfDay, type StaffPay, type StaffDay } from './staffPay'

const pay = (p: Partial<StaffPay> = {}): StaffPay => ({
  type: 'monthly', amount: 300, weeklyOff: [0], shiftHours: 8, otMode: 'multiple', otRate: 1.5, offDayWork: 'normal',
  payStart: '2026-11-01', paidUntil: null, createdAt: '2026-10-01T00:00:00Z', ...p,
})
const day = (d: string, status: StaffDay['status'], extra: Partial<StaffDay> = {}): StaffDay => ({
  staffUid: 's', day: d, status, markedBy: 'staff', markedAt: '', otAskedMinutes: 0, otMinutes: 0, otStatus: 'none', otNote: null, askedHalf: false, ...extra,
})

describe('staff salary', () => {
  it('monthly: a day is the salary ÷ the days in the month; Sundays off are paid', () => {
    // 1–7 Nov 2026: Sun 1 Nov is off. Mon–Fri present, Sat absent.
    const c = calcSalary(pay(), [day('2026-11-02', 'present'), day('2026-11-03', 'present'), day('2026-11-04', 'present'),
      day('2026-11-05', 'present'), day('2026-11-06', 'present'), day('2026-11-07', 'absent')], '2026-11-07')
    expect(c.off).toBe(1); expect(c.present).toBe(5); expect(c.absent).toBe(1)
    expect(c.earned).toBe(60) // 6 paid days × $10
    expect(c.due).toBe(60)
  })
  it('half day pays half; waiting and not marked pay nothing', () => {
    const c = calcSalary(pay({ weeklyOff: [] }), [day('2026-11-01', 'half'), day('2026-11-02', 'waiting')], '2026-11-03')
    expect(c.half).toBe(1); expect(c.waiting).toBe(1); expect(c.notMarked).toBe(1)
    expect(c.earned).toBe(5)
  })
  it('approved overtime at 1.5× the hourly pay; waiting overtime is not paid', () => {
    const c = calcSalary(pay({ weeklyOff: [] }), [
      day('2026-11-02', 'present', { otMinutes: 120, otStatus: 'approved' }),
      day('2026-11-03', 'present', { otAskedMinutes: 60, otStatus: 'waiting' }),
    ], '2026-11-03', 0, '2026-11-02')
    // hourly 10/8 = 1.25 → ×1.5 = 1.875 × 2h = 3.75
    expect(c.overtime).toBe(3.75); expect(c.otWaitingMinutes).toBe(60); expect(c.earned).toBe(20); expect(c.due).toBe(23.75)
  })
  it('work on a weekly off: an extra day, or overtime for the shift', () => {
    // Sun 1 Nov off (worked) + Mon 2 Nov worked: the off is paid, and the work on it too.
    const rows = [day('2026-11-01', 'present'), day('2026-11-02', 'present')]
    expect(calcSalary(pay(), rows, '2026-11-02').earned).toBe(30)
    const ot = calcSalary(pay({ offDayWork: 'overtime' }), rows, '2026-11-02')
    expect(ot.earned).toBe(20); expect(ot.overtime).toBe(15) // 8h × 1.875
  })
  it('joining on the weekly off: the off is not paid until a normal working day', () => {
    const rows = [day('2026-11-01', 'present')]
    const c = calcSalary(pay(), rows, '2026-11-01', 0, '2026-11-01', () => 8 * 60)
    expect(c.offUnpaid).toBe(1); expect(c.earned).toBe(10) // only the day worked
    // A day on leave also counts as a normal day.
    expect(calcSalary(pay(), [day('2026-11-02', 'leave')], '2026-11-02').earned).toBe(20)
  })
  it('hours decide what a self-marked day is worth (owner-set days stay as set)', () => {
    const p = pay({ weeklyOff: [] }) // 8 h shift: full from 4h48m, half from 30 min
    const rows = [day('2026-11-02', 'present'), day('2026-11-03', 'present'), day('2026-11-04', 'present'), day('2026-11-05', 'present', { markedBy: 'owner' })]
    const mins: Record<string, number> = { '2026-11-02': 300, '2026-11-03': 120, '2026-11-04': 1, '2026-11-05': 1 }
    const c = calcSalary(p, rows, '2026-11-05', 0, '2026-11-02', d => mins[d] ?? null)
    expect(c.present).toBe(2) // 2 Nov (5 h) and 5 Nov (owner)
    expect(c.half).toBe(1); expect(c.shortHalf).toBe(1) // 3 Nov, 2 h
    expect(c.shortNone).toBe(1) // 4 Nov, 1 minute
    expect(c.earned).toBe(25)
    // No check-in data: as marked.
    expect(calcSalary(p, rows, '2026-11-05', 0, '2026-11-02').earned).toBe(40)
  })
  it('the 1-minute Sunday from the report earns nothing', () => {
    const c = calcSalary(pay({ payStart: '2026-11-29' }), [day('2026-11-29', 'present')], '2026-11-29', 0, '2026-11-29', () => 1)
    expect(c.earned).toBe(0); expect(c.due).toBe(0); expect(c.offUnpaid).toBe(1); expect(c.shortNone).toBe(1)
  })
  it('daily pay: no paid offs or leave; per-hour overtime', () => {
    const p = pay({ type: 'daily', amount: 12, weeklyOff: [0], otMode: 'hourly', otRate: 2 })
    const c = calcSalary(p, [day('2026-11-01', 'present'), day('2026-11-02', 'leave', { otMinutes: 30, otStatus: 'approved' })], '2026-11-02')
    expect(c.off).toBe(0); expect(c.earned).toBe(12); expect(c.overtime).toBe(1)
  })
  it('weekly pay is ÷ 7 a day; advances are taken back, never more than earned', () => {
    const p = pay({ type: 'weekly', amount: 70, weeklyOff: [] })
    expect(dayPayOn(p, '2026-11-02')).toBe(10)
    const c = calcSalary(p, [day('2026-11-02', 'present')], '2026-11-02', 25, '2026-11-02')
    expect(c.advance).toBe(10); expect(c.due).toBe(0)
  })
  it('the next period starts the day after the last salary', () => {
    expect(periodStart(pay({ paidUntil: '2026-11-30' }))).toBe('2026-12-01')
    expect(periodStart(pay({ payStart: null }))).toBe('2026-10-01')
  })
  it('open advances: paid minus deducted', () => {
    const base = { id: '', from: null, to: null, earned: null, overtime: null, summary: {}, txHash: null, createdAt: '' }
    expect(openAdvance([
      { ...base, staffUid: 's', kind: 'advance', amount: 50, advanceDeducted: 0 },
      { ...base, staffUid: 's', kind: 'salary', amount: 100, advanceDeducted: 30 },
      { ...base, staffUid: 'x', kind: 'advance', amount: 99, advanceDeducted: 0 },
    ], 's')).toBe(20)
  })
  it('suggests a half day under 60% of the shift', () => {
    expect(suggestsHalfDay(4 * 60, 8)).toBe(true); expect(suggestsHalfDay(5 * 60, 8)).toBe(false)
  })
})

describe('addDays before the day has loaded', () => {
  it('an empty or broken day counts from today instead of throwing', () => {
    const today = new Date().toISOString().slice(0, 10)
    expect(addDays('', 0)).toBe(today)
    expect(() => addDays('not-a-day', -2)).not.toThrow()
    expect(addDays('2026-11-29', -1)).toBe('2026-11-28')
  })
})

describe('payTerms', () => {
  it('a monthly salary in words', () => {
    const t = payTerms(pay({ type: 'monthly', amount: 300, weeklyOff: [0], shiftHours: 8, otMode: 'multiple', otRate: 1.5, payStart: '2026-12-01' }))!
    expect(t.amount).toBe('$300')
    expect(t.per).toBe('month')
    expect(t.off).toBe('Sun')
    expect(t.overtime).toBe('1.5× per hour')
    expect(t.perDay).toBe('About $10 a day')
    expect(t.short).toBe('$300 / month · Sun off · 8 h')
    expect(t.starts).toContain('2026')
  })
  it('hourly overtime, no days off, daily pay', () => {
    const t = payTerms(pay({ type: 'daily', amount: 12.5, weeklyOff: [], otMode: 'hourly', otRate: 2 }))!
    expect(t.amount).toBe('$12.50')
    expect(t.overtime).toBe('$2 an hour')
    expect(t.off).toBe('None')
    expect(t.perDay).toBeNull()
  })
  it('null when no salary is set', () => {
    expect(payTerms(null)).toBeNull()
    expect(payTerms(pay({ type: null }))).toBeNull()
    expect(payTerms(pay({ amount: 0 }))).toBeNull()
  })
})
