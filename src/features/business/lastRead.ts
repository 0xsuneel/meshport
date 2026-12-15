/**
 * lastRead - what the Business tab last read, per wallet (or login), kept for
 * the app session (15 Dec 2026).
 *
 * Each Business tab (Home, Payments, Balance…) is its own page, so moving
 * between them builds the page again. Every figure read on open - USDC on
 * other networks, the Settle all wait, cash outs - used to start empty each
 * time: the Balance card showed the Arc part alone, "Checking other
 * networks…" and loading bars, then jumped to the full total a second or two
 * later; Home's "on other networks" line came and went. The tab now opens with
 * the last figure it read and refreshes it quietly.
 */
export interface LastRead<T> {
  get(key: string | null | undefined): T | undefined
  set(key: string | null | undefined, value: T): void
  clear(): void
}

export function lastRead<T>(): LastRead<T> {
  const m = new Map<string, T>()
  const k = (key: string | null | undefined) => (key ? key.toLowerCase() : '')
  return {
    get: key => (k(key) ? m.get(k(key)) : undefined),
    set: (key, value) => { if (k(key)) m.set(k(key), value) },
    clear: () => m.clear(),
  }
}

/**
 * The stale-balance notice ("Updated 5 min ago") only once the read made on
 * open has had its chance: a read that lands clears it, so showing it before
 * that only flashes a line on the card for a moment on every visit.
 */
export function shownBalanceNotice(notice: string | null, openReadSettled: boolean): string | null {
  return openReadSettled ? notice : null
}
