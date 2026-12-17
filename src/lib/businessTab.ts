// Which app a signed-in account gets: the business app (business Home and
// tabs) or the personal one. Kept apart from merchant.ts (no imports) so the
// rule is tested on its own.
type Status = 'none' | 'pending' | 'approved' | 'rejected' | 'revoked'

/** useBusinessTab's rule. Before the account loads, the last known type on
 *  this device decides (as useAccountKind does): a business that isn't
 *  approved (none yet, pending, revoked) used to open on the personal Home -
 *  its wallet balance card - and swap to the business Home a moment later,
 *  and a reload of /biz/balance was sent back to Home (15 Dec 2026). */
export function businessTabFor(
  s: { loaded: boolean; isMerchant: boolean; status: Status; accountType: 'personal' | 'business' },
  hint: { approved: boolean; business: boolean | null } | null,
): boolean {
  if (s.isMerchant || s.status === 'pending' || s.accountType === 'business') return true
  return !s.loaded && hint?.business === true
}

export type AccountHint = { approved: boolean; business: boolean | null }

/** What this device knows of the account before the server answers. The
 *  hint saved for this wallet wins; with none (first sign-in on this device,
 *  or before the wallet is open), the type picked on the sign-in screen
 *  decides, so the app opens in that mode from the first frame (17 Dec 2026:
 *  a business sign-in opened the personal Home and only switched later).
 *  The picked type can be trusted: an account of the other type is refused
 *  at sign-in (accountRules.decideSignIn). */
export function accountHintFor(
  stored: { w?: unknown; approved?: unknown; business?: unknown } | null,
  wallet: string,
  chosen: 'personal' | 'business' | null,
): AccountHint | null {
  if (stored && wallet && stored.w === wallet) {
    return { approved: stored.approved === true, business: typeof stored.business === 'boolean' ? stored.business : null }
  }
  return chosen ? { approved: false, business: chosen === 'business' } : null
}
