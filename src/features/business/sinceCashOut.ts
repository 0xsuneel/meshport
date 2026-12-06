// Balance tab (6 Dec 2026): money received since the last finished cash out.
// A cash out counts once its trade completed (or was released); payments held
// for review and refunded amounts are left out.

export type CashOutLike = { status: string; createdAt: string; completedAt?: string; releasedAt?: string }
export type PaymentLike = { id: string; createdAt: string; screenFlag?: string | null }

/** When the last finished cash out ended, or null if there was none. */
export function lastCashOutAt(trades: CashOutLike[]): string | null {
  let best: number | null = null
  for (const t of trades) {
    if (t.status !== 'completed' && t.status !== 'released') continue
    const at = Date.parse(t.completedAt ?? t.releasedAt ?? t.createdAt)
    if (Number.isFinite(at) && (best === null || at > best)) best = at
  }
  return best === null ? null : new Date(best).toISOString()
}

export function receivedSince<P extends PaymentLike>(payments: P[], since: string | null, kept: (p: P) => number): { total: number; count: number } {
  const from = since ? Date.parse(since) : -Infinity
  let total = 0, count = 0
  for (const p of payments) {
    if (p.screenFlag || Date.parse(p.createdAt) <= from) continue
    const k = kept(p)
    if (k <= 0) continue
    total += k; count++
  }
  return { total, count }
}
