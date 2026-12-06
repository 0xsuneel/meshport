// Staff pay, attendance with approval, overtime and salaries (29 Nov).
//
//  PayFields       - a staff member's pay (Stores & staff → Edit staff)
//  StaffToday      - staff mode: mark present, check out, half day, overtime, My pay
//  AttendanceScreen- the owner: approve days and overtime, each staff member's
//                    calendar and salary
//  SalariesCard    - Pay staff: everyone's salary, worked out from attendance
//
// Days are the business's days (its time zone); salaries come from
// lib/staffPay (calcSalary).
import { MapPinOff } from 'lucide-react'
import { distanceText, NOT_AT_SHOP_M } from '@/lib/shopExtras'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Clock, Check, X, ChevronRight, Wallet, CalendarDays, Timer } from 'lucide-react'
import { useUIStore } from '@/store'
import { supabase } from '@/lib/supabase'
import { errorText } from '@/lib/errorText'
import { ActionSheet } from '@/components/ui/ActionSheet'
import { createPortal } from 'react-dom'
import { listAttendance, checkIn, checkOut, setStaffAlerts, shiftMinutes, type Shift } from '@/lib/businessLedger'
import type { Counter } from '@/lib/businessCounters'
import type { StaffMember } from '@/lib/businessTeam'
import {
  addDays, askHalfDay, askOvertime, businessDay, calcSalary, dayDiff, hmText, listSalaryPayments, listStaffDays, markPresent, minutesByDay, myPayAt,
  openAdvance, periodStart, setOvertime, setStaffDay, shortDay, suggestsHalfDay, todayIn, weekdayOf,
  DAY_STATUS_LABEL, PAY_TYPE_LABEL, WEEKDAYS,
  type DayStatus, type OtMode, type PayType, type SalaryCalc, type SalaryPayment, type StaffDay, type StaffPay,
} from '@/lib/staffPay'
import { BusinessScreen, ListSkeleton, Skeleton } from './ui'
import { usePasscodeGate } from './passcodeGate'
import { normalizeDecimalInput } from '@/lib/decimalInput'
import { appLocale } from '@/lib/appLocale'
import { useAuthStore } from '@/store'

/** "Not at shop · 1.2 km away" when they checked in far from the pin. */
const farText = (m: number | null | undefined) => m != null && m > NOT_AT_SHOP_M ? `Not at shop · ${distanceText(m)} away` : null

const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const card = 'rounded-[20px] bg-card border border-card-border'
const label = 'block text-[13px] font-semibold text-text-secondary mb-1.5 px-0.5'
const input = 'w-full h-12 px-4 rounded-2xl bg-card border border-border text-[15px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40'

function Chip({ on, children, onClick, small }: { on: boolean; children: ReactNode; onClick: () => void; small?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={`${small ? 'h-8 px-3 text-[12.5px]' : 'h-9 px-3.5 text-[13px]'} rounded-full font-semibold border`}
      style={on ? { background: 'var(--brand)', color: '#fff', borderColor: 'transparent' } : { background: 'var(--card)', color: 'var(--text-secondary)', borderColor: 'var(--border)' }}>{children}</button>
  )
}
function Btn({ children, onClick, tone = 'brand', busy, disabled, small }: { children: ReactNode; onClick: () => void; tone?: 'brand' | 'ghost' | 'danger'; busy?: boolean; disabled?: boolean; small?: boolean }) {
  const cls = tone === 'brand' ? 'bg-brand text-white' : tone === 'danger' ? 'border border-border bg-surface text-danger' : 'border border-border bg-surface text-text-primary'
  return <button type="button" onClick={onClick} disabled={busy || disabled}
    className={`${small ? 'h-9 px-3 text-[13px] rounded-xl' : 'h-11 px-4 text-[14px] rounded-2xl'} font-bold disabled:opacity-50 active:opacity-90 ${cls}`}>{busy ? '…' : children}</button>
}

/** Status colours (a chip and the calendar). */
const STATUS_STYLE: Record<DayStatus | 'off' | 'none', { bg: string; ink: string }> = {
  present: { bg: 'var(--tile-mint)', ink: 'var(--tile-mint-ink)' },
  half: { bg: 'var(--tile-butter)', ink: 'var(--tile-butter-ink)' },
  leave: { bg: 'var(--tile-sky)', ink: 'var(--tile-sky-ink)' },
  waiting: { bg: 'color-mix(in srgb, var(--warning) 18%, transparent)', ink: 'var(--warning)' },
  absent: { bg: 'color-mix(in srgb, var(--danger) 14%, transparent)', ink: 'var(--danger)' },
  rejected: { bg: 'color-mix(in srgb, var(--danger) 14%, transparent)', ink: 'var(--danger)' },
  off: { bg: 'var(--surface)', ink: 'var(--text-muted)' },
  none: { bg: 'transparent', ink: 'var(--text-muted)' },
}
function StatusChip({ s, text }: { s: DayStatus | 'off' | 'none'; text?: string }) {
  const st = STATUS_STYLE[s]
  return <span className="text-[11px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap" style={{ background: st.bg, color: st.ink, border: s === 'none' ? '1px solid var(--border)' : undefined }}>
    {text ?? (s === 'off' ? 'Off' : s === 'none' ? 'Not marked' : DAY_STATUS_LABEL[s])}</span>
}

const payLine = (p?: StaffPay) => !p?.type ? 'Pay not set'
  : `${usd(p.amount)}/${p.type === 'monthly' ? 'month' : p.type === 'weekly' ? 'week' : 'day'}${p.weeklyOff.length ? ` · off ${p.weeklyOff.map(d => WEEKDAYS[d]).join(', ')}` : ''}`

/** The breakdown of a salary (owner and staff see the same). */
function SalaryBreakdown({ c, pay }: { c: SalaryCalc; pay: StaffPay }) {
  const row = (k: string, v: string, strong?: boolean, tone?: string) => (
    <div className={`flex justify-between ${strong ? 'pt-2 mt-1 border-t border-border font-bold text-text-primary' : ''}`}>
      <span className={strong ? '' : 'text-text-muted'}>{k}</span><span className="tabular-nums" style={tone ? { color: tone } : undefined}>{v}</span>
    </div>
  )
  const counts = [
    c.present && `Present ${c.present}`, c.half && `Half day ${c.half}`, c.absent && `Absent ${c.absent}`, c.leave && `Leave ${c.leave}`,
    c.off && `Off ${c.off}${c.offWorked ? ` (worked ${c.offWorked})` : ''}`, c.waiting && `Waiting ${c.waiting}`, c.notMarked && `Not marked ${c.notMarked}`,
  ].filter(Boolean).join(' · ')
  return (
    <div className="flex flex-col gap-1.5 text-[13.5px]">
      <p className="text-[12.5px] text-text-muted">{shortDay(c.from)} – {shortDay(c.to)} · {counts || 'No days yet'}</p>
      {row('Salary earned', usd(c.earned))}
      {pay.otMode !== 'off' && row(`Overtime ${hmText(c.otMinutes)}`, `+ ${usd(c.overtime)}`)}
      {c.advance > 0 && row('Advance taken back', `− ${usd(c.advance)}`)}
      {row('Due', usd(c.due), true)}
      {c.offUnpaid > 0 && <p className="text-[12px] text-text-muted">{c.offUnpaid} weekly off{c.offUnpaid === 1 ? '' : 's'} not paid yet - paid once there's a normal working day</p>}
      {(c.shortHalf > 0 || c.shortNone > 0) && <p className="text-[12px] text-text-muted">{[c.shortHalf && `${c.shortHalf} day${c.shortHalf === 1 ? '' : 's'} counted as half (short hours)`, c.shortNone && `${c.shortNone} day${c.shortNone === 1 ? '' : 's'} not counted (under 30 min)`].filter(Boolean).join(' · ')}</p>}
      {(c.waiting > 0 || c.otWaitingMinutes > 0) && (
        <p className="text-[12px] text-warning">{[c.waiting && `${c.waiting} day${c.waiting === 1 ? '' : 's'}`, c.otWaitingMinutes && `${hmText(c.otWaitingMinutes)} overtime`].filter(Boolean).join(' and ')} waiting for approval - not counted yet</p>
      )}
    </div>
  )
}

// ── Pay fields (invite / edit staff) ─────────────────────────────────────────
export type PayDraft = { type: PayType | null; amount: string; weeklyOff: number[]; shiftHours: string; otMode: OtMode; otRate: string; offDayWork: 'normal' | 'overtime'; payStart: string }
export const payDraftOf = (p?: StaffPay, today = todayIn(Intl.DateTimeFormat().resolvedOptions().timeZone)): PayDraft => ({
  type: p?.type ?? null, amount: p?.amount ? String(p.amount) : '', weeklyOff: p?.weeklyOff ?? [0], shiftHours: String(p?.shiftHours ?? 8),
  otMode: p?.otMode ?? 'off', otRate: p?.otRate ? String(p.otRate) : '1.5', offDayWork: p?.offDayWork ?? 'normal', payStart: p?.payStart ?? today,
})
export const payFromDraft = (d: PayDraft) => ({
  type: d.type, amount: Number(d.amount) || 0, weeklyOff: d.type === 'daily' ? [] : d.weeklyOff, shiftHours: Math.min(24, Math.max(1, Number(d.shiftHours) || 8)),
  otMode: d.otMode, otRate: Number(d.otRate) || 0, offDayWork: d.offDayWork, payStart: d.payStart || null,
})
/** What's wrong with the pay, or null. */
export const payProblem = (d: PayDraft): string | null =>
  d.type && !(Number(d.amount) > 0) ? 'Enter their pay'
    : d.type && d.otMode !== 'off' && !(Number(d.otRate) > 0) ? 'Enter the overtime rate' : null

export function PayFields({ value: d, onChange }: { value: PayDraft; onChange: (d: PayDraft) => void }) {
  const set = (p: Partial<PayDraft>) => onChange({ ...d, ...p })
  const num = (v: string) => normalizeDecimalInput(v).replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 9)
  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-border p-4">
      <div>
        <span className={label}>Pay</span>
        <div className="flex flex-wrap gap-2">
          <Chip on={!d.type} onClick={() => set({ type: null })}>Not set</Chip>
          {(['monthly', 'weekly', 'daily'] as PayType[]).map(t => <Chip key={t} on={d.type === t} onClick={() => set({ type: t })}>{PAY_TYPE_LABEL[t]}</Chip>)}
        </div>
      </div>
      {d.type && (<>
        <label className="block"><span className={label}>{d.type === 'monthly' ? 'Salary a month' : d.type === 'weekly' ? 'Salary a week' : 'Pay a day'} (USDC)</span>
          <input inputMode="decimal" value={d.amount} onChange={e => set({ amount: num(e.target.value) })} placeholder={d.type === 'daily' ? '12' : '300'} className={input} /></label>
        {d.type !== 'daily' && (
          <div><span className={label}>Weekly off <span className="font-normal text-text-muted">(paid)</span></span>
            <div className="flex flex-wrap gap-1.5">{WEEKDAYS.map((w, i) => (
              <Chip key={w} small on={d.weeklyOff.includes(i)} onClick={() => set({ weeklyOff: d.weeklyOff.includes(i) ? d.weeklyOff.filter(x => x !== i) : [...d.weeklyOff, i].sort() })}>{w}</Chip>
            ))}</div></div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className={label}>Shift hours</span>
            <input inputMode="decimal" value={d.shiftHours} onChange={e => set({ shiftHours: num(e.target.value) })} className={input} /></label>
          <label className="block"><span className={label}>Pay from</span>
            <input type="date" value={d.payStart} onChange={e => set({ payStart: e.target.value })} className={input} /></label>
        </div>
        <div><span className={label}>Overtime</span>
          <div className="flex flex-wrap gap-2">
            <Chip on={d.otMode === 'off'} onClick={() => set({ otMode: 'off' })}>Off</Chip>
            <Chip on={d.otMode === 'multiple'} onClick={() => set({ otMode: 'multiple', otRate: d.otMode === 'multiple' ? d.otRate : '1.5' })}>× hourly pay</Chip>
            <Chip on={d.otMode === 'hourly'} onClick={() => set({ otMode: 'hourly', otRate: d.otMode === 'hourly' ? d.otRate : '' })}>$ per hour</Chip>
          </div>
          {d.otMode === 'multiple' && <div className="flex gap-2 mt-2">{['1', '1.5', '2'].map(x => <Chip key={x} small on={d.otRate === x} onClick={() => set({ otRate: x })}>{x}×</Chip>)}</div>}
          {d.otMode === 'hourly' && <input inputMode="decimal" value={d.otRate} onChange={e => set({ otRate: num(e.target.value) })} placeholder="$ an hour" className={`${input} mt-2`} />}
        </div>
        {d.type !== 'daily' && d.weeklyOff.length > 0 && (
          <div><span className={label}>Work on a weekly off</span>
            <div className="flex flex-wrap gap-2">
              <Chip on={d.offDayWork === 'normal'} onClick={() => set({ offDayWork: 'normal' })}>An extra day's pay</Chip>
              {d.otMode !== 'off' && <Chip on={d.offDayWork === 'overtime'} onClick={() => set({ offDayWork: 'overtime' })}>As overtime</Chip>}
            </div></div>
        )}
        <p className="text-[12px] text-text-muted">
          {d.type === 'monthly' ? 'A day is the salary ÷ the days in that month. ' : d.type === 'weekly' ? 'A day is the salary ÷ 7. ' : ''}
          Present pays a day, half day half, absent nothing{d.type !== 'daily' ? ', leave and weekly offs are paid' : ''}. Only days and overtime you approve count.
        </p>
      </>)}
    </div>
  )
}

// ── Staff mode: today ────────────────────────────────────────────────────────
// The day as last seen per shop: Start work again (after Exit / Back) draws it
// at once and refreshes quietly - not a placeholder and then a card that grows
// (30 Nov screen recording: "elements dancing").
type TodaySeen = { info: { today: string; tz: string }; days: StaffDay[]; shifts: Shift[]; pay: StaffPay | null; slips: SalaryPayment[] }
const todaySeen = new Map<string, TodaySeen>()

export function StaffToday({ owner, counterName }: { owner: string; counterName: string | null }) {
  const toast = useUIStore(s => s.showToastMessage)
  const gate = usePasscodeGate()
  const seenKey = `${(useAuthStore.getState().walletAddress ?? '').toLowerCase()}:${owner}`
  const was = todaySeen.get(seenKey)
  const [info, setInfo] = useState<{ today: string; tz: string } | null>(was?.info ?? null)
  const [days, setDays] = useState<StaffDay[]>(was?.days ?? [])
  const [shifts, setShifts] = useState<Shift[] | null>(was?.shifts ?? null)
  const [pay, setPay] = useState<StaffPay | null>(was?.pay ?? null)
  const [slips, setSlips] = useState<SalaryPayment[]>(was?.slips ?? [])
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<'pay' | 'ot' | null>(null)
  const [ot, setOt] = useState<{ day: string; minutes: number; note: string }>({ day: '', minutes: 60, note: '' })

  const load = async () => {
    try {
      // Everything lands together (one render), so the card changes once.
      const i = await businessDay(owner)
      const [d, s, p, sl] = await Promise.all([listStaffDays(addDays(i.today, -62), owner), listAttendance(7), myPayAt(owner), listSalaryPayments(owner)])
      todaySeen.set(seenKey, { info: i, days: d, shifts: s, pay: p, slips: sl })
      setInfo(i); setDays(d); setShifts(s); setPay(p); setSlips(sl)
    } catch { setShifts(s => s ?? []) }
  }
  useEffect(() => { void load() }, [owner]) // eslint-disable-line react-hooks/exhaustive-deps

  const today = info?.today ?? ''
  const row = days.find(d => d.day === today)
  // A shift left open from an earlier day isn't "in since…": the next
  // Check in / Check out closes it at its shift's end (server).
  const open = shifts?.find(s => !s.checkOut && info && todayIn(info.tz, new Date(s.checkIn)) === today) ?? null
  const workedToday = (shifts ?? []).filter(s => info && todayIn(info.tz, new Date(s.checkIn)) === today).reduce((t, s) => t + shiftMinutes(s), 0)
  const run = async (what: () => Promise<unknown>, ok: string, bad: string) => {
    setBusy(true)
    try { await what(); toast(ok, 'success'); await load() } catch (e) { toast(errorText(e, bad), 'error') } finally { setBusy(false) }
  }
  const mark = () => gate.ask('Mark present', 'Confirm it\'s you', () => void run(() => markPresent(owner), 'Marked present - waiting for approval', 'Could not mark present'))
  const calc = pay?.type && info ? calcSalary(pay, days, today, openAdvance(slips, slips[0]?.staffUid ?? ''), undefined, minutesByDay(shifts ?? [], (shifts ?? [])[0]?.staffUid ?? days[0]?.staffUid ?? '', info.tz)) : null
  const status: DayStatus | 'none' = row ? row.status : 'none'

  // Until today's attendance is in: placeholders in the card's shape, not
  // "Start your day" that changes to "Checked in" a moment later.
  if (shifts === null) return (
    <div role="status" className="mx-5 rounded-[20px] bg-card border border-card-border px-4 py-3.5 flex flex-col gap-3" aria-busy="true" aria-label="Loading">
      <div className="flex items-center gap-3">
        <span className="flex-1 flex flex-col gap-2"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-32" /></span>
        <Skeleton className="h-10 w-32 rounded-2xl" />
      </div>
      <Skeleton className="h-9 w-24 rounded-xl" />
      {/* The "Days in … time" line, so the card is its real height already. */}
      <span className="flex flex-col gap-2.5"><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/5" /></span>
    </div>
  )

  return (
    <div className="mx-5 rounded-[20px] bg-card border border-card-border px-4 py-3.5 flex flex-col gap-3">
      {gate.sheet}
      <div className="flex items-center gap-3">
        <span className="flex-1 min-w-0">
          <span className="flex items-center gap-2 text-[12.5px] text-text-muted"><span className="truncate">{[counterName, today && `Today ${shortDay(today)}`].filter(Boolean).join(' · ')}</span>
            <StatusChip s={status} text={row?.status === 'waiting' ? (row.askedHalf ? 'Half day asked' : 'Waiting for approval') : undefined} /></span>
          <span className="block text-[15px] font-bold text-text-primary mt-0.5">
            {open ? `In since ${new Date(open.checkIn).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })} · ${hmText(shiftMinutes(open))}`
              : workedToday ? `${hmText(workedToday)} worked today` : row ? 'Checked out' : 'Start your day'}
          </span>
        </span>
        {!row || row.status === 'rejected'
          ? <Btn onClick={mark} busy={busy} disabled={!info}>Mark present</Btn>
          : open ? <Btn tone="ghost" onClick={() => void run(() => checkOut(owner), 'Checked out', 'Could not check out')} busy={busy}>Check out</Btn>
          : <Btn tone="ghost" onClick={() => void run(() => checkIn(owner), 'Checked in', 'Could not check in')} busy={busy}>Check in</Btn>}
      </div>
      <div className="flex flex-wrap gap-2">
        {row && open && !row.askedHalf && row.status !== 'half' && (
          <Btn small tone="ghost" busy={busy} onClick={() => gate.ask('Half day today', 'You check out and the owner approves', () => void run(() => askHalfDay(owner), 'Half day asked - checked out', 'Could not ask'))}>Half day today</Btn>
        )}
        {pay && pay.otMode !== 'off' && row && (
          <Btn small tone="ghost" onClick={() => { setOt({ day: today, minutes: 60, note: '' }); setSheet('ot') }}>Ask for overtime</Btn>
        )}
        <Btn small tone="ghost" onClick={() => setSheet('pay')}><span className="inline-flex items-center gap-1.5"><Wallet className="size-4" /> My pay</span></Btn>
      </div>
      {info && <p className="text-[11.5px] text-text-muted">Days in {info.tz.replace(/_/g, ' ')} time{!row ? ' · uses your location once, when your phone allows it' : ''}</p>}

      {typeof document !== 'undefined' && createPortal((<ActionSheet open={sheet === 'pay'} onClose={() => setSheet(null)} id="staff-my-pay" fixed zIndex={9991}>
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div><p className="text-base font-bold text-text-primary">My pay</p><p className="text-[13px] text-text-muted">{payLine(pay ?? undefined)}{pay?.otMode && pay.otMode !== 'off' ? ` · overtime ${pay.otMode === 'hourly' ? `${usd(pay.otRate)}/h` : `${pay.otRate}× hourly`}` : ''}</p></div>
          {calc && pay ? <div className={`${card} px-4 py-3.5`}><p className="text-[12px] font-semibold text-text-secondary mb-1">This period so far</p><SalaryBreakdown c={calc} pay={pay} /></div>
            : <p className="text-sm text-text-muted">The owner hasn't set your pay yet.</p>}
          <DayStrip days={days} from={calc?.from ?? addDays(today || todayIn(null), -13)} to={today || todayIn(null)} pay={pay} />
          <Slips slips={slips} />
        </div>
      </ActionSheet>), document.body)}

      {typeof document !== 'undefined' && createPortal((<ActionSheet open={sheet === 'ot'} onClose={() => setSheet(null)} id="staff-ask-ot" fixed zIndex={9991}>
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <p className="text-base font-bold text-text-primary">Ask for overtime</p>
          <div><span className={label}>Day</span><div className="flex flex-wrap gap-2">
            {[0, 1, 2].map(n => { const d = addDays(today || todayIn(null), -n); return <Chip key={d} on={ot.day === d} onClick={() => setOt({ ...ot, day: d })}>{n === 0 ? 'Today' : n === 1 ? 'Yesterday' : shortDay(d)}</Chip> })}
          </div></div>
          <div><span className={label}>Extra time</span><div className="flex flex-wrap gap-2">
            {[30, 60, 90, 120, 180, 240].map(m => <Chip key={m} small on={ot.minutes === m} onClick={() => setOt({ ...ot, minutes: m })}>{hmText(m)}</Chip>)}
          </div></div>
          <label className="block"><span className={label}>Why <span className="font-normal text-text-muted">(optional)</span></span>
            <input value={ot.note} maxLength={140} onChange={e => setOt({ ...ot, note: e.target.value })} placeholder="Stock count, late customers…" className={input} /></label>
          <Btn busy={busy} onClick={() => void run(async () => { await askOvertime(owner, ot.day, ot.minutes, ot.note); setSheet(null) }, 'Overtime asked - the owner approves it', 'Could not ask')}>Send to the owner</Btn>
        </div>
      </ActionSheet>), document.body)}
    </div>
  )
}

/** The period's days as small squares (staff: My pay). */
function DayStrip({ days, from, to, pay }: { days: StaffDay[]; from: string; to: string; pay: StaffPay | null }) {
  const by = new Map(days.map(d => [d.day, d]))
  const list: string[] = []
  for (let d = from; d <= to && list.length < 62; d = addDays(d, 1)) list.push(d)
  if (!list.length) return null
  return (
    <div>
      <p className="text-[12px] font-semibold text-text-secondary mb-1.5">Days</p>
      <div className="grid grid-cols-7 gap-1.5">
        {list.map(d => {
          const r = by.get(d)
          const s: DayStatus | 'off' | 'none' = r ? r.status : pay?.type !== 'daily' && pay?.weeklyOff.includes(weekdayOf(d)) ? 'off' : 'none'
          const st = STATUS_STYLE[s]
          return <span key={d} title={`${shortDay(d)} · ${s === 'off' ? 'Off' : s === 'none' ? 'Not marked' : DAY_STATUS_LABEL[s as DayStatus]}`}
            className="h-9 rounded-lg inline-flex flex-col items-center justify-center text-[11px] font-bold" style={{ background: st.bg, color: st.ink, border: s === 'none' ? '1px solid var(--border)' : undefined }}>
            {Number(d.slice(8))}{r && r.otMinutes > 0 && <span className="text-[8.5px] leading-none">+{hmText(r.otMinutes)}</span>}</span>
        })}
      </div>
    </div>
  )
}

function Slips({ slips }: { slips: SalaryPayment[] }) {
  if (!slips.length) return null
  return (
    <div>
      <p className="text-[12px] font-semibold text-text-secondary mb-1.5">Paid</p>
      <div className={`${card} divide-y divide-border`}>
        {slips.slice(0, 12).map(s => (
          <div key={s.id} className="px-4 py-3 text-[13px]">
            <div className="flex justify-between gap-2"><span className="font-semibold text-text-primary">{s.kind === 'salary' ? `Salary${s.from && s.to ? ` · ${shortDay(s.from)} – ${shortDay(s.to)}` : ''}` : 'Advance'}</span>
              <span className="font-bold tabular-nums text-text-primary">{usd(s.amount)}</span></div>
            {s.kind === 'salary' && (
              <p className="text-[12px] text-text-muted mt-0.5">{[
                s.summary.present != null && `Present ${s.summary.present}`, s.summary.half && `Half ${s.summary.half}`, s.summary.absent && `Absent ${s.summary.absent}`,
                s.summary.leave && `Leave ${s.summary.leave}`, s.overtime ? `Overtime ${hmText(s.summary.otMinutes ?? 0)} ${usd(s.overtime)}` : null,
                s.advanceDeducted ? `Advance −${usd(s.advanceDeducted)}` : null,
              ].filter(Boolean).join(' · ')}</p>
            )}
            <p className="text-[11.5px] text-text-muted">Paid {new Date(s.createdAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}</p>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Owner: Attendance ────────────────────────────────────────────────────────
export function AttendanceScreen({ open, onBack, staff, counters, onChanged, onPayStaff }: {
  open: boolean; onBack: () => void; staff: StaffMember[]; shifts?: Shift[]; counters: Counter[]; onChanged: () => void
  /** Pay staff (salaries are worked out there). */
  onPayStaff?: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const active = staff.filter(s => s.status === 'active' && s.authUid)
  const [info, setInfo] = useState<{ today: string; tz: string } | null>(null)
  const [days, setDays] = useState<StaffDay[] | null>(null)
  const [shifts, setShifts] = useState<Shift[]>([])
  const [slips, setSlips] = useState<SalaryPayment[]>([])
  const [one, setOne] = useState<string | null>(null)
  const [edit, setEdit] = useState<{ uid: string; day: string } | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = async () => {
    try {
      const { data } = await supabase.auth.getUser()
      const i = await businessDay(data.user?.id ?? ''); setInfo(i)
      const earliest = active.reduce((m, s) => s.pay ? (periodStart(s.pay) < m ? periodStart(s.pay) : m) : m, addDays(i.today, -40))
      const from = dayDiff(earliest, i.today) > 400 ? addDays(i.today, -400) : earliest
      const [d, sh, sl] = await Promise.all([listStaffDays(from), listAttendance(Math.max(40, dayDiff(from, i.today) + 1)), listSalaryPayments()])
      setDays(d); setShifts(sh); setSlips(sl)
    } catch (e) { setDays(d => d ?? []); toast(errorText(e, 'Could not load attendance'), 'error') }
  }
  useEffect(() => { if (open) void load(); else { setOne(null); setEdit(null) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const today = info?.today ?? ''
  const tz = info?.tz ?? 'UTC'
  const nameOf = (uid: string) => `${active.find(s => s.authUid === uid)?.username ?? 'staff'}.arc`
  const dayOf = (uid: string, day: string) => (days ?? []).find(d => d.staffUid === uid && d.day === day)
  const worked = (uid: string, day: string) => shifts.filter(s => s.staffUid === uid && todayIn(tz, new Date(s.checkIn)) === day).reduce((t, s) => t + (s.checkOut || day === today ? shiftMinutes(s) : 0), 0)
  // Times in the business's own time zone ("9:02 AM").
  const clock = (iso: string) => { try { return new Date(iso).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit', timeZone: tz }) } catch { return new Date(iso).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' }) } }
  const counterOf = (uid: string) => counters.find(c => c.staffUids.includes(uid))?.name ?? null
  const payOf = (uid: string) => active.find(s => s.authUid === uid)?.pay
  const openDay = (uid: string, day: string) => { const p = payOf(uid); return day <= today && (!p?.paidUntil || day > p.paidUntil) }

  const act = async (key: string, what: () => Promise<void>, ok: string) => {
    setBusy(key)
    try { await what(); toast(ok, 'success'); await load() } catch (e) { toast(errorText(e, 'Could not save'), 'error') } finally { setBusy(null) }
  }
  // Waiting: days marked by staff and overtime asked, in the open periods.
  const waiting = (days ?? []).filter(d => active.some(s => s.authUid === d.staffUid) && openDay(d.staffUid, d.day) && (d.status === 'waiting' || d.otStatus === 'waiting'))
  const todayStatus = (uid: string): DayStatus | 'off' | 'none' => {
    const r = dayOf(uid, today); if (r) return r.status
    const p = payOf(uid); return p?.type !== 'daily' && p?.weeklyOff.includes(weekdayOf(today)) ? 'off' : 'none'
  }
  const present = active.filter(s => ['present', 'half'].includes(todayStatus(s.authUid!))).length

  const oneStaff = one ? active.find(s => s.authUid === one) : null
  const oneCalc = oneStaff?.pay?.type && info ? calcSalary(oneStaff.pay, (days ?? []).filter(d => d.staffUid === one), today, openAdvance(slips, one!), undefined, minutesByDay(shifts, one!, tz)) : null
  const editRow = edit ? dayOf(edit.uid, edit.day) : undefined

  return (
    <BusinessScreen open={open} title={oneStaff ? `${oneStaff.username}.arc` : 'Attendance'} onBack={oneStaff ? () => setOne(null) : onBack} step={oneStaff ? 'one' : ''}>
      {!oneStaff ? (
      <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
        <div className={`${card} grid grid-cols-3 px-4 py-3.5`}>
          <div><p className="text-[12px] text-text-muted">Present</p>{days === null ? <Skeleton className="h-7 w-8 mt-1" /> : <p className="text-[22px] font-extrabold">{present}</p>}</div>
          <div><p className="text-[12px] text-text-muted">Waiting</p>{days === null ? <Skeleton className="h-7 w-8 mt-1" /> : <p className="text-[22px] font-extrabold" style={waiting.length ? { color: 'var(--warning)' } : undefined}>{waiting.length}</p>}</div>
          <div className="text-right"><p className="text-[12px] text-text-muted">Staff</p>{days === null ? <Skeleton className="h-7 w-8 mt-1 ml-auto" /> : <p className="text-[22px] font-extrabold">{active.length}</p>}</div>
        </div>
        {/* Still loading the days: placeholder rows, not "No staff yet". */}
        {days === null ? <ListSkeleton rows={Math.max(2, Math.min(active.length, 4))} /> : active.length === 0 ? (
          <div className={`${card} px-6 py-8 text-center`}>
            <span className="inline-flex size-11 items-center justify-center rounded-2xl bg-surface border border-border mb-3"><Clock className="size-5 text-text-muted" /></span>
            <p className="text-sm font-medium text-text-secondary">No staff yet</p>
            <p className="text-xs text-text-muted mt-1">Invite staff in Stores &amp; staff - they mark themselves present from their own phone</p>
          </div>
        ) : (<>
          {waiting.length > 0 && (<>
            <p className="text-[13px] font-semibold text-text-secondary px-0.5">Waiting for you</p>
            <div className={`${card} overflow-hidden divide-y divide-border`}>
              {waiting.map(d => {
                const w = worked(d.staffUid, d.day), p = payOf(d.staffUid)
                const half = d.askedHalf || (!!p && d.day < today && suggestsHalfDay(w, p.shiftHours))
                const k = `${d.staffUid}${d.day}`
                return (
                  <div key={k} className="px-4 py-3 flex flex-col gap-2">
                    <div className="flex items-center gap-2"><span className="flex-1 min-w-0"><span className="block text-[14.5px] font-semibold truncate">{nameOf(d.staffUid)}</span>
                      <span className="block text-[12px] text-text-muted truncate">{[d.day === today ? 'Today' : shortDay(d.day), d.status === 'waiting' && `marked ${new Date(d.markedAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit', timeZone: tz })}`, w > 0 && `worked ${hmText(w)}`, d.askedHalf && 'asked for a half day'].filter(Boolean).join(' · ')}</span>
                      {farText(d.inDistanceM) && <span className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-warning"><MapPinOff className="size-3.5" />{farText(d.inDistanceM)}</span>}</span>
                      {d.status === 'waiting' ? <StatusChip s="waiting" /> : <StatusChip s={d.status} />}</div>
                    {d.status === 'waiting' && (
                      <div className="flex flex-wrap gap-2">
                        <Btn small busy={busy === k + 'p'} onClick={() => void act(k + 'p', () => setStaffDay(d.staffUid, d.day, half ? 'half' : 'present'), half ? 'Approved as a half day' : 'Approved')}>
                          <span className="inline-flex items-center gap-1"><Check className="size-4" /> {half ? 'Approve half day' : 'Approve'}</span></Btn>
                        <Btn small tone="ghost" busy={busy === k + 'h'} onClick={() => void act(k + 'h', () => setStaffDay(d.staffUid, d.day, half ? 'present' : 'half'), 'Saved')}>{half ? 'Full day' : 'Half day'}</Btn>
                        <Btn small tone="danger" busy={busy === k + 'r'} onClick={() => void act(k + 'r', () => setStaffDay(d.staffUid, d.day, 'rejected'), 'Not approved')}><span className="inline-flex items-center gap-1"><X className="size-4" /> Reject</span></Btn>
                      </div>
                    )}
                    {d.otStatus === 'waiting' && (
                      <div className="rounded-xl bg-surface px-3 py-2 flex flex-col gap-2">
                        <p className="text-[13px]"><Timer className="inline size-4 mr-1 text-brand-text" />{hmText(d.otAskedMinutes)} overtime{d.otNote ? ` · ${d.otNote}` : ''}</p>
                        <div className="flex flex-wrap gap-2">
                          <Btn small busy={busy === k + 'o'} onClick={() => void act(k + 'o', () => setOvertime(d.staffUid, d.day, d.otAskedMinutes), 'Overtime approved')}>Approve {hmText(d.otAskedMinutes)}</Btn>
                          <Btn small tone="ghost" onClick={() => setEdit({ uid: d.staffUid, day: d.day })}>Change</Btn>
                          <Btn small tone="danger" busy={busy === k + 'x'} onClick={() => void act(k + 'x', () => setOvertime(d.staffUid, d.day, 0), 'Overtime not approved')}>Reject</Btn>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </>)}
          <p className="text-[13px] font-semibold text-text-secondary px-0.5 mt-1">Today{info ? ` · ${shortDay(today)}` : ''}</p>
          <div className={`${card} overflow-hidden divide-y divide-border`}>
            {active.map(s => {
              const uid = s.authUid!, st = todayStatus(uid), w = worked(uid, today), openShift = shifts.find(x => x.staffUid === uid && !x.checkOut && todayIn(tz, new Date(x.checkIn)) === today)
              return (
                <button key={s.id} type="button" onClick={() => setOne(uid)} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">
                  <span className="flex-1 min-w-0"><span className="block text-[14.5px] font-semibold truncate">{s.username}.arc</span>
                    <span className="block text-[12px] text-text-muted truncate">{[counterOf(uid), openShift ? `in since ${clock(openShift.checkIn)}` : w ? `${hmText(w)} today` : null, payLine(s.pay)].filter(Boolean).join(' · ')}</span></span>
                  <StatusChip s={st} />
                  <ChevronRight className="size-4 text-text-muted shrink-0" />
                </button>
              )
            })}
          </div>
          {onPayStaff && <Btn tone="ghost" onClick={onPayStaff}><span className="inline-flex items-center gap-1.5"><Wallet className="size-4" /> Salaries in Pay staff</span></Btn>}
          <p className="text-[13px] font-semibold text-text-secondary px-0.5 mt-1">Payment alerts for staff</p>
          <div className={`${card} overflow-hidden divide-y divide-border`}>
            {active.map(s => (
              <div key={s.id} className="flex items-center gap-3 px-4 py-3">
                <span className="flex-1 min-w-0"><span className="block text-[14.5px] font-semibold truncate">{s.username}.arc</span>
                  <span className="block text-[12px] text-text-muted truncate">{counterOf(s.authUid!) ? `Payments at ${counterOf(s.authUid!)}` : 'Add them to a counter first'}</span></span>
                <button type="button" role="switch" aria-checked={!!s.paymentAlerts} aria-label={`Payment alerts for ${s.username}`} disabled={!counterOf(s.authUid!)}
                  onClick={() => void setStaffAlerts(s.id, !s.paymentAlerts).then(onChanged, e => toast(errorText(e, 'Could not change alerts'), 'error'))}
                  className="relative inline-flex items-center h-7 w-12 rounded-full shrink-0 disabled:opacity-40" style={{ background: s.paymentAlerts ? 'var(--brand)' : 'var(--border)' }}>
                  <span className="absolute size-5 rounded-full bg-white shadow transition-transform" style={{ transform: `translateX(${s.paymentAlerts ? 24 : 4}px)` }} />
                </button>
              </div>
            ))}
          </div>
          {info && <p className="text-[11.5px] text-text-muted px-0.5">Days in {tz.replace(/_/g, ' ')} time</p>}
        </>)}
      </div>
      ) : (
      <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
        <div className={`${card} px-4 py-3.5`}>
          <p className="text-[13px] text-text-muted">{payLine(oneStaff.pay)}{oneStaff.pay?.otMode && oneStaff.pay.otMode !== 'off' ? ` · overtime ${oneStaff.pay.otMode === 'hourly' ? `${usd(oneStaff.pay.otRate)}/h` : `${oneStaff.pay.otRate}×`}` : ''}</p>
          {oneCalc && oneStaff.pay ? <div className="mt-2"><SalaryBreakdown c={oneCalc} pay={oneStaff.pay} /></div>
            : <p className="text-[13px] text-text-secondary mt-1">Set their pay in Stores &amp; staff → Staff → Edit, and their salary is worked out here.</p>}
          {oneCalc && onPayStaff && <div className="mt-3"><Btn onClick={onPayStaff}>Pay salary · {usd(oneCalc.due)}</Btn></div>}
        </div>
        <p className="text-[13px] font-semibold text-text-secondary px-0.5 inline-flex items-center gap-1.5"><CalendarDays className="size-4" /> Days · tap one to change it</p>
        <CalendarGrid from={oneCalc?.from ?? addDays(today || todayIn(null), -27)} to={today || todayIn(null)} days={(days ?? []).filter(d => d.staffUid === one)} pay={oneStaff.pay}
          worked={d => worked(one!, d)} onDay={d => { if (openDay(one!, d)) setEdit({ uid: one!, day: d }); else toast('That day is in a paid salary', 'info') }} />
        <CheckTimes shifts={shifts.filter(x => x.staffUid === one)} dayOf={iso => todayIn(tz, new Date(iso))} today={today} clock={clock} counterName={id => counters.find(c => c.id === id)?.name ?? null} />
        <Slips slips={slips.filter(s => s.staffUid === one)} />
      </div>
      )}

      <ActionSheet open={!!edit} onClose={() => setEdit(null)} id="owner-staff-day">
        {edit && (
          <DayEditor key={`${edit.uid}${edit.day}`} title={`${nameOf(edit.uid)} · ${edit.day === today ? 'Today' : shortDay(edit.day)}`} row={editRow}
            worked={worked(edit.uid, edit.day)} pay={payOf(edit.uid)} busy={!!busy}
            onStatus={st => void act('ed', () => setStaffDay(edit.uid, edit.day, st), 'Saved')}
            onOvertime={m => void act('eo', () => setOvertime(edit.uid, edit.day, m), m ? 'Overtime saved' : 'No overtime')} />
        )}
      </ActionSheet>
    </BusinessScreen>
  )
}

/** Owner: when a staff member checked in and out, newest first (by day). */
function CheckTimes({ shifts, dayOf, today, clock, counterName }: { shifts: Shift[]; dayOf: (iso: string) => string; today: string; clock: (iso: string) => string; counterName: (id: string) => string | null }) {
  const [all, setAll] = useState(false)
  const byDay = new Map<string, Shift[]>()
  for (const s of [...shifts].sort((a, b) => Date.parse(b.checkIn) - Date.parse(a.checkIn))) {
    const d = dayOf(s.checkIn); byDay.set(d, [...(byDay.get(d) ?? []), s])
  }
  const list = [...byDay.entries()]
  const shown = all ? list : list.slice(0, 7)
  return (<>
    <p className="text-[13px] font-semibold text-text-secondary px-0.5 inline-flex items-center gap-1.5 mt-1"><Clock className="size-4" /> Check-in &amp; out</p>
    <div className="rounded-[20px] bg-card border border-card-border overflow-hidden divide-y divide-border">
      {list.length === 0 ? <p className="px-4 py-3.5 text-[13px] text-text-muted">No check-ins yet. They show here when this person marks present and checks out.</p>
        : shown.map(([d, ss]) => {
          const total = ss.reduce((t, s) => t + (s.checkOut || d === today ? shiftMinutes(s) : 0), 0)
          return (
            <div key={d} className="px-4 py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[14px] font-semibold text-text-primary">{d === today ? 'Today' : shortDay(d)}</span>
                <span className="text-[12.5px] font-semibold tabular-nums text-text-secondary">{d === today && ss.some(s => !s.checkOut) ? 'Working now' : hmText(total)}</span>
              </div>
              {[...ss].reverse().map(s => (
                <p key={s.id} className="text-[12.5px] text-text-muted tabular-nums mt-0.5">
                  In {clock(s.checkIn)} · {s.autoClosed ? `No check-out · counted as ${hmText(shiftMinutes(s))}` : s.checkOut ? `Out ${clock(s.checkOut)} · ${hmText(shiftMinutes(s))}` : d === today ? 'not checked out yet' : 'no check-out'}{s.counterId && counterName(s.counterId) ? ` · ${counterName(s.counterId)}` : ''}{farText(s.inDistanceM) ? <span className="font-semibold text-warning"> · {farText(s.inDistanceM)}</span> : null}
                </p>
              ))}
            </div>
          )
        })}
      {list.length > 7 && <button type="button" onClick={() => setAll(v => !v)} className="w-full px-4 py-3 text-[13px] font-semibold text-brand-text text-left">{all ? 'Show less' : `Show all ${list.length} days`}</button>}
    </div>
  </>)
}

function CalendarGrid({ from, to, days, pay, worked, onDay }: { from: string; to: string; days: StaffDay[]; pay?: StaffPay; worked: (d: string) => number; onDay: (d: string) => void }) {
  const by = new Map(days.map(d => [d.day, d]))
  const list: string[] = []
  for (let d = from; d <= to && list.length < 70; d = addDays(d, 1)) list.push(d)
  const lead = list.length ? weekdayOf(list[0]) : 0
  return (
    <div className={`${card} p-3`}>
      <div className="grid grid-cols-7 gap-1.5 mb-1.5">{WEEKDAYS.map(w => <span key={w} className="text-center text-[10.5px] font-semibold text-text-muted">{w[0]}</span>)}</div>
      <div className="grid grid-cols-7 gap-1.5">
        {Array.from({ length: lead }, (_, i) => <span key={`l${i}`} />)}
        {list.map(d => {
          const r = by.get(d)
          const s: DayStatus | 'off' | 'none' = r ? r.status : pay?.type !== 'daily' && pay?.weeklyOff.includes(weekdayOf(d)) ? 'off' : 'none'
          const st = STATUS_STYLE[s], w = worked(d)
          return (
            <button key={d} type="button" onClick={() => onDay(d)} aria-label={`${shortDay(d)}: ${s === 'off' ? 'off' : s === 'none' ? 'not marked' : DAY_STATUS_LABEL[s as DayStatus]}`}
              className="h-11 rounded-lg flex flex-col items-center justify-center text-[12px] font-bold active:opacity-80"
              style={{ background: st.bg, color: st.ink, border: s === 'none' ? '1px solid var(--border)' : undefined }}>
              {Number(d.slice(8))}
              <span className="text-[8.5px] leading-none font-semibold">{r && r.otMinutes > 0 ? `+${hmText(r.otMinutes)}` : w ? hmText(w) : ''}</span>
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap gap-1.5 mt-3">
        {(['present', 'half', 'leave', 'absent', 'waiting', 'off'] as const).map(s => <StatusChip key={s} s={s} />)}
      </div>
    </div>
  )
}

function DayEditor({ title, row, worked, pay, busy, onStatus, onOvertime }: {
  title: string; row?: StaffDay; worked: number; pay?: StaffPay; busy: boolean
  onStatus: (s: Exclude<DayStatus, 'waiting'>) => void; onOvertime: (minutes: number) => void
}) {
  const [mins, setMins] = useState(row?.otMinutes || row?.otAskedMinutes || 60)
  const suggest = pay && suggestsHalfDay(worked, pay.shiftHours)
  return (
    <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
      <div><p className="text-base font-bold text-text-primary">{title}</p>
        <p className="text-[13px] text-text-muted">{[row ? `Now: ${DAY_STATUS_LABEL[row.status]}` : 'Not marked', worked ? `worked ${hmText(worked)}` : null, suggest ? 'under 60% of the shift - a half day?' : null].filter(Boolean).join(' · ')}</p></div>
      <div className="grid grid-cols-2 gap-2">
        {(['present', 'half', 'absent', 'leave'] as const).map(s => (
          <Btn key={s} tone={row?.status === s ? 'brand' : 'ghost'} busy={busy} onClick={() => onStatus(s)}>{DAY_STATUS_LABEL[s]}</Btn>
        ))}
      </div>
      {pay && pay.otMode !== 'off' && (
        <div className="flex flex-col gap-2">
          <span className={label}>Overtime</span>
          <div className="flex flex-wrap gap-2">{[30, 60, 90, 120, 180, 240, 300].map(m => <Chip key={m} small on={mins === m} onClick={() => setMins(m)}>{hmText(m)}</Chip>)}</div>
          <div className="grid grid-cols-2 gap-2">
            <Btn busy={busy} onClick={() => onOvertime(mins)}>Save {hmText(mins)}</Btn>
            <Btn tone="ghost" busy={busy} onClick={() => onOvertime(0)}>No overtime</Btn>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Pay staff: salaries from attendance ──────────────────────────────────────
export type SalaryRunRow = { staffUid: string; username: string; amount: number; kind: 'salary' | 'advance'; calc?: SalaryCalc; label: string }

/** Everyone with a pay: what's due now. Pay all (or one) - or an advance. */
export function SalariesCard({ open, onPay, staff }: { open: boolean; onPay: (rows: SalaryRunRow[]) => void; staff: StaffMember[] }) {
  const [info, setInfo] = useState<{ today: string; tz: string } | null>(null)
  const [days, setDays] = useState<StaffDay[] | null>(null)
  const [slips, setSlips] = useState<SalaryPayment[]>([])
  const [shifts, setShifts] = useState<Shift[]>([])
  const paid = useMemo(() => staff.filter(s => s.status === 'active' && s.authUid && s.pay?.type && s.pay.amount > 0), [staff])
  useEffect(() => {
    if (!open || !paid.length) return
    let live = true
    void (async () => {
      try {
        const { data } = await supabase.auth.getUser()
        const i = await businessDay(data.user?.id ?? '')
        const from = paid.reduce((m, s) => periodStart(s.pay!) < m ? periodStart(s.pay!) : m, i.today)
        const since = dayDiff(from, i.today) > 400 ? addDays(i.today, -400) : from
        const [d, sl, sh] = await Promise.all([listStaffDays(since), listSalaryPayments(), listAttendance(dayDiff(since, i.today) + 2).catch(() => [] as Shift[])])
        if (live) { setInfo(i); setDays(d); setSlips(sl); setShifts(sh) }
      } catch { if (live) setDays([]) }
    })()
    return () => { live = false }
  }, [open, paid])
  if (!paid.length) return null
  const rows = info && days ? paid.map(s => {
    const c = calcSalary(s.pay!, days.filter(d => d.staffUid === s.authUid), info.today, openAdvance(slips, s.authUid!), undefined, minutesByDay(shifts, s.authUid!, info.tz))
    return { s, c }
  }) : null
  const due = rows?.filter(r => r.c.due > 0) ?? []
  const row = (s: StaffMember, c: SalaryCalc): SalaryRunRow => ({ staffUid: s.authUid!, username: s.username, amount: c.due, kind: 'salary', calc: c, label: `Salary ${shortDay(c.from)} – ${shortDay(c.to)}` })
  return (
    <div>
      <p className="text-xs font-semibold text-text-secondary mb-2">Salaries · from attendance</p>
      <div className="rounded-2xl bg-card soft-card divide-y divide-border">
        {!rows ? <div role="status" className="px-3.5 py-2" aria-busy="true" aria-label="Working out salaries">{paid.slice(0, 3).map(s => (
          <div key={s.id} className="flex items-center gap-3 py-2.5"><span className="flex-1 flex flex-col gap-2"><Skeleton className="h-3.5 w-28" /><Skeleton className="h-3 w-40" /></span><Skeleton className="h-4 w-14" /></div>
        ))}</div> : rows.map(({ s, c }) => (
          <div key={s.id} className="flex items-center gap-3 px-3.5 py-3">
            <span className="flex-1 min-w-0">
              <span className="block text-[14px] font-semibold text-text-primary truncate">{s.username}.arc</span>
              <span className="block text-xs text-text-muted truncate">{shortDay(c.from)} – {shortDay(c.to)} · {[c.present + c.half / 2 + c.leave + c.off ? `${c.present + c.half / 2 + c.leave + c.off} paid days` : null, c.otMinutes ? `OT ${hmText(c.otMinutes)}` : null, c.advance ? `advance −${usd(c.advance)}` : null, c.waiting ? `${c.waiting} waiting` : null].filter(Boolean).join(' · ') || 'nothing yet'}</span>
            </span>
            <span className="shrink-0 text-[14px] font-semibold tabular-nums text-text-primary">{usd(c.due)}</span>
            <div className="shrink-0 flex flex-col gap-1">
              <button type="button" disabled={!(c.due > 0)} onClick={() => onPay([row(s, c)])}
                className="min-h-[30px] px-3 rounded-xl bg-brand text-white text-[12px] font-semibold disabled:opacity-40">Pay</button>
              <button type="button" onClick={() => onPay([{ staffUid: s.authUid!, username: s.username, amount: 0, kind: 'advance', label: 'Advance' }])}
                className="min-h-[26px] px-2 rounded-lg text-[11.5px] font-semibold text-brand-text">Advance</button>
            </div>
          </div>
        ))}
      </div>
      {due.length > 1 && (
        <button type="button" onClick={() => onPay(due.map(({ s, c }) => row(s, c)))}
          className="mt-2 w-full min-h-[44px] rounded-2xl bg-brand text-white text-[14px] font-bold">Pay all salaries · {usd(due.reduce((t, r) => t + r.c.due, 0))}</button>
      )}
      <p className="text-[11.5px] text-text-muted mt-1.5 px-0.5">Only approved days and overtime count. After a salary is paid, the next period starts the next day{info ? ` (${info.tz.replace(/_/g, ' ')} time)` : ''}.</p>
    </div>
  )
}
