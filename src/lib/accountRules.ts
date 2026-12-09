// src/lib/accountRules.ts
//
// Account-type rules for signing in (pure - no I/O, unit tested).
//
// The first auth screen asks two things: Create account or Log in, and
// Personal or Business. An account's type is fixed when it is created
// (users.account_type, guarded server-side), so:
//   - A wallet of the other type (Log in or Create) → mismatch: refused, the
//     person goes back and picks the account's own type
//   - Log in with no MeshPort account yet       → no_account (offer to create
//     one with this same wallet, of the type picked)
//   - Create account with a login/wallet that
//     already has a MeshPort account            → already_exists (offer Log in)
// Only the Create account path may create a new account.

import type { AccountKind } from './onchainNames'

export type AuthMode = 'create' | 'login'

/** What MeshPort has for this login / wallet: no account, or its type. */
export type FoundAccount = 'none' | AccountKind

export type AccessDecision =
  | { kind: 'allow' }
  | { kind: 'mismatch'; existing: AccountKind }
  | { kind: 'no_account' }
  | { kind: 'already_exists'; existing: AccountKind }

/**
 * @param chosen the type picked on the entry screen (null = not chosen, e.g.
 *   an older in-progress sign-in: the found account's own type is used)
 * @param found  the account this login / wallet already has
 * @param mode   Create account or Log in
 */
export function decideAccountAccess(chosen: AccountKind | null, found: FoundAccount, mode: AuthMode): AccessDecision {
  if (mode === 'create') {
    if (found === 'none') return { kind: 'allow' }
    // A wallet of the other type never gets in through this type's screen.
    return chosen && chosen !== found ? { kind: 'mismatch', existing: found } : { kind: 'already_exists', existing: found }
  }
  if (found === 'none') return { kind: 'no_account' }
  if (chosen && chosen !== found) return { kind: 'mismatch', existing: found }
  return { kind: 'allow' }
}

/**
 * An account exists when there is a users row with a username (a row is only
 * ever written by the claim-username step, with its username). Anything but
 * account_type = 'business' is a personal account.
 */
export function foundAccountOf(user: { username?: string | null; account_type?: string | null } | null | undefined): FoundAccount {
  if (!user || !user.username) return 'none'
  return user.account_type === 'business' ? 'business' : 'personal'
}

/**
 * One way in (no separate Create account / Sign in): Google, then the type
 * picked on the first screen. No account yet → make one (claim a username);
 * an account of that type → straight in; the other type → refused.
 */
export function decideSignIn(chosen: AccountKind | null, found: FoundAccount): AccessDecision {
  if (found === 'none') return { kind: 'allow' }
  if (chosen && chosen !== found) return { kind: 'mismatch', existing: found }
  return { kind: 'allow' }
}
