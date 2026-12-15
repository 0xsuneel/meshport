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

// The daily sales goal, per wallet, saved on this device: Home's sales card
// opens with the goal row it will end up with (the bar, or "+ Set a daily
// sales goal") instead of growing a line when the goal loads (15 Dec 2026).
const GOAL_KEY = 'mp_biz_goal:'

/** The goal last seen for this wallet: a number, null for "no goal", or
 *  undefined when this device has never read it. */
export function storedGoal(wallet: string | null | undefined, storage: Pick<Storage, 'getItem'> | null = safeStorage()): number | null | undefined {
  if (!wallet || !storage) return undefined
  try {
    const v = storage.getItem(GOAL_KEY + wallet.toLowerCase())
    if (v == null) return undefined
    if (v === 'none') return null
    const n = Number(v)
    return Number.isFinite(n) && n > 0 ? n : undefined
  } catch { return undefined }
}

export function rememberGoal(wallet: string | null | undefined, goal: number | null, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  if (!wallet || !storage) return
  try { storage.setItem(GOAL_KEY + wallet.toLowerCase(), goal && goal > 0 ? String(goal) : 'none') } catch { /* storage full or off */ }
}

function safeStorage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}
