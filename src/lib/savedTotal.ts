import { useEffect } from 'react'
import { create } from 'zustand'
import { useAuthStore } from '@/store'
import { formatAmount } from './utils'

// How much USDC the person has set aside in savings pots (Save page). The
// money is still in the wallet, so every USDC spend path subtracts this from
// the balance: Pay/Send, Swap, Chat pay and Transfer. Cached per wallet so a
// cold start knows the number before the network answers.

const KEY = (addr: string) => `meshport_saved_total:${addr.toLowerCase()}`
const STALE_MS = 60_000

interface SavedTotalState {
  wallet: string | null
  total: number
  fetchedAt: number
  set: (wallet: string, total: number) => void
}

export const useSavedTotalStore = create<SavedTotalState>()(set => ({
  wallet: null, total: 0, fetchedAt: 0,
  set: (wallet, total) => {
    try { localStorage.setItem(KEY(wallet), String(total)) } catch { /* private mode */ }
    set({ wallet, total, fetchedAt: Date.now() })
  },
}))

function cached(wallet: string): number {
  try { return Number(localStorage.getItem(KEY(wallet))) || 0 } catch { return 0 }
}

let inflight: Promise<void> | null = null
export function refreshSavedTotal(force = false): Promise<void> {
  const wallet = useAuthStore.getState().walletAddress
  if (!wallet) return Promise.resolve()
  const s = useSavedTotalStore.getState()
  if (!force && s.wallet === wallet && Date.now() - s.fetchedAt < STALE_MS) return Promise.resolve()
  if (inflight) return inflight
  inflight = (async () => {
    try {
      const { listPots, potsTotal } = await import('./savingsPots')
      useSavedTotalStore.getState().set(wallet, potsTotal(await listPots()))
    } catch { /* keep the last known total */ } finally { inflight = null }
  })()
  return inflight
}

/** USDC held in savings pots for the current wallet (0 when none). */
export function useSavedTotal(): number {
  const wallet = useAuthStore(s => s.walletAddress)
  const { wallet: w, total } = useSavedTotalStore()
  useEffect(() => { void refreshSavedTotal() }, [wallet])
  if (!wallet) return 0
  return w === wallet ? total : cached(wallet)
}

/** The message when a USDC amount would dip into money kept in pots. */
export function potsHoldMessage(saved: number): string {
  return `$${formatAmount(saved)} is in your savings pots. Move it back in Save to spend it.`
}

/** True when `amount` fits the balance but not the balance minus pots. */
export function dipsIntoPots(amount: number, balance: number, saved: number): boolean {
  return saved > 0 && amount <= balance + 1e-9 && amount > Math.max(0, balance - saved) + 1e-9
}
