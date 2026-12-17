/**
 * BizPaymentsView - a business account's Payments tab (27 Nov): every
 * payment, named by who paid and how it was collected - never by an order
 * number. Tabs by how it came in (All · Shop QR · Charges · Bills), filters
 * (date, counter/store, staff, paid via), search, and the totals for what's
 * shown. Bills keep their number: a bill is a document.
 */
import { smallUsd } from '@/lib/merchantPay'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Search, X, ChevronDown, Download, CreditCard, ClipboardList } from 'lucide-react'
import type { Payment, PaymentViaKind } from './types'
import { PaymentRow } from './OverviewView'
import { Skeleton } from './primitives'
import { appLocale } from '@/lib/appLocale'

type Tab = 'all' | 'shop' | 'charge' | 'bill' | 'link'
const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'shop', label: 'Shop QR' }, { id: 'charge', label: 'Charges' }, { id: 'bill', label: 'Bills' }, { id: 'link', label: 'Links' },
]
const tabOf = (k: PaymentViaKind | undefined): Tab | null => k === 'shop' ? 'shop' : k === 'charge' ? 'charge' : k === 'bill' ? 'bill' : k === 'link' ? 'link' : null

export type DateRange = 'today' | 'yesterday' | 'week' | 'month' | 'all'
const DATES: { id: DateRange; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: 'week', label: 'Last 7 days' },
  { id: 'month', label: 'Last 30 days' }, { id: 'all', label: 'All time' },
]
/** ?date=… on /biz/payments → the date chip's first pick. Payments opens on
 *  All time (6 Dec 2026) - newest first by day, like a wallet's history - so
 *  a quiet day never looks like missing money; Home's tiles ask for a day. */
export function paymentsDateParam(v: string | null | undefined): DateRange {
  return DATES.some(d => d.id === v) ? v as DateRange : 'all'
}
const PAGE = 60
const startOfDay = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime() }
function inRange(iso: string, r: DateRange): boolean {
  if (r === 'all') return true
  const t = Date.parse(iso), today = startOfDay(new Date()), day = 86_400_000
  if (r === 'today') return t >= today
  if (r === 'yesterday') return t >= today - day && t < today
  return t >= today - (r === 'week' ? 6 : 29) * day
}
const dayLabel = (iso: string) => {
  const t = startOfDay(new Date(iso)), today = startOfDay(new Date())
  if (t === today) return 'Today'
  if (t === today - 86_400_000) return 'Yesterday'
  return new Date(iso).toLocaleDateString(appLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
}
const num = (s: string) => Number(s.replace(/[^0-9.-]/g, '')) || 0
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** A filter chip with a native picker over it (the phone's own list). */
function PickChip({ label, value, options, onChange }: { label: string; value: string; options: { id: string; label: string }[]; onChange: (v: string) => void }) {
  const on = value !== ''
  const shown = options.find(o => o.id === value)?.label
  return (
    <label className="relative shrink-0 inline-flex items-center gap-1 h-9 px-3.5 rounded-full border text-[13px] font-semibold whitespace-nowrap"
      style={on ? { borderColor: 'var(--brand-text)', color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 10%, transparent)' } : { borderColor: 'var(--border)', background: 'var(--card)', color: 'var(--text-primary)' }}>
      {shown ?? label} <ChevronDown className="size-3.5" />
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} className="absolute inset-x-0 -inset-y-1 opacity-0 cursor-pointer">
        {options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </select>
    </label>
  )
}

export interface BizPaymentsViewProps {
  loading: boolean
  payments: Payment[]
  onPayment: (p: Payment) => void
  /** Refunded so far per payment id (pre-formatted is on the row; this is the number). */
  refundedOf: (id: string) => number
  /** Open charges and bills waiting to be paid (opens that list). */
  openOrders?: { count: number; onOpen: () => void }
  onDownload?: () => void
  /** Shown as the date chip's first pick. */
  initialDate?: DateRange
  /** A counter or store picked to start with (from a counter's page). */
  initialStore?: string
  header?: ReactNode
}

export function BizPaymentsView({ loading, payments, onPayment, refundedOf, openOrders, onDownload, initialDate = 'all', initialStore = '', header }: BizPaymentsViewProps) {
  const [tab, setTab] = useState<Tab>('all')
  const [date, setDate] = useState<DateRange>(initialStore ? 'all' : initialDate)
  const [store, setStore] = useState(initialStore)
  const [staff, setStaff] = useState('')
  const [via, setVia] = useState('')
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  // A long history shows 60 at a time ("Show more" under the list).
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => { setLimit(PAGE) }, [tab, date, store, staff, via, q])

  const stores = useMemo(() => [...new Set(payments.map(p => p.store).filter(Boolean) as string[])], [payments])
  const staffList = useMemo(() => [...new Set(payments.map(p => p.staff).filter(Boolean) as string[])], [payments])
  const chains = useMemo(() => [...new Set(payments.map(p => p.chainLabel))], [payments])

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    return payments.filter(p => (tab === 'all' || tabOf(p.via?.kind) === tab)
      && inRange(p.time, date)
      && (!store || p.store === store)
      && (!staff || (staff === '_owner' ? !p.staff : p.staff === staff))
      && (!via || p.chainLabel === via)
      && (!needle || [p.from, p.wallet, p.via?.tag, p.via?.detail, p.reference, p.amount].some(x => x && String(x).toLowerCase().includes(needle))))
  }, [payments, tab, date, store, staff, via, q])

  // Received (everything that came in) − Refunded − payment charges = Net.
  // A part refund counts once, in Refunded (Received used to leave out
  // fully refunded payments but keep part-refunded ones whole, and Net
  // didn't take refunds off, so it didn't match Home's total).
  // The owner's own transfers between chains are listed but never received money.
  const counted = shown.filter(p => !p.own)
  const total = counted.reduce((t, p) => t + num(p.amount), 0)
  const refunded = Math.min(total, counted.reduce((t, p) => t + refundedOf(p.id), 0))
  // Payment charges: what MeshPort kept, less what came back on refunds.
  const charges = counted.reduce((t, p) => t + Math.max(0, (p.charges ?? 0) - (p.chargesReturned ?? 0)), 0)
  const net = Math.max(0, total - refunded - charges)
  const filtered = tab !== 'all' || date !== 'all' || !!store || !!staff || !!via || !!q.trim()
  const clearFilters = () => { setTab('all'); setDate('all'); setStore(''); setStaff(''); setVia(''); setQ(''); setSearching(false) }
  const groups = useMemo(() => {
    const m = new Map<string, Payment[]>()
    for (const p of shown.slice(0, limit)) { const k = dayLabel(p.time); m.set(k, [...(m.get(k) ?? []), p]) }
    return [...m.entries()]
  }, [shown, limit])

  return (
    <div className="flex flex-col pb-6">
      {header}
      {/* How it came in */}
      <div className="flex gap-5 px-5 border-b border-border overflow-x-auto no-scrollbar" role="tablist" aria-label="How it was collected">
        {TABS.map(t => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className="shrink-0 py-2.5 text-[14px] font-bold"
            style={{ color: tab === t.id ? 'var(--text-primary)' : 'var(--text-muted)', borderBottom: `2.5px solid ${tab === t.id ? 'var(--brand)' : 'transparent'}` }}>
            {t.label}
          </button>
        ))}
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 px-4 pt-2 pb-1 overflow-x-auto no-scrollbar">
        {/* Search first: at the end of a long chip row it scrolled off screen. */}
        <button type="button" aria-label="Search payments" onClick={() => setSearching(s => !s)}
          className="shrink-0 size-9 inline-flex items-center justify-center rounded-full border border-border bg-card text-text-secondary">
          {searching ? <X className="size-4" /> : <Search className="size-4" />}
        </button>
        <PickChip label="Date" value={date} options={DATES} onChange={v => setDate(v as DateRange)} />
        {stores.length > 0 && <PickChip label="Counter" value={store} options={[{ id: '', label: 'All counters' }, ...stores.map(s => ({ id: s, label: s }))]} onChange={setStore} />}
        {staffList.length > 0 && <PickChip label="Staff" value={staff} options={[{ id: '', label: 'Everyone' }, { id: '_owner', label: 'You' }, ...staffList.map(s => ({ id: s, label: s }))]} onChange={setStaff} />}
        {chains.length > 1 && <PickChip label="Paid via" value={via} options={[{ id: '', label: 'Any network' }, ...chains.map(c => ({ id: c, label: c }))]} onChange={setVia} />}
      </div>
      {searching && (
        <div className="px-4 pt-2">
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search name, wallet, what it was for, reference"
            aria-label="Search payments" className="w-full h-11 px-4 rounded-2xl bg-card border border-border text-[14px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40" />
        </div>
      )}

      {/* Totals for what's shown */}
      <div className="mx-4 mt-3 rounded-[20px] bg-card border border-card-border px-4 py-3 grid grid-cols-3 gap-2">
        <div><p className="text-[17px] font-bold tabular-nums text-text-primary">{loading ? '–' : counted.length}</p><p className="text-[12px] text-text-muted">Payments</p></div>
        <div className="text-center"><p className="text-[17px] font-bold tabular-nums text-text-primary">{loading ? '–' : usd(total)}</p><p className="text-[12px] text-text-muted">Received</p></div>
        <div className="text-right"><p className="text-[17px] font-bold tabular-nums text-text-primary">{loading ? '–' : usd(refunded)}</p><p className="text-[12px] text-text-muted">Refunded</p></div>
        {!loading && (charges > 0 || refunded > 0) && (
          <p className="col-span-3 pt-2 mt-1 border-t border-border text-[13px] text-text-muted tabular-nums">
            {charges > 0 && <>Payment charges −{smallUsd(charges)} · </>}<b className="text-text-primary">Net {usd(net)}</b>
          </p>
        )}
      </div>

      {(openOrders && openOrders.count > 0) || onDownload ? (
        <div className="flex items-center justify-between px-5 pt-2.5">
          {openOrders && openOrders.count > 0
            ? <button type="button" onClick={openOrders.onOpen} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-brand-text"><ClipboardList className="size-4" /> {openOrders.count} waiting to be paid ›</button>
            : <span />}
          {onDownload && <button type="button" onClick={onDownload} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-brand-text"><Download className="size-4" /> Download</button>}
        </div>
      ) : null}

      {/* The list, by day */}
      {loading ? (
        <div className="mx-4 mt-3 rounded-[20px] bg-card border border-card-border px-4 py-3 flex flex-col gap-3">
          {[0, 1, 2, 3].map(i => <div key={i} className="flex items-center gap-3"><Skeleton className="size-9 rounded-full" /><div className="flex-1"><Skeleton className="h-3.5 w-32 mb-1.5" /><Skeleton className="h-3 w-24" /></div><Skeleton className="h-4 w-14" /></div>)}
        </div>
      ) : shown.length === 0 ? (
        <div className="flex flex-col items-center text-center px-8 py-12">
          <span className="inline-flex items-center justify-center size-11 rounded-2xl bg-surface border border-border mb-3"><CreditCard className="size-5 text-text-muted" /></span>
          <p className="text-sm font-medium text-text-secondary">
            {payments.length === 0 ? 'No payments yet' : date === 'today' && !q.trim() ? 'No payments today' : date === 'yesterday' && !q.trim() ? 'No payments yesterday' : q.trim() ? `Nothing matches "${q.trim()}"` : 'No payments here'}
          </p>
          <p className="text-xs text-text-muted mt-1">{payments.length === 0 ? 'Payments you take show up here' : 'Older payments are still here'}</p>
          {payments.length > 0 && filtered && (
            <button type="button" onClick={clearFilters}
              className="mt-4 h-10 px-4 rounded-full text-[14px] font-semibold text-white bg-brand active:opacity-90">
              Show all {payments.length} payment{payments.length === 1 ? '' : 's'}
            </button>
          )}
        </div>
      ) : groups.map(([day, list]) => (
        <div key={day} className="mt-3">
          <p className="px-5 mb-1.5 text-[12px] font-bold uppercase tracking-[0.06em] text-text-muted">{day}</p>
          <div className="mx-4 rounded-[20px] bg-card border border-card-border overflow-hidden divide-y divide-border">
            {list.map(p => <PaymentRow key={p.id} payment={p} onClick={onPayment} />)}
          </div>
        </div>
      ))}
      {!loading && shown.length > limit && (
        <button type="button" onClick={() => setLimit(l => l + PAGE)}
          className="mx-auto mt-4 h-10 px-5 rounded-full border border-border bg-card text-[14px] font-semibold text-brand-text">
          Show more · {shown.length - limit} older
        </button>
      )}
    </div>
  )
}
