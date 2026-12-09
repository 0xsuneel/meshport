// ── Payment readiness: the one way a payment gets its signer ────────────────
// Every screen that moves money (Pay, Chat pay, Swap, Bridge, Claim, P2P,
// Bulk pay, Business, Rewards...) goes through here instead of each reading
// `signer` from the store and opening the wallet its own way:
//
//   prepareSigner(passcode?)   - as early as possible (the moment the
//                                passcode is typed, or the screen opens):
//                                starts opening the wallet. Never waits,
//                                never shows a banner.
//   getReadySigner(passcode?)  - right before signing: the signer for THIS
//                                account, or null. Joins whatever
//                                prepareSigner started (openWallet is
//                                single-flight).
//   preparePayments()          - on a payment screen opening: the wallet plus
//                                Arc RPC and the pay-intent service.
//
// An address is never taken as a signer. The signer returned is checked to
// belong to the account still signed in (an account switch or logout while
// the wallet was opening returns null). The app lock doesn't close the
// wallet (store lock()), so preparing goes on behind the lock screen - but
// getReadySigner returns null while it's up: payments only run unlocked.

import { useEffect } from 'react'
import { useAuthStore } from '@/store'
import type { WalletAccount } from '@/wallet'
import { startWalletReadiness, walletGeneration, useWalletReadiness, type WalletPhase } from './walletReadiness'

/**
 * Starts getting the signer ready without waiting: opens the wallet through
 * the wallet provider. Safe to call any number of times. The passcode the
 * person just typed is not needed (the app passcode never opens a wallet);
 * the parameter stays so callers don't change when a provider is added.
 */
export function prepareSigner(_passcode?: string): void {
  startWalletReadiness()
  const { walletAddress, signer } = useAuthStore.getState()
  if (!walletAddress || signer) return
  void import('./restoreWallet')
    .then(m => m.openWallet({ silent: true }))
    .catch(() => {})
}

/**
 * The signer for the signed-in account, opening the wallet if needed. Null
 * when it can't be opened, the app is locked, or the account changed
 * meanwhile. Never throws. `silent`: a failure doesn't raise the app-wide
 * recovery banner. (`_passcode`: see prepareSigner.)
 */
export async function getReadySigner(_passcode?: string, opts?: { silent?: boolean }): Promise<WalletAccount | null> {
  startWalletReadiness()
  const start = useAuthStore.getState()
  if (!start.walletAddress || start.isLocked) return null
  const generation = walletGeneration()
  let signer = start.signer
  if (!signer) {
    try {
      const { openWallet } = await import('./restoreWallet')
      if (!(await openWallet(opts))) return null
    } catch {
      return null
    }
    signer = useAuthStore.getState().signer
  }
  const now = useAuthStore.getState()
  if (!signer || generation !== walletGeneration() || !now.walletAddress) return null
  if (signer.address.toLowerCase() !== now.walletAddress.toLowerCase()) return null
  return signer
}

/** On a payment screen opening: the wallet, Arc RPC and the pay-intent service, all at once. */
export function preparePayments(): void {
  prepareSigner()
  void import('./arcService').then(m => m.warmArcRpc()).catch(() => {})
  void import('./payIntentService').then(m => { void m.warmPayIntent() }).catch(() => {})
  // The Circle wallet: wake its signing path too (no signature, nothing sent).
  if (useAuthStore.getState().walletSource === 'circle') void import('@/wallet/circle').then(m => m.warmCircleSigning()).catch(() => {})
}

/** preparePayments() once when a payment screen mounts. */
export function usePreparePayments(): void {
  useEffect(() => { preparePayments() }, [])
}

/** The wallet's readiness for a payment screen's own display ("Opening your wallet…"). */
export function usePaymentReadiness(): { phase: WalletPhase; ready: boolean; opening: boolean } {
  const phase = useWalletReadiness(s => s.phase)
  return {
    phase,
    ready: phase === 'signer_ready',
    opening: phase === 'initializing' || phase === 'recovering',
  }
}
