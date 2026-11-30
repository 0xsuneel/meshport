/**
 * Business desktop panels (29 Nov): the middle column of the desktop Home
 * (sales trend, tiles, how customers paid) and the right column's "Needs
 * attention" card. Desktop only - the phone Home keeps its own layout.
 */
import { ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { appLocale } from '@/lib/appLocale'

export type TrendRange = 'day' | 'week' | 'month'
export interface TrendBar { label: string; value: number }

const card = 'rounded-[20px] bg-card border border-card-border'

function Title({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 mb-3">
      <p className="text-[15px] font-bold text-text-primary">{children}</p>
      {right}
    </div>
  )
}

/** Sales trend: bars for the day (by hour), the last 7 or 30 days. */
export function SalesTrendCard({ range, onRange, bars, total, peak, money }: {
  range: TrendRange; onRange: (r: TrendRange) => void
  bars: TrendBar[]; total: string
  /** "Busiest hour: 2 PM" / "Best day: Fri 27" (null when no sales). */
  peak: string | null
  money: (n: number) => string
}) {
  const max = Math.max(...bars.map(b => b.value), 0)
  const ticks = bars.length > 12 ? Math.ceil(bars.length / 6) : bars.length > 7 ? 2 : 1
  return (
    <div className={`${card} p-4`}>
      <Title right={
        <div className="flex p-0.5 rounded-xl bg-surface border border-border" role="tablist" aria-label="Sales period">
          {(['day', 'week', 'month'] as const).map(r => (
            <button key={r} type="button" role="tab" aria-selected={range === r} onClick={() => onRange(r)}
              className={`px-3 min-h-[30px] rounded-[10px] text-[12px] font-semibold transition-colors ${range === r ? 'bg-brand text-white' : 'text-text-secondary'}`}>
              {r === 'day' ? 'Today' : r === 'week' ? '7 days' : '30 days'}
            </button>
          ))}
        </div>
      }>Sales trend</Title>
      <p className="text-[22px] font-bold tabular-nums text-text-primary leading-tight">{total}</p>
      <p className="text-[12px] text-text-muted mb-3">{peak ?? 'No sales in this period yet'}</p>
      <div className="flex items-end gap-[3px] h-[120px]" role="img" aria-label={`Sales by ${range === 'day' ? 'hour' : 'day'}`}>
        {bars.map((b, i) => (
          <div key={i} className="flex-1 min-w-0 flex flex-col justify-end h-full" title={`${b.label}: ${money(b.value)}`}>
            <div className="w-full rounded-t-[4px]" style={{
              height: max > 0 && b.value > 0 ? `${Math.max(4, (b.value / max) * 100)}%` : 2,
              background: b.value > 0 ? 'var(--brand)' : 'var(--border)', opacity: b.value > 0 ? 0.9 : 1,
            }} />
          </div>
        ))}
      </div>
      <div className="flex gap-[3px] mt-1.5">
        {bars.map((b, i) => (
          <span key={i} className="flex-1 min-w-0 text-center text-[10px] text-text-muted whitespace-nowrap overflow-visible">
            {i % ticks === 0 ? b.label : ''}
          </span>
        ))}
      </div>
    </div>
  )
}

/** Three numbers in a row (payments, customers, owed). */
export function DesktopTiles({ tiles }: { tiles: { label: string; value: string; tone?: 'warn'; onClick?: () => void }[] }) {
  return (
    <div className="grid grid-cols-3 gap-3">
      {tiles.map(t => {
        const inner = <>
          <span className="block text-[12px] text-text-muted truncate">{t.label}</span>
          <span className={`block text-[20px] font-bold tabular-nums truncate ${t.tone === 'warn' ? 'text-warning' : 'text-text-primary'}`}>{t.value}</span>
        </>
        return t.onClick
          ? <button key={t.label} type="button" onClick={t.onClick} className={`${card} px-4 py-3 text-left hover:bg-surface transition-colors`}>{inner}</button>
          : <div key={t.label} className={`${card} px-4 py-3`}>{inner}</div>
      })}
    </div>
  )
}

/** How customers paid: Shop QR, bills, links, charges… by share of sales. */
export function PaymentMixCard({ rows, periodLabel }: { rows: { label: string; amount: string; pct: number }[]; periodLabel: string }) {
  return (
    <div className={`${card} p-4`}>
      <Title right={<span className="text-[12px] text-text-muted">{periodLabel}</span>}>How customers paid</Title>
      {rows.length === 0 ? (
        <p className="text-[13px] text-text-muted">Nothing yet - payments show here as they come in.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map(r => (
            <div key={r.label}>
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="font-semibold text-text-primary truncate">{r.label}</span>
                <span className="tabular-nums text-text-secondary shrink-0">{r.amount} · {r.pct}%</span>
              </div>
              <div className="mt-1.5 h-2 rounded-full bg-surface overflow-hidden">
                <div className="h-full rounded-full bg-brand" style={{ width: `${Math.max(2, r.pct)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Right column: what needs the owner's attention now. */
export function NeedsAttentionCard({ items }: { items: { id: string; label: string; hint?: string; tone?: 'brand' | 'warn'; onClick?: () => void }[] }) {
  return (
    <div className={`${card} p-4`}>
      <Title>Needs attention</Title>
      {items.length === 0 ? (
        <p className="text-[13px] text-text-muted">All clear - nothing waiting on you.</p>
      ) : (
        <div className="flex flex-col -mx-1">
          {items.map(it => (
            <button key={it.id} type="button" onClick={it.onClick} disabled={!it.onClick}
              className="flex items-center gap-3 px-1 py-2.5 rounded-xl text-left hover:bg-surface transition-colors disabled:cursor-default">
              <span className={`size-2 rounded-full shrink-0 ${it.tone === 'warn' ? 'bg-warning' : 'bg-brand'}`} />
              <span className="flex-1 min-w-0">
                <span className="block text-[13px] font-semibold text-text-primary">{it.label}</span>
                {it.hint && <span className="block text-[12px] text-text-muted truncate">{it.hint}</span>}
              </span>
              {it.onClick && <ChevronRight className="size-4 text-text-muted shrink-0" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Right column, nothing picked yet (Payments, Customers, Account). */
export function SidePlaceholder({ title, hint, icon }: { title: string; hint: string; icon: ReactNode }) {
  return (
    <div className={`${card} h-full min-h-[320px] flex flex-col items-center justify-center text-center px-8`}>
      <span className="size-14 rounded-full flex items-center justify-center mb-3" style={{ background: 'color-mix(in srgb, var(--brand) 10%, transparent)' }}>{icon}</span>
      <p className="text-[15px] font-bold text-text-primary">{title}</p>
      <p className="text-[13px] text-text-muted mt-1 max-w-[260px]">{hint}</p>
    </div>
  )
}

// ── Data helpers (pure; tested) ────────────────────────────────────────────

const DAY = 86_400_000

/** Sales bars: today by hour (24), or the last 7 / 30 days (oldest first). */
export function trendBars(range: TrendRange, sales: { createdAt: string; amount: number }[], now = new Date()): TrendBar[] {
  if (range === 'day') {
    const start = new Date(now); start.setHours(0, 0, 0, 0)
    const bars = Array.from({ length: 24 }, (_, h) => ({ label: `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`, value: 0 }))
    for (const p of sales) {
      const t = new Date(p.createdAt)
      if (t >= start && t.getTime() < start.getTime() + DAY) bars[t.getHours()].value += p.amount
    }
    return bars
  }
  const n = range === 'week' ? 7 : 30
  const today = new Date(now); today.setHours(0, 0, 0, 0)
  const first = today.getTime() - (n - 1) * DAY
  const bars = Array.from({ length: n }, (_, i) => {
    const d = new Date(first + i * DAY)
    return { label: n === 7 ? d.toLocaleDateString(appLocale(), { weekday: 'short' }) : String(d.getDate()), value: 0 }
  })
  for (const p of sales) {
    const t = new Date(p.createdAt); t.setHours(0, 0, 0, 0)
    const i = Math.round((t.getTime() - first) / DAY)
    if (i >= 0 && i < n) bars[i].value += p.amount
  }
  return bars
}

/** "Busiest hour: 2 PM" / "Best day: Fri" for the bars (null when empty). */
export function trendPeak(range: TrendRange, bars: TrendBar[]): string | null {
  let best = -1
  bars.forEach((b, i) => { if (b.value > 0 && (best < 0 || b.value > bars[best].value)) best = i })
  if (best < 0) return null
  if (range === 'day') return `Busiest hour: ${best % 12 || 12} ${best < 12 ? 'AM' : 'PM'}`
  return `Best day: ${bars[best].label}`
}

/** Share of sales by how it was paid, biggest first; percentages sum to 100. */
export function paymentMix(rows: { tag: string; amount: number }[]): { label: string; total: number; pct: number }[] {
  const m = new Map<string, number>()
  for (const r of rows) if (r.amount > 0) m.set(r.tag, (m.get(r.tag) ?? 0) + r.amount)
  const sum = [...m.values()].reduce((a, b) => a + b, 0)
  if (sum <= 0) return []
  const list = [...m.entries()].map(([label, total]) => ({ label, total, pct: Math.round((total / sum) * 100) })).sort((a, b) => b.total - a.total)
  const drift = 100 - list.reduce((a, r) => a + r.pct, 0)
  if (list.length) list[0].pct += drift
  return list
}
