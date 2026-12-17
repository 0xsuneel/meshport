import type { ReactNode } from 'react'

// ─── Domain types ────────────────────────────────────────────────────────────

export type PaymentStatus = 'received' | 'to_settle' | 'refunded'

export interface Payment {
  id: string
  from: string        // e.g. "rahul.arc" or "0x8f2a…41c9"
  amount: string      // pre-formatted, e.g. "$48.00"
  chainLabel: string  // e.g. "Arc", "Base"
  chainLogo: string   // URL; falls back to letter circle
  time: string        // ISO timestamp
  order?: string      // optional order reference
  /** The payer's full wallet address (search finds a pasted address). */
  wallet?: string
  status: PaymentStatus
  /** Arrived after its order expired */
  late?: boolean
  /** Sender is on USDC's blocklist (screening) - don't ship, no refund */
  blocked?: boolean
  /** Part of it was refunded (pre-formatted total, e.g. "$5.00"); absent when none or all of it */
  partlyRefunded?: string
  /** The payer's profile photo (MeshPort users who have one) */
  avatar?: string | null
  /** How it was collected (27 Nov) - what the business sees instead of an
   *  order number: Shop QR, a charge (by what it was for), a bill, a transfer. */
  via?: PaymentVia
  /** Payment charges MeshPort kept, and how much of them came back on a refund (numbers, USD). */
  charges?: number
  chargesReturned?: number
  /** Store / counter, staff member and the reference (refunds, support). */
  store?: string | null
  staff?: string | null
  reference?: string | null
  /** The owner's own transfer between chains: listed, never counted as received. */
  own?: boolean
}

export type PaymentViaKind = 'shop' | 'charge' | 'bill' | 'request' | 'transfer' | 'link'
export interface PaymentVia { kind: PaymentViaKind; tag: string; detail?: string | null }

export interface Chain {
  id: string
  label: string
  logo: string
  balance: string     // pre-formatted, e.g. "$312.40"
  /** Settle just this chain (like Bring Funds); absent = no button. */
  onSettle?: () => void
  settleDisabled?: boolean
}

export interface SettlementHistoryItem {
  id: string
  amount: string      // pre-formatted
  chainLabels: string[]
  when: string        // ISO
  status: 'completed' | 'in_progress' | 'failed'
  /** Settle all record: its settlement ID (STL-…), shown on the row */
  code?: string
  /** Lowercase text the search matches: settlement ID and every transaction hash */
  searchText?: string
}

export interface SettleProgressRow {
  id: string
  label: string       // chain name
  logo: string
  amount: string      // pre-formatted
  stage: 'waiting' | 'sending' | 'bridging' | 'verifying' | 'arrived' | 'failed' | 'skipped'
  message?: string
  /** The amount as a number (sent, or planned before it leaves). */
  value?: number
  /** What landed on Arc (after fees). */
  arrived?: number
  fee?: number
  /** It left its network (burned): if it doesn't arrive, it can be recovered. */
  leftNetwork?: boolean
  /** Sent a while ago and still not on Arc: offer Recover. */
  stuck?: boolean
  /** Recover can run for this network (it has a claim to finish). */
  recoverable?: boolean
  /** Its transactions: sent on its network, received on Arc (with explorer links). */
  burnHash?: string
  burnHref?: string
  arcHash?: string
  arcHref?: string
  /** When it left its network / landed on Arc. */
  sentAt?: string
  arrivedAt?: string
  /** Recover's answer, shown under the network. */
  recover?: { busy?: boolean; text?: string; tone?: 'ok' | 'wait' | 'bad' }
}

// ─── Motion presets ──────────────────────────────────────────────────────────
// The business UI kit was prototyped with its own springs, which overshoot and
// settle back (a rubber-band bounce). The rest of the app moved to tweens that
// land once, iOS-style (src/lib/motion.ts). These keep the old names but now
// ARE those shared tweens, so every business surface - tab pills, the keypad,
// QR cards, list rows, the passcode and voice sheets - moves like the rest of
// the app instead of bouncing differently.
import type { Transition } from 'framer-motion'
import { EASE_OUT, PAGE_TRANSITION, SHEET_SPRING } from '@/lib/motion'
import { appLocale } from '@/lib/appLocale'

export const springs: Record<'snappy' | 'gentle' | 'sheet', Transition> = {
  snappy: { duration: 0.18, ease: EASE_OUT },
  gentle: PAGE_TRANSITION,
  sheet:  SHEET_SPRING,
}

// ─── Tiny formatting helpers (pure, no deps) ─────────────────────────────────

export function formatTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })
}

/** "2:05 PM" today, "Yesterday 2:05 PM", "3 Dec, 2:05 PM" (older), with
 *  the year once it isn't this year - a lone time on an old payment read
 *  as if it came in today (6 Dec 2026). */
export function formatWhen(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const time = formatTime(iso)
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  if (diff === 0) return time
  if (diff === 1) return `Yesterday ${time}`
  const date = d.toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })
  return `${date}, ${time}`
}

export function formatDay(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  if (d.toDateString() === now.toDateString()) return 'Today'
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return d.toLocaleDateString(appLocale(), { weekday: 'short', month: 'short', day: 'numeric' })
}

export function groupByDay(payments: Payment[]): Array<{ day: string; total: string; items: Payment[] }> {
  const map = new Map<string, Payment[]>()
  for (const p of payments) {
    const key = new Date(p.time).toDateString()
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(p)
  }
  return Array.from(map.entries()).map(([key, items]) => {
    // Sum amounts for the day header (a refunded payment isn't money kept)
    const sum = items.filter(p => p.status !== 'refunded' && !p.own).reduce((acc, p) => {
      const n = parseFloat(p.amount.replace(/[^0-9.]/g, ''))
      return acc + (isNaN(n) ? 0 : n)
    }, 0)
    return {
      day: formatDay(new Date(key).toISOString()),
      total: `$${sum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      items,
    }
  })
}

// ─── Re-export ReactNode so components only need one import ──────────────────
export type { ReactNode }
