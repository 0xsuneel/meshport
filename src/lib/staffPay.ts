// Staff pay, attendance and salaries (29 Nov): the pay set on each staff
// member, their days (present / half / absent / leave, waiting for the
// owner's approval), overtime, and the salary worked out from them.
//
// Every date is the business's day ('YYYY-MM-DD' in its time zone), as the
// server keeps it (business_staff_days.day, business_today).
import { supabase } from '@/lib/supabase'
import { appLocale } from '@/lib/appLocale'

export type PayType = 'monthly' | 'weekly' | 'daily'
export type OtMode = 'off' | 'hourly' | 'multiple'
export type DayStatus = 'waiting' | 'present' | 'half' | 'absent' | 'leave' | 'rejected'
export type OtStatus = 'none' | 'waiting' | 'approved' | 'rejected'

export interface StaffPay {
  type: PayType | null
  amount: number
  /** 0 = Sunday … 6 = Saturday: paid days off (monthly and weekly pay). */
  weeklyOff: number[]
  shiftHours: number
  otMode: OtMode
  /** hourly: $ per hour; multiple: × the normal hourly pay. */
  otRate: number
  /** Work on a weekly off: an extra normal day, or the shift's hours as overtime. */
  offDayWork: 'normal' | 'overtime'
  payStart: string | null
  /** The last day the latest salary covered. */
  paidUntil: string | null
  createdAt: string
}

export interface StaffDay {
  staffUid: string
  day: string
  status: DayStatus
  markedBy: 'staff' | 'owner'
  markedAt: string
  otAskedMinutes: number
  otMinutes: number
  otStatus: OtStatus
  otNote: string | null
  /** They left early and asked for a half day. */
  askedHalf: boolean
  /** How far from the shop's pin they marked present (6 Dec); null: no pin or no location. */
  inDistanceM?: number | null
}

export interface SalaryPayment {
  id: string
  staffUid: string
  kind: 'salary' | 'advance'
  from: string | null
  to: string | null
  amount: number
  earned: number | null
  overtime: number | null
  advanceDeducted: number
  summary: SalarySummary
  txHash: string | null
  createdAt: string
}

/** What a salary slip shows. */
export interface SalarySummary {
  present?: number; half?: number; absent?: number; leave?: number; off?: number; offWorked?: number; otMinutes?: number
}

export interface SalaryCalc {
  from: string
  to: string
  present: number; half: number; absent: number; leave: number
  /** Weekly offs in the period (paid), and those worked. */
  off: number; offWorked: number
  /** Weekly offs not paid: no normal working day in the period yet. */
  offUnpaid: number
  /** Days the hours cut down: counted as a half day, or not at all (under 30 min). */
  shortHalf: number; shortNone: number
  /** Marked present, waiting for the owner - not paid until approved. */
  waiting: number
  /** Working days with nothing marked (not paid). */
  notMarked: number
  otMinutes: number
  /** Overtime asked for, not approved yet. */
  otWaitingMinutes: number
  earned: number
  overtime: number
  /** Advances not taken back yet, and what this salary takes back. */
  advanceOpen: number
  advance: number
  due: number
  /** One day's and one hour's normal pay (today's month for monthly pay). */
  dayPay: number
  hourPay: number
}

export const DAY_STATUS_LABEL: Record<DayStatus, string> = {
  waiting: 'Waiting', present: 'Present', half: 'Half day', absent: 'Absent', leave: 'Leave', rejected: 'Not approved',
}
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const PAY_TYPE_LABEL: Record<PayType, string> = { monthly: 'Monthly', weekly: 'Weekly', daily: 'Daily' }

// ── Dates as the business's days ───────────────────────────────────────────
const parse = (d: string) => { const [y, m, x] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, x)) }
const fmt = (t: Date) => t.toISOString().slice(0, 10)
// Not a 'YYYY-MM-DD' day yet (still loading): counts from today (UTC) instead
// of throwing - an empty day crashed staff mode on its first frame (29 Nov).
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
export const addDays = (d: string, n: number) => { const t = parse(isDay(d) ? d : new Date().toISOString().slice(0, 10)); t.setUTCDate(t.getUTCDate() + n); return fmt(t) }
export const weekdayOf = (d: string) => parse(d).getUTCDay()
export const daysInMonth = (d: string) => { const t = parse(d); return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate() }
export const dayDiff = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000)
/** Today in a time zone ('YYYY-MM-DD'). */
export function todayIn(tz: string | null | undefined, now = new Date()): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now) }
  catch { return now.toISOString().slice(0, 10) }
}
/** "28 Nov". */
export const shortDay = (d: string) => parse(d).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' })
export const hmText = (min: number) => min % 60 === 0 ? `${min / 60}h` : min < 60 ? `${min}m` : `${Math.floor(min / 60)}h ${min % 60}m`

const r2 = (n: number) => Math.round(n * 100) / 100

/** Where the next salary period starts: the day after the last salary, else the pay start, else when they joined. */
export function periodStart(pay: StaffPay): string {
  if (pay.paidUntil) return addDays(pay.paidUntil, 1)
  return pay.payStart || pay.createdAt.slice(0, 10)
}

/** One day's normal pay on a date. */
export function dayPayOn(pay: StaffPay, d: string): number {
  if (!pay.type || !(pay.amount > 0)) return 0
  return pay.type === 'monthly' ? pay.amount / daysInMonth(d) : pay.type === 'weekly' ? pay.amount / 7 : pay.amount
}
/** An hour of overtime on a date. */
export function overtimeHourOn(pay: StaffPay, d: string): number {
  if (pay.otMode === 'off' || !(pay.otRate > 0)) return 0
  return pay.otMode === 'hourly' ? pay.otRate : (dayPayOn(pay, d) / pay.shiftHours) * pay.otRate
}

/**
 * The salary from attendance, from the period's start to `to` (today):
 * - present = a day's pay, half day = half, absent / not approved / not marked = nothing;
 * - leave = paid (monthly and weekly pay), not for daily pay;
 * - a weekly off = paid (monthly and weekly); worked on it = an extra day, or
 *   the shift's hours as overtime (offDayWork);
 * - approved overtime at the overtime rate;
 * - open advances are taken back (never more than what's earned).
 * Monthly pay: a day is the salary ÷ the days in that month.
 */
/** A day the staff member marked themselves, worth what their hours were:
 *  60% of the shift or more a full day, from 30 minutes a half day, under 30
 *  minutes nothing. Null minutes (no check-in data) or a day the owner set:
 *  as marked. */
export function dayWorth(row: StaffDay | undefined, minutes: number | null | undefined, shiftHours: number): number {
  const marked = row?.status === 'present' ? 1 : row?.status === 'half' ? 0.5 : 0
  if (!marked || row!.markedBy === 'owner' || minutes == null) return marked
  const byHours = minutes >= shiftHours * 60 * 0.6 ? 1 : minutes >= 30 ? 0.5 : 0
  return Math.min(marked, byHours)
}

/** Minutes a staff member checked in on each day (the business's time zone),
 *  for calcSalary. Null for a day without a finished check-in (the day counts
 *  as marked): days before the loaded history, or still checked in. */
export function minutesByDay(shifts: { staffUid: string; checkIn: string; checkOut: string | null }[], staffUid: string, tz: string): (day: string) => number | null {
  const m = new Map<string, number>(), open = new Set<string>()
  for (const s of shifts) {
    if (s.staffUid !== staffUid) continue
    const d = todayIn(tz, new Date(s.checkIn))
    if (!s.checkOut) { open.add(d); continue }
    m.set(d, (m.get(d) ?? 0) + Math.max(0, Math.round((Date.parse(s.checkOut) - Date.parse(s.checkIn)) / 60_000)))
  }
  return d => open.has(d) ? null : m.has(d) ? m.get(d)! : null
}

export function calcSalary(pay: StaffPay, days: StaffDay[], to: string, advanceOpen = 0, from = periodStart(pay),
  /** Minutes checked in on a day (null: unknown - the day counts as marked). */
  minutesOn?: (day: string) => number | null): SalaryCalc {
  const c: SalaryCalc = { from, to, present: 0, half: 0, absent: 0, leave: 0, off: 0, offWorked: 0, offUnpaid: 0, shortHalf: 0, shortNone: 0, waiting: 0, notMarked: 0,
    otMinutes: 0, otWaitingMinutes: 0, earned: 0, overtime: 0, advanceOpen: r2(Math.max(0, advanceOpen)), advance: 0, due: 0,
    dayPay: r2(dayPayOn(pay, to)), hourPay: r2(dayPayOn(pay, to) / (pay.shiftHours || 8)) }
  const byDay = new Map(days.map(d => [d.day, d]))
  const shift = pay.shiftHours || 8
  const worth = (d: string) => dayWorth(byDay.get(d), minutesOn ? minutesOn(d) : null, shift)
  const isOffDay = (d: string) => pay.type !== 'daily' && pay.weeklyOff.includes(weekdayOf(d))
  // A weekly off is paid once there's a normal working day (worked or on
  // leave) in the period - joining on the off day doesn't earn it.
  let offsPaid = false
  for (let d = from; d <= to && !offsPaid; d = addDays(d, 1)) {
    if (!isOffDay(d) && (worth(d) > 0 || byDay.get(d)?.status === 'leave')) offsPaid = true
  }
  let earned = 0, overtime = 0
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const row = byDay.get(d)
    const dp = dayPayOn(pay, d)
    const isOff = isOffDay(d)
    const marked = row?.status === 'present' ? 1 : row?.status === 'half' ? 0.5 : 0
    const worked = worth(d)
    if (worked < marked) { if (worked === 0) c.shortNone++; else c.shortHalf++ }
    if (isOff) {
      c.off++
      if (offsPaid) earned += dp; else c.offUnpaid++
      if (worked) {
        c.offWorked++
        if (pay.offDayWork === 'overtime') overtime += worked * pay.shiftHours * overtimeHourOn(pay, d)
        else earned += worked * dp
      }
    } else if (!row) {
      c.notMarked++
    } else {
      switch (row.status) {
        // Marked present or half: paid by the hours (dayWorth); a day under
        // 30 minutes counts in shortNone only.
        case 'present': case 'half':
          if (worked === 1) { c.present++; earned += dp } else if (worked === 0.5) { c.half++; earned += dp / 2 }
          break
        case 'leave': c.leave++; if (pay.type !== 'daily') earned += dp; break
        case 'waiting': c.waiting++; break
        default: c.absent++
      }
    }
    if (row && row.otMinutes > 0 && row.otStatus === 'approved') { c.otMinutes += row.otMinutes; overtime += (row.otMinutes / 60) * overtimeHourOn(pay, d) }
    if (row && row.otStatus === 'waiting') c.otWaitingMinutes += row.otAskedMinutes
  }
  c.earned = r2(earned); c.overtime = r2(overtime)
  c.advance = r2(Math.min(c.advanceOpen, c.earned + c.overtime))
  c.due = r2(c.earned + c.overtime - c.advance)
  return c
}

/** Advances not taken back yet: advances paid minus what salaries deducted. */
export function openAdvance(payments: SalaryPayment[], staffUid: string): number {
  const mine = payments.filter(p => p.staffUid === staffUid)
  return r2(Math.max(0, mine.filter(p => p.kind === 'advance').reduce((t, p) => t + p.amount, 0)
    - mine.filter(p => p.kind === 'salary').reduce((t, p) => t + p.advanceDeducted, 0)))
}

/** A half day suggested from the hours worked (under 60% of the shift). */
export const suggestsHalfDay = (workedMinutes: number, shiftHours: number) => workedMinutes > 0 && workedMinutes < shiftHours * 60 * 0.6

// ── Server ─────────────────────────────────────────────────────────────────
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message) }

export function mapPay(r: any): StaffPay {
  return {
    type: r.pay_type ?? null, amount: Number(r.pay_amount) || 0, weeklyOff: Array.isArray(r.weekly_off) ? r.weekly_off.map(Number) : [],
    shiftHours: Number(r.shift_hours) || 8, otMode: r.ot_mode ?? 'off', otRate: Number(r.ot_rate) || 0,
    offDayWork: r.off_day_work === 'overtime' ? 'overtime' : 'normal', payStart: r.pay_start ?? null, paidUntil: r.paid_until ?? null,
    createdAt: r.created_at ?? new Date().toISOString(),
  }
}
const mapDay = (r: any): StaffDay => ({
  staffUid: r.staff_auth_uid, day: r.day, status: r.status, markedBy: r.marked_by, markedAt: r.marked_at,
  otAskedMinutes: Number(r.ot_asked_minutes) || 0, otMinutes: Number(r.ot_minutes) || 0, otStatus: r.ot_status, otNote: r.ot_note ?? null, askedHalf: r.asked_half === true,
  inDistanceM: r.in_distance_m == null ? null : Number(r.in_distance_m),
})
const mapSalary = (r: any): SalaryPayment => ({
  id: r.id, staffUid: r.staff_auth_uid, kind: r.kind, from: r.period_from ?? null, to: r.period_to ?? null, amount: Number(r.amount),
  earned: r.earned == null ? null : Number(r.earned), overtime: r.overtime == null ? null : Number(r.overtime),
  advanceDeducted: Number(r.advance_deducted) || 0, summary: r.summary ?? {}, txHash: r.tx_hash ?? null, createdAt: r.created_at,
})

/** Days since `from` - the owner's (all staff) or, in staff mode, your own at that business. */
export async function listStaffDays(from: string, owner?: string): Promise<StaffDay[]> {
  let q = supabase.from('business_staff_days').select('*').gte('day', from).order('day', { ascending: false }).limit(3000)
  if (owner) q = q.eq('owner_auth_uid', owner)
  const { data, error } = await q
  fail(error)
  return (data ?? []).map(mapDay)
}
export async function listSalaryPayments(owner?: string): Promise<SalaryPayment[]> {
  let q = supabase.from('business_salary_payments').select('*').order('created_at', { ascending: false }).limit(500)
  if (owner) q = q.eq('owner_auth_uid', owner)
  const { data, error } = await q
  fail(error)
  return (data ?? []).map(mapSalary)
}
/** Staff mode: your own pay at that business. */
export async function myPayAt(owner: string): Promise<StaffPay | null> {
  const { data: u } = await supabase.auth.getUser()
  const { data, error } = await supabase.from('business_staff').select('*').eq('owner_auth_uid', owner).eq('staff_auth_uid', u.user?.id ?? '').maybeSingle()
  fail(error)
  return data ? mapPay(data) : null
}

export async function saveStaffPay(staffRowId: string, p: Pick<StaffPay, 'type' | 'amount' | 'weeklyOff' | 'shiftHours' | 'otMode' | 'otRate' | 'offDayWork' | 'payStart'>): Promise<void> {
  const { error } = await supabase.from('business_staff').update({
    pay_type: p.type, pay_amount: p.type ? p.amount : null, weekly_off: p.weeklyOff, shift_hours: p.shiftHours,
    ot_mode: p.otMode, ot_rate: p.otMode === 'off' ? null : p.otRate, off_day_work: p.offDayWork, pay_start: p.payStart,
  }).eq('id', staffRowId)
  fail(error)
}

/** Staff: mark yourself present today (also starts your shift). */
export async function markPresent(owner: string): Promise<DayStatus> {
  const pos = await new Promise<GeolocationPosition | null>(res => {
    try { navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 6000, maximumAge: 60_000 }) } catch { res(null) }
  })
  const { data, error } = await supabase.rpc('staff_mark_present', { p_owner: owner, p_lat: pos?.coords.latitude ?? null, p_lng: pos?.coords.longitude ?? null })
  fail(error)
  return (data as DayStatus) ?? 'waiting'
}
export async function askOvertime(owner: string, day: string, minutes: number, note: string): Promise<void> {
  const { error } = await supabase.rpc('staff_ask_overtime', { p_owner: owner, p_day: day, p_minutes: minutes, p_note: note || null })
  fail(error)
}
/** Staff: leaving early - ask for today as a half day. */
export async function askHalfDay(owner: string): Promise<void> {
  const { error } = await supabase.rpc('staff_ask_half_day', { p_owner: owner })
  fail(error)
}
export async function setStaffDay(staffUid: string, day: string, status: Exclude<DayStatus, 'waiting'>): Promise<void> {
  const { error } = await supabase.rpc('owner_set_staff_day', { p_staff: staffUid, p_day: day, p_status: status })
  fail(error)
}
export async function setOvertime(staffUid: string, day: string, minutes: number): Promise<void> {
  const { error } = await supabase.rpc('owner_set_overtime', { p_staff: staffUid, p_day: day, p_minutes: minutes })
  fail(error)
}
export async function recordSalaryPayment(p: { staffUid: string; kind: 'salary' | 'advance'; amount: number; calc?: SalaryCalc; txHash: string | null }): Promise<void> {
  const c = p.calc
  const { error } = await supabase.rpc('record_salary_payment', {
    p_staff: p.staffUid, p_kind: p.kind, p_amount: p.amount, p_from: c?.from ?? null, p_to: c?.to ?? null,
    p_earned: c?.earned ?? null, p_overtime: c?.overtime ?? null, p_advance_deducted: c?.advance ?? 0,
    p_summary: c ? { present: c.present, half: c.half, absent: c.absent, leave: c.leave, off: c.off, offWorked: c.offWorked, otMinutes: c.otMinutes } : {},
    p_tx: p.txHash,
  })
  fail(error)
}
/** The business's today and time zone (the owner, or its staff). */
export async function businessDay(owner: string): Promise<{ today: string; tz: string }> {
  const { data, error } = await supabase.rpc('business_day_info', { p_owner: owner })
  fail(error)
  return { today: String((data as any)?.today ?? todayIn(null)), tz: String((data as any)?.tz ?? 'UTC') }
}

/** A staff member's pay in words (the invite card and the Work page). Null when no salary is set. */
export function payTerms(pay: StaffPay | null): null | {
  amount: string; per: string; shift: string; off: string; overtime: string; starts: string | null; perDay: string | null; short: string
} {
  if (!pay || !pay.type || !(pay.amount > 0)) return null
  const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
  const per = pay.type === 'monthly' ? 'month' : pay.type === 'weekly' ? 'week' : 'day'
  const offDays = [...pay.weeklyOff].sort((a, b) => a - b).map(d => WEEKDAYS[d]).filter(Boolean)
  const off = offDays.length ? offDays.join(', ') : 'None'
  const overtime = pay.otMode === 'off' || !(pay.otRate > 0) ? 'No overtime'
    : pay.otMode === 'hourly' ? `${money(pay.otRate)} an hour` : `${pay.otRate}× per hour`
  // Normal pay for one day (monthly: a 30-day month, as the salary is worked out by the day).
  const day = pay.type === 'monthly' ? pay.amount / 30 : pay.type === 'weekly' ? pay.amount / 7 : null
  const starts = pay.payStart ? parse(pay.payStart).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null
  return {
    amount: money(pay.amount), per, shift: `${pay.shiftHours} hours a day`, off, overtime, starts,
    perDay: day ? `About ${money(r2(day))} a day` : null,
    short: [`${money(pay.amount)} / ${per}`, offDays.length ? `${offDays.join(', ')} off` : null, `${pay.shiftHours} h`].filter(Boolean).join(' · '),
  }
}
