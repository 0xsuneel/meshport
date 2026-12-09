// warmSignIn.ts - a returning account signing in again (after a sign-out, or
// on a new device) used to open Home on empty Chats, Recents and Rewards for
// several seconds (9 Dec): sign-out clears this device's copies, and every
// read waited for this new session to be linked to the account, which only
// started once Home was already up (AppLayout).
//
// Google sends the person back, and they then spend a few seconds choosing
// their passcode. This uses that time: it finds the account for the wallet,
// links the session (the wallet signs one message - the same step AppLayout
// runs; it's shared, so it never runs twice), and loads the first page of
// chats, activity and rewards, so the screens open on them.
// Best-effort: anything that fails here just loads on its own screen later.
import type { WalletAccount } from '@/wallet'

let running: Promise<void> | null = null

export function warmReturningSignIn(address: string, account: WalletAccount): Promise<void> {
  if (running) return running
  running = (async () => {
    const { getUserByWalletAddress, syncAuthUidToProfile, fetchConversations } = await import('./supabase')
    const existing = await getUserByWalletAddress(address, { fresh: true }).catch(() => null)
    // A new account: nothing to warm (the username step comes next).
    if (!existing?.id || !existing.username) return
    if (!(await syncAuthUidToProfile(existing.id, account))) return
    // Chats: the in-memory copy only (fetchConversations keeps it briefly,
    // and the account step fetches again as Home opens) - the stored copy is
    // written by the Chats list itself, after it hides archived chats.
    const { prefetchActivity } = await import('@/hooks/useActivity')
    await Promise.allSettled([
      fetchConversations(existing.id),
      prefetchActivity(address),
      warmRewards(existing.id, address),
    ])
  })().catch(() => {}).finally(() => { running = null })
  return running
}

async function warmRewards(userId: string, address: string) {
  const r = await import('./rewards')
  const [pts, claims, history, offChain, onChain] = await Promise.all([
    r.fetchUserPoints(userId), r.fetchClaimsHistory(userId), r.fetchPointHistory(userId),
    r.fetchDailyClaimedPoints(userId), r.getDailyClaimedOnChain(address),
  ])
  const { writeRewardsCache } = await import('./rewardsCache')
  // Signed out (or another wallet) meanwhile: don't leave its numbers here.
  const { useAuthStore } = await import('@/store')
  if (useAuthStore.getState().walletAddress?.toLowerCase() !== address.toLowerCase()) return
  writeRewardsCache(userId, { totalPoints: pts.totalPoints, lifetimePoints: pts.lifetimePoints, claims, history, dailyClaimed: Math.max(offChain, onChain) })
}
