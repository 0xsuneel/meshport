// lib/counterSales.ts — Business → Shop counter (19 Dec): counter sales paid by cash, card, USDC,
// other, on credit, or split across them; the change to give back; and the
// counter dashboard's numbers (sales, profit, cash in the drawer, payment
// methods, credit recovered). The server (business_sale_record) works every
// total out again and takes sold items out of stock.
import { supabase } from '@/lib/supabase'
import type { LedgerEntry } from '@/lib/businessLedger'

export type SaleItem = { itemId: string | null; name: string; qty: number; unit: string; price: number; cost: number | null; total: number }
export type TenderId = 'cash' | 'card' | 'usdc' | 'other' | 'credit'
export type Tenders = Record<TenderId, number>
export type Sale = {
  id: string; saleNo: number; storeId: string | null; customerId: string | null; customerName: string | null
  items: SaleItem[]; subtotal: number; discountType: 'percent' | 'amount' | null; discountValue: number | null; discountAmount: number; total: number
  costTotal: number; costKnown: boolean; paid: Tenders; cashReceived: number | null; changeGiven: number
  usdcCode: string | null; note: string | null; status: 'completed' | 'voided'; createdAt: string
}

export const TENDERS: { id: TenderId; label: string }[] = [
  { id: 'cash', label: 'Cash' }, { id: 'card', label: 'Card' }, { id: 'usdc', label: 'USDC' }, { id: 'other', label: 'Other' }, { id: 'credit', label: 'Credit' },
]
export const NO_TENDERS: Tenders = { cash: 0, card: 0, usdc: 0, other: 0, credit: 0 }

/** Dollars to the cent, without float drift (0.1 + 0.2 → 0.30). */
export const cents = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100 + Number.EPSILON * 100) / 100
export const usd = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// ── A sale's totals ────────────────────────────────────────────────────────
export type CartLine = { itemId: string | null; name: string; qty: number; price: number }
export type Discount = { type: 'percent' | 'amount'; value: number } | null

/** Subtotal → discount → total, worked out as the server does. */
export function saleTotals(lines: CartLine[], discount: Discount = null): { subtotal: number; discount: number; total: number } {
  const subtotal = cents(lines.reduce((t, l) => t + cents(l.qty * l.price), 0))
  let off = 0
  if (discount && discount.value > 0) {
    off = discount.type === 'percent' ? cents(subtotal * Math.min(100, discount.value) / 100) : cents(Math.min(discount.value, subtotal))
  }
  return { subtotal, discount: off, total: cents(subtotal - off) }
}

// ── Cash: change and which notes to give back ──────────────────────────────
/** US notes and coins, largest first (in cents). */
export const NOTES = [10000, 5000, 2000, 1000, 500, 200, 100] as const
export const COINS = [25, 10, 5, 1] as const
const DENOMS = [...NOTES, ...COINS]
export const denomLabel = (c: number) => c >= 100 ? `$${c / 100}` : `${c}¢`

/** Change for `received` against `due` (0 when it doesn't cover it). */
export const changeFor = (received: number, due: number) => Math.max(0, cents(received - due))
/** Still to pay after `received` (0 when it's covered). */
export const shortBy = (received: number, due: number) => Math.max(0, cents(due - received))

/** The fewest notes and coins that make `amount`: [{ cents, count }]. */
export function changeBreakdown(amount: number): { cents: number; count: number }[] {
  let left = Math.round(cents(amount) * 100)
  const out: { cents: number; count: number }[] = []
  for (const d of DENOMS) {
    const n = Math.floor(left / d)
    if (n > 0) { out.push({ cents: d, count: n }); left -= n * d }
  }
  return out
}

/** Tapped notes and coins ({ cents: count }) as dollars. */
export const tappedTotal = (tapped: Record<number, number>) =>
  cents(Object.entries(tapped).reduce((t, [c, n]) => t + Number(c) * n, 0) / 100)

// ── Split payments ─────────────────────────────────────────────────────────
export const tendersTotal = (t: Tenders) => cents(t.cash + t.card + t.usdc + t.other + t.credit)
/** What's left to put on a method (negative = more than the total). */
export const tendersLeft = (t: Tenders, total: number) => cents(total - tendersTotal(t))
/** "Rest" on one method: it takes whatever the others leave. */
export function fillRest(t: Tenders, id: TenderId, total: number): Tenders {
  const others = tendersTotal({ ...t, [id]: 0 })
  return { ...t, [id]: Math.max(0, cents(total - others)) }
}
/** Why a split can't be taken yet (null = it can). */
export function splitProblem(t: Tenders, total: number, hasCustomer: boolean): string | null {
  if (Object.values(t).some(v => v < 0)) return "A payment can't be below zero"
  const left = tendersLeft(t, total)
  if (left > 0) return `${usd(left)} still to split`
  if (left < 0) return `${usd(-left)} more than the total`
  if (t.credit > 0 && !hasCustomer) return 'Pick a customer to put part on credit'
  return null
}

// ── Server ─────────────────────────────────────────────────────────────────
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }

export function mapSale(r: any): Sale {
  return {
    id: r.id, saleNo: Number(r.sale_no), storeId: r.store_id ?? null, customerId: r.customer_id ?? null, customerName: r.customer_name ?? null,
    items: (Array.isArray(r.items) ? r.items : []).map((i: any) => ({ itemId: i.item_id ?? null, name: String(i.name ?? ''), qty: Number(i.qty), unit: i.unit ?? 'pc',
      price: Number(i.price), cost: i.cost == null ? null : Number(i.cost), total: Number(i.total ?? cents(Number(i.qty) * Number(i.price))) })),
    subtotal: Number(r.subtotal), discountType: r.discount_type ?? null, discountValue: r.discount_value == null ? null : Number(r.discount_value),
    discountAmount: Number(r.discount_amount ?? 0), total: Number(r.total), costTotal: Number(r.cost_total ?? 0), costKnown: !!r.cost_known,
    paid: { cash: Number(r.paid_cash ?? 0), card: Number(r.paid_card ?? 0), usdc: Number(r.paid_usdc ?? 0), other: Number(r.paid_other ?? 0), credit: Number(r.on_credit ?? 0) },
    cashReceived: r.cash_received == null ? null : Number(r.cash_received), changeGiven: Number(r.change_given ?? 0),
    usdcCode: r.usdc_code ?? null, note: r.note ?? null, status: r.status === 'voided' ? 'voided' : 'completed', createdAt: r.created_at,
  }
}

export async function recordSale(p: {
  lines: CartLine[]; discount: Discount; customerId: string | null; customerName?: string | null; storeId?: string | null; note?: string
  paid: Tenders; cashReceived?: number | null; usdcCode?: string | null
}): Promise<Sale> {
  const { data, error } = await supabase.rpc('business_sale_record', { p: {
    items: p.lines.map(l => ({ item_id: l.itemId, name: l.name.trim(), qty: l.qty, price: cents(l.price) })),
    ...(p.discount && p.discount.value > 0 ? { discount_type: p.discount.type, discount_value: p.discount.value } : {}),
    customer_id: p.customerId, customer_name: p.customerName ?? null, store_id: p.storeId ?? null, note: p.note ?? null,
    paid_cash: cents(p.paid.cash), paid_card: cents(p.paid.card), paid_usdc: cents(p.paid.usdc), paid_other: cents(p.paid.other), on_credit: cents(p.paid.credit),
    cash_received: p.cashReceived == null ? null : cents(p.cashReceived), usdc_code: p.usdcCode ?? null,
  } })
  fail(error)
  return mapSale(Array.isArray(data) ? data[0] : data)
}

export async function listSales(since: Date): Promise<Sale[]> {
  if (import.meta.env.VITE_E2E === '1') {
    try { if (localStorage.getItem('meshport_e2e_business') === '1') return e2eSales() } catch { /* storage off */ }
  }
  const { data, error } = await supabase.from('business_sales').select('*')
    .gte('created_at', since.toISOString()).order('created_at', { ascending: false }).limit(5000)
  fail(error)
  return (data ?? []).map(mapSale)
}

// Test build only (VITE_E2E): a few of today's sales.
function e2eSales(): Sale[] {
  const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString() }
  const base = { storeId: null, customerId: null, customerName: null, discountType: null, discountValue: null, discountAmount: 0, cashReceived: null, changeGiven: 0, usdcCode: null, note: null, status: 'completed' as const }
  return [
    { ...base, id: 'sale3', saleNo: 3, createdAt: at(0, 30), subtotal: 3.67, total: 3.67, costTotal: 2.93, costKnown: true, cashReceived: 5, changeGiven: 1.33, paid: { ...NO_TENDERS, cash: 3.67 },
      items: [{ itemId: 'i1', name: 'Basmati rice', qty: 1, unit: 'kg', price: 1.49, cost: 1.19, total: 1.49 }, { itemId: 'i2', name: 'Full cream milk', qty: 2, unit: 'l', price: 0.65, cost: 0.52, total: 1.3 },
        { itemId: 'i3', name: 'Farm eggs', qty: 1, unit: 'dozen', price: 0.88, cost: 0.7, total: 0.88 }] },
    { ...base, id: 'sale2', saleNo: 2, createdAt: at(0, 20), customerId: 'k1', customerName: 'Ravi Kumar', subtotal: 5, total: 5, costTotal: 4, costKnown: true, paid: { ...NO_TENDERS, cash: 3, credit: 2 },
      items: [{ itemId: 'i4', name: 'Ground coffee', qty: 2, unit: 'pack', price: 2.5, cost: 2, total: 5 }] },
    { ...base, id: 'sale1', saleNo: 1, createdAt: at(0, 10), subtotal: 12.4, total: 12.4, costTotal: 0, costKnown: false, paid: { ...NO_TENDERS, card: 7.4, usdc: 5 },
      items: [{ itemId: null, name: 'Gift basket', qty: 1, unit: 'pc', price: 12.4, cost: null, total: 12.4 }] },
  ]
}

export async function voidSale(id: string): Promise<Sale> {
  const { data, error } = await supabase.rpc('business_sale_void', { p_id: id })
  fail(error)
  return mapSale(Array.isArray(data) ? data[0] : data)
}

// ── Counter dashboard ──────────────────────────────────────────────────────
export type CounterSummary = {
  sales: number; count: number; avg: number
  /** Profit on items with a purchase price; profitPartial = some sold items have none. */
  profit: number; profitPartial: boolean
  /** Paid for sales, by method (credit = sold on credit). */
  byMethod: Tenders
  /** Credit book payments in the period - money in, but not a sale. */
  recovered: number; recoveredByMethod: Record<'cash' | 'card' | 'usdc' | 'other', number>
  /** Cash taken at the counter: cash sales plus credit repaid in cash. */
  cashInDrawer: number
  discounts: number
}

export function counterSummary(sales: Sale[], entries: LedgerEntry[], from: Date, to: Date): CounterSummary {
  const inRange = (iso: string) => { const t = Date.parse(iso); return t >= from.getTime() && t < to.getTime() }
  const s: CounterSummary = { sales: 0, count: 0, avg: 0, profit: 0, profitPartial: false, byMethod: { ...NO_TENDERS },
    recovered: 0, recoveredByMethod: { cash: 0, card: 0, usdc: 0, other: 0 }, cashInDrawer: 0, discounts: 0 }
  for (const x of sales) {
    if (x.status !== 'completed' || !inRange(x.createdAt)) continue
    s.sales += x.total; s.count++; s.discounts += x.discountAmount
    for (const t of TENDERS) s.byMethod[t.id] += x.paid[t.id]
    // Profit: what was charged for items with a cost, less that cost. The
    // discount comes off in proportion to the items it covered.
    const withCost = x.items.filter(i => i.cost != null)
    if (withCost.length < x.items.length) s.profitPartial = true
    const costedSales = withCost.reduce((t, i) => t + i.total, 0)
    const share = x.subtotal > 0 ? costedSales / x.subtotal : 0
    s.profit += costedSales - x.discountAmount * share - withCost.reduce((t, i) => t + cents(i.qty * (i.cost ?? 0)), 0)
  }
  for (const e of entries) {
    if (e.kind !== 'payment' || !inRange(e.createdAt)) continue
    const m = e.method ?? (e.fromPayLink ? 'usdc' : 'other')
    s.recovered += e.amount; s.recoveredByMethod[m] += e.amount
  }
  s.sales = cents(s.sales); s.profit = cents(s.profit); s.discounts = cents(s.discounts); s.recovered = cents(s.recovered)
  for (const t of TENDERS) s.byMethod[t.id] = cents(s.byMethod[t.id])
  for (const k of ['cash', 'card', 'usdc', 'other'] as const) s.recoveredByMethod[k] = cents(s.recoveredByMethod[k])
  s.avg = s.count ? cents(s.sales / s.count) : 0
  s.cashInDrawer = cents(s.byMethod.cash + s.recoveredByMethod.cash)
  return s
}

/**
 * Counter sales as Home and Reports count them (19 Dec): the part not paid in
 * USDC (cash, card, other, on credit). The USDC part already arrived as a
 * payment, so it is counted there; a sale counts as one more sale only when
 * none of it was paid in USDC.
 */
export function offChainSales(sales: Sale[], keep: (s: Sale) => boolean): { amount: number; count: number } {
  let amount = 0, count = 0
  for (const s of sales) {
    if (s.status !== 'completed' || !keep(s)) continue
    amount += s.total - s.paid.usdc
    if (!(s.paid.usdc > 0)) count++
  }
  return { amount: cents(amount), count }
}

// ── Receipt text (share / WhatsApp) ────────────────────────────────────────
export const UNIT_LABEL: Record<string, string> = { pc: 'pc', kg: 'kg', g: 'g', l: 'L', ml: 'ml', dozen: 'dozen', pack: 'pack', box: 'box', m: 'm' }
export const qtyText = (qty: number, unit: string) => `${Number(qty.toFixed(3))} ${UNIT_LABEL[unit] ?? unit}`

export function receiptText(s: Sale, storeName: string): string {
  const lines = [
    `${storeName} · Receipt #${s.saleNo}`,
    new Date(s.createdAt).toLocaleString('en-US', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }),
    ...(s.customerName ? [`Customer: ${s.customerName}`] : []),
    '',
    ...s.items.map(i => `${i.name} · ${qtyText(i.qty, i.unit)} × ${usd(i.price)} = ${usd(i.total)}`),
    '',
    ...(s.discountAmount > 0 ? [`Subtotal ${usd(s.subtotal)}`, `Discount −${usd(s.discountAmount)}`] : []),
    `Total ${usd(s.total)}`,
    ...TENDERS.filter(t => s.paid[t.id] > 0).map(t => `${t.id === 'credit' ? 'On credit' : `Paid by ${t.label.toLowerCase()}`} ${usd(s.paid[t.id])}`),
    ...(s.cashReceived != null && s.changeGiven > 0 ? [`Cash received ${usd(s.cashReceived)} · Change ${usd(s.changeGiven)}`] : []),
    ...(s.status === 'voided' ? ['VOIDED'] : []),
    '',
    'Thank you, come again!',
  ]
  return lines.join('\n')
}
