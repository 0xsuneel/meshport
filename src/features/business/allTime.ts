// Reports → All time (6 Dec 2026): totals since the first payment, from the
// payments the app has loaded (already net of refunds).

export type AllTimePayment = { amount: number; createdAt: string; customerUsername?: string | null; from: string }

export type AllTime = {
  total: number
  count: number
  customers: number
  /** First payment. */
  since: Date | null
  bestMonth: { label: string; total: number } | null
  bestDay: { label: string; total: number } | null
}

export function allTimeStats(payments: AllTimePayment[], locale?: string): AllTime {
  let total = 0, count = 0, first = Infinity
  const who = new Set<string>()
  const months = new Map<string, { at: Date; total: number }>()
  const days = new Map<string, { at: Date; total: number }>()
  for (const p of payments) {
    if (!(p.amount > 0)) continue
    const at = new Date(p.createdAt)
    if (Number.isNaN(at.getTime())) continue
    total += p.amount; count++
    first = Math.min(first, at.getTime())
    who.add(p.customerUsername ? p.customerUsername.toLowerCase() : p.from.toLowerCase())
    const mk = `${at.getFullYear()}-${at.getMonth()}`, dk = `${mk}-${at.getDate()}`
    const m = months.get(mk) ?? { at, total: 0 }; m.total += p.amount; months.set(mk, m)
    const d = days.get(dk) ?? { at, total: 0 }; d.total += p.amount; days.set(dk, d)
  }
  const best = (m: Map<string, { at: Date; total: number }>) => [...m.values()].sort((a, b) => b.total - a.total || a.at.getTime() - b.at.getTime())[0]
  const bm = best(months), bd = best(days)
  return {
    total, count, customers: who.size,
    since: Number.isFinite(first) ? new Date(first) : null,
    bestMonth: bm ? { label: bm.at.toLocaleDateString(locale, { month: 'long', year: 'numeric' }), total: bm.total } : null,
    bestDay: bd ? { label: bd.at.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }), total: bd.total } : null,
  }
}
