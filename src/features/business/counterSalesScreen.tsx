// Business → Counter (19 Dec): the shop counter's dashboard. Sales, profit,
// cash in the drawer, what's owed, credit recovered (kept apart from sales),
// how customers paid, and every sale with its receipt (void one rung up by
// mistake: items go back into stock and its credit comes out).
import { useMemo, useState } from 'react'
import { ReceiptText, BookOpen, Plus, Share2, Ban, ChevronRight, ShoppingBag, QrCode } from 'lucide-react'
import { salesTimeline, timelineTotal, type TimelineFilter, type TimelinePayment } from '@/lib/salesTimeline'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { ledgerBalance, type LedgerCustomer, type LedgerEntry } from '@/lib/businessLedger'
import { counterSummary, voidSale, receiptText, usd, cents, TENDERS, type Sale } from '@/lib/counterSales'
import { makePeriod, type PeriodId } from './period'
import { BusinessScreen, ListSkeleton } from './ui'
import { ReceiptView } from './checkoutScreen'
import { card, RED, GREEN, Chips, Primary, Empty } from './counterUi'

const BAR: Record<string, string> = { cash: 'var(--brand)', card: '#5b7cfa', usdc: '#2775ca', other: '#8a8f98', credit: 'var(--danger)' }

export function CounterSalesScreen({ open, onBack, sales, entries, customers, loading, storeName, onNewSale, onCreditBook, onChanged, billsOwed = 0, payments = [], orders = [], onPayment }: {
  /** USDC payments and bills (19 Dec): the list is one timeline of counter sales and USDC payments. */
  payments?: TimelinePayment[]; orders?: { id: string; code: string }[]; onPayment?: (id: string) => void
  /** Unpaid bills, so Owed to you matches Home and Customers. */
  billsOwed?: number
  open: boolean; onBack: () => void
  sales: Sale[]; entries: LedgerEntry[]; customers: LedgerCustomer[]; loading: boolean; storeName: string
  onNewSale: () => void; onCreditBook: () => void; onChanged: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [pid, setPid] = useState<Exclude<PeriodId, 'custom'>>('today')
  const [openSale, setOpenSale] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const period = useMemo(() => makePeriod(pid), [pid])
  const s = useMemo(() => counterSummary(sales, entries, period.from, period.to), [sales, entries, period])
  const owed = useMemo(() => billsOwed + customers.reduce((t, c) => t + Math.max(0, ledgerBalance(entries, c.id)), 0), [customers, entries, billsOwed])
  const [show, setShow] = useState<TimelineFilter>('all')
  const rows = useMemo(() => salesTimeline({ sales, payments, orders, from: period.from, to: period.to, filter: show }), [sales, payments, orders, period, show])
  const allTotal = useMemo(() => timelineTotal(salesTimeline({ sales, payments, orders, from: period.from, to: period.to })), [sales, payments, orders, period])
  const usdcIn = cents(allTotal - s.sales)
  const sale = openSale ? sales.find(x => x.id === openSale) ?? null : null

  const doVoid = async (x: Sale) => {
    const paidOnline = x.paid.card + x.paid.usdc
    if (!window.confirm(`Void sale #${x.saleNo} (${usd(x.total)})? Items go back into stock${x.paid.credit > 0 ? ' and its credit comes out of the credit book' : ''}.${paidOnline > 0 ? ` Refund the ${usd(paidOnline)} paid by card or USDC separately.` : ''}`)) return
    setBusy(true)
    try { await voidSale(x.id); onChanged(); toast(`Sale #${x.saleNo} voided`, 'success') }
    catch (e) { toast(errorText(e, 'Could not void the sale'), 'error') } finally { setBusy(false) }
  }
  const share = async (x: Sale) => {
    const text = receiptText(x, storeName)
    if (navigator.share) { try { await navigator.share({ text }); return } catch (e: any) { if (e?.name === 'AbortError') return } }
    try { await navigator.clipboard.writeText(text); toast('Receipt copied', 'success') } catch { toast('Could not copy', 'error') }
  }

  const tile = 'rounded-[18px] bg-card border border-card-border px-4 py-3'
  const paidTotal = TENDERS.reduce((t, x) => t + s.byMethod[x.id], 0)
  return (
    <BusinessScreen open={open} title={sale ? `Sale #${sale.saleNo}` : 'Sales'} onBack={() => sale ? setOpenSale(null) : onBack()} step={sale ? 'sale' : ''}
      footer={sale ? (sale.status === 'completed' ? <div className="grid grid-cols-2 gap-2.5">
          <Primary tone="quiet" onClick={() => void share(sale)}><span className="inline-flex items-center gap-1.5"><Share2 className="size-4" /> Share</span></Primary>
          <Primary tone="credit" busy={busy} busyText="Voiding…" onClick={() => void doVoid(sale)}><span className="inline-flex items-center gap-1.5"><Ban className="size-4" /> Void</span></Primary>
        </div> : <Primary tone="quiet" onClick={() => void share(sale)}>Share</Primary>)
        : <div className="grid grid-cols-2 gap-2.5">
            <Primary onClick={onNewSale}><span className="inline-flex items-center gap-1.5"><Plus className="size-4" /> New sale</span></Primary>
            <Primary tone="credit" onClick={onCreditBook}><span className="inline-flex items-center gap-1.5"><BookOpen className="size-4" /> Who owes you</span></Primary>
          </div>}>
      {!sale && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          <Chips<Exclude<PeriodId, 'custom'>> size="sm" value={pid} onPick={setPid} options={[{ id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }, { id: 'week', label: '7 days' }, { id: 'month', label: 'Month' }]} />
          <div className="rounded-[22px] px-5 py-4 text-white" style={{ background: 'var(--brand)' }}>
            <p className="text-[13px] opacity-85">All sales · {period.label}</p>
            <p className="text-[32px] font-extrabold tabular-nums leading-tight">{usd(allTotal)}</p>
            <p className="text-[12px] opacity-85">Counter {usd(s.sales)} ({s.count}){usdcIn > 0 ? ` · USDC payments ${usd(usdcIn)}` : ''}{s.discounts > 0 ? ` · ${usd(s.discounts)} discounts` : ''}</p>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div className={tile}><p className="text-[12px] text-text-muted">Total profit</p><p className="text-[20px] font-extrabold tabular-nums" style={{ color: s.profit >= 0 ? GREEN : RED }}>{usd(s.profit)}</p>
              {s.profitPartial && <p className="text-[11px] text-text-muted leading-tight">Items with no purchase price left out</p>}</div>
            <div className={tile}><p className="text-[12px] text-text-muted">Cash in drawer</p><p className="text-[20px] font-extrabold tabular-nums">{usd(s.cashInDrawer)}</p>
              {s.recoveredByMethod.cash > 0 && <p className="text-[11px] text-text-muted leading-tight">incl. {usd(s.recoveredByMethod.cash)} credit repaid</p>}</div>
            <button type="button" onClick={onCreditBook} className={`${tile} text-left`}><p className="text-[12px] text-text-muted">Owed to you</p><p className="text-[20px] font-extrabold tabular-nums" style={{ color: owed > 0 ? RED : undefined }}>{usd(owed)}</p>
              <p className="text-[11px] text-text-muted">All customers</p></button>
            <div className={tile}><p className="text-[12px] text-text-muted">Credit recovered</p><p className="text-[20px] font-extrabold tabular-nums" style={{ color: GREEN }}>{usd(s.recovered)}</p>
              <p className="text-[11px] text-text-muted leading-tight">Not counted as sales</p></div>
          </div>

          <div className={`${card} px-4 py-3.5 flex flex-col gap-2.5`}>
            <p className="text-[13px] font-semibold text-text-secondary">How customers paid</p>
            {TENDERS.map(t => {
              const v = s.byMethod[t.id], pct = paidTotal > 0 ? Math.round(v / paidTotal * 100) : 0
              return (
                <div key={t.id} className="flex items-center gap-3">
                  <span className="w-14 text-[13px] font-semibold">{t.id === 'credit' ? 'Credit' : t.label}</span>
                  <span className="flex-1 h-2 rounded-full bg-border/60 overflow-hidden"><span className="block h-full rounded-full" style={{ width: `${pct}%`, background: BAR[t.id] }} /></span>
                  <span className="w-24 text-right text-[13px] font-bold tabular-nums">{usd(v)} <span className="text-text-muted font-medium">{pct}%</span></span>
                </div>
              )
            })}
            {s.recovered > 0 && <p className="text-[12px] text-text-muted">Credit recovered: {(['cash', 'card', 'usdc', 'other'] as const).filter(k => s.recoveredByMethod[k] > 0).map(k => `${k === 'usdc' ? 'USDC' : k[0].toUpperCase() + k.slice(1)} ${usd(s.recoveredByMethod[k])}`).join(' · ')}</p>}
          </div>

          <div className="flex items-center justify-between gap-2 px-0.5">
            <p className="text-[13px] font-semibold text-text-secondary">Timeline · {period.label}</p>
            {payments.length > 0 && <Chips<TimelineFilter> size="sm" value={show} onPick={setShow} options={[{ id: 'all', label: 'All' }, { id: 'counter', label: 'Counter' }, { id: 'usdc', label: 'USDC' }]} />}
          </div>
          {loading && !sales.length ? <ListSkeleton rows={3} /> : rows.length === 0 ? (
            <Empty icon={<ReceiptText className="size-5" />} title="No sales yet" hint="Tap New sale to ring one up" />
          ) : (
            <div className={`${card} overflow-hidden divide-y divide-border`}>
              {rows.map(r => {
                const time = new Date(r.at).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
                if (r.kind === 'usdc') return (
                  <button key={r.payment.id} type="button" onClick={() => onPayment?.(r.payment.id)} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">
                    <span className="size-9 rounded-xl grid place-items-center shrink-0" style={{ background: 'color-mix(in srgb, #2775ca 14%, transparent)', color: '#2775ca' }}><QrCode className="size-4" /></span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-[15px] font-semibold truncate">{r.payment.customerUsername ? `${r.payment.customerUsername}.arc` : `${r.payment.from.slice(0, 6)}…${r.payment.from.slice(-4)}`}</span>
                      <span className="block text-[12px] text-text-muted truncate">{time} · USDC payment</span>
                    </span>
                    <span className="text-[15px] font-extrabold tabular-nums" style={{ color: GREEN }}>+{usd(r.amount)}</span>
                    <ChevronRight className="size-4 text-text-muted shrink-0" />
                  </button>
                )
                const x = r.sale
                return (
                  <button key={x.id} type="button" onClick={() => setOpenSale(x.id)} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">
                    <span className="size-9 rounded-xl grid place-items-center shrink-0 bg-surface border border-border text-text-secondary"><ShoppingBag className="size-4" /></span>
                    <span className="flex-1 min-w-0">
                      <span className={`block text-[15px] font-semibold truncate ${x.status === 'voided' ? 'line-through text-text-muted' : ''}`}>#{x.saleNo} · {x.customerName ?? 'Walk-in'}</span>
                      <span className="block text-[12px] text-text-muted truncate">{time} · {x.status === 'voided' ? 'Voided' : `${x.items.length} item${x.items.length === 1 ? '' : 's'} · ${TENDERS.filter(t => x.paid[t.id] > 0).map(t => t.label).join(' + ')}`}</span>
                    </span>
                    <span className="text-[15px] font-extrabold tabular-nums" style={{ color: x.status === 'voided' ? 'var(--text-muted)' : x.paid.credit > 0 ? RED : undefined }}>{usd(x.total)}</span>
                    <ChevronRight className="size-4 text-text-muted shrink-0" />
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
      {sale && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-3">
          <ReceiptView sale={sale} storeName={storeName} />
          {sale.status === 'voided' && <p className="text-[13px] text-text-muted px-0.5">Voided: its items went back into stock and its credit came out of the credit book.</p>}
        </div>
      )}
    </BusinessScreen>
  )
}

/** Reports → Insights (19 Dec): every sale in the period, USDC and counter
 *  alike - the same total Home shows - with the counter's profit, cash in the
 *  drawer and credit recovered. */
export function SalesReportCard({ usdc, sales, entries, period, onOpen }: {
  /** USDC payments in the period (Home's payments total). */
  usdc: number
  /** Counter sales in scope (store already picked). */
  sales: Sale[]; entries: LedgerEntry[]; period: { from: Date; to: Date; label: string }
  onOpen: () => void
}) {
  const s = useMemo(() => counterSummary(sales, entries, period.from, period.to), [sales, entries, period])
  const rows = [
    { id: 'usdc', label: 'USDC', v: usdc },
    { id: 'cash', label: 'Cash', v: s.byMethod.cash },
    { id: 'card', label: 'Card', v: s.byMethod.card },
    { id: 'other', label: 'Other', v: s.byMethod.other },
    { id: 'credit', label: 'On credit', v: s.byMethod.credit },
  ].filter(r => r.v > 0)
  const total = rows.reduce((t, r) => t + r.v, 0)
  const tile = 'rounded-[16px] bg-surface border border-border px-3 py-2.5'
  return (
    <div className={`${card} px-4 py-4 flex flex-col gap-3`}>
      <div>
        <p className="text-[13px] text-text-muted">All sales · {period.label}</p>
        <p className="text-[26px] font-extrabold tabular-nums leading-tight">{usd(total)}</p>
        <p className="text-[12px] text-text-muted">USDC payments and counter sales together - the same as Home</p>
      </div>
      {rows.length > 0 && (
        <div className="flex flex-col gap-2">
          {rows.map(r => {
            const pct = total > 0 ? Math.round(r.v / total * 100) : 0
            return (
              <div key={r.id} className="flex items-center gap-3">
                <span className="w-16 text-[13px] font-semibold">{r.label}</span>
                <span className="flex-1 h-2 rounded-full bg-border/60 overflow-hidden"><span className="block h-full rounded-full" style={{ width: `${pct}%`, background: BAR[r.id] }} /></span>
                <span className="w-24 text-right text-[13px] font-bold tabular-nums">{usd(r.v)} <span className="text-text-muted font-medium">{pct}%</span></span>
              </div>
            )
          })}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        <div className={tile}><p className="text-[11px] text-text-muted">Counter profit</p><p className="text-[15px] font-extrabold tabular-nums" style={{ color: s.profit >= 0 ? GREEN : RED }}>{usd(s.profit)}</p></div>
        <div className={tile}><p className="text-[11px] text-text-muted">Cash in drawer</p><p className="text-[15px] font-extrabold tabular-nums">{usd(s.cashInDrawer)}</p></div>
        <div className={tile}><p className="text-[11px] text-text-muted">Credit recovered</p><p className="text-[15px] font-extrabold tabular-nums" style={{ color: GREEN }}>{usd(s.recovered)}</p></div>
      </div>
      {s.profitPartial && <p className="text-[11px] text-text-muted -mt-1">Profit leaves out items with no purchase price.</p>}
      <button type="button" onClick={onOpen} className="self-start inline-flex items-center gap-1 text-[14px] font-bold text-brand-text">See counter sales <ChevronRight className="size-4" /></button>
    </div>
  )
}
