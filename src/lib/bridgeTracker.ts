/**
 * bridgeTracker.ts - claim/bridge notification helpers
 *
 * IMPORTANT - audit note: this file used to also contain an entire second,
 * independent claim-tracking system built on a separate `bridge_sessions`
 * table: saveBridgeSession/updateBridgeSession (writes), startBridgePoller
 * (an active setInterval loop hitting Circle's attestation API directly),
 * checkAttestation, notifyClaimStarted, and a STATUS_META label map for its
 * own separate status enum ('burning'/'attesting'/'minting'/'arrived'/...).
 *
 * None of the writer/poller functions were called from anywhere in the app
 * - confirmed via a full-codebase audit - but they still shipped in the
 * bundle, including a hardcoded Supabase service_role key (bypasses RLS)
 * used only by those dead functions. That's a real credential exposure
 * regardless of whether the code calling it ever ran, since anyone can read
 * a shipped JS bundle. All of it has been removed.
 *
 * The one thing that WAS live here - notifyClaimArrived - is kept. It's
 * called from exactly one place (MultichainClaimPage.tsx's Realtime
 * claims.status subscription effect), only after claims.status has
 * genuinely reached 'completed'. claims.status is the single source of
 * truth for claim progress end-to-end; this file no longer has (or should
 * ever regain) any competing notion of "done".
 */
import { useNotificationStore } from '@/store'
import { formatAmount, trimTrailingZeros } from './utils'
import { isMerchantClaim } from './merchant'

// ── Push notification helpers ─────────────────────────────────────────────────
export function notifyClaimArrived(amount: number, sourceChain: string, timeTakenMs?: number, createdAt?: string, claimId?: string, token = 'USDC') {
  const chainLabel = /^unknown$/i.test(sourceChain || '') || !sourceChain ? 'another network'
    : sourceChain.replace(/_Sepolia|_Testnet|_Fuji/g, '').replace(/_/g, ' ')
  const timeStr = timeTakenMs ? ` in ${Math.round(timeTakenMs / 1000)}s` : ''
  // USDC (default), or EURC / cirBTC brought in over Circle CCTPx.
  const amountText = token === 'cirBTC' ? `${trimTrailingZeros(amount.toFixed(8))} cirBTC` : `${formatAmount(amount)} ${token}`
  useNotificationStore.getState().addNotification({
    // Stable, claim-derived id - same convention notifyPaymentReceived
    // already uses. addNotification dedupes by id (both against the live
    // list and its permanent seen-ids ledger), so even if some future
    // caller re-invokes this for the same claim, the store itself refuses
    // to show it twice instead of relying solely on the caller to have
    // gotten its own guard right.
    id:      claimId ? `claim_${claimId}` : undefined,
    type:    'payment_received',
    // "Claimed from {chain}" - matches ActivityPage.tsx's label for the
    // same claim row (deriveActivityRow / DetailSheet), not the old
    // generic "Funds Arrived!".
    // A merchant's claim moves other-chain money to Arc - same wording as the Hub.
    ...(isMerchantClaim({ createdAt: createdAt ?? new Date().toISOString(), sourceChain })
      ? { title: 'Settled to Arc',
          body:  `$${formatAmount(amount)} USDC from ${chainLabel} is in your Arc balance` }
      : { title: `Claimed from ${chainLabel}`,
          body:  `${amountText} arrived on Arc from ${chainLabel}${timeStr}` }),
    isRead:  false,
    timestamp: createdAt,
  })
  // The phone-shade notification comes from the store (lib/systemNotify.ts),
  // tagged like the server's claim push so they don't stack.
}

// formatAmount is now imported from ./utils (fixed there to trim trailing
// zeros, e.g. 1.1 -> "1.1" not "1.10") instead of this file keeping its own
// separate, slightly-different local copy (which only special-cased exact
// whole numbers and still padded e.g. 1.1 to "1.10").

// ── Web Push API (shows OS notification even when app is backgrounded) ─────
export async function requestPushPermission(): Promise<boolean> {
  if (!('Notification' in window)) return false
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  const result = await Notification.requestPermission()
  return result === 'granted'
}

