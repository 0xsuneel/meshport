/**
 * BizHomeView — a business account's Home (27 Nov): the business app's first
 * screen of a business app. Today's sales
 * (payments, average, open orders), the ways to get paid one tap away, the
 * money (available, arriving from other networks, cash out, pay staff), what
 * needs attention, and the latest payments.
 */
import React from 'react'
import { Copy, Check } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { useUIStore } from '@/store'
import { ChevronDown, CreditCard, QrCode, BadgeDollarSign, ReceiptText, Link2, ShoppingBag, Users, ChevronRight, ArrowDownToLine, MapPin, Package, CalendarCheck, CalendarDays, Repeat } from 'lucide-react'
import type { Payment, ReactNode } from './types'
import { Skeleton } from './primitives'
import { PaymentRow } from './OverviewView'

export interface BizHomeQuick { id: string; label: string; icon: React.ElementType; tint: string; onClick: () => void }

/** A titled group of four on Home (27 Nov): "Accept payments", "Manage business", "Money". */
export interface BizHomeSection { id: string; title: string; onViewAll?: () => void; items: BizHomeQuick[] }

export interface BizHomeAttention { id: string; label: string; onClick: () => void; tone?: 'warning' | 'brand' }

export interface BizHomeViewProps {
  loading: boolean
  banner?: ReactNode
  periodLabel: string
  onPeriod?: () => void
  total: string
  /** "Net $3.98 · after $0.02 charges" (payment charges: what the business keeps). */
  net?: string
  /** Several stores: payments to the business's username or address, which count in no store. */
  businessWide?: { text: string; hint: string; onClick: () => void }
  /** Bills and requests not paid yet (how much, how many). */
  waiting?: { text: string; hint: string; onClick: () => void }
  trend?: ReactNode
  stats: { count: number; average: string; openOrders: number | null }
  onOpenOrders?: () => void
  onQr?: () => void
  onCharge?: () => void
  onBill?: () => void
  onPayLink?: () => void
  /** Staff: their own quick row in place of Show QR / Charge / Bill / Pay link. */
  quick?: BizHomeQuick[]
  /** Titled sections in place of the quick row and the money card (the owner's Home). */
  sections?: BizHomeSection[]
  /** Today / Yesterday / 7 days on the sales card, in place of the period button. */
  periodTabs?: { id: string; label: string; on: boolean; onPick: () => void }[]
  /** The business wallet address, shown with copy on the sales card. */
  address?: string | null
  /** The third figure under the sales (default Open orders). */
  third?: { value: string | number; label: string; onClick?: () => void }
  /** Daily sales goal (Today only): progress, or a link to set one -
   *  `pending` while it isn't known yet (its line's space is kept). */
  goal?: { pct: number; text: string; reached: boolean; onClick: () => void } | { set: () => void } | { pending: true } | null
  /** Staff: no money card (balances stay with the owner). */
  hideMoney?: boolean
  available?: string
  availableLabel?: string
  /** "$42.10" waiting on other networks, or null. */
  arriving?: string | null
  arrivingBusy?: boolean
  onMove?: () => void
  onMoney?: () => void
  onCashOut?: () => void
  onPayStaff?: () => void
  attention: BizHomeAttention[]
  /** Getting started (new businesses): a checklist card under the sales card. */
  setup?: ReactNode
  recent: Payment[]
  onSeeAll: () => void
  onPayment: (p: Payment) => void
  hideRecent?: boolean
  emptyHint?: string
}

const card = 'rounded-[20px] bg-card border border-card-border'

/** The sales card in the personal balance card's colours (15 Dec 2026): the
 *  deep hero fill with white text; the theme colours inside it are swapped
 *  so the pills, divider, goal bar and period list read on the dark fill. */
const HERO: React.CSSProperties = {
  background: 'var(--hero-fill)', border: '1px solid rgba(255,255,255,0.08)', boxShadow: 'var(--hero-card-shadow, none)',
  ['--text-primary' as string]: '#FFFFFF',
  ['--text-primary-rgb' as string]: '255 255 255', ['--text-secondary-rgb' as string]: '214 222 233', ['--text-muted-rgb' as string]: '178 190 206',
  ['--border-rgb' as string]: '74 88 108', ['--border' as string]: 'rgba(255,255,255,0.16)',
  ['--card-rgb' as string]: '40 52 68', ['--bg-rgb' as string]: '40 52 68',
  ['--brand-text-rgb' as string]: '255 255 255', ['--brand' as string]: '#FFFFFF', ['--brand-rgb' as string]: '255 255 255',
  ['--skel-fill' as string]: 'rgba(255,255,255,0.14)', ['--skel-glow' as string]: 'rgba(255,255,255,0.18)',
}

/** Home's tiles, as on personal Home: one soft tile colour, one icon colour. */
const TILE: React.CSSProperties = { background: 'var(--soft-tile)', color: 'var(--soft-ink)' }
const LIST_CARD: React.CSSProperties = {
  background: 'var(--surface)', borderRadius: 22, border: '1px solid var(--border)',
  boxShadow: '0 1px 2px rgba(0,0,0,0.04), 0 6px 18px -10px rgba(0,0,0,0.18)',
}

/** Today / Yesterday / 7 days as one chip that opens a short list, like the swap token picker. */
function PeriodPicker({ tabs }: { tabs: { id: string; label: string; on: boolean; onPick: () => void }[] }) {
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])
  const current = tabs.find(t => t.on) ?? tabs[0]
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-haspopup="listbox" aria-label={`Sales for ${current.label}, change`}
        className="inline-flex items-center gap-1.5 h-[28px] pl-3 pr-2.5 rounded-full text-[13px] font-bold text-text-primary active:opacity-70"
        style={{ background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)' }}>
        {current.label}
        <ChevronDown className="size-3.5 text-text-secondary" style={{ transform: open ? 'rotate(180deg)' : undefined, transition: 'transform .15s' }} />
      </button>
      {open && (
        <div role="listbox" aria-label="Sales for" className="absolute left-0 top-[34px] z-30 min-w-[150px] rounded-2xl border border-border bg-card p-1.5"
          style={{ boxShadow: '0 12px 30px rgba(0,0,0,.14)' }}>
          {tabs.map(t => (
            <button key={t.id} type="button" role="option" aria-selected={t.on} onClick={() => { t.onPick(); setOpen(false) }}
              className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl text-left text-[14px] font-semibold text-text-primary active:bg-border/40"
              style={t.on ? { background: 'color-mix(in srgb, var(--brand) 10%, transparent)' } : undefined}>
              {t.label}
              {t.on && <Check className="size-4 text-brand-text" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** The wallet address shortened, tap to copy. */
function AddressPill({ address }: { address: string }) {
  const short = `${address.slice(0, 6)}…${address.slice(-6)}`
  const copy = async () => {
    const ok = await copyToClipboard(address)
    useUIStore.getState().showToastMessage(ok ? 'Address copied' : 'Could not copy', ok ? 'success' : 'error')
  }
  return (
    <button type="button" onClick={() => { void copy() }} aria-label="Copy wallet address"
      className="inline-flex items-center gap-1.5 h-[28px] px-2.5 rounded-full text-[12px] font-semibold tabular-nums text-text-primary shrink-0 active:opacity-70"
      style={{ background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)' }}>
      {short}<Copy className="size-3 opacity-80" />
    </button>
  )
}

function Quick({ icon: Icon, label, onClick }: { icon: React.ElementType; label: string; tint: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${card} flex flex-col items-center gap-1.5 py-2.5 active:scale-[0.97] transition-transform`}>
      <span className="inline-flex items-center justify-center size-[38px] rounded-xl" style={TILE}>
        <Icon className="size-[19px]" strokeWidth={2.2} />
      </span>
      <span className="text-[12px] font-semibold text-text-primary">{label}</span>
    </button>
  )
}

export function BizHomeView(p: BizHomeViewProps) {
  return (
    <div className="relative flex flex-col gap-3 pb-6">
      {p.banner}

      {/* Today's sales */}
      <div className="mx-5">
        <div className="rounded-[20px] p-4" style={HERO}>
          <div className="flex items-center justify-between gap-3">
            {p.periodTabs ? <PeriodPicker tabs={p.periodTabs} /> : <p className="text-[13px] font-semibold text-text-muted">{p.periodLabel === 'Today' ? "Today's sales" : `Sales · ${p.periodLabel}`}</p>}
            {/* The business wallet address with copy, as on the personal balance card. */}
            {p.address && <AddressPill address={p.address} />}
            {p.onPeriod && !p.periodTabs && (
              <button type="button" onClick={p.onPeriod} aria-label="Change period"
                className="inline-flex items-center gap-1 min-h-[28px] px-2.5 rounded-full bg-surface border border-border text-xs font-semibold text-text-secondary active:bg-border/30">
                {p.periodLabel} <ChevronDown className="size-3.5" />
              </button>
            )}
          </div>
          {/* Same height as the total it stands for (34px line, mt-1.5): nothing moves when it lands. */}
          {p.loading ? <Skeleton className="h-[34px] w-44 rounded-xl mt-3" /> : (
            <div className="flex flex-wrap items-end gap-x-3 gap-y-1 mt-3">
              <p className="text-[34px] font-bold tabular-nums leading-none tracking-tight text-text-primary">{p.total}</p>
              {p.trend}
            </div>
          )}
          {!p.loading && p.net && <p className="text-[13px] text-text-muted tabular-nums mt-1.5">{p.net}</p>}
          {/* The goal line keeps its space while the card loads and while the
              goal itself isn't known yet, so the card never grows a line
              when it lands (15 Dec 2026: "+ Set a daily sales goal" came in
              late and the card jumped). Hidden, not removed, until then. */}
          {p.goal && (() => {
            const g = p.goal
            const hide = p.loading || 'pending' in g
            const hidden = hide ? { visibility: 'hidden' as const } : undefined
            if ('pending' in g || 'set' in g) return (
              <button type="button" onClick={'set' in g ? g.set : undefined} aria-hidden={hide || undefined} tabIndex={hide ? -1 : undefined}
                className="mt-2 text-[13px] font-semibold text-brand-text active:opacity-70" style={hidden}>+ Set a daily sales goal</button>
            )
            return (
              <button type="button" onClick={g.onClick} aria-label={`Daily goal: ${g.text}`} aria-hidden={hide || undefined} tabIndex={hide ? -1 : undefined}
                className="block w-full mt-2.5 text-left active:opacity-80" style={hidden}>
                <div className="h-2 rounded-full bg-border/60 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(g.pct)}>
                  <div className={`h-full rounded-full transition-[width] duration-500 ${g.reached ? 'bg-success' : 'bg-brand'}`} style={{ width: `${Math.max(2, Math.min(100, g.pct))}%` }} />
                </div>
                <p className={`mt-1 text-[12px] tabular-nums ${g.reached ? 'font-semibold text-success' : 'text-text-muted'}`}>{g.text}</p>
              </button>
            )
          })()}
          <div className="grid grid-cols-3 mt-3 pt-2.5 border-t border-border text-center">
            <div><p className="text-[15px] font-bold tabular-nums text-text-primary">{p.loading ? '–' : p.stats.count}</p><p className="text-[12px] text-text-muted">Sales</p></div>
            <div><p className="text-[15px] font-bold tabular-nums text-text-primary">{p.loading ? '–' : p.stats.average}</p><p className="text-[12px] text-text-muted">Average</p></div>
            {p.third ? (
              <button type="button" onClick={p.third.onClick} disabled={!p.third.onClick} className="active:opacity-70">
                <p className="text-[15px] font-bold tabular-nums text-text-primary">{p.loading ? '–' : p.third.value}</p><p className="text-[12px] text-text-muted">{p.third.label}</p>
              </button>
            ) : (
              <button type="button" onClick={p.onOpenOrders} className="active:opacity-70">
                <p className="text-[15px] font-bold tabular-nums text-text-primary">{p.stats.openOrders ?? '–'}</p><p className="text-[12px] text-text-muted">Open orders</p>
              </button>
            )}
          </div>
          {!p.loading && [p.waiting, p.businessWide].filter(Boolean).map((line, k) => (
            <button key={k} type="button" onClick={line!.onClick}
              className={`${k ? 'mt-2' : 'mt-3'} w-full flex items-center gap-2 rounded-xl bg-bg px-3 py-2.5 text-left active:opacity-70`}>
              <span className="flex-1 min-w-0">
                <span className="block text-[13px] font-semibold text-text-primary tabular-nums truncate">{line!.text}</span>
                <span className="block text-[12px] text-text-muted truncate">{line!.hint}</span>
              </span>
              <span aria-hidden className="text-text-muted">›</span>
            </button>
          ))}
        </div>
      </div>

      {/* Ways to get paid */}
      {p.setup}

      {p.sections && p.sections.map(sec => (
        <section key={sec.id} aria-label={sec.title} className="mx-5" style={{ ...LIST_CARD, padding: '16px 12px 14px' }}>
          <div className="flex items-center justify-between" style={{ margin: '0 6px 14px' }}>
            <p className="text-[18px] font-bold text-text-primary" style={{ letterSpacing: '-0.3px' }}>{sec.title}</p>
            {sec.onViewAll && <button type="button" onClick={sec.onViewAll} className="text-[14px] font-semibold text-brand-text active:opacity-70">View all</button>}
          </div>
          <div className="grid grid-cols-4" style={{ rowGap: 16, columnGap: 4 }}>
            {sec.items.map(q => (
              <button key={q.id} type="button" onClick={q.onClick} className="mp-press min-w-0 flex flex-col items-center" style={{ gap: 7 }}>
                <span className="grid place-items-center" style={{ ...TILE, width: 54, height: 54, borderRadius: 17 }}>
                  <q.icon className="size-[25px]" strokeWidth={2.2} />
                </span>
                <span className="max-w-full font-semibold text-text-primary text-center leading-tight" style={{ fontSize: 'min(12.5px, 3.2vw)' }}>{q.label}</span>
              </button>
            ))}
          </div>
        </section>
      ))}

      {!p.sections && (() => {
        const items: BizHomeQuick[] = p.quick ?? [
          { id: 'qr', icon: QrCode, label: 'Show QR', tint: 'mint', onClick: () => p.onQr?.() },
          { id: 'charge', icon: BadgeDollarSign, label: 'Charge', tint: 'butter', onClick: () => p.onCharge?.() },
          { id: 'bill', icon: ReceiptText, label: 'Bill', tint: 'peach', onClick: () => p.onBill?.() },
          { id: 'link', icon: Link2, label: 'Pay link', tint: 'mint', onClick: () => p.onPayLink?.() },
        ]
        return (
          <div className="mx-5 grid gap-2" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
            {items.map(q => <Quick key={q.id} icon={q.icon} label={q.label} tint={q.tint} onClick={q.onClick} />)}
          </div>
        )
      })()}

      {/* Money */}
      {!p.hideMoney && !p.sections && <div className="mx-5">
        <div className={`${card} p-3.5`}>
          <button type="button" onClick={p.onMoney} className="w-full flex items-center justify-between gap-3 text-left active:opacity-70">
            <span className="text-[13px] font-semibold text-text-muted">{p.availableLabel ?? 'Available'}</span>
            <span className="text-[20px] font-bold tabular-nums text-text-primary">{p.available}</span>
          </button>
          {(p.arriving || p.arrivingBusy) && (
            <button type="button" onClick={p.onMove}
              className="w-full mt-2.5 flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left text-[13px] active:opacity-80"
              style={{ background: 'color-mix(in srgb, var(--brand) 10%, transparent)' }}>
              <span className="text-text-secondary truncate">{p.arriving ? `${p.arriving} on other networks` : 'Checking other networks…'}</span>
              {p.arriving && <span className="shrink-0 font-semibold text-brand-text">Settle ›</span>}
            </button>
          )}
          <div className="grid grid-cols-2 gap-2 mt-3">
            <button type="button" onClick={p.onCashOut} className="min-h-[40px] rounded-[14px] bg-brand text-white text-[14px] font-semibold active:opacity-90">Cash out</button>
            <button type="button" onClick={p.onPayStaff} className="min-h-[40px] rounded-[14px] text-text-primary text-[14px] font-semibold active:opacity-80"
              style={{ background: 'color-mix(in srgb, var(--text-primary) 6%, transparent)', boxShadow: 'inset 0 0 0 1px var(--border)' }}>Pay staff</button>
          </div>
        </div>
      </div>}

      {/* Needs attention - only when there is something */}
      {p.attention.length > 0 && (
        <div className="mx-5">
          <p className="text-[16px] font-bold text-text-primary mb-2 px-0.5">Needs attention</p>
          <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-5 px-5">
            {p.attention.map(a => (
              <button key={a.id} type="button" onClick={a.onClick}
                className={`${card} shrink-0 flex items-center gap-2 px-3 py-2 text-[13px] font-semibold active:scale-[0.97] transition-transform`}
                style={{ color: a.tone === 'warning' ? 'var(--warning-text)' : 'var(--text-primary)' }}>
                {a.id === 'orders' ? <ShoppingBag className="size-4" /> : a.id === 'location' ? <MapPin className="size-4" /> : a.id === 'arriving' ? <ArrowDownToLine className="size-4" /> : a.id === 'stock' ? <Package className="size-4" /> : a.id === 'close' ? <CalendarCheck className="size-4" /> : a.id === 'bookings' ? <CalendarDays className="size-4" /> : a.id === 'plans' ? <Repeat className="size-4" /> : a.id === 'overdue' ? <ReceiptText className="size-4" /> : <Users className="size-4" />}
                {a.label}
                <ChevronRight className="size-3.5 opacity-60" />
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Latest payments */}
      {!p.hideRecent && <div className="mx-5">
        <div className="flex items-center justify-between mb-2 px-0.5">
          <p className="text-[16px] font-bold text-text-primary">Latest payments</p>
          {p.recent.length > 0 && <button type="button" onClick={p.onSeeAll} className="text-[13px] font-semibold text-brand-text active:opacity-70">See all ›</button>}
        </div>
        <div className={`${card} overflow-hidden`}>
          {p.loading ? (
            <div className="flex flex-col gap-2.5 px-3.5 py-3">
              {[0, 1, 2].map(i => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="size-9 rounded-full" />
                  <div className="flex-1"><Skeleton className="h-3.5 w-32 mb-1.5" /><Skeleton className="h-3 w-20" /></div>
                  <Skeleton className="h-4 w-14" />
                </div>
              ))}
            </div>
          ) : p.recent.length === 0 ? (
            <div className="flex flex-col items-center text-center px-6 py-5">
              <span className="inline-flex items-center justify-center size-10 rounded-2xl bg-surface border border-border mb-2"><CreditCard className="size-[18px] text-text-muted" /></span>
              <p className="text-sm font-medium text-text-secondary">No payments yet</p>
              <p className="text-xs text-text-muted mt-1">{p.emptyHint ?? 'Show your QR to take your first payment'}</p>
            </div>
          ) : (
            <div className="divide-y divide-border">{p.recent.slice(0, 5).map(r => <PaymentRow key={r.id} payment={r} onClick={p.onPayment} withDay />)}</div>
          )}
        </div>
      </div>}
    </div>
  )
}
