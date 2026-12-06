/// <reference types="vite/client" />
import { createClient } from '@supabase/supabase-js'
import type { LocalSummary } from './localChat'

const SUPABASE_URL  = (import.meta.env.VITE_SUPABASE_URL  as string) || ''
const SUPABASE_ANON = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || ''

if (!SUPABASE_URL || !SUPABASE_ANON) {
  console.error('[Supabase] Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY - the app will still boot, but every Supabase-backed feature (auth, activity, chat, P2P, notifications, etc.) will fail until these are set.')
}

// BUG FIX: createClient() throws synchronously ("supabaseUrl is required.")
// when handed an empty string, and this module is imported - transitively -
// by nearly the entire app. That throw during module evaluation crashed the
// WHOLE React module graph before a single component could render, leaving
// a permanently blank screen with no visible error (a module-load failure
// like this doesn't go through console.error, so it's invisible to normal
// error monitoring). The only symptom was index.html's generic 10s "Taking
// longer than usual to load" watchdog, which misleadingly suggests a stale
// deploy rather than the real cause. Falling back to a syntactically valid
// placeholder lets the app boot normally instead; every real Supabase call
// still fails (a network error against a nonexistent project), which the
// rest of the codebase already handles gracefully (retries, toasts, safe
// fallback values) rather than crashing outright.
// Database and sign-in requests give up after 20 s. On a phone switching
// networks a reply can be lost: the server answered (its log says 200) but
// the phone never got it, and fetch then waits for minutes. The auth client
// holds its session lock while it waits, and every other database call waits
// behind that lock - Business sat on loading placeholders while the balances
// (read from the chains, not the database) showed (14 Nov). Timed out, the
// call fails like any network error and the screens' own retry loads it.
// File uploads and server functions (/storage, /functions) can take longer
// and keep no limit; a request that brings its own abort signal keeps it too.
export const SUPABASE_FETCH_TIMEOUT_MS = 20_000
export function timedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (/\/(storage|functions)\/v1\//.test(url) || typeof AbortController === 'undefined') return fetch(input, init)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), SUPABASE_FETCH_TIMEOUT_MS)
  let signal: AbortSignal = ctrl.signal
  if (init?.signal) {
    const any = (AbortSignal as unknown as { any?: (s: AbortSignal[]) => AbortSignal }).any
    if (!any) { clearTimeout(timer); return fetch(input, init) }
    signal = any([init.signal, ctrl.signal])
  }
  return fetch(input, { ...init, signal }).finally(() => clearTimeout(timer))
}

export const supabase = createClient(
  SUPABASE_URL  || 'https://placeholder.supabase.co',
  SUPABASE_ANON || 'placeholder-anon-key',
  {
    auth: {
      persistSession: true, autoRefreshToken: true,
      // Supabase's own sign-in links only (a session token in the URL).
      detectSessionInUrl: (_url, params) =>
        Boolean(params.access_token || params.error || params.error_description || params.error_code),
    },
    // Run the realtime heartbeat in a Web Worker. Phones throttle a page's
    // timers in the background, so the main-thread heartbeat missed its slot,
    // the server dropped the socket, and chat/P2P updates arrived late until
    // the reconnect. Worker timers are throttled far less.
    realtime: { worker: true },
    global: { fetch: timedFetch },
  },
)

// ── Auto sign-in anonymously for wallet users ─────────────────────────────────
// The sb_publishable_ key format requires an auth session for ALL writes.
// Wallet users never do email/OTP login, so we sign them in anonymously.
// This gives a valid JWT so all Supabase inserts work with RLS using(true).
let _anonSignInDone = false
let _anonSignInPromise: Promise<void> | null = null
// "account:session" already confirmed linked (see syncAuthUidToProfile). Every
// chat send / linked call used to re-ask the server (one database round trip)
// first; the link only changes with the session. `force` re-checks it (after
// the server refused a call as unlinked).
let _linkedKey: string | null = null

// Neither supabase.auth.getSession() nor .signInAnonymously() below had any
// timeout - a slow/unresponsive auth endpoint could leave this await
// pending indefinitely. That's exactly what made Create Wallet's "Confirm &
// Create Wallet" and Import Wallet's confirm step appear to hang with no
// error: both directly `await ensureAnonSession()` before finishing (see
// AuthPages.tsx), while the Google/Email auto-wallet path never calls this
// at all, which is why only create/import got stuck. This call is
// documented as best-effort (every caller already treats failure as
// non-fatal) - it should never be able to block the caller forever.
const ANON_SESSION_TIMEOUT_MS = 6000

/** Forget that a session was set up, so the next ensureAnonSession() checks
 *  again. Called on sign-out: without it, logging out and back in without a
 *  reload skipped creating the new session. */
export function resetAnonSession(): void {
  _anonSignInDone = false
  _linkedKey = null
}

// Any sign-out (Log out, the auth screens' local sign-outs, admin) ends the
// session, so the "already signed in" flag must go with it.
try {
  supabase.auth.onAuthStateChange?.((event) => { if (event === 'SIGNED_OUT') resetAnonSession() })
} catch { /* test doubles without auth events */ }

export async function ensureAnonSession(): Promise<void> {
  if (_anonSignInDone) return
  // Deduplicate concurrent calls - only run one sign-in at a time
  if (_anonSignInPromise) return _anonSignInPromise
  _anonSignInPromise = (async () => {
    try {
      await Promise.race([
        (async () => {
          const { data: { session } } = await supabase.auth.getSession()
          if (session?.access_token) { _anonSignInDone = true; return }

          const { data, error } = await supabase.auth.signInAnonymously()
          if (error) {
            // B-4 FIX: log at warn level so a broken Supabase config is visible
            // in telemetry. Previously this was a silent empty catch - every
            // subsequent Supabase write would fail silently or be rejected by RLS
            // while the app appeared healthy. Enable anonymous sign-ins at:
            // Auth → Settings → Anonymous sign-ins
            console.warn('[Supabase] Anonymous sign-in failed - subsequent writes will fail until resolved:', error.message)
          } else if (data?.session) {
            _anonSignInDone = true
          }
        })(),
        new Promise<void>(resolve => setTimeout(resolve, ANON_SESSION_TIMEOUT_MS)),
      ])
    } catch (e) {
      console.warn('[Supabase] ensureAnonSession threw unexpectedly:', e instanceof Error ? e.message : String(e))
    } finally {
      _anonSignInPromise = null
    }
  })()
  return _anonSignInPromise
}

// ── Link this device's Supabase session to the MeshPort account ─────────────
// Every access rule (chats, messages, merchant data, own profile edits)
// trusts users.auth_uid = the session id. The app can no longer write that
// column itself - anyone could have pointed any account at their own session.
// Instead the wallet signs a short message naming the account and this
// session, and the `bind-session` server function checks the signature
// against the account's wallet address before linking.
//
// Safe to call often: it first checks whether the link is already right and
// only signs when it isn't. Fires `meshport:session-bound` when it changed
// something, so screens that loaded before the link can reload.
let _bindInflight: Promise<boolean> | null = null

/**
 * Wallet sign-in (supabase/functions/wallet-login): signs
 *   MeshPort sign-in / Wallet / Nonce (random) / Time
 * in the wallet frame and trades the signature for a session of the
 * account's one server identity. Only the signature leaves the device - never
 * the key or the passcode. Returns the signed-in identity's id, or null.
 */
async function walletSignIn(signer: import('@/wallet').WalletAccount): Promise<string | null> {
  try {
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')
    const message = `MeshPort sign-in\nWallet: ${signer.address}\nNonce: ${nonce}\nTime: ${new Date().toISOString()}`
    const signature = await signer.signMessage({ message })
    const { data, error } = await supabase.functions.invoke('wallet-login', { body: { message, signature } })
    if (error || !data?.ok || !data.tokenHash) return null
    const { data: signed, error: signErr } = await supabase.auth.verifyOtp({ token_hash: data.tokenHash, type: 'magiclink' })
    return signErr ? null : signed?.session?.user?.id ?? null
  } catch { return null }
}
/**
 * Proof for a new account (supabase/functions/prove-wallet): the wallet
 * signs a message naming this session, and the server records that this
 * session holds the wallet. The database only lets a session create an
 * account for a wallet it proved within the last hour, so nobody can
 * register someone else's wallet first. Returns an error message, or null.
 */
export async function proveWalletOwnership(signer: import('@/wallet').WalletAccount): Promise<string | null> {
  try {
    await ensureAnonSession()
    const sessionId = (await supabase.auth.getSession()).data.session?.user?.id
    if (!sessionId) return 'Not signed in - check your connection and try again'
    const message = `MeshPort sign-in\nNew account: ${signer.address}\nSession: ${sessionId}\nTime: ${new Date().toISOString()}`
    const signature = await signer.signMessage({ message })
    const { data, error } = await supabase.functions.invoke('prove-wallet', { body: { message, signature } })
    if (error || !data?.ok) return 'Could not confirm this wallet - try again'
    return null
  } catch {
    return 'Could not confirm this wallet - try again'
  }
}

export function syncAuthUidToProfile(userId: string, signer?: import('@/wallet').WalletAccount | null, force = false): Promise<boolean> {
  if (!userId || !signer) return Promise.resolve(false)
  if (force) _linkedKey = null
  if (_bindInflight) return _bindInflight
  _bindInflight = (async () => {
    try {
      await ensureAnonSession()
      let sessionId = (await supabase.auth.getSession()).data.session?.user?.id
      if (!sessionId) return false
      let linkKey = `${userId}:${sessionId}`
      if (_linkedKey === linkKey) return true
      // Ask the server whether this device's sign-in still exists: one signed
      // out elsewhere still looks fine locally until its token expires (a
      // refused payment said "sign in again"). If it's gone, drop it and start
      // a fresh one, which then joins the account below.
      const { error: userErr } = await supabase.auth.getUser().catch(e => ({ error: e }))
      if (userErr && !/fetch|network|timeout/i.test(String((userErr as { message?: string }).message ?? userErr))) {
        try { await supabase.auth.signOut({ scope: 'local' }) } catch { /* already gone */ }
        resetAnonSession()
        await ensureAnonSession()
        sessionId = (await supabase.auth.getSession()).data.session?.user?.id
        if (!sessionId) return false
        linkKey = `${userId}:${sessionId}`
      }
      // Already linked? Asked server-side - users.auth_uid isn't something
      // the app reads for an account.
      const { data: owns, error: ownsErr } = await supabase.rpc('session_owns_user', { p_user_id: userId })
      if (!ownsErr && owns === true) { _linkedKey = linkKey; return true }

      // Sign in with the wallet (19 Nov 2026), like importing it into
      // MetaMask: the wallet frame signs one short message (the key never
      // leaves it), the server checks the signature and returns a one-time
      // sign-in for the account's one identity - the same on every device.
      const walletUid = await walletSignIn(signer)
      if (walletUid) {
        _anonSignInDone = true
        _linkedKey = `${userId}:${walletUid}`
        invalidateConversationsCache()
        try { window.dispatchEvent(new CustomEvent('meshport:session-bound')) } catch { /* no window */ }
        return true
      }
      // Not available (an e-mail account, an older server…): link as before.

      const message = `MeshPort sign-in\nAccount: ${userId}\nSession: ${sessionId}\nTime: ${new Date().toISOString()}`
      const signature = await signer.signMessage({ message })
      const { data, error } = await supabase.functions.invoke('bind-session', { body: { userId, message, signature, canShare: true, canOtp: true } })
      if (error || !data?.ok) return false
      // The account is already linked on another device: sign in as that
      // same identity with the one-time token the server issued (19 Nov
      // 2026), so both devices see the account's data instead of taking
      // turns - and nothing about the identity changes, so the other device
      // stays signed in (see bind-session step 4).
      if (data.adopt?.tokenHash) {
        const { data: signed, error: signErr } = await supabase.auth.verifyOtp({ token_hash: data.adopt.tokenHash, type: 'magiclink' })
        if (signErr || !signed?.session) return false
        _anonSignInDone = true
        _linkedKey = `${userId}:${signed.session.user.id}`
        invalidateConversationsCache()
        try { window.dispatchEvent(new CustomEvent('meshport:session-bound')) } catch { /* no window */ }
        return true
      }
      _linkedKey = linkKey
      if (data.changed) {
        invalidateConversationsCache()
        try { window.dispatchEvent(new CustomEvent('meshport:session-bound')) } catch { /* no window */ }
      }
      return true
    } catch {
      return false // best-effort - never block app load
    } finally {
      _bindInflight = null
    }
  })()
  return _bindInflight
}


/**
 * Headers for server routes that only need to prove "this request comes from
 * a real signed-in session bound to a specific wallet" (bridge-relay) -
 * no chat-specific auth_uid sync needed, unlike
 * chatApiHeaders() below.
 */
// The session's access token, kept from Supabase's auth events: getSession()
// waits for Supabase's auth lock, so while a token refresh (or another auth
// call) runs on a slow connection every server request waited behind it -
// a Transfer's mint request reached the relayer ~24 s after it was sent
// (6 Nov). A token valid for another minute is used as is; otherwise (or
// none yet) getSession(), capped at 4 s before falling back to the kept one.
let _token: { value: string; expiresAt: number } | null = null
function keepToken(session: { access_token?: string; expires_at?: number } | null | undefined): void {
  _token = session?.access_token ? { value: session.access_token, expiresAt: (session.expires_at ?? 0) * 1000 } : null
}
try {
  supabase.auth.onAuthStateChange?.((_event, session) => { keepToken(session as any) })
} catch { /* tests / no auth */ }

/** How long the last authApiHeaders() took (ms) - for the relay timing reports. */
export let lastAuthHeadersMs = 0

export async function authApiHeaders(): Promise<Record<string, string>> {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  let token = ''
  if (_token && _token.expiresAt - Date.now() > 60_000) token = _token.value
  else {
    try {
      const got = await Promise.race([
        supabase.auth.getSession().then(r => r.data.session),
        new Promise<null>(res => setTimeout(() => res(null), 4_000)),
      ])
      if (got) { keepToken(got as any); token = got.access_token || '' }
      else token = _token?.value || ''
    } catch { token = _token?.value || '' }
  }
  lastAuthHeadersMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

/**
 * supabase.functions.invoke for functions that only act on the caller's own
 * wallet: if the server says this session isn't linked to the account yet
 * (401/403), link it (wallet signature, see syncAuthUidToProfile) and retry once.
 */
export async function invokeLinked(name: string, body: Record<string, unknown>) {
  const first = await supabase.functions.invoke(name, { body })
  const status = (first.error as any)?.context?.status
  if (!first.error || (status !== 401 && status !== 403)) return first
  try {
    const { useAuthStore } = await import('@/store')
    const st = useAuthStore.getState()
    if (!(st.user?.id && st.signer && await syncAuthUidToProfile(st.user.id, st.signer, true))) return first
  } catch { return first }
  return supabase.functions.invoke(name, { body })
}

/**
 * Saves a broadcast transaction's hash on its attempt (pay / swap / bulk pay)
 * through the mark_attempt_submitted database function - the same checks the
 * Edge Functions' markSubmitted made (your wallet's attempt, a 0x hash), but
 * no Edge Function call (docs/SUPABASE_LIGHT_PLAN.md, Phase 3). Re-links the
 * session once if it isn't linked yet. null: couldn't use it here - the
 * caller falls back to the Edge Function.
 */
export async function markAttemptSubmittedDb(attemptId: string, txHash: string): Promise<{ success: boolean; error?: string } | null> {
  const call = () => supabase.rpc('mark_attempt_submitted', { p_attempt_id: attemptId, p_tx_hash: txHash })
  try {
    let { data, error } = await call()
    if (!error && (data as any)?.error === 'not_linked') {
      const { useAuthStore } = await import('@/store')
      const st = useAuthStore.getState()
      if (!(st.user?.id && st.signer && await syncAuthUidToProfile(st.user.id, st.signer, true))) return null
      ;({ data, error } = await call())
    }
    const out = data as { success?: boolean; error?: string } | null
    if (error || !out || out.error === 'not_linked') return null
    return out.success ? { success: true } : { success: false, error: out.error ?? 'Failed to persist tx_hash' }
  } catch {
    return null
  }
}

/**
 * Headers for the /api/chat server routes: the caller's session token, after
 * making sure this session is linked to the signed-in account (the server
 * only accepts a sender id that is linked to the calling session).
 */
export async function chatApiHeaders(): Promise<Record<string, string>> {
  try {
    const { useAuthStore } = await import('@/store')
    const st = useAuthStore.getState()
    if (st.user?.id && st.signer) await syncAuthUidToProfile(st.user.id, st.signer)
  } catch { /* best-effort */ }
  let token = ''
  try { token = (await supabase.auth.getSession()).data.session?.access_token || '' } catch { /* none */ }
  return { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

// Used as ultimate fallback when anonymous sign-in is disabled/unavailable.
// Reads SUPABASE_URL and anon key from the same env vars the client uses.
async function restInsertMessage(row: Record<string, unknown>): Promise<{ data: DbMessage | null; error: string | null }> {
  try {
    const url  = (import.meta.env.VITE_SUPABASE_URL  as string) || ''
    const akey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || ''
    if (!url || !akey) return { data: null, error: 'No Supabase config' }

    // Use the session JWT as the Authorization bearer so the write is scoped
    // to the signed-in user; fall back to anon key only when there is no session.
    let token = akey
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.access_token) token = session.access_token
    } catch { /* fall through */ }

    const res = await fetch(`${url}/rest/v1/messages`, {
      method: 'POST',
      headers: {
        'apikey':        akey,
        'Authorization': `Bearer ${token}`,
        'Content-Type':  'application/json',
        'Prefer':        'return=representation',
      },
      body: JSON.stringify(row),
    })
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = null }

    if (!res.ok) {
      console.error('[restInsertMessage] failed:', res.status, text.slice(0, 200))
      return { data: null, error: `REST ${res.status}: ${text.slice(0, 100)}` }
    }
    const msgRow = Array.isArray(json) ? json[0] : json
    return { data: msgRow as DbMessage, error: null }
  } catch (e: any) {
    return { data: null, error: e?.message || 'REST insert failed' }
  }
}

// ─── Types ────────────────────────────────────────────────────────────────────
// Public profile columns. users.email is private: other people's email is
// never selected (and isn't readable by the app); your own comes from the
// sign-in (supabase.auth) or the my_profile() RPC.
const USER_COLS = 'id, username, display_name, wallet_address, avatar_url, created_at, account_type, store_name, bio, public_country'
// Plus the account's type (personal / business) - for sign-in decisions.
const ACCOUNT_COLS = 'id, username, display_name, wallet_address, avatar_url, created_at, account_type'

export interface DbUser {
  id: string
  username: string
  display_name: string
  /** Never read for other people (the column isn't readable); only set for your own profile. */
  email?: string | null
  wallet_address: string
  avatar_url: string | null
  created_at: string
  /** 'personal' | 'business' (28 Nov: read with every profile, so a business shows as one). */
  account_type?: string | null
  /** A business's own name for customers (its store name), when it set one. */
  store_name?: string | null
  /** "About", up to 140 characters (6 Dec 2026). */
  bio?: string | null
  /** Their country when they show it (ISO 3166-1 alpha-2); null when hidden. */
  public_country?: string | null
}

export interface DbConversation {
  id: string
  participant_a: string
  participant_b: string
  last_message: string | null
  last_message_at: string
  last_message_sender?: string | null
  last_message_type?: string | null
  /** The latest payment in this chat, either direction (recent messages only). */
  last_payment_at?: string | null
  created_at: string
  other_user?: DbUser
  unread_count?: number
}

export interface DbMessage {
  id: string
  conversation_id: string
  sender_id: string
  content: string
  type: 'text' | 'payment_sent' | 'payment_received'
  payment_amount: number | null
  payment_tx_hash: string | null
  token_symbol: string | null
  is_read: boolean
  created_at: string
  sender?: DbUser
}

export interface DbContact {
  id: string
  owner_id: string
  contact_id: string
  is_favorite: boolean
  created_at: string
  contact_user?: DbUser
}

// ─── USER SEARCH - single function used everywhere ───────────────────────────
/**
 * Search users by username, display name, OR wallet address.
 * Works for ALL user types: email, create-wallet, import-wallet.
 * Excludes the current user from results.
 */
/**
 * People by part of a username, name or store name (2+ characters, 20 at
 * most) - Chats search only (6 Dec 2026, search_people). Never use it to pick
 * who to pay: Pay, Scanner and Bulk pay keep searchUsersDb's exact match.
 */
export async function searchPeopleDb(query: string): Promise<DbUser[]> {
  const q = query.trim()
  if (q.replace(/^@/, '').replace(/\.arc$/i, '').length < 2) return []
  const { data, error } = await supabase.rpc('search_people', { p_q: q })
  if (error) { console.error('[Supabase] search_people error:', error.message); return [] }
  return (data ?? []) as DbUser[]
}

export async function searchUsersDb(
  query: string,
  excludeUserId?: string
): Promise<DbUser[]> {
  const raw = query.trim()
  if (!raw) return []

  // Wallet address exact lookup (0x...)
  if (/^0x[0-9a-fA-F]{10,}$/.test(raw)) {
    const { data, error } = await supabase
      .from('users')
      .select(USER_COLS)
      .ilike('wallet_address', raw)
      .limit(5)
    if (error) { console.error('[Supabase] wallet search error:', error.message); return [] }
    const results = ((data || []) as DbUser[])
      .filter(u => excludeUserId ? u.id !== excludeUserId : true)
    return results
  }

  // Exact username lookup - requires full ".arc" suffix.
  // Only "sunil.arc" returns a result. "sunil", "sunil.ar", "sun" → [].
  // Strip leading @ then require .arc ending.
  const withArc = raw.toLowerCase().replace(/^@/, '')
  if (!withArc.endsWith('.arc')) return []

  const base = withArc.slice(0, -4).trim() // remove ".arc"
  if (!base) return []

  const { data, error } = await supabase
    .from('users')
    .select(USER_COLS)
    .eq('username', base)
    .not('wallet_address', 'is', null)
    .neq('wallet_address', '')
    .limit(1)

  if (error) { console.error('[Supabase] searchUsersDb error:', error.code, error.message); return [] }
  const results = ((data || []) as DbUser[])
    .filter(u => excludeUserId ? u.id !== excludeUserId : true)
  return results
}

// ─── LIVE PARTIAL SEARCH - used by Send flow's "as you type" results ─────────
/**
 * Partial / prefix search by username or display name. Unlike searchUsersDb,
 * this does NOT require a full ".arc" suffix - "rah" matches "rahul", "rakesh", etc.
 * Used for the Send Payment recipient search-as-you-type list.
 */
export async function searchUsersPartialDb(
  query: string,
  excludeUserId?: string,
  limit = 6,
): Promise<DbUser[]> {
  const raw = query.trim()
  if (!raw) return []

  // Wallet address - exact lookup
  if (/^0x[0-9a-fA-F]{6,}$/.test(raw)) {
    const { data, error } = await supabase
      .from('users')
      .select(USER_COLS)
      .ilike('wallet_address', `${raw}%`)
      .limit(limit)
    if (error) { console.error('[Supabase] partial wallet search error:', error.message); return [] }
    return ((data || []) as DbUser[]).filter(u => excludeUserId ? u.id !== excludeUserId : true)
  }

  const term = raw.toLowerCase().replace(/^@/, '').replace(/\.arc$/, '').trim()
  if (!term) return []

  const { data, error } = await supabase
    .from('users')
    .select(USER_COLS)
    .or(`username.ilike.${term}%,display_name.ilike.${term}%`)
    .not('wallet_address', 'is', null)
    .neq('wallet_address', '')
    .limit(limit)

  if (error) { console.error('[Supabase] searchUsersPartialDb error:', error.code, error.message); return [] }
  return ((data || []) as DbUser[]).filter(u => excludeUserId ? u.id !== excludeUserId : true)
}

// ─── USER PROFILE ─────────────────────────────────────────────────────────────
export async function upsertUserProfile(params: {
  id: string
  email: string
  username: string
  displayName: string
  walletAddress: string
  loginType?: 'wallet'
}): Promise<{ error: string | null }> {

  // loginType is included only when the caller actually knows it, via a
  // conditional spread - omitting the key on upsert leaves any existing
  // value alone rather than overwriting it with null.
  const loginTypeField = params.loginType ? { login_type: params.loginType } : {}

  // users.email is private (not readable by the app), so it's only written
  // when the row is created: insert-if-missing (ON CONFLICT DO NOTHING needs
  // no read of email), then update the public profile fields. An upsert's
  // DO UPDATE SET email = excluded.email would need SELECT on email.
  const email = params.email.toLowerCase().trim()
  const profile = {
    username: params.username.toLowerCase().replace(/\.arc$/, '').trim(),
    display_name: params.displayName.trim() || params.username,
    wallet_address: params.walletAddress.toLowerCase(),
    avatar_url: null,
    ...loginTypeField,
  }
  const { error } = await supabase.from('users')
    .upsert({ id: params.id, email, ...profile }, { onConflict: 'id', ignoreDuplicates: true })
  if (error) {
    console.error('[Supabase] upsertUserProfile error:', error.code, error.message)
    return { error: error.message }
  }
  const { error: updErr } = await supabase.from('users').update(profile).eq('id', params.id)
  if (updErr) {
    console.error('[Supabase] upsertUserProfile update error:', updErr.code, updErr.message)
    return { error: updErr.message }
  }
  return { error: null }
}

export async function updateUserProfile(params: {
  id: string
  displayName?: string
  avatarUrl?: string | null
  walletAddress?: string
}): Promise<{ error: string | null }> {
  const updates: Record<string, any> = {}
  if (params.displayName !== undefined) updates.display_name = params.displayName.trim()
  if (params.avatarUrl !== undefined) updates.avatar_url = params.avatarUrl


  // Try by id first (a real Supabase UUID)
  if (params.id && !params.id.startsWith('usr_')) {
    const { error } = await supabase.from('users').update(updates).eq('id', params.id).select('id')
    if (!error) return { error: null }
  }

  // Fallback: update by wallet_address
  if (params.walletAddress) {
    const addr = params.walletAddress.toLowerCase()
    // First check what row exists
    const { data: existing } = await supabase.from('users')
      .select('id, wallet_address, avatar_url')
      .or(`wallet_address.eq.${addr},wallet_address.ilike.${params.walletAddress}`)
      .maybeSingle()

    if (existing) {
      // Update using the exact id from the found row
      const { error } = await supabase.from('users')
        .update(updates).eq('id', existing.id).select('id')
      if (!error) return { error: null }
      return { error: error.message }
    }

    // Row not found - upsert it
    const { error: upsertErr } = await supabase.from('users').upsert({
      id: params.id,
      wallet_address: addr,
      ...updates,
    }, { onConflict: 'id' })
    if (upsertErr) console.error('[updateUserProfile] upsert failed:', upsertErr.message)
    return { error: upsertErr?.message ?? null }
  }

  // Last resort: by id
  const { error } = await supabase.from('users').update(updates).eq('id', params.id).select('id')
  if (error) return { error: error.message }
  return { error: null }
}

export async function getAvatarByWallet(walletAddress: string): Promise<string | null> {
  const addr = walletAddress.toLowerCase()
  const { data } = await supabase
    .from('users')
    .select('avatar_url')
    .or(`wallet_address.eq.${addr},wallet_address.ilike.${walletAddress}`)
    .maybeSingle()
  return data?.avatar_url ?? null
}

// Security-audit note: every users-table select below is an explicit column
// list (USER_COLS) - id, username, display_name, wallet_address, avatar_url,
// created_at - matching DbUser (email is private and never selected), rather than select('*'). This is
// deliberate, not stylistic: the users table also holds private columns
// (email, backup_email) with a column-level REVOKE from anon/authenticated,
// so a select('*') would fail - keep every users query on an explicit
// allowlist, not '*'.
export async function fetchUserProfile(userId: string): Promise<DbUser | null> {
  const { data, error } = await supabase
    .from('users')
    .select(USER_COLS)
    .eq('id', userId)
    .maybeSingle()
  if (error) { console.error('[Supabase] fetchUserProfile:', error.message); return null }
  return data as DbUser | null
}

/**
 * The MeshPort account for the signed-in Supabase user.
 *
 * Legacy: written for the retired Google / email sign-in; the app no longer
 * calls it (accounts now sign in with the wallet - see walletSignIn above).
 *
 * Resolved ONLY through the account this session is bound to (users.auth_uid,
 * set server-side). An account that merely has the same-looking email is
 * never taken over - that's 'conflict'.
 */
export async function resolveAccountForSession(authUid: string, email: string | null | undefined): Promise<
  { kind: 'existing'; user: DbUser } | { kind: 'new' } | { kind: 'conflict' } | { kind: 'error' }
> {
  // The account bound to this session (server-side: auth_uid = this session).
  const byAuth = await supabase.rpc('my_profile')
  if (byAuth.error) return { kind: 'error' }
  const mine = (Array.isArray(byAuth.data) ? byAuth.data[0] : byAuth.data) as DbUser | null | undefined
  if (mine?.id) return { kind: 'existing', user: mine }
  // Accounts first created by this same sign-in have users.id = its auth id.
  // That still identifies the owner even if auth_uid was later re-pointed
  // (e.g. at a guest session on another device).
  const byId = await supabase.from('users').select(ACCOUNT_COLS).eq('id', authUid).maybeSingle()
  if (byId.error) return { kind: 'error' }
  if (byId.data) return { kind: 'existing', user: byId.data as DbUser }
  if (email) {
    // Another account already uses this sign-in's email (checked server-side;
    // other people's emails aren't readable).
    const byEmail = await supabase.rpc('session_email_conflict')
    if (byEmail.error) return { kind: 'error' }
    if (byEmail.data === true) return { kind: 'conflict' }
  }
  return { kind: 'new' }
}

export async function getUserByUsername(username: string): Promise<DbUser | null> {
  const name = username.toLowerCase().replace(/\.arc$/, '').trim()
  const { data } = await supabase
    .from('users').select(USER_COLS).eq('username', name).maybeSingle()
  return data as DbUser | null
}

export async function resolveUsernameDb(username: string): Promise<string | null> {
  const name = username.toLowerCase().replace(/^@/, '').replace(/\.arc$/, '').trim()
  const { data } = await supabase
    .from('users').select('wallet_address').eq('username', name).maybeSingle()
  if (!data?.wallet_address) return null
  return data.wallet_address
}

export async function isUsernameTakenDb(username: string): Promise<boolean> {
  const name = username.toLowerCase().replace(/\.arc$/, '').trim()
  const { data } = await supabase
    .from('users').select('username').eq('username', name).maybeSingle()
  return !!data
}

// saveWalletToCloud() used to live here - removed along with the two
// server-side backup columns it wrote to (encrypted_private_key,
// mnemonic_hint). MeshPort no longer stores private keys or recovery
// phrases server-side, in any form. See restoreWallet.ts for the
// local-only recovery paths this was replaced by, and the migration that
// dropped those columns for the full reasoning.

// ─── CONTACTS ─────────────────────────────────────────────────────────────────
// Device memory (docs/SUPABASE_LIGHT_PLAN.md): pairs known to be saved
// contacts - upsertContactDb ran a lookup for every payment Home's catch-up
// saw, on every visit - and the contact list shared by every screen for 60 s.
const KNOWN_CONTACTS_KEY = 'meshport_contacts_known_v1'
let knownContactPairs: Set<string> | null = null
function knownContacts(): Set<string> {
  if (knownContactPairs) return knownContactPairs
  try { knownContactPairs = new Set(JSON.parse(localStorage.getItem(KNOWN_CONTACTS_KEY) || '[]')) } catch { knownContactPairs = new Set() }
  return knownContactPairs!
}
function setKnownContact(ownerId: string, contactId: string, known: boolean) {
  const set = knownContacts()
  const key = `${ownerId}|${contactId}`
  if (known) set.add(key); else set.delete(key)
  try { localStorage.setItem(KNOWN_CONTACTS_KEY, JSON.stringify([...set].slice(-2000))) } catch { /* memory copy still works */ }
}
const CONTACT_LIST_TTL_MS = 60_000
const contactLists = new Map<string, { at: number; p: Promise<DbUser[]> }>()
function contactsChanged(ownerId: string) { contactLists.delete(ownerId) }

/**
 * Add a contact to Supabase. Falls back to localStorage if no session.
 */
export async function addContactDb(
  ownerId: string,
  contactId: string
): Promise<{ error: string | null }> {
  const { error } = await supabase
    .from('contacts')
    .upsert({ owner_id: ownerId, contact_id: contactId }, { onConflict: 'owner_id,contact_id' })
  if (error) { console.error('[Supabase] addContactDb:', error.message); return { error: error.message } }
  setKnownContact(ownerId, contactId, true)
  contactsChanged(ownerId)
  return { error: null }
}

/**
 * Save someone as a contact if they aren't already one - safe to call on
 * every successful payment (send or receive-then-reply). Checks for an
 * existing row first, so this never creates duplicates no matter how many
 * times you pay the same person.
 */
export async function upsertContactDb(ownerId: string, contactId: string): Promise<void> {
  if (!ownerId || !contactId || ownerId === contactId) return
  if (knownContacts().has(`${ownerId}|${contactId}`)) return // saved already (this device saw it)
  try {
    const { data: existing } = await supabase
      .from('contacts')
      .select('owner_id')
      .eq('owner_id', ownerId)
      .eq('contact_id', contactId)
      .maybeSingle()
    if (existing) { setKnownContact(ownerId, contactId, true); return } // already a saved contact

    const { error } = await supabase
      .from('contacts')
      .insert({ owner_id: ownerId, contact_id: contactId, is_favorite: false })
    if (error) console.error('[Supabase] upsertContactDb insert:', error.message)
    else { setKnownContact(ownerId, contactId, true); contactsChanged(ownerId) }
  } catch (e) {
    console.error('[Supabase] upsertContactDb:', e)
  }
}

/**
 * Fetch all contacts for a user with full profile data.
 */
export async function fetchContactsDb(ownerId: string): Promise<DbUser[]> {
  return fetchContactsDbStrict(ownerId).catch(() => [])
}

/**
 * Same as fetchContactsDb, but a failed request throws instead of returning
 * an empty list - so callers holding a cached list can keep it rather than
 * mistaking a network error for "no contacts".
 */
export async function fetchContactsDbStrict(ownerId: string): Promise<DbUser[]> {
  const hit = contactLists.get(ownerId)
  if (hit && Date.now() - hit.at < CONTACT_LIST_TTL_MS) return hit.p
  const p = readContacts(ownerId)
  contactLists.set(ownerId, { at: Date.now(), p })
  p.catch(() => { if (contactLists.get(ownerId)?.p === p) contactLists.delete(ownerId) }) // failures aren't kept
  return p
}

async function readContacts(ownerId: string): Promise<DbUser[]> {
  // Get contact IDs
  const { data: contactRows, error } = await supabase
    .from('contacts')
    .select('contact_id, is_favorite')
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })

  if (error) { console.error('[Supabase] fetchContactsDb:', error.message); throw error }
  if (!contactRows || contactRows.length === 0) return []

  const ids = contactRows.map((r: any) => r.contact_id)
  for (const id of ids) setKnownContact(ownerId, id, true)

  // Fetch user profiles for those IDs
  const { data: users, error: usersError } = await supabase
    .from('users')
    .select(USER_COLS)
    .in('id', ids)

  if (usersError) { console.error('[Supabase] fetchContactsDb users:', usersError.message); throw usersError }
  return (users || []) as DbUser[]
}

/**
 * Remove a contact from Supabase.
 */
export async function removeContactDb(ownerId: string, contactId: string): Promise<void> {
  await supabase.from('contacts').delete()
    .eq('owner_id', ownerId).eq('contact_id', contactId)
  setKnownContact(ownerId, contactId, false)
  contactsChanged(ownerId)
}

// ─── CHAT ─────────────────────────────────────────────────────────────────────
export async function getOrCreateConversation(
  myId: string,
  otherId: string
): Promise<{ id: string; error: string | null }> {
  // READ - works fine with sb_publishable_ key (SELECTs don't need auth)
  const { data: existing } = await supabase
    .from('conversations')
    .select('id')
    .or(`and(participant_a.eq.${myId},participant_b.eq.${otherId}),and(participant_a.eq.${otherId},participant_b.eq.${myId})`)
    .maybeSingle()

  if (existing?.id) return { id: existing.id, error: null }

  // INSERT - use server API (service key) as primary
  try {
    const res = await fetch('/api/chat?action=create', {
      method: 'POST',
      headers: await chatApiHeaders(),
      body: JSON.stringify({ participantA: myId, participantB: otherId }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok && json?.id) return { id: json.id, error: null }
  } catch (e: any) {
  }

  // Fallback: direct Supabase client (works if user has valid auth session)
  await ensureAnonSession()
  const { data, error } = await supabase
    .from('conversations')
    .insert({ participant_a: myId, participant_b: otherId })
    .select('id').single()

  if (error) return { id: '', error: error.message }
  return { id: data.id, error: null }
}

// Short-lived cache shared across every caller of fetchConversations (Chats
// list, Chats' own contacts sheet, Send/"Pay on Arc"'s contacts list, etc).
// Without this, navigating between pages that each independently need "who
// have I talked to" data re-runs the full batched query from scratch on
// every single page visit, even seconds after another page just fetched the
// identical result - which is what made Pay on Arc's contacts list and the
// Chats contacts sheet both feel slow to open. Realtime subscriptions (in
// ChatListPage) handle true live-freshness already, so a short TTL here is
// safe: it only avoids *redundant* re-fetching on quick page hops, it
// doesn't replace live updates.
let _convCache: { key: string; data: DbConversation[]; ts: number } | null = null
const CONV_CACHE_TTL_MS = 15_000

export async function fetchConversations(myId: string): Promise<DbConversation[]> {
  const now = Date.now()
  if (_convCache && _convCache.key === myId && now - _convCache.ts < CONV_CACHE_TTL_MS) {
    return _convCache.data
  }

  const { data, error } = await supabase
    .from('conversations')
    .select('*')
    .or(`participant_a.eq.${myId},participant_b.eq.${myId}`)
    .order('last_message_at', { ascending: false })

  // A failed read throws (every caller falls back to an empty list, as
  // before) - so the Chats screen can tell "no chats" from "couldn't load"
  // and keep the list it has instead of showing an empty one.
  if (error) throw error
  if (!data || data.length === 0) return []

  // ── Batched enrichment ──────────────────────────────────────────────────
  // Previously this ran 3 separate queries PER conversation (other-user
  // lookup, unread count, last-messages window) inside a Promise.all over
  // all conversations - so with N conversations that's 3×N round trips
  // fanning out simultaneously, which is what made the Chats list slow to
  // open (browsers also cap concurrent connections per host, so most of
  // those requests queue behind each other rather than truly running in
  // parallel). Batching into exactly 3 queries total, regardless of how
  // many conversations there are, fixes that.
  const convIds = data.map((c: any) => c.id)
  const otherIdByConv = new Map<string, string>(
    data.map((c: any) => [c.id, c.participant_a === myId ? c.participant_b : c.participant_a]),
  )
  const otherIds = Array.from(new Set(otherIdByConv.values()))

  // Device-only chat: chat text, photos and files are on this phone
  // (lib/localChat.ts) - previews and unread counts for them come from there.
  // The server is asked only about payment cards, which stay in Supabase.
  const PAY = ['payment_sent', 'payment_received']
  const [usersRes, unreadRes, msgsRes, localRes] = await Promise.all([
    supabase.from('users').select(USER_COLS).in('id', otherIds),
    supabase.from('messages').select('conversation_id, sender_id')
      .in('conversation_id', convIds).in('type', PAY).eq('is_read', false),
    // Fetches a shared window across all conversations (not just 1 each) so
    // the preview can still skip past a "Delete for everyone"'d message and
    // fall back to the last real message underneath it, same as before -
    // just batched instead of one query per conversation.
    supabase.from('messages').select('conversation_id, sender_id, type, content, created_at')
      .in('conversation_id', convIds).in('type', PAY)
      .order('created_at', { ascending: false })
      .limit(Math.min(Math.max(convIds.length * 10, 100), 1000)),
    import('./localChat').then(l => l.summaries(myId, [myId])).catch(() => new Map<string, LocalSummary>()),
  ])

  const usersById = new Map((usersRes.data || []).map((u: any) => [u.id, u]))

  // Unread count only counts messages sent BY the other participant that I
  // haven't read - filter client-side since the batched query above can't
  // express a per-row "sender must equal that row's other participant"
  // condition in a single request.
  //
  // BUG FIX (2026-09-03): a self-conversation (paying/messaging your own
  // username - participant_a === participant_b === myId) has otherId ===
  // myId, so EVERY message in it - including the payment_received leg,
  // whose sender_id is deliberately rewritten to the recipient's id by
  // /api/send-message.ts (see the comment on trueSender below) - passes
  // `row.sender_id === otherId` and gets counted as unread. Worse,
  // markMessagesRead's own query (`sender_id=neq.${myId}`) matches ZERO
  // rows in a self-chat for the exact same reason, so these messages can
  // NEVER be marked read - the count only ever grows, one more unread
  // message per self-payment, forever. This is the real cause of a
  // self-chat showing a large, permanently-climbing unread badge (e.g.
  // "29") even though there is no one else who could have sent something
  // still unread. A self-chat is forced to 0 unread here - there is no
  // "other party" a self-chat's badge could meaningfully represent.
  const unreadByConv = new Map<string, number>()
  for (const row of unreadRes.data || []) {
    const otherId = otherIdByConv.get(row.conversation_id)
    if (otherId === myId) continue // self-chat - never counts as unread, see above
    if (row.sender_id !== otherId) continue
    unreadByConv.set(row.conversation_id, (unreadByConv.get(row.conversation_id) || 0) + 1)
  }

  const msgsByConv = new Map<string, any[]>()
  for (const row of msgsRes.data || []) {
    const arr = msgsByConv.get(row.conversation_id) || []
    if (arr.length < 20) arr.push(row)   // rows already arrive newest-first
    msgsByConv.set(row.conversation_id, arr)
  }

  const enriched = data.map((conv: any) => {
    const otherId = otherIdByConv.get(conv.id)!
    const otherUser = usersById.get(otherId)
    const paymentRows = msgsByConv.get(conv.id) || []
    const localSum = localRes.get(conv.id)
    const localLast = localSum?.last
    // This phone's latest chat message and the latest payment card, newest first.
    const lastMsgRows = (localLast ? [localLast, ...paymentRows] : paymentRows)
      .sort((a: any, b: any) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    const trueLatest = lastMsgRows[0]
    const previewMsg  = lastMsgRows.find(m => m.content !== '[deleted]') ?? trueLatest

    // IMPORTANT: for type === 'payment_received' rows, `sender_id` is
    // intentionally set to the RECIPIENT's id by /api/send-message.ts (a
    // view-filtering convention, not the literal sender of the payment).
    // Resolve the TRUE sender so Sent/Received never inverts.
    let trueSender: string | null = previewMsg?.sender_id ?? null
    if (previewMsg?.type === 'payment_received' && trueSender) {
      trueSender = conv.participant_a === trueSender ? conv.participant_b : conv.participant_a
    }

    // Latest payment either way (I paid them or they paid me).
    const lastPayment = lastMsgRows.find(m => m.type === 'payment_sent' || m.type === 'payment_received')

    const userWithFreshAvatar = otherUser && otherUser.avatar_url
      ? { ...otherUser, avatar_url: otherUser.avatar_url.split('?')[0] }
      : otherUser

    return {
      ...conv,
      other_user: userWithFreshAvatar,
      unread_count: (unreadByConv.get(conv.id) || 0) + (otherId === myId ? 0 : localSum?.unread ?? 0),
      last_message: previewMsg?.content ?? null,
      last_message_at: trueLatest?.created_at ?? conv.last_message_at,
      last_message_sender: trueSender,
      last_message_type: previewMsg?.type ?? null,
      last_payment_at: lastPayment?.created_at ?? null,
    }
  })

  // Re-sort using the fresh, live-queried timestamps above - the initial SQL
  // ORDER BY used conv.last_message_at, which can be stale for the same race
  // reason, so it isn't trustworthy for final ordering.
  enriched.sort((a: any, b: any) => new Date(b.last_message_at).getTime() - new Date(a.last_message_at).getTime())
  _convCache = { key: myId, data: enriched, ts: Date.now() }
  return enriched
}

/** Call after any action that changes conversation membership/messages in a
 * way the next fetchConversations call must see immediately (e.g. right
 * after sending the very first message in a brand-new conversation) -
 * clears the short-lived cache above so the next call does a real fetch
 * instead of returning a stale pre-existing snapshot. */
export function invalidateConversationsCache() {
  _convCache = null
}

export async function fetchMessages(conversationId: string, limit = 50): Promise<DbMessage[]> {
  const { data, error } = await supabase
    .from('messages')
    .select('*, sender:sender_id(id, username, display_name, avatar_url)')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(limit)
  if (error || !data) return []
  return data as DbMessage[]
}

export async function sendMessage(params: {
  conversationId: string
  senderId: string
  content: string
  type?: 'text' | 'payment_sent' | 'payment_received'
  paymentAmount?: number
  paymentTxHash?: string
  tokenSymbol?: string
}): Promise<{ data: DbMessage | null; error: string | null }> {
  const row = {
    conversation_id: params.conversationId,
    sender_id:       params.senderId,
    content:         params.content,
    type:            params.type ?? 'text',
    payment_amount:  params.paymentAmount  ?? null,
    payment_tx_hash: params.paymentTxHash  ?? null,
    token_symbol:    params.tokenSymbol    ?? 'USDC',
    is_read:         false,
  }

  const updateConv = () => supabase.from('conversations').update({
    // Device-only chat: no chat text on the server, only payment lines.
    last_message:    row.type === 'text' ? null : params.content,
    last_message_at: new Date().toISOString(),
  }).eq('id', params.conversationId).then(() => {})

  // ── PRIMARY: Server API with service role key (bypasses all auth/RLS issues) ──
  // sb_publishable_ anon keys (new 2025 format) don't work for client-side inserts
  // without a valid auth session. The server API uses the service role JWT which always works.
  try {
    const res = await fetch('/api/chat?action=send', {
      method: 'POST',
      headers: await chatApiHeaders(),
      body: JSON.stringify({
        conversationId:  params.conversationId,
        senderId:        params.senderId,
        content:         params.content,
        type:            params.type ?? 'text',
        paymentAmount:   params.paymentAmount  ?? null,
        paymentTxHash:   params.paymentTxHash  ?? null,
        tokenSymbol:     params.tokenSymbol    ?? 'USDC',
      }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok && json?.data) {
      updateConv()
      return { data: json.data as DbMessage, error: null }
    }
  } catch (e: any) {
  }

  // ── FALLBACK 1: Supabase JS client (works if user has OTP session) ────────
  await ensureAnonSession()
  const { data, error } = await supabase.from('messages').insert(row).select().single()
  if (!error && data) {
    updateConv()
    return { data: data as DbMessage, error: null }
  }

  // ── FALLBACK 2: Direct REST fetch with anon key ───────────────────────────
  const restResult = await restInsertMessage(row)
  if (!restResult.error && restResult.data) {
    updateConv()
    return restResult
  }

  console.error('[sendMessage] All paths failed:', restResult.error ?? error?.message)
  return { data: null, error: restResult.error ?? error?.message ?? 'Send failed' }
}

export async function markMessagesRead(conversationId: string, myId: string): Promise<void> {
  // Use an authenticated session token - using the anon key as the
  // Authorization bearer on a PATCH allows any unauthenticated caller to
  // mark any user's messages as read (or inject messages if RLS allows
  // anon writes). The session JWT scopes the write to the signed-in user.
  try {
    const url  = (import.meta.env.VITE_SUPABASE_URL as string) || ''
    const akey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || ''
    let token = akey // apikey header always uses the anon key
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.access_token) token = session.access_token
    } catch { /* fall through - use anon key as last resort */ }

    // Same self-chat fix as chatService.ts's markRead (the function actually
    // in use) - `sender_id=neq.${myId}` matches zero rows in a self-chat
    // (participant_a === participant_b === myId), since every message's
    // sender_id, including the recipient-rewritten payment_received leg,
    // equals myId there too. Kept in sync so this dead-but-still-exported
    // function can't reintroduce the same bug if it's ever wired up again.
    let isSelfChat = false
    try {
      const res = await fetch(
        `${url}/rest/v1/conversations?id=eq.${conversationId}&select=participant_a,participant_b`,
        { headers: { apikey: akey, Authorization: `Bearer ${token}` } },
      )
      const rows = await res.json().catch(() => [])
      const conv = Array.isArray(rows) ? rows[0] : null
      isSelfChat = !!conv && conv.participant_a === conv.participant_b
    } catch { /* fall through */ }

    const senderFilter = isSelfChat ? '' : `&sender_id=neq.${myId}`
    await fetch(
      `${url}/rest/v1/messages?conversation_id=eq.${conversationId}${senderFilter}&is_read=eq.false`,
      {
        method: 'PATCH',
        headers: {
          'apikey':        akey,
          'Authorization': `Bearer ${token}`,
          'Content-Type':  'application/json',
          'Prefer':        'return=minimal',
        },
        body: JSON.stringify({ is_read: true }),
      }
    )
  } catch {
    // Non-critical - just fall through if it fails
  }
}

// ─── Public profiles, kept on the device (docs/SUPABASE_LIGHT_PLAN.md) ─────
// Names/avatars by wallet were re-read on every screen and every deposit
// alert (one address 24 times in an hour). Kept here for 6 h; "no MeshPort
// account" only 5 min, so a new sign-up shows by name soon. Sign-in and
// ownership checks pass { fresh: true } and always ask the server.
const PROFILE_KEY = 'meshport_profiles_v1'
const PROFILE_TTL_MS = 6 * 3600_000
const PROFILE_MISS_TTL_MS = 5 * 60_000
const PROFILE_MAX = 400
type CachedProfile = { u: DbUser | null; at: number }
let profileStore: Record<string, CachedProfile> | null = null
function profileCache(): Record<string, CachedProfile> {
  if (profileStore) return profileStore
  try { profileStore = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') || {} } catch { profileStore = {} }
  return profileStore!
}
function saveProfileCache() {
  const c = profileCache()
  const keys = Object.keys(c)
  if (keys.length > PROFILE_MAX) {
    keys.sort((a, b) => c[a].at - c[b].at).slice(0, keys.length - PROFILE_MAX).forEach(k => { delete c[k] })
  }
  try { localStorage.setItem(PROFILE_KEY, JSON.stringify(c)) } catch { /* memory copy still works */ }
}
/** The cached profile: a user, null (no account), or undefined (not known / expired). */
function cachedProfile(addr: string): DbUser | null | undefined {
  const hit = profileCache()[addr]
  if (!hit) return undefined
  const ttl = hit.u ? PROFILE_TTL_MS : PROFILE_MISS_TTL_MS
  return Date.now() - hit.at < ttl ? hit.u : undefined
}
function rememberProfile(addr: string, u: DbUser | null) {
  profileCache()[addr] = { u, at: Date.now() }
}
/** After a profile edit: the next lookup of that wallet (or all) asks the server. */
export function forgetCachedProfile(walletAddress?: string) {
  if (walletAddress) delete profileCache()[walletAddress.toLowerCase()]
  else profileStore = {}
  saveProfileCache()
}

// ─── Lookup profile by wallet address ─────────────────────────────────────────
/** The single source of truth for wallet ownership.
 *  Checks Supabase by wallet_address - works for ALL user types.
 *  `fresh`: skip the device cache (sign-in, ownership, your own profile). */
export async function getUserByWalletAddress(walletAddress: string, opts: { fresh?: boolean } = {}): Promise<DbUser | null> {
  const addr = walletAddress.toLowerCase()
  if (!opts.fresh) {
    const hit = cachedProfile(addr)
    if (hit !== undefined) return hit
  }
  const { data, error } = await supabase
    .from('users')
    .select(USER_COLS)
    .ilike('wallet_address', addr)
    .maybeSingle()
  if (error) { console.error('[Supabase] getUserByWalletAddress:', error.message); return null }
  rememberProfile(addr, (data as DbUser | null) ?? null)
  saveProfileCache()
  return data as DbUser | null
}

/**
 * The MeshPort account (with its type) a wallet belongs to, for sign-in -
 * unlike getUserByWalletAddress, a failed lookup is an error, never "none".
 */
export async function lookupAccountByWallet(walletAddress: string): Promise<
  { kind: 'ok'; user: DbUser | null } | { kind: 'error' }
> {
  const { data, error } = await supabase
    .from('users')
    .select(ACCOUNT_COLS)
    .ilike('wallet_address', walletAddress.toLowerCase())
    .maybeSingle()
  if (error) return { kind: 'error' }
  return { kind: 'ok', user: (data as DbUser | null) ?? null }
}

/** Batch lookup - fetch multiple users by wallet address in one query */
export async function getUsersByWalletAddresses(addresses: string[]): Promise<Map<string, DbUser>> {
  if (!addresses.length) return new Map()
  // Use supabase REST with ilike per-address - batch via or() filter
  const map = new Map<string, DbUser>()
  const missing: string[] = []
  for (const a of new Set(addresses.map(a => a.toLowerCase()))) {
    const hit = cachedProfile(a)
    if (hit === undefined) missing.push(a)
    else if (hit) map.set(a, hit)
  }
  if (!missing.length) return map
  // Build OR filter: wallet_address.ilike.0x1a2b,wallet_address.ilike.0x3c4d
  const orFilter = missing.map(a => `wallet_address.ilike.${a}`).join(',')
  const { data, error } = await supabase
    .from('users').select(USER_COLS)
    .or(orFilter)
  if (error) { console.error('[Supabase] getUsersByWalletAddresses:', error.message); return map }
  for (const a of missing) rememberProfile(a, null)
  for (const u of (data || [])) {
    const a = (u.wallet_address || '').toLowerCase()
    map.set(a, u as DbUser)
    rememberProfile(a, u as DbUser)
  }
  saveProfileCache()
  return map
}

// ─── Rewards ──────────────────────────────────────────────────────────────────
export interface DbReward {
  id: string
  title: string
  description: string
  reward_type: string
  reward_amount: number
  reward_token: string
  claim_type: 'one_time' | 'daily' | 'unlimited'
  active: boolean
  created_at: string
}

export interface DbRewardClaim {
  id: string
  user_id: string
  wallet_address: string
  reward_id: string
  amount: number
  reward_token: string
  status: string
  tx_hash: string | null
  claimed_at: string
}

/** Fetch all active rewards */
export async function fetchRewards(): Promise<DbReward[]> {
  const { data, error } = await supabase
    .from('rewards').select('*').eq('active', true).order('created_at')
  if (error) { console.error('[Supabase] fetchRewards:', error.message); return [] }
  return (data || []) as DbReward[]
}

/** Fetch all claims for a user */
export async function fetchUserClaims(userId: string): Promise<DbRewardClaim[]> {
  const { data, error } = await supabase
    .from('reward_claims').select('*')
    .eq('user_id', userId).order('claimed_at', { ascending: false })
  if (error) { console.error('[Supabase] fetchUserClaims:', error.message); return [] }
  return (data || []) as DbRewardClaim[]
}

/** Claim a reward - returns error string or null on success */
export async function claimReward(params: {
  userId: string
  walletAddress: string
  rewardId: string
}): Promise<{ error: string | null; claim: DbRewardClaim | null }> {
  // 1. Fetch the reward
  const { data: reward, error: rErr } = await supabase
    .from('rewards').select('*').eq('id', params.rewardId).single()
  if (rErr || !reward) return { error: 'Reward not found', claim: null }
  if (!reward.active)   return { error: 'This reward is no longer active', claim: null }

  // 2. Check duplicate claims
  if (reward.claim_type === 'one_time') {
    const { data: existing } = await supabase
      .from('reward_claims').select('id')
      .eq('user_id', params.userId).eq('reward_id', params.rewardId).maybeSingle()
    if (existing) return { error: 'You have already claimed this reward', claim: null }
  }

  if (reward.claim_type === 'daily') {
    const today = new Date().toISOString().split('T')[0]
    const { data: todayClaim } = await supabase
      .from('reward_claims').select('id')
      .eq('user_id', params.userId).eq('reward_id', params.rewardId)
      .gte('claimed_at', today + 'T00:00:00Z').maybeSingle()
    if (todayClaim) return { error: 'Already claimed today - come back tomorrow', claim: null }
  }

  // 3. Create claim record
  const { data: claim, error: cErr } = await supabase
    .from('reward_claims').insert({
      user_id: params.userId,
      wallet_address: params.walletAddress,
      reward_id: params.rewardId,
      amount: reward.reward_amount,
      reward_token: reward.reward_token,
      status: 'completed',
    }).select().single()

  if (cErr) {
    console.error('[Supabase] claimReward insert:', cErr.message)
    return { error: 'Failed to record claim: ' + cErr.message, claim: null }
  }

  return { error: null, claim: claim as DbRewardClaim }
}

// ─── TRANSACTIONS - source of truth for Activity page ─────────────────────────
// Written immediately after every successful on-chain send.
// Read by activityService to populate the Activity page.
// No dependency on ArcScan indexing - appears instantly after payment.

export interface DbTransaction {
  id:               string
  type:             'sent' | 'received' | 'multichain' | 'bulk_payment'
  status:           'completed' | 'pending' | 'failed'
  amount:           number
  usd_value:        number
  sender_address:   string
  receiver_address: string
  tx_hash:          string | null
  note:             string | null
  fee:              number | null
  created_at:       string
}

export async function saveTransaction(params: {
  id:              string
  type:            DbTransaction['type']
  status:          DbTransaction['status']
  amount:          number
  senderAddress:   string
  receiverAddress: string
  txHash:          string
  note?:           string
  fee?:            number
}): Promise<void> {
  const { error } = await supabase.from('transactions').upsert({
    id:               params.id,
    type:             params.type,
    status:           params.status ?? 'completed',
    amount:           params.amount,
    usd_value:        params.amount,
    sender_address:   params.senderAddress.toLowerCase(),
    receiver_address: params.receiverAddress.toLowerCase(),
    tx_hash:          params.txHash || null,
    note:             params.note || null,
    fee:              params.fee ?? null,
  }, { onConflict: 'id' })
  if (error) console.error('[saveTransaction] error:', error.code, error.message)
}

// ─── TRANSACTION NOTES - source/note metadata keyed by txHash ──────────────
// Lightweight table: tx_hash (PK), sender_address, receiver_address, source, note
// Queried by activityService to enrich RPC records with context.

export async function saveTransactionNote(params: {
  txHash:          string
  senderAddress:   string
  receiverAddress: string
  source:          'send' | 'chat' | 'bulk' | 'multichain'
  note?:           string
}): Promise<void> {
  const { error } = await supabase.from('transaction_notes').upsert({
    tx_hash:          params.txHash.toLowerCase(),
    sender_address:   params.senderAddress.toLowerCase(),
    receiver_address: params.receiverAddress.toLowerCase(),
    source:           params.source,
    note:             params.note ?? null,
  }, { onConflict: 'tx_hash' })
  if (error) {
    if (!error.message?.includes('does not exist')) {
      // best-effort: transaction notes are optional, ignore write failures
    }
  }
}

export interface TransactionNote {
  txHash:          string
  source:          string
  note:            string | null
  senderAddress:   string
  receiverAddress: string
}

export async function fetchTransactionNotes(
  walletAddress: string,
): Promise<Map<string, TransactionNote>> {
  const addr = walletAddress.toLowerCase()
  const { data, error } = await supabase
    .from('transaction_notes')
    .select('tx_hash, source, note, sender_address, receiver_address, created_at')
    .or(`sender_address.eq.${addr},receiver_address.eq.${addr}`)
    .order('created_at', { ascending: false })
    .limit(500)
  if (error) {
    // Table may not exist yet - fail silently, notes are optional
    if (!error.message?.includes('does not exist')) {
      // a real (non-missing-table) error is still non-fatal here
    }
    return new Map()
  }
  const map = new Map<string, TransactionNote>()
  for (const r of (data ?? [])) {
    map.set(r.tx_hash, {
      txHash:          r.tx_hash,
      source:          r.source,
      note:            r.note,
      senderAddress:   r.sender_address,
      receiverAddress: r.receiver_address,
    })
  }
  return map
}

export async function fetchTransactions(walletAddress: string, limit = 100): Promise<DbTransaction[]> {
  const addr = walletAddress.toLowerCase()
  const { data, error } = await supabase
    .from('transactions')
    .select('*')
    .or(`sender_address.eq.${addr},receiver_address.eq.${addr}`)
    .order('created_at', { ascending: false })
    .limit(limit)
  if (error) { console.error('[fetchTransactions] error:', error.code, error.message); return [] }
  return (data ?? []) as DbTransaction[]
}

// ─── MULTICHAIN TRANSACTIONS - IndexedDB-backed, no Supabase table needed ─────
// Previously backed by the `multichain_transactions` Supabase table.
// Replaced with multichainStore.ts (IndexedDB) - same exported signatures,
// zero callers need to change. The Supabase table can be dropped from the
// project's DB schema once this ships.
//
// Why IDB: tx hashes are on-chain facts, not user data. No server needed.
// See src/lib/multichainStore.ts for the full schema and rationale.

export type {
  MultichainTxRecord,
  SwapTxRecord,
} from './multichainStore'

export {
  saveMultichainTx,
  fetchMultichainTxHashes,
  fetchMultichainTxRecords,
  saveSwapTx,
  fetchSwapRecords,
} from './multichainStore'

// ── Support tickets - Help & Support ────────────────────────────────────────
export interface SupportTicket {
  id:          string
  subject:     string
  message:     string
  status:      'open' | 'in_progress' | 'resolved' | 'closed'
  adminReply:  string | null
  repliedAt:   string | null
  createdAt:   string
}

export async function submitSupportTicket(params: {
  userId:        string
  walletAddress: string | null
  email:         string | null
  username:      string | null
  subject:       string
  message:       string
}): Promise<{ success: boolean; error: string | null }> {
  const { error } = await supabase.from('support_tickets').insert({
    user_id:        params.userId,
    wallet_address: params.walletAddress,
    email:          params.email,
    username:       params.username,
    subject:        params.subject,
    message:        params.message,
  })
  if (error) { console.error('[Supabase] submitSupportTicket error:', error.message); return { success: false, error: error.message } }
  return { success: true, error: null }
}

export async function fetchMySupportTickets(userId: string): Promise<SupportTicket[]> {
  const { data, error } = await supabase
    .from('support_tickets')
    .select('id, subject, message, status, admin_reply, replied_at, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) { console.error('[Supabase] fetchMySupportTickets error:', error.message); return [] }
  return (data ?? []).map((r: any) => ({
    id:         r.id,
    subject:    r.subject,
    message:    r.message,
    status:     r.status,
    adminReply: r.admin_reply,
    repliedAt:  r.replied_at,
    createdAt:  r.created_at,
  }))
}


// ─── Your notifications-cleared watermark ─────────────────────────────────────
// Read by Home's catch-ups on every visit (users row, ~14 reads/hour for one
// person). Kept in memory for 10 min; a Clear on this device updates it.
const CLEARED_TTL_MS = 10 * 60_000
const clearedAt = new Map<string, { v: string | null; at: number }>()
export async function getNotificationsClearedAt(userId: string): Promise<string | null> {
  const hit = clearedAt.get(userId)
  if (hit && Date.now() - hit.at < CLEARED_TTL_MS) return hit.v
  const { data, error } = await supabase.from('users').select('notifications_cleared_at').eq('id', userId).maybeSingle()
  if (error) return hit?.v ?? null
  const v = (data as any)?.notifications_cleared_at ?? null
  clearedAt.set(userId, { v, at: Date.now() })
  return v
}
export function noteNotificationsCleared(userId: string, iso: string) {
  clearedAt.set(userId, { v: iso, at: Date.now() })
}
