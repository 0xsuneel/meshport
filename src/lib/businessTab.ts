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
