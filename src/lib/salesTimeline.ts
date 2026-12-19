// Business → Sales timeline (19 Dec): counter sales and USDC payments in one
// list, newest first. A counter sale paid (partly) in USDC is one row: its
// payment is the sale, so the payment isn't listed again.
import type { Sale } from '@/lib/counterSales'

export type TimelinePayment = { id: string; intentId: string; amount: number; createdAt: string; from: string; customerUsername: string | null }
export type TimelineRow =
  | { kind: 'sale'; at: string; amount: number; sale: Sale }
  | { kind: 'usdc'; at: string; amount: number; payment: TimelinePayment }
export type TimelineFilter = 'all' | 'counter' | 'usdc'

export function salesTimeline(p: {
  sales: Sale[]; payments: TimelinePayment[]
  /** Bills and requests: a counter sale's USDC part is paid through the bill whose code it carries. */
  orders: { id: string; code: string }[]
  from: Date; to: Date; filter?: TimelineFilter
}): TimelineRow[] {
  const inRange = (iso: string) => { const t = Date.parse(iso); return t >= p.from.getTime() && t < p.to.getTime() }
  const codes = new Set(p.sales.filter(s => s.usdcCode).map(s => s.usdcCode!))
  const saleIntents = new Set(p.orders.filter(o => codes.has(o.code)).map(o => o.id))
  const f = p.filter ?? 'all'
  const rows: TimelineRow[] = []
  if (f !== 'usdc') for (const s of p.sales) if (inRange(s.createdAt)) rows.push({ kind: 'sale', at: s.createdAt, amount: s.status === 'voided' ? 0 : s.total, sale: s })
  if (f !== 'counter') for (const x of p.payments) if (inRange(x.createdAt) && !saleIntents.has(x.intentId)) rows.push({ kind: 'usdc', at: x.createdAt, amount: x.amount, payment: x })
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

/** The timeline's total: what was sold (voids out, each sale once). */
export const timelineTotal = (rows: TimelineRow[]) => Math.round(rows.reduce((t, r) => t + r.amount, 0) * 100) / 100
