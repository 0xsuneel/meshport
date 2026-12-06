// One customer's spending pattern (6 Dec 2026): what they paid in each of the
// last six months, and the weekday and hour they usually come. Refunded
// payments don't count. Times are the device's local time.

export type InsightPayment = { id: string; amount: number; createdAt: string }
export type MonthBar = { key: string; label: string; total: number }
export type CustomerInsights = { months: MonthBar[]; usualDay: number | null; usualHour: number | null }

/** The most common value, if it shows up at least twice and more often than any other. */
function clearFavourite(values: number[]): number | null {
  const n = new Map<number, number>()
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1)
  const ranked = [...n.entries()].sort((a, b) => b[1] - a[1])
  if (!ranked.length || ranked[0][1] < 2) return null
  if (ranked[1] && ranked[1][1] === ranked[0][1]) return null
  return ranked[0][0]
}

export function customerInsights(payments: InsightPayment[], refunded: Set<string>, now = new Date(), locale?: string): CustomerInsights {
  const counted = payments.filter(p => !refunded.has(p.id) && Number.isFinite(Date.parse(p.createdAt)))
  const months: MonthBar[] = []
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
    months.push({ key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleDateString(locale, { month: 'short' }), total: 0 })
  }
  const byKey = new Map(months.map(m => [m.key, m]))
  for (const p of counted) {
    const d = new Date(p.createdAt)
    const m = byKey.get(`${d.getFullYear()}-${d.getMonth()}`)
    if (m) m.total += p.amount
  }
  // A pattern needs a few visits to mean anything.
  const enough = counted.length >= 3
  return {
    months,
    usualDay: enough ? clearFavourite(counted.map(p => new Date(p.createdAt).getDay())) : null,
    usualHour: enough ? clearFavourite(counted.map(p => new Date(p.createdAt).getHours())) : null,
  }
}

/** "Saturdays", "around 6 PM" - the parts of the usual-visit line. */
export function usualVisitText(i: Pick<CustomerInsights, 'usualDay' | 'usualHour'>, locale?: string): string | null {
  const day = i.usualDay === null ? null
    : `${new Date(2024, 0, 7 + i.usualDay).toLocaleDateString(locale, { weekday: 'long' })}s` // 7 Jan 2024 was a Sunday
  const hour = i.usualHour === null ? null
    : new Date(2024, 0, 1, i.usualHour).toLocaleTimeString(locale, { hour: 'numeric' })
  if (day && hour) return `Usually comes on ${day}, around ${hour}`
  if (day) return `Usually comes on ${day}`
  if (hour) return `Usually comes around ${hour}`
  return null
}
