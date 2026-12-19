// Business → Close the day (19 Dec): the day's takings by method, the cash
// the drawer should hold and what was counted, saved once per store per day
// and shared as a short summary (WhatsApp or copy).
//
// Money in for the day:
//   * counter sales by cash, card and other (their USDC part arrived as a
//     payment, so it is counted with the USDC payments, once);
//   * USDC payments (QR, charges, bills, links);
//   * credit repaid (kept apart: it is not a sale);
//   * sold on credit (not money in yet).
// The drawer should hold: opening cash + cash sales (after change) + credit
// repaid in cash.
import { supabase } from '@/lib/supabase'
import { cents, counterSummary, usd, type Sale } from '@/lib/counterSales'
import type { LedgerEntry } from '@/lib/businessLedger'

export type CloseSummary = {
  /** Counter sales (all of them, any method) and their count. */
  sales: number; count: number
  cash: number; card: number; other: number; credit: number
  /** USDC received: payments at the QR, charges, bills and links (counter sales paid in USDC included). */
  usdc: number; usdcCount: number
  /** Credit repaid today, and the part of it paid in cash. */
  recovered: number; recoveredCash: number
  profit: number; profitPartial: boolean
  /** All money in: cash + card + other + USDC + credit repaid. */
  takings: number
}

export type DayClose = { id: string; storeId: string | null; day: string; openingCash: number; expectedCash: number; countedCash: number
  note: string | null; summary: CloseSummary; createdAt: string }

/** The local calendar day of a date, as 2026-12-19. */
export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const dayRange = (day: string) => { const [y, m, d] = day.split('-').map(Number); return [new Date(y, m - 1, d), new Date(y, m - 1, d + 1)] as const }

export function closeSummary(p: { day: string; sales: Sale[]; entries: LedgerEntry[]; usdc: { amount: number; createdAt: string }[] }): CloseSummary {
  const [from, to] = dayRange(p.day)
  const s = counterSummary(p.sales, p.entries, from, to)
  const usdcIn = p.usdc.filter(x => { const t = Date.parse(x.createdAt); return t >= from.getTime() && t < to.getTime() && x.amount > 0 })
  const usdc = cents(usdcIn.reduce((t, x) => t + x.amount, 0))
  // A credit repaid by pay link arrived as a USDC payment too: don't add it twice.
  const recoveredOffChain = cents(s.recovered - s.recoveredByMethod.usdc)
  return { sales: s.sales, count: s.count, cash: s.byMethod.cash, card: s.byMethod.card, other: s.byMethod.other, credit: s.byMethod.credit,
    usdc, usdcCount: usdcIn.length, recovered: s.recovered, recoveredCash: s.recoveredByMethod.cash, profit: s.profit, profitPartial: s.profitPartial,
    takings: cents(s.byMethod.cash + s.byMethod.card + s.byMethod.other + usdc + recoveredOffChain) }
}

/** What the drawer should hold. */
export const expectedCash = (opening: number, s: CloseSummary) => cents(opening + s.cash + s.recoveredCash)

/** Counted − expected: 0 is right, below 0 short, above 0 over. */
export const cashDifference = (counted: number, expected: number) => cents(counted - expected)

/** The summary to share (WhatsApp / copy). */
export function closeText(p: { business: string; dayLabel: string; summary: CloseSummary; opening: number; counted: number; note?: string | null }): string {
  const s = p.summary, exp = expectedCash(p.opening, s), diff = cashDifference(p.counted, exp)
  const lines = [
    `${p.business} · ${p.dayLabel}`,
    `Money in: ${usd(s.takings)}`,
    s.count ? `Counter sales: ${usd(s.sales)} (${s.count})` : null,
    s.cash ? `Cash: ${usd(s.cash)}` : null,
    s.card ? `Card: ${usd(s.card)}` : null,
    s.usdc ? `USDC: ${usd(s.usdc)} (${s.usdcCount})` : null,
    s.other ? `Other: ${usd(s.other)}` : null,
    s.recovered ? `Credit repaid: ${usd(s.recovered)}` : null,
    s.credit ? `Sold on credit: ${usd(s.credit)}` : null,
    s.profit && !s.profitPartial ? `Profit: ${usd(s.profit)}` : null,
    `Cash drawer: counted ${usd(p.counted)}, expected ${usd(exp)}${diff === 0 ? ' ✓' : diff < 0 ? ` (short ${usd(-diff)})` : ` (over ${usd(diff)})`}`,
    p.note ? `Note: ${p.note}` : null,
  ]
  return lines.filter(Boolean).join('\n')
}

const mapClose = (r: any): DayClose => ({ id: r.id, storeId: r.store_id ?? null, day: r.day, openingCash: Number(r.opening_cash), expectedCash: Number(r.expected_cash),
  countedCash: Number(r.counted_cash), note: r.note ?? null, summary: r.summary as CloseSummary, createdAt: r.created_at })

const e2e = () => { try { return import.meta.env.VITE_E2E === '1' && localStorage.getItem('meshport_e2e_business') === '1' } catch { return false } }
let e2eCloses: DayClose[] = []

export async function listDayCloses(limit = 30): Promise<DayClose[]> {
  if (e2e()) return e2eCloses
  const { data, error } = await supabase.from('business_day_closes').select('*').order('day', { ascending: false }).limit(limit)
  if (error) throw new Error(error.message)
  return (data ?? []).map(mapClose)
}

export async function saveDayClose(p: { storeId: string | null; day: string; opening: number; counted: number; note: string; summary: CloseSummary }): Promise<DayClose> {
  const expected = expectedCash(p.opening, p.summary)
  if (e2e()) {
    const c: DayClose = { id: `c${Date.now()}`, storeId: p.storeId, day: p.day, openingCash: p.opening, expectedCash: expected, countedCash: p.counted,
      note: p.note.trim() || null, summary: p.summary, createdAt: new Date().toISOString() }
    e2eCloses = [c, ...e2eCloses.filter(x => !(x.day === p.day && x.storeId === p.storeId))]
    return c
  }
  const { data, error } = await supabase.rpc('business_day_close', { p_store_id: p.storeId, p_day: p.day, p_opening: p.opening, p_expected: expected,
    p_counted: p.counted, p_note: p.note, p_summary: p.summary })
  if (error) throw new Error(error.message)
  return mapClose(Array.isArray(data) ? data[0] : data)
}
