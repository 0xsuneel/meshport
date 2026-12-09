/**
 * Opening the wallet - handed to the wallet provider.
 *
 * The app never holds a wallet key. The Circle wallet (wallet/circleWallet.ts,
 * opened with Google) registers an opener with setWalletOpener; it
 * returns the signer for an address (a WalletAccount) or null. openWallet
 * puts that signer in the auth store. With no provider registered there is
 * nothing to open, and screens that need a signature say so
 * (walletUnavailableMessage).
 *
 * If a non-silent open fails, `walletRecoveryNeeded` is set on the UI store,
 * for the wallet provider's UI to act on.
 */
import { useAuthStore, useUIStore } from '@/store'
import type { WalletAccount } from '@/wallet'
import { walletGeneration, noteRestoring, startWalletReadiness } from './walletReadiness'

export type WalletOpener = (walletAddress: string) => Promise<WalletAccount | null>
let opener: WalletOpener | null = null

/** Called by the wallet provider once it is ready (null to remove it). */
export function setWalletOpener(fn: WalletOpener | null): void { opener = fn }

/** What to tell someone whose wallet didn't open. */
export function walletUnavailableMessage(): string {
    return "Your wallet isn't open. Tap Sign in at the top of the screen to sign in with Google again, then try again."
}

// One attempt at a time: several screens ask on mount.
let inFlight: { promise: Promise<boolean>; generation: number } | null = null

export async function openWallet(opts?: { silent?: boolean }): Promise<boolean> {
  startWalletReadiness()
  const running = inFlight
  if (running && running.generation === walletGeneration()) {
    const ok = await running.promise
    if (!ok && !opts?.silent) flagRecovery()
    return ok
  }
  const generation = walletGeneration()
  const promise = (async () => {
    noteRestoring(true)
    let error: string | null = null
    const started = performance.now()
    let ok = false
    try {
      ok = await attemptOpen(generation)
      if (!ok) error = opener ? 'the wallet provider did not open the wallet' : null
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      noteRestoring(false, error)
      void import('./walletEvents').then(m => m.logWalletEvent({
        event: 'open', ok, ms: performance.now() - started, error: ok ? undefined : error ?? 'no wallet provider',
        detail: opts?.silent ? 'silent' : undefined,
      })).catch(() => {})
    }
    if (generation !== walletGeneration()) return false
    if (!opts?.silent && !ok) flagRecovery()
    return ok
  })()
  const entry = { promise, generation }
  inFlight = entry
  try { return await promise } finally { if (inFlight === entry) inFlight = null }
}

function flagRecovery() {
  const { walletAddress, signer } = useAuthStore.getState()
  useUIStore.getState().setWalletRecoveryNeeded(!!walletAddress && !signer)
}

async function attemptOpen(generation: number): Promise<boolean> {
  const { walletAddress, signer } = useAuthStore.getState()
  if (signer) return true
  if (!walletAddress || !opener) return false
  const account = await opener(walletAddress)
  if (!account) return false
  // Only if it still belongs to the account this attempt started for.
  const cur = useAuthStore.getState()
  if (generation !== walletGeneration() || cur.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()) return false
  cur.setWallet(walletAddress, account)
  return true
}
