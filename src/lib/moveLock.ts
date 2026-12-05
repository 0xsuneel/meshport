// lib/moveLock.ts
//
// One move (Transfer, Bring) at a time per wallet, across every tab and
// window of this browser (5 Dec 2026, like Circle's arc-neobank, which holds a
// navigator.locks lock per account while a bridge runs). Each screen already
// refuses a second tap while its own move runs (isConfirmingRef / the claim
// step); this covers the same wallet moving from two tabs at once, where the
// two moves raced for the same nonce on Arc and the same Unified Balance.
//
// Never blocks a move where the browser has no Web Locks API (it runs as
// before), and a lock is let go after MAX_HOLD_MS even if its move never
// settles, so a stuck tab can't keep the wallet locked.

export const MOVE_BUSY_MESSAGE = 'Another transfer from this wallet is still running in another tab or window. Wait for it to finish, then try again.'
export const MAX_HOLD_MS = 15 * 60_000

type Locks = { request: (name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<void>) => Promise<unknown> }

function locksApi(): Locks | null {
  const l = (typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: Locks }).locks : undefined)
  return l && typeof l.request === 'function' ? l : null
}

/**
 * Take the move lock for `wallet`: a function that lets it go, or null when a
 * move from this wallet already holds it (in this tab or another).
 */
export async function tryMoveLock(wallet: string | null | undefined, opts: { maxHoldMs?: number } = {}): Promise<(() => void) | null> {
  const locks = locksApi()
  if (!locks || !wallet) return () => {}
  const name = `meshport-move:${wallet.toLowerCase()}`
  return new Promise<(() => void) | null>(resolve => {
    let settled = false
    const answer = (v: (() => void) | null) => { if (!settled) { settled = true; resolve(v) } }
    locks.request(name, { ifAvailable: true }, async lock => {
      if (!lock) { answer(null); return }
      await new Promise<void>(release => {
        const timer = setTimeout(release, opts.maxHoldMs ?? MAX_HOLD_MS)
        answer(() => { clearTimeout(timer); release() })
      })
    }).catch(() => answer(() => {})) // the API failed: don't block the move
  })
}
