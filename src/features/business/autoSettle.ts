// Business → Auto-settle reminder. Moving money needs a signature from the
// owner's Circle wallet (key split between the phone and Circle), so MeshPort can't settle on its own while the app
// is closed. Instead the merchant picks a schedule (every 6 hours, or daily
// at a time); when it is due and USDC is waiting on other chains, Business
// asks "Time to settle $X" (and a phone notification, when allowed).
import { useEffect, useState } from 'react'

export type AutoSchedule = 'off' | '6h' | 'daily'
export type AutoSettleSettings = { schedule: AutoSchedule; time: string; lastPrompt: number }

const KEY = 'meshport_auto_settle'
const read = (): AutoSettleSettings => {
  try { const v = JSON.parse(localStorage.getItem(KEY) || 'null'); if (v?.schedule) return { time: '21:00', lastPrompt: 0, ...v } } catch { /* storage off */ }
  return { schedule: 'off', time: '21:00', lastPrompt: 0 }
}
const write = (v: AutoSettleSettings) => { try { localStorage.setItem(KEY, JSON.stringify(v)) } catch { /* storage off */ } }

/** When the next reminder is due (ms), from the last one. */
export function nextDue(s: AutoSettleSettings, now = Date.now()): number | null {
  if (s.schedule === 'off') return null
  if (s.schedule === '6h') return (s.lastPrompt || now) + 6 * 3_600_000
  const [h, m] = s.time.split(':').map(Number)
  const at = new Date(now); at.setHours(h || 0, m || 0, 0, 0)
  // Today's time if it hasn't been prompted since then, else tomorrow's.
  if (at.getTime() <= now && s.lastPrompt < at.getTime()) return at.getTime()
  if (at.getTime() <= now) at.setDate(at.getDate() + 1)
  return at.getTime()
}

export function useAutoSettle(waitingTotal: number) {
  const [settings, setSettings] = useState(read)
  const [due, setDue] = useState(false)
  const update = (patch: Partial<AutoSettleSettings>) => setSettings(s => {
    const next = { ...s, ...patch, ...(patch.schedule && patch.schedule !== s.schedule ? { lastPrompt: Date.now() } : {}) }
    write(next); return next
  })

  useEffect(() => {
    const check = () => {
      const at = nextDue(settings)
      if (at === null || waitingTotal < 1 || Date.now() < at) return
      setDue(true)
      update({ lastPrompt: Date.now() })
      try {
        if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
          new Notification('Time to settle your money', { body: `$${waitingTotal.toFixed(2)} USDC is waiting on other networks. Open Balance to settle it to Arc.` })
        }
      } catch { /* notifications unavailable */ }
    }
    check()
    const t = setInterval(check, 60_000)
    return () => clearInterval(t)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [settings.schedule, settings.time, settings.lastPrompt, waitingTotal])

  const at = nextDue(settings)
  const nextLabel = at ? `Next reminder ${new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : undefined
  return { settings, update, due, dismiss: () => setDue(false), nextLabel }
}

// ── Automatic settle (15 Dec 2026) ──────────────────────────────────────────
// USDC paid to the business on another chain moves to its Arc balance by
// itself: at once when a chain holds $5 or more, else once $1 or more has
// waited 12 hours - when
// the owner has MeshPort open (the signature is theirs, made silently on
// this device). Locked wallet: the reminder above stays the way.

export const AUTO_SETTLE_AFTER_MS = 12 * 3_600_000
export const AUTO_SETTLE_MIN = 1
/** $5 or more on a network settles at once, without the 12-hour wait. */
export const AUTO_SETTLE_NOW = 5

const SEEN_KEY = 'meshport_settle_seen'

/** When this device first saw USDC waiting on each chain (kept across visits). */
export function noteWaiting(wallet: string, balances: { id: string; balance: number }[], now = Date.now()): Record<string, number> {
  let all: Record<string, Record<string, number>> = {}
  try { all = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {} } catch { /* storage off */ }
  const prev = all[wallet.toLowerCase()] ?? {}
  const next: Record<string, number> = {}
  for (const c of balances) if (c.balance >= AUTO_SETTLE_MIN) next[c.id] = prev[c.id] ?? now
  all[wallet.toLowerCase()] = next
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(all)) } catch { /* storage off */ }
  return next
}

/**
 * Should a settle start by itself now? Yes when a chain holds at least $1
 * that has waited 12 hours: from its oldest unsettled payment, or from when
 * this device first saw it (a send MeshPort has no payment for). Pure.
 */
export function autoSettleDue(chains: { id: string; balance: number }[], waitingSince: Record<string, number | undefined>, now = Date.now()): boolean {
  return chains.some(c => {
    const since = waitingSince[c.id]
    if (c.balance >= AUTO_SETTLE_NOW) return true
    return c.balance >= AUTO_SETTLE_MIN && since != null && now - since >= AUTO_SETTLE_AFTER_MS
  })
}
