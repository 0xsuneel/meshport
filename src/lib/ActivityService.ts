// The destination chain key for Arc - env-driven so mainnet builds target
// the production chain rather than testnet.
const ARC_CHAIN_KEY = (import.meta.env.VITE_NETWORK_ENV as string | undefined) === 'mainnet'
  ? 'Arc'
  : 'Arc_Testnet'

/**
 * ActivityService.ts - Centralized Supabase-backed activity tracking.
 *
 * Supabase `activity` table is the SINGLE SOURCE OF TRUTH.
 * No localStorage, no RPC history, no browser caches.
 *
 * All transaction types write here:
 *   send · receive · swap · bridge · claim · deposit · withdraw · bulk
 */

import { supabase } from './supabase'
import { blockedWalletMap } from './privacy'
import { useAuthStore } from '@/store'
import { searchUsersPartialDb } from './supabase'
import { ARC_EXPLORER, explorerTxUrl } from './chainExplorers'

/**
 * Links saved before 1 Nov point at testnet.arcscan.app; Arc's official
 * explorers (docs.arc.io) are explorer.testnet.arc.io / explorer.arc.io.
 * Old rows are shown with the official one - same /tx/<hash> path. Pure.
 */
/** A transaction hash as stored: EVM hex lowercased; a Solana signature
 *  (base58, case-sensitive) kept exactly - lowercasing broke its explorer
 *  link (Arc → Solana transfer, 27 Nov). */
function hashKey(h: string | null | undefined): string | null {
  if (!h) return null
  return /^0x[0-9a-fA-F]+$/.test(h) ? h.toLowerCase() : h
}

export function officialArcExplorer(url: string | undefined): string | undefined {
  if (!url) return url
  return url
    .replace(/^https:\/\/testnet\.arcscan\.app(?=\/|$)/, 'https://explorer.testnet.arc.io')
    .replace(/^https:\/\/arcscan\.(?:app|io)(?=\/|$)/, 'https://explorer.arc.io')
}
import { subscribeWithRetry } from './chatService'
import { appLocale } from '@/lib/appLocale'




export type ActivityType = 'send' | 'receive' | 'swap' | 'bridge' | 'claim' | 'deposit' | 'withdraw' | 'bulk'
  // Earn (15 Dec 2026): money into a vault (metadata.direction 'in') or back
  // out of one ('out'); metadata.vault_name / vault_address / apy.
  | 'earn'
  // P2P marketplace events (see src/lib/p2pService.ts) - every one of these
  // corresponds to a real on-chain escrow movement, not just a status
  // change: 'p2p_sell_order' fires when YOUR crypto gets locked into P2P
  // escrow (creating a sell offer, or accepting someone else's buy offer -
  // both are "I've committed USDC to a P2P trade" from a ledger point of
  // view); 'p2p_refund' fires when escrowed crypto comes back to you
  // without a completed sale (cancelling a sell offer, or a buy-offer
  // trade being cancelled/expiring); 'p2p_purchase' fires for the BUYER
  // when a trade completes and USDC actually lands in their wallet.
  | 'p2p_sell_order' | 'p2p_refund' | 'p2p_purchase'
export type ActivityStatus = 'pending' | 'completed' | 'failed'

// ── The canonical record shape ────────────────────────────────────────────────
export interface ActivityRecord {
  id:                  string
  userId?:             string
  walletAddress:       string
  txHash?:             string
  destinationTxHash?:  string
  activityType:        ActivityType
  sourceChain?:        string
  destinationChain?:   string
  tokenSymbol:         string
  tokenAddress?:       string
  amount:              number
  usdValue:            number
  /** What landed on the other side (Bring: on Arc; Transfer: at the receiver), once known. */
  arrivedAmount?:      number
  counterpartyAddress?: string
  status:              ActivityStatus
  explorerUrl?:        string
  /** Why it failed (status 'failed'): one readable sentence, see lib/failure.ts. */
  error?:              string
  metadata:            Record<string, any>
  createdAt:           string
  updatedAt:           string
}

// Internal tx_hash values for 'send'/'receive' rows carry a `send_`/`recv_`
// prefix purely so the DB's UNIQUE(tx_hash, wallet_address) constraint can
// tell apart a self-transfer's send-leg and receive-leg (same wallet, same
// on-chain hash). `ubrecover_` is the same idea for UB fund-recovery rows
// (see lib/ubFundRecovery.ts) - none of these prefixes should ever reach
// the UI. Every consumer (display, explorer links) should see the real
// on-chain hash, not the storage-layer key it's saved under.
function stripHashPrefix(hash: string): string {
  return hash.replace(/^(send_|recv_|bulk_|bulkrecv_|ubrecover_|ubclaim_|ubstuck_)/, '')
}

// ── DB row → ActivityRecord ───────────────────────────────────────────────────
function fromRow(r: any): ActivityRecord {
  return {
    id:                  r.id,
    userId:              r.user_id ?? undefined,
    walletAddress:       r.wallet_address,
    // 'fail_…' is a placeholder key for a failed transaction (lib/failure.ts)
    // - no hash of its own; one that reverted on-chain carries its real hash
    // in metadata.failed_tx_hash.
    txHash:              r.tx_hash && !String(r.tx_hash).startsWith('fail_') ? stripHashPrefix(r.tx_hash) : (r.metadata?.failed_tx_hash ?? undefined),
    destinationTxHash:   r.destination_tx_hash ?? undefined,
    activityType:        r.activity_type as ActivityType,
    sourceChain:         r.source_chain ?? undefined,
    destinationChain:    r.destination_chain ?? undefined,
    tokenSymbol:         r.token_symbol ?? 'USDC',
    tokenAddress:        r.token_address ?? undefined,
    amount:              parseFloat(r.amount ?? '0'),
    usdValue:            parseFloat(r.usd_value ?? r.amount ?? '0'),
    arrivedAmount:       r.arrived_amount != null && Number.isFinite(Number(r.arrived_amount)) ? Number(r.arrived_amount) : undefined,
    counterpartyAddress: r.counterparty_address ?? undefined,
    status:              (r.status ?? 'completed') as ActivityStatus,
    explorerUrl:         String(r.tx_hash ?? '').startsWith('fail_')
      ? (r.metadata?.failed_tx_hash ? explorerUrl(r.metadata.failed_tx_hash, r.source_chain ?? undefined) : undefined)
      : officialArcExplorer(r.explorer_url ?? undefined),
    error:               r.error ?? r.metadata?.failure_reason ?? undefined,
    metadata:            r.metadata ?? {},
    createdAt:           r.created_at,
    updatedAt:           r.updated_at,
  }
}

function explorerUrl(txHash: string, chain?: string): string {
  if (!txHash) return ''
  if (chain) {
    const url = explorerTxUrl(chain, txHash)
    if (url) return url
  }
  return `${ARC_EXPLORER}/tx/${txHash}`
}

// ── Save helpers ──────────────────────────────────────────────────────────────

interface SaveParams {
  walletAddress:       string
  userId?:             string
  txHash?:             string
  destinationTxHash?:  string
  activityType:        ActivityType
  amount:              number
  tokenSymbol?:        string
  tokenAddress?:       string
  sourceChain?:        string
  destinationChain?:   string
  counterpartyAddress?: string
  status?:             ActivityStatus
  explorerUrl?:        string
  /** Failure reason for a status 'failed' row (lib/failure.ts). */
  error?:              string
  metadata?:           Record<string, any>
  arrivedAmount?:      number
}

function sleep(ms: number) { return new Promise(r => setTimeout(r, ms)) }

/**
 * Writes one activity row. Returns true on confirmed success (insert OR a
 * harmless duplicate-of-existing-row), false only after every retry has
 * been exhausted - callers that care can surface that to the user or queue
 * a manual "refresh" nudge instead of losing the row silently.
 *
 * Two bugs this fixes vs. the original fire-and-forget version:
 *
 * 1. `on_conflict=tx_hash,wallet_address` was ALWAYS sent, but the DB's
 *    unique index is partial - `UNIQUE (tx_hash, wallet_address) WHERE
 *    tx_hash IS NOT NULL` (see supabase_migration.sql). For any row with no
 *    real tx hash (a swap that returned no hash, a fallback id, etc.),
 *    Postgres has no matching arbiter for that ON CONFLICT target and the
 *    whole insert throws - previously that throw was only console.error'd
 *    and the row was gone for good. Now `on_conflict` is only sent when
 *    txHash is actually present, so a hashless row does a plain insert
 *    instead of erroring out.
 * 2. A single attempt, no retry: a transient network blip, a 5xx from
 *    PostgREST, or a not-yet-refreshed auth token meant the write was lost
 *    outright. Now retries transient failures (network errors, 5xx, 429)
 *    up to 3 times with backoff. 4xx auth/validation errors are NOT
 *    retried since retrying the same bad request won't help.
 */
// Rows this device already saved. A hashed row is written with
// resolution=ignore-duplicates, so sending it again changes nothing on the
// server - it only costs a request (+ CORS preflight). Home's payment
// catch-up re-sent every recent chat payment on each visit: 26 Nov 2026,
// one phone made ~520 such requests an hour. Per device, last 1,000 rows.
const SAVED_KEY = 'meshport_activity_saved_v1'
const SAVED_MAX = 1000
let savedRows: string[] | null = null
function savedList(): string[] {
  if (savedRows) return savedRows
  try { savedRows = JSON.parse(localStorage.getItem(SAVED_KEY) || '[]') } catch { savedRows = [] }
  if (!Array.isArray(savedRows)) savedRows = []
  return savedRows
}
/** Tests: forget what this "device" saved. */
export function resetSavedActivityCache() {
  savedRows = []
  try { localStorage.removeItem(SAVED_KEY) } catch { /* no storage */ }
}
function alreadySaved(key: string): boolean { return savedList().includes(key) }
function markSaved(key: string) {
  const list = savedList()
  if (list.includes(key)) return
  list.push(key)
  if (list.length > SAVED_MAX) list.splice(0, list.length - SAVED_MAX)
  try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)) } catch { /* memory copy still dedupes */ }
}

export async function saveActivity(p: SaveParams): Promise<boolean> {
  const SUPA_URL  = (import.meta.env.VITE_SUPABASE_URL  as string) || ''

  const row = {
    wallet_address:       p.walletAddress.toLowerCase(),
    user_id:              p.userId ?? null,
    tx_hash:              p.txHash?.toLowerCase() ?? null,
    destination_tx_hash:  hashKey(p.destinationTxHash),
    activity_type:        p.activityType,
    amount:               p.amount,
    usd_value:            p.amount,
    token_symbol:         p.tokenSymbol ?? 'USDC',
    token_address:        p.tokenAddress ?? null,
    source_chain:         p.sourceChain ?? null,
    destination_chain:    p.destinationChain ?? null,
    // EVM addresses lowercased; a Solana (base58) address is case-sensitive.
    counterparty_address: p.counterpartyAddress ? (p.counterpartyAddress.startsWith('0x') ? p.counterpartyAddress.toLowerCase() : p.counterpartyAddress) : null,
    status:               p.status ?? 'completed',
    explorer_url:         p.explorerUrl || (p.txHash && !p.txHash.startsWith('fail_') ? explorerUrl(p.txHash, p.sourceChain) : null),
    metadata:             p.metadata ?? {},
    ...(p.error ? { error: p.error.slice(0, 300), last_error_at: new Date().toISOString() } : {}),
    ...(p.arrivedAmount != null ? { arrived_amount: p.arrivedAmount } : {}),
  }

  // Only ask Postgres to dedupe on (tx_hash, wallet_address) when tx_hash is
  // actually set - that's the only case the partial unique index covers.
  const url = row.tx_hash
    ? `${SUPA_URL}/rest/v1/activity?on_conflict=tx_hash,wallet_address`
    : `${SUPA_URL}/rest/v1/activity`
  const preferHeader = row.tx_hash
    ? 'return=minimal,resolution=ignore-duplicates'
    : 'return=minimal'

  const savedKey = row.tx_hash ? `${row.wallet_address}|${row.tx_hash}` : ''
  if (savedKey && alreadySaved(savedKey)) return true

  const { authHeaders } = await import('./chatService')
  let lastErr = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          ...(await authHeaders()),
          'Content-Type': 'application/json',
          'Prefer': preferHeader,
        },
        body: JSON.stringify(row),
      })
      if (res.ok || res.status === 409) { // success, or benign duplicate
        if (savedKey) markSaved(savedKey)
        invalidateActivityMirror(row.wallet_address)
        return true
      }
      const txt = await res.text()
      lastErr = `${res.status}: ${txt}`
      // 4xx other than 409 is a bad request / auth problem - retrying the
      // exact same payload won't fix it, so stop immediately.
      if (res.status >= 400 && res.status < 500) break
    } catch (e: any) {
      lastErr = e?.message ?? String(e)
      // network/timeout errors are worth retrying
    }
    if (attempt < 2) await sleep(400 * Math.pow(2, attempt)) // 400ms, 800ms
  }

  console.error('[ActivityService] saveActivity FAILED after retries:', p.activityType, p.txHash, lastErr)
  return false
}

/**
 * Updates an already-saved activity row's status - used to correct the rare
 * case where a transaction that was optimistically recorded as successful
 * (see arcService.ts's confirmTransactionInBackground) turns out to have
 * actually reverted on-chain. txHash here should be the SAME prefixed form
 * (e.g. `send_0x...`/`recv_0x...`) the row was originally saved under.
 */
export async function updateActivityStatus(txHash: string, walletAddress: string, status: ActivityStatus, error?: string): Promise<void> {
  const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
  try {
    const { authHeaders } = await import('./chatService')
    await fetch(
      `${SUPA_URL}/rest/v1/activity?tx_hash=eq.${encodeURIComponent(txHash.toLowerCase())}&wallet_address=eq.${encodeURIComponent(walletAddress.toLowerCase())}`,
      {
        method: 'PATCH',
        headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ status, ...(error ? { error: error.slice(0, 300), last_error_at: new Date().toISOString() } : {}) }),
      },
    )
    invalidateActivityMirror(walletAddress)
  } catch (e) {
    console.error('[ActivityService] updateActivityStatus failed:', txHash, e instanceof Error ? e.message : e)
  }
}

/**
 * Fills in the destination (delivery / mint) transaction of an existing row
 * that has none yet - it never replaces one. For a Bring of EURC / cirBTC,
 * whose Arc delivery hash only comes from Circle after the row was saved.
 */
export async function setActivityDestinationTx(txHash: string, walletAddress: string, destinationTxHash: string): Promise<void> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(destinationTxHash)) return
  const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
  try {
    const { authHeaders } = await import('./chatService')
    await fetch(
      `${SUPA_URL}/rest/v1/activity?tx_hash=eq.${encodeURIComponent(txHash.toLowerCase())}&wallet_address=eq.${encodeURIComponent(walletAddress.toLowerCase())}&destination_tx_hash=is.null`,
      {
        method: 'PATCH',
        headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ destination_tx_hash: hashKey(destinationTxHash) }),
      },
    )
    invalidateActivityMirror(walletAddress)
  } catch (e) {
    console.error('[ActivityService] setActivityDestinationTx failed:', txHash, e instanceof Error ? e.message : e)
  }
}

/**
 * Fills in what a Transfer's receiver actually got (arrived_amount) on a row
 * that has none yet - never replaces one. From Circle's record of the burn
 * (lib/moveArrived), so the receipt can show "Receiver got" and the fee.
 */
export async function setActivityArrived(txHash: string, walletAddress: string, arrived: number, meshportFee = 0): Promise<void> {
  if (!(arrived > 0) || !txHash || !walletAddress) return
  const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
  try {
    const { authHeaders } = await import('./chatService')
    const where = `tx_hash=eq.${encodeURIComponent(txHash.toLowerCase())}&wallet_address=eq.${encodeURIComponent(walletAddress.toLowerCase())}&arrived_amount=is.null`
    const headers = { ...(await authHeaders()), 'Content-Type': 'application/json' }
    // MeshPort's fee goes in metadata, kept with what's there.
    let metadata: Record<string, unknown> | undefined
    if (meshportFee > 0) {
      const cur = await fetch(`${SUPA_URL}/rest/v1/activity?${where}&select=metadata&limit=1`, { headers }).then(r => (r.ok ? r.json() : [])).catch(() => [])
      if (!Array.isArray(cur) || !cur.length) return
      metadata = { ...(cur[0]?.metadata ?? {}), meshport_fee: meshportFee }
    }
    await fetch(`${SUPA_URL}/rest/v1/activity?${where}`, {
      method: 'PATCH',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify({ arrived_amount: arrived, ...(metadata ? { metadata } : {}) }),
    })
    invalidateActivityMirror(walletAddress)
  } catch (e) {
    console.error('[ActivityService] setActivityArrived failed:', txHash, e instanceof Error ? e.message : e)
  }
}

/**
 * Whether ANY activity row already exists for this wallet under EITHER the
 * plain or `recv_`-prefixed form of a tx hash - i.e. "has this blockchain
 * transaction already been represented in this wallet's history, under any
 * activity_type at all".
 *
 * Required because `send`/`swap`/`bulk` store the plain hash while
 * `receive` stores `recv_<hash>` - a plain `tx_hash + wallet_address`
 * lookup only ever catches an exact-string duplicate of the SAME type, not
 * the cross-type case (e.g. a `bulk`/received row and a `receive` row for
 * the same real transfer, which is exactly the BulkPay race this function
 * exists to close - see docs/BULKPAY_ACTIVITY_SAFETY_FIX.md).
 *
 * One request, not a poll: this queries once, immediately before the
 * caller's write, rather than checking-then-waiting-then-rechecking the way
 * claim-recovery-scan's existsActivityForTxHash does server-side. That
 * function polls because IT is racing an ~synchronous client write it has
 * no way to wait on directly. This function is called FROM the client write
 * itself, at the moment it's about to happen - there's nothing to wait for
 * on this side of the race; a single immediate check is the correct
 * primitive here, not a weaker version of the server-side one. It narrows,
 * but does not eliminate, the race: a competing writer's row landing in the
 * brief gap between this check and the caller's own insert is still
 * possible in principle (true elimination needs an atomic check-and-insert,
 * which is future Ledger-migration work, not this mitigation's job - see
 * the doc above for the full reasoning).
 *
 * Fails OPEN (returns false, i.e. "proceed with the write") on any network/
 * query error, matching the reasoning already used elsewhere in this
 * codebase for the equivalent server-side check (deposit-scan-all's
 * recentSwapOutputsByWallet: "losing the row would be worse" than a
 * possible duplicate) - never crediting a recipient at all is a worse
 * outcome than an occasional cosmetic duplicate.
 */
export async function hasAnyActivityForTx(walletAddress: string, txHash: string): Promise<boolean> {
  const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
  const plain = (txHash || '').trim().toLowerCase()
  if (!plain || !walletAddress) return false
  const recv = `recv_${plain}`
  try {
    const { authHeaders } = await import('./chatService')
    const res = await fetch(
      `${SUPA_URL}/rest/v1/activity` +
        `?wallet_address=eq.${encodeURIComponent(walletAddress.toLowerCase())}` +
        `&tx_hash=in.(${encodeURIComponent(plain)},${encodeURIComponent(recv)})` +
        `&select=id&limit=1`,
      { headers: { ...(await authHeaders()) } },
    )
    if (!res.ok) return false // fail open - see doc comment above
    const rows = await res.json()
    return Array.isArray(rows) && rows.length > 0
  } catch (e) {
    console.error('[ActivityService] hasAnyActivityForTx check failed (proceeding with write):', e instanceof Error ? e.message : e)
    return false
  }
}

// ── Typed save functions ──────────────────────────────────────────────────────

export const Activity = {

  send: (p: {
    walletAddress: string; userId?: string; txHash: string
    amount: number; toAddress: string; tokenSymbol?: string; note?: string; fee?: number; toUsername?: string
    /** Where it was paid from: the Pay screen or a chat (19 Nov 2026) - the history card's tag. */
    via?: 'pay' | 'chat'
    /** 'pending' while the payment is sent but not yet confirmed (shows as Processing). Default 'completed'. */
    status?: ActivityStatus
  }) => saveActivity({
    walletAddress:       p.walletAddress,
    userId:              p.userId,
    txHash:              `send_${(p.txHash || '').toLowerCase()}`,
    activityType:        'send',
    status:              p.status,
    amount:              p.amount,
    tokenSymbol:         p.tokenSymbol ?? 'USDC',
    counterpartyAddress: p.toAddress?.toLowerCase(),
    explorerUrl:         explorerUrl(p.txHash),
    metadata:            { note: p.note, fee: p.fee, toUsername: p.toUsername, ...(p.via ? { via: p.via } : {}) },
  }),

  /**
   * `receiveKind` is the explicit, canonical classification this row belongs
   * to -- introduced to stop HomePage.tsx's notification logic from depending
   * on an exact free-form `note` string (the bug: claim-recovery-scan's own
   * writer used a slightly different note text than deposit-scan-all's,
   * silently breaking the deposit notification for anything it recovered).
   * Every current writer of a 'receive' row is updated to pass this
   * explicitly:
   *   'external_deposit' -- a genuine external Receive (deposit-scan-all,
   *      claim-recovery-scan's faucet/claim recovery, the canonical
   *      chain_events deposit-activity-consumer). Should trigger the
   *      generic Receive notification.
   *   'p2p_payment' -- an in-app payment between MeshPort users (the chat
   *      payment_sent listener, PaySendPage.tsx's direct write). Already has
   *      its own dedicated notification fired at write time -- must NOT
   *      also trigger the generic Receive notification, or the recipient
   *      is notified twice for one payment.
   *   'reward_claim' -- a rewards-points claim landing on-chain. Already has
   *      its own dedicated in-app notification -- same duplicate-avoidance
   *      reasoning as p2p_payment.
   * Left undefined only for legacy call sites not yet migrated; the
   * notification code falls back to the old note-text check for those,
   * documented at that call site.
   */
  receive: (p: {
    walletAddress: string; userId?: string; txHash: string
    amount: number; fromAddress: string; tokenSymbol?: string; note?: string; fromUsername?: string
    receiveKind?: 'external_deposit' | 'p2p_payment' | 'reward_claim'
    /** 'pending' while the payment is sent but not yet confirmed. Default 'completed'. */
    status?: ActivityStatus
  }) => saveActivity({
    walletAddress:       p.walletAddress,
    userId:              p.userId,
    txHash:              `recv_${(p.txHash || '').toLowerCase()}`,
    activityType:        'receive',
    status:              p.status,
    amount:              p.amount,
    tokenSymbol:         p.tokenSymbol ?? 'USDC',
    counterpartyAddress: p.fromAddress?.toLowerCase(),
    explorerUrl:         explorerUrl(p.txHash),
    metadata:            { note: p.note, fromUsername: p.fromUsername, receiveKind: p.receiveKind },
  }),

  swap: (p: {
    walletAddress: string; userId?: string; txHash: string
    amountIn: number; amountOut: number
    tokenIn: string; tokenOut: string; status: ActivityStatus
    /** The fee as quoted, e.g. "~0.0035 USDC" - shown on the swap's receipt. */
    fee?: string
  }) => saveActivity({
    walletAddress: p.walletAddress,
    userId:        p.userId,
    txHash:        p.txHash,
    activityType:  'swap',
    amount:        p.amountIn,
    tokenSymbol:   p.tokenIn,
    status:        p.status,
    explorerUrl:   p.txHash ? explorerUrl(p.txHash) : undefined,
    metadata:      { tokenIn: p.tokenIn, tokenOut: p.tokenOut, amountIn: p.amountIn, amountOut: p.amountOut, ...(p.fee ? { fee: p.fee } : {}) },
  }),

  bridge: (p: {
    walletAddress: string; userId?: string; txHash: string; destinationTxHash?: string
    amount: number; sourceChain: string; destinationChain: string; destinationAddress?: string
    status?: ActivityStatus
    /** EURC / cirBTC moved through CCTPx (lib/tokenBridge); USDC when absent. */
    tokenSymbol?: string
    /** What the receiver got, when it's known at send time (Unified Balance). */
    arrivedAmount?: number
    /** Unified Balance: Gateway's fee, paid on top of `amount`. */
    feeOnTop?: number
  }) => saveActivity({
    walletAddress:        p.walletAddress,
    userId:                p.userId,
    txHash:                p.txHash,
    destinationTxHash:     p.destinationTxHash,
    activityType:          'bridge',
    amount:                p.amount,
    arrivedAmount:         p.arrivedAmount,
    sourceChain:           p.sourceChain,
    destinationChain:      p.destinationChain,
    counterpartyAddress:   p.destinationAddress,
    status:                p.status,
    // Only the delivery exists (Unified Balance, nothing sent on Arc): link it where it is.
    explorerUrl:           explorerUrl(p.txHash, p.txHash === p.destinationTxHash ? p.destinationChain : p.sourceChain),
    tokenSymbol:           p.tokenSymbol,
    metadata:              p.tokenSymbol && p.tokenSymbol !== 'USDC' ? { route: 'cctpx' }
      : p.feeOnTop ? { fee_on_top: p.feeOnTop } : {},
  }),

  // Finalizes a bridge row that was already written early (as 'pending',
  // via Activity.bridge above, right when the burn confirms) by PATCHing
  // it to 'completed' with the destination (mint) hash - a targeted
  // update to the ONE existing row, never a second insert. This is what
  // lets the activity row appear the moment the burn confirms instead of
  // only once the entire bridge (through mint) finishes, without
  // reintroducing duplicate-row risk: saveActivity's insert path still
  // only ever runs once per tx_hash for this flow.
  //
  // Falls back to a normal saveActivity() upsert if the PATCH matches
  // zero rows (e.g. the early 'pending' write never happened - burn event
  // genuinely never fired, only the UI timer advanced) - so the
  // transaction still ends up recorded even in that fallback case,
  // exactly as it always was before this change, just not instantly.
  markBridgeCompleted: async (p: {
    walletAddress: string; txHash: string; destinationTxHash?: string
    amount: number; sourceChain: string; destinationChain: string; destinationAddress?: string
  }) => {
    const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
    try {
      const { authHeaders } = await import('./chatService')
      const patch = async () => fetch(
        `${SUPA_URL}/rest/v1/activity?tx_hash=eq.${encodeURIComponent(p.txHash.toLowerCase())}&wallet_address=eq.${encodeURIComponent(p.walletAddress.toLowerCase())}`,
        {
          method: 'PATCH',
          headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
          body: JSON.stringify({
            status: 'completed',
            destination_tx_hash: hashKey(p.destinationTxHash),
          }),
        }
      )
      // A transient server error must not leave the pending row stuck: the
      // insert fallback below is a no-op when the row exists (unique key).
      let res = await patch()
      for (let i = 0; i < 2 && res.status >= 500; i++) {
        await new Promise(r => setTimeout(r, 800 * (i + 1)))
        res = await patch()
      }
      const updated = res.ok ? await res.json() : []
      invalidateActivityMirror(p.walletAddress)
      // What the receiver actually got, from Circle's record (14 Dec 2026) - for the receipt.
      void import('./moveArrived').then(({ transferArrival }) => transferArrival(p.txHash, p.walletAddress))
        .then(a => { if (a) return setActivityArrived(p.txHash, p.walletAddress, a.arrived, a.meshportFee) }).catch(() => {})
      if (!res.ok || !Array.isArray(updated) || updated.length === 0) {
        // Fallback: no existing row to finalize - record it fresh, same as
        // the pre-existing behavior this replaces.
        await saveActivity({
          walletAddress: p.walletAddress, txHash: p.txHash, destinationTxHash: p.destinationTxHash,
          activityType: 'bridge', amount: p.amount, sourceChain: p.sourceChain,
          destinationChain: p.destinationChain, counterpartyAddress: p.destinationAddress,
          status: 'completed', explorerUrl: explorerUrl(p.txHash, p.sourceChain), metadata: {},
        })
      }
    } catch (e: any) {
      console.error('[ActivityService] markBridgeCompleted failed:', e?.message)
    }
  },

  claim: (p: {
    walletAddress: string; userId?: string; txHash: string
    amount: number; sourceChain?: string; explorerUrl?: string
    /** EURC / cirBTC brought in through CCTPx (lib/tokenBridge); USDC when absent. */
    tokenSymbol?: string
    /** CCTPx bring: 'pending' when sent, then updateActivityStatus → 'completed' on arrival. */
    status?: ActivityStatus
    /** CCTPx bring: MeshPort's fee, in the token (taken before the send). */
    meshportFee?: number
  }) => {
    // Normalize chain names - 'Optimism Sepolia' and 'Optimism_Sepolia' → same key
    const normalizeChain = (c?: string) => c?.replace(/ /g, '_') ?? c
    return saveActivity({
      walletAddress:    p.walletAddress,
      userId:           p.userId,
      txHash:           p.txHash,
      activityType:     'claim',
      amount:           p.amount,
      sourceChain:      normalizeChain(p.sourceChain),
      destinationChain: ARC_CHAIN_KEY,
      explorerUrl:      p.explorerUrl || explorerUrl(p.txHash, normalizeChain(p.sourceChain)),
      tokenSymbol:      p.tokenSymbol,
      status:           p.status,
      // CCTPx: what was sent across (= what arrives) and MeshPort's fee, for
      // the "You claimed / You received / Fees" rows (lib/moveFees).
      metadata:         p.tokenSymbol && p.tokenSymbol !== 'USDC'
        ? { route: 'cctpx', claimed_amount: p.amount, ...(p.meshportFee ? { meshport_fee: p.meshportFee } : {}) }
        : {},
    })
  },

  // Unified Balance claim into Arc (no `claims` row - UB has no server
  // worker). Direct claim: keyed by the source-chain deposit tx.
  // Recovered (Recover → Send to Arc): keyed by the Arc spend tx and marked
  // metadata.recovered_via = 'ub' so history reads "Recovered via UB".
  // "Processing" row written right after the source-chain deposit, so the
  // claim shows in Hub Activity straight away (like CCTP). Completed later by
  // ubClaim() below (or by the server trigger on ub_claim_intents).
  ubClaimPending: (p: { walletAddress: string; sourceChain: string; amount: number; depositTxHash: string; merchant?: boolean }) =>
    saveActivity({
      walletAddress:    p.walletAddress,
      txHash:           p.depositTxHash.toLowerCase(),
      activityType:     'claim',
      amount:           p.amount,
      sourceChain:      p.sourceChain,
      destinationChain: ARC_CHAIN_KEY,
      status:           'pending',
      explorerUrl:      explorerUrl(p.depositTxHash, p.sourceChain),
      metadata:         { route: 'ub', claimed_amount: p.amount, ...(p.merchant ? { merchant: true } : {}) },
    }),

  /** Deposit tx of the newest still-open UB claim from `sourceChain` (its
   *  Activity row key), so finishing the held funds completes that row. */
  pendingUbClaimTx: async (p: { walletAddress: string; sourceChain: string }): Promise<string | undefined> => {
    try {
      const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
      const { authHeaders } = await import('./chatService')
      const w = encodeURIComponent(p.walletAddress.toLowerCase())
      const r = await fetch(`${SUPA_URL}/rest/v1/activity?wallet_address=eq.${w}&activity_type=eq.claim&status=eq.pending&source_chain=eq.${encodeURIComponent(p.sourceChain)}&metadata->>route=eq.ub&select=tx_hash&order=created_at.desc&limit=1`, {
        headers: { ...(await authHeaders()), 'Accept': 'application/json' },
      })
      const rows: any[] = r.ok ? await r.json().catch(() => []) : []
      const tx = rows[0]?.tx_hash
      return typeof tx === 'string' && /^0x[0-9a-fA-F]{64}$/.test(tx) ? tx.toLowerCase() : undefined
    } catch { return undefined }
  },

  // A UB claim whose deposit landed but whose send to Arc can't go ahead
  // (e.g. Circle's fee from that chain is more than the amount): flag the
  // "Processing" row as held so Track Progress says the USDC is safe in the
  // Unified Balance and points to Recover, instead of "Verifying" forever.
  // Same ub_held flag the server sets when a ub_claim_intents row fails.
  ubClaimHeld: async (p: { walletAddress: string; depositTxHash: string; claimedAmount: number; reason: string; merchant?: boolean }) => {
    try {
      const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
      const { authHeaders } = await import('./chatService')
      const w = encodeURIComponent(p.walletAddress.toLowerCase())
      const t = encodeURIComponent(p.depositTxHash.toLowerCase())
      await fetch(`${SUPA_URL}/rest/v1/activity?tx_hash=eq.${t}&wallet_address=eq.${w}&status=eq.pending`, {
        method: 'PATCH',
        headers: { ...(await authHeaders()), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          error:    p.reason.slice(0, 300),
          metadata: { route: 'ub', claimed_amount: p.claimedAmount, ub_held: true, ...(p.merchant ? { merchant: true } : {}) },
        }),
      })
      invalidateActivityMirror(p.walletAddress)
    } catch { /* best effort - the funds are safe either way */ }
  },

  ubClaim: async (p: {
    walletAddress: string; sourceChain: string; received: number; claimedAmount: number
    depositTxHash?: string; arcTxHash?: string; recovered?: boolean; merchant?: boolean
  }) => {
    // First complete the "Processing" row for this claim if there is one -
    // by deposit tx when known, otherwise the pending UB claim for this chain
    // (auto-finish / Recover sending held funds to Arc).
    try {
      const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
      const { authHeaders } = await import('./chatService')
      const w = encodeURIComponent(p.walletAddress.toLowerCase())
      let filter: string
      if (p.depositTxHash) {
        filter = `tx_hash=eq.${encodeURIComponent(p.depositTxHash.toLowerCase())}&wallet_address=eq.${w}`
      } else {
        // No deposit hash: complete exactly ONE pending UB claim (the newest
        // for this chain) - never every held claim on the chain at once.
        const pick = await fetch(`${SUPA_URL}/rest/v1/activity?wallet_address=eq.${w}&activity_type=eq.claim&status=eq.pending&source_chain=eq.${encodeURIComponent(p.sourceChain)}&metadata->>route=eq.ub&select=id&order=created_at.desc&limit=1`, {
          headers: { ...(await authHeaders()), 'Accept': 'application/json' },
        })
        const picked: any[] = pick.ok ? await pick.json().catch(() => []) : []
        filter = picked[0]?.id ? `id=eq.${picked[0].id}` : `id=eq.00000000-0000-0000-0000-000000000000`
      }
      const res = await fetch(`${SUPA_URL}/rest/v1/activity?${filter}`, {
        method: 'PATCH',
        headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
        body: JSON.stringify({
          status:              'completed',
          error:               null,
          amount:              p.received,
          usd_value:           p.received,
          arrived_amount:      p.received,
          destination_tx_hash: p.arcTxHash?.toLowerCase() ?? null,
          metadata:            { route: 'ub', claimed_amount: p.claimedAmount, ...(p.recovered ? { recovered_via: 'ub' } : {}), ...(p.merchant ? { merchant: true } : {}) },
        }),
      })
      invalidateActivityMirror(p.walletAddress)
      if (res.ok) {
        const rows = await res.json().catch(() => [])
        if (Array.isArray(rows) && rows.length > 0) return true
      }
    } catch { /* fall through to insert */ }

    // The server trigger may already have completed this claim under its own
    // key (deposit tx / ubclaim_<id>) - don't add a second row for the same
    // Arc mint.
    if (p.arcTxHash) {
      try {
        const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
        const { authHeaders } = await import('./chatService')
        const w = encodeURIComponent(p.walletAddress.toLowerCase())
        const a = encodeURIComponent(p.arcTxHash.toLowerCase())
        const r = await fetch(`${SUPA_URL}/rest/v1/activity?wallet_address=eq.${w}&or=(destination_tx_hash.eq.${a},tx_hash.eq.${a})&select=id&limit=1`, {
          headers: { ...(await authHeaders()), 'Accept': 'application/json' },
        })
        const found: any[] = r.ok ? await r.json().catch(() => []) : []
        if (found.length > 0) return true
      } catch { /* fall through */ }
    }

    const key = p.depositTxHash || p.arcTxHash
    return saveActivity({
      walletAddress:     p.walletAddress,
      txHash:            key ? key.toLowerCase() : `ubclaim_${p.sourceChain}_${Date.now()}`,
      destinationTxHash: p.arcTxHash?.toLowerCase(),
      activityType:      'claim',
      amount:            p.received,
      sourceChain:       p.sourceChain,
      destinationChain:  ARC_CHAIN_KEY,
      status:            'completed',
      explorerUrl:       p.depositTxHash ? explorerUrl(p.depositTxHash, p.sourceChain) : p.arcTxHash ? explorerUrl(p.arcTxHash) : undefined,
      arrivedAmount:     p.received,
      metadata:          {
        route: 'ub', claimed_amount: p.claimedAmount,
        ...(p.recovered ? { recovered_via: 'ub' } : {}),
        ...(p.merchant ? { merchant: true } : {}),
        // No source-chain deposit hash known (auto-finish / Recover): the
        // row's tx_hash is the Arc mint - same convention as CCTP recovered
        // claims, so Activity doesn't show it as a source-chain link.
        ...(p.depositTxHash ? {} : { recovered: true, hasRealSourceHash: false }),
      },
    })
  },

  deposit: (p: {
    walletAddress: string; userId?: string; txHash: string
    amount: number; sourceChain: string; explorerUrl?: string
  }) => saveActivity({
    walletAddress:    p.walletAddress,
    userId:           p.userId,
    txHash:           p.txHash,
    activityType:     'deposit',
    amount:           p.amount,
    sourceChain:      p.sourceChain,
    destinationChain: 'Unified Balance',
    explorerUrl:      p.explorerUrl || explorerUrl(p.txHash, p.sourceChain),
    metadata:         {},
  }),

  bulk: (p: {
    walletAddress: string; userId?: string; txHash: string
    amount: number; recipientCount: number; purpose?: string
    recipients?: { label: string; amount: number; txHash?: string; isSelf?: boolean }[]
    /** 'payroll': Business → Pay staff (Activity reads "Paid staff"). */
    kind?: 'payroll'
  }) => saveActivity({
    walletAddress: p.walletAddress,
    userId:        p.userId,
    // BUG FIX: previously stored with NO prefix at all (unlike send/receive,
    // which always use send_/recv_ specifically so a self-transfer's two
    // legs never collide on the DB's UNIQUE(tx_hash, wallet_address) index
    // - see stripHashPrefix's own comment). When a bulk payout includes the
    // payer's own wallet as a recipient, this row and bulkReceived()'s row
    // below shared the exact same (wallet_address, tx_hash) key - the two
    // legs collided, AND bulkReceived()'s own hasAnyActivityForTx guard
    // (built to catch a genuinely different race, see that function's own
    // comment) found this row first and silently skipped writing the
    // received leg entirely. Prefixing both legs distinctly closes both
    // problems at once, the same way send_/recv_ already does for Pay.
    txHash:        `bulk_${(p.txHash || '').toLowerCase()}`,
    activityType:  'bulk',
    amount:        p.amount,
    explorerUrl:   explorerUrl(p.txHash),
    metadata:      { direction: 'sent', recipientCount: p.recipientCount, purpose: p.purpose, recipients: p.recipients, ...(p.kind ? { kind: p.kind } : {}) },
  }),

  // Receiver-side record - written to a RECIPIENT's own wallet_address when they're
  // paid as part of someone else's bulk payout. Shows the individual amount THEY
  // were allocated (never the payer's total), the purpose text the payer entered,
  // and who paid them. Distinguished from the payer's own 'bulk' summary row via
  // metadata.direction === 'received'.
  //
  // P0 safety mitigation (see docs/BULKPAY_ACTIVITY_SAFETY_FIX.md): this write
  // comes from the PAYER's browser, on behalf of a DIFFERENT wallet, with no
  // confirmation wait - the same shape of race already known for claim-recovery-
  // scan's swap-vs-receive collision (docs/ACTIVITY_WRITER_AUDIT.md §2), but here
  // completely unguarded before this fix. Guarded now with hasAnyActivityForTx:
  // if a recovery worker (deposit-scan-all reconcile, claim-recovery-scan) already
  // credited this recipient a plain 'receive' row for this same transaction before
  // this call ran, skip the write rather than create a second, differently-labeled
  // row for the same money movement. Returns `true` on skip (not a failure - the
  // recipient's history already correctly reflects this transaction, just under a
  // different activity_type) as well as on a normal successful write.
  //
  // Self-transfer note: the guard above checks hasAnyActivityForTx with the RAW
  // (unprefixed) txHash, exactly as written - that's intentional, not a bug to
  // "fix" alongside the prefix change below. It still needs to catch a real
  // recv_<hash> row from an unrelated recovery worker; it just no longer
  // false-positives against Activity.bulk()'s own sent-leg row for the same
  // wallet, now that that row lives under a different key (bulk_<hash>, not
  // plain/recv_<hash>) - see that writer's own comment for the full reasoning.
  bulkReceived: async (p: {
    walletAddress: string; userId?: string; txHash: string
    amount: number; fromAddress: string; fromUsername?: string; purpose?: string
    /** Pay staff: paid by a business - its name, shown instead of the username. */
    kind?: 'payroll'; fromName?: string
  }): Promise<boolean> => {
    if (await hasAnyActivityForTx(p.walletAddress, p.txHash)) {
      console.log('[ActivityService] bulkReceived skipped - activity already exists for this tx/wallet under another type:', p.txHash, p.walletAddress)
      return true
    }
    return saveActivity({
      walletAddress:       p.walletAddress,
      userId:              p.userId,
      txHash:              `bulkrecv_${(p.txHash || '').toLowerCase()}`,
      activityType:        'bulk',
      amount:              p.amount,
      counterpartyAddress: p.fromAddress?.toLowerCase(),
      explorerUrl:         explorerUrl(p.txHash),
      metadata:            { direction: 'received', purpose: p.purpose, fromUsername: p.fromUsername, ...(p.kind ? { kind: p.kind } : {}), ...(p.fromName ? { fromName: p.fromName } : {}) },
    })
  },
}

// ── Fetch ─────────────────────────────────────────────────────────────────────

export interface FetchOptions {
  limit?:        number
  offset?:       number
  // Cursor-based pagination (PREFERRED over offset for any "load more"
  // call, not just the first page): anchors the next page to the last
  // loaded row's own (created_at, id) instead of a raw numeric position.
  // FIX: offset-based pagination silently drifts whenever a row is
  // inserted while the user is actively scrolling - "position 20" means a
  // genuinely different row once something new lands above it, so the
  // next page's offset=20 either re-shows a row already on screen (the
  // dedup in useActivity.ts's load() was papering over exactly this) or,
  // in the case of a row being removed/reclassified instead of added,
  // silently skips one entirely with no dedup to catch it. A cursor keyed
  // to the actual last-seen row has no such ambiguity: "everything
  // strictly after this specific (created_at, id) pair, in the same
  // created_at.desc,id.desc order" is unaffected by anything inserted or
  // removed elsewhere in the list. Falls back to `offset` when omitted,
  // so existing non-paginating callers (catch-up scans, single-page
  // fetches) are unaffected.
  cursorCreatedAt?: string
  cursorId?:        string
  activityType?: ActivityType | 'p2p'
  status?:       ActivityStatus
  search?:       string
  // ISO timestamp - only rows created strictly after this are returned.
  // Used by catch-up scans to respect users.notifications_cleared_at, so a
  // cleared browser doesn't resurrect notifications for events that
  // happened before the user last tapped Clear (see the migration
  // 20260719090000_notifications_cleared_watermark.sql for why this exists
  // server-side rather than relying on local storage alone).
  since?:        string
  // Pending bridge/claim rows are excluded by default - see fetchActivity's
  // own comment for why. Opt in explicitly for callers that need them
  // (MultichainPage.tsx's own progress view, MultichainClaimPage.tsx's
  // internal claimed-hash tracking).
  includePendingBridge?: boolean
  // Filled in by fetchActivity for paginating callers: the raw page size
  // and oldest raw row BEFORE client-side dedupe (so a page that collapsed
  // a duplicate isn't mistaken for the last page), and whether the request
  // failed (so a failed load isn't mistaken for an empty history).
  meta?: { rawCount?: number; lastRaw?: { createdAt: string; id: string }; failed?: boolean }
}

// Someone I blocked who pays me from outside MeshPort (their wallet imported
// into OKX / MetaMask): show the payment by address only, not their username.
// Unblock and their name shows again. Payments from before the block keep it.
async function hideBlockedSenders(records: ActivityRecord[], blockedLookup: Promise<Map<string, number> | null>): Promise<ActivityRecord[]> {
  if (!records.some(r => r.activityType === 'receive')) return records
  const blocked = await blockedLookup
  if (!blocked?.size) return records
  return records.map(r => {
    if (r.activityType !== 'receive' || !r.counterpartyAddress) return r
    const since = blocked.get(r.counterpartyAddress.toLowerCase())
    if (since === undefined || new Date(r.createdAt || 0).getTime() < since) return r
    const meta = { ...((r as any).metadata || {}) }
    delete meta.fromUsername
    return { ...r, metadata: { ...meta, senderHidden: true } } as ActivityRecord
  })
}

/** How long a history load waits for the blocked-senders list (it normally answers in well under this). */
export const BLOCKED_LOOKUP_WAIT_MS = 1500

export async function fetchActivity(
  walletAddress: string,
  opts: FetchOptions = {},
): Promise<ActivityRecord[]> {
  // Who I blocked is looked up alongside the page (cached for a minute), not
  // after it - it was a third round trip in a row before history showed.
  const uid = useAuthStore.getState().user?.id
  const blockedLookup = uid ? blockedWalletMap(uid).catch(() => null) : Promise.resolve(null)
  // History never waits long on this optional lookup: on a weak network the
  // database client retries a failed read (1 s, 2 s, 4 s), which kept the whole
  // Activity list on loading cards for ~8 s. After BLOCKED_LOOKUP_WAIT_MS it
  // shows as it does when the lookup fails; the lookup carries on and is
  // cached (a minute), so the next load applies it.
  const bounded = Promise.race([blockedLookup, new Promise<null>(r => setTimeout(() => r(null), BLOCKED_LOOKUP_WAIT_MS))])
  return hideBlockedSenders(await fetchActivityRaw(walletAddress, opts), bounded)
}

// Counterparty wallet → MeshPort user (null = not a MeshPort user), kept for
// the session so each page load doesn't look the same addresses up again.
const counterpartyNames = new Map<string, { username: string; display_name: string } | null>()

// ── Counterparty usernames ───────────────────────────────────────────────────
// A send / receive row that only has the other side's address gets their
// MeshPort username. Used by the first load (fetchActivity) and by rows that
// arrive live (realtime, on-chain checks), so a payment from a MeshPort user
// never shows as a bare 0x… first and turns into the name later.
const needsCounterpartyName = (r: ActivityRecord) =>
  (r.activityType === 'send' || r.activityType === 'receive') && !!r.counterpartyAddress &&
  !(r as any).metadata?.toUsername && !(r as any).metadata?.fromUsername

/** Looks up (once per address) the users behind these addresses. */
export async function primeCounterpartyNames(addresses: string[]): Promise<void> {
  const addrs = [...new Set(addresses.filter(Boolean).map(a => a.toLowerCase()))].filter(a => !counterpartyNames.has(a))
  if (addrs.length === 0) return
  try {
    const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
    const orFilter = addrs.map(a => `wallet_address.ilike.${a}`).join(',')
    // Use the session JWT as bearer - not the anon key - so this read is
    // scoped to the signed-in session. The anon key as a bearer is only
    // safe for truly unauthenticated reads and should never be reused for
    // authenticated write paths or user-data lookups.
    const { authHeaders } = await import('./chatService')
    const res = await fetch(
      `${SUPA_URL}/rest/v1/users?or=(${orFilter})&select=wallet_address,username,display_name`,
      { headers: { ...(await authHeaders()), 'Accept': 'application/json' } }
    )
    if (!res.ok) return
    const users = await res.json() as any[]
    // Hits and misses are both remembered, so a repeat skips the round trip.
    for (const a of addrs) counterpartyNames.set(a, null)
    for (const u of users) counterpartyNames.set((u.wallet_address || '').toLowerCase(), u)
  } catch { /* the address shows instead */ }
}

/** Fills in names already looked up; rows that don't change stay the same object. */
export function withKnownCounterpartyNames(records: ActivityRecord[]): ActivityRecord[] {
  let changed = false
  const out = records.map(r => {
    if (!needsCounterpartyName(r)) return r
    const u = counterpartyNames.get(r.counterpartyAddress!.toLowerCase())
    if (!u?.username) return r
    const username = u.username.endsWith('.arc') ? u.username : u.username + '.arc'
    const meta = (r as any).metadata || {}
    changed = true
    return { ...r, metadata: r.activityType === 'send' ? { ...meta, toUsername: username } : { ...meta, fromUsername: username } } as ActivityRecord
  })
  return changed ? out : records
}

/** Both: look the names up, then fill them in. */
export async function resolveCounterpartyNames(records: ActivityRecord[]): Promise<ActivityRecord[]> {
  await primeCounterpartyNames(records.filter(needsCounterpartyName).map(r => r.counterpartyAddress!))
  return withKnownCounterpartyNames(records)
}

// ── This wallet's activity, kept on the device (docs/SUPABASE_LIGHT_PLAN.md
// Phase 2) ──────────────────────────────────────────────────────────────────
// Every screen used to read its own page of up to 1,000 rows (~520 bytes
// each) from Supabase - the same rows again and again, ~3 MB per user per
// day, so egress (5 GB/month on the Free plan) ran out first. Now the device
// keeps a copy of the wallet's rows and asks only for rows changed since
// its newest `updated_at` (an empty answer when nothing changed). Live
// INSERT/UPDATE events go straight into the copy. Filters, order and pages
// are applied here exactly as the REST query did. A wallet with more rows
// than MIRROR_MAX, or a text search, still asks the server.
const MIRROR_MAX = 800            // PostgREST returns at most 1,000 rows a request
const MIRROR_FRESH_MS = 10_000    // a read within this window uses the copy as is
const MIRROR_FULL_MS = 24 * 3600_000 // full re-read once a day (catches deletions)
const MIRROR_OVERLAP_MS = 120_000 // re-ask a little before the newest change (commit lag)
const MIRROR_KEY = 'meshport_activity_mirror_v1:'
type Mirror = { rows: Record<string, any>; maxUpdated: string | null; complete: boolean; syncedAt: number; fullAt: number }
const mirrors = new Map<string, Mirror>()
const mirrorSyncs = new Map<string, Promise<Mirror | null>>()

/** Postgres timestamp text → microseconds, so sub-millisecond order survives. */
function tsMicros(s: string | null | undefined): number {
  if (!s) return Number.POSITIVE_INFINITY // NULL sorts first under DESC, as in Postgres
  const m = /^(.*?T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(.*)$/.exec(s)
  if (!m) return Date.parse(s) * 1000
  return Date.parse(m[1] + (m[3] || 'Z')) * 1000 + Number(((m[2] || '') + '000000').slice(0, 6))
}

function loadMirror(addr: string): Mirror | null {
  const mem = mirrors.get(addr)
  if (mem) return mem
  try {
    const saved = JSON.parse(localStorage.getItem(MIRROR_KEY + addr) || 'null')
    if (saved && typeof saved.rows === 'object') {
      const m: Mirror = { rows: saved.rows, maxUpdated: saved.maxUpdated ?? null, complete: !!saved.complete, syncedAt: 0, fullAt: Number(saved.fullAt) || 0 }
      mirrors.set(addr, m)
      return m
    }
  } catch { /* no storage, or an old shape: read afresh */ }
  return null
}
function saveMirror(addr: string, m: Mirror) {
  mirrors.set(addr, m)
  try {
    localStorage.setItem(MIRROR_KEY + addr, JSON.stringify({ rows: m.rows, maxUpdated: m.maxUpdated, complete: m.complete, fullAt: m.fullAt }))
  } catch { /* storage full: the in-memory copy still serves this session */ }
}
function putMirrorRows(m: Mirror, rows: any[]) {
  for (const r of rows) {
    if (!r?.id) continue
    m.rows[r.id] = r
    if (r.updated_at && (!m.maxUpdated || tsMicros(r.updated_at) > tsMicros(m.maxUpdated))) m.maxUpdated = r.updated_at
  }
  if (Object.keys(m.rows).length > MIRROR_MAX) m.complete = false
}

/** A row from a live INSERT/UPDATE event: into the device copy, no request. */
export function mirrorActivityRow(row: any) {
  const addr = String(row?.wallet_address ?? '').toLowerCase()
  const m = addr ? loadMirror(addr) : null
  if (!m) return
  putMirrorRows(m, [row])
  saveMirror(addr, m)
}
/** This device just wrote: the next read asks for what changed. */
export function invalidateActivityMirror(walletAddress?: string) {
  if (walletAddress) { const m = mirrors.get(walletAddress.toLowerCase()); if (m) m.syncedAt = 0; return }
  for (const m of mirrors.values()) m.syncedAt = 0
}
let mirrorEnabled = true
/** Tests of the server query itself switch the device copy off. */
export function setActivityMirrorEnabled(on: boolean) { mirrorEnabled = on }
/** Tests: forget every device copy. */
export function resetActivityMirror() {
  for (const addr of mirrors.keys()) { try { localStorage.removeItem(MIRROR_KEY + addr) } catch { /* no storage */ } }
  mirrors.clear()
  mirrorSyncs.clear()
}

async function syncMirror(addr: string): Promise<Mirror | null> {
  const known = loadMirror(addr)
  if (known?.complete && Date.now() - known.syncedAt < MIRROR_FRESH_MS) return known
  const running = mirrorSyncs.get(addr)
  if (running) return running
  const p = (async (): Promise<Mirror | null> => {
    const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
    const { authHeaders } = await import('./chatService')
    const headers = { ...(await authHeaders()), 'Accept': 'application/json' }
    const base = `${SUPA_URL}/rest/v1/activity?wallet_address=eq.${encodeURIComponent(addr)}`
    const full = !known || !known.complete || !known.maxUpdated || Date.now() - known.fullAt > MIRROR_FULL_MS
    try {
      if (full) {
        const res = await fetch(`${base}&order=updated_at.desc,id.desc&limit=${MIRROR_MAX + 1}`, { headers })
        if (!res.ok) return null
        const rows: any[] = await res.json()
        const m: Mirror = { rows: {}, maxUpdated: null, complete: rows.length <= MIRROR_MAX, syncedAt: Date.now(), fullAt: Date.now() }
        if (!m.complete) { mirrors.set(addr, m); return m } // too big for the device: the server answers
        putMirrorRows(m, rows)
        saveMirror(addr, m)
        return m
      }
      const after = new Date(tsMicros(known.maxUpdated) / 1000 - MIRROR_OVERLAP_MS).toISOString()
      const res = await fetch(`${base}&updated_at=gt.${encodeURIComponent(after)}&order=updated_at.asc,id.asc&limit=${MIRROR_MAX + 1}`, { headers })
      if (!res.ok) return null
      const rows: any[] = await res.json()
      if (rows.length > MIRROR_MAX) { known.fullAt = 0; known.complete = false; return known } // too much changed: re-read next time
      putMirrorRows(known, rows)
      known.syncedAt = Date.now()
      saveMirror(addr, known)
      return known
    } catch {
      return null // offline / server down: the normal query below reports it
    }
  })()
  mirrorSyncs.set(addr, p)
  try { return await p } finally { mirrorSyncs.delete(addr) }
}

const BRIDGE_TYPES = ['bridge', 'claim', 'withdraw']
const P2P_TYPES = ['p2p_sell_order', 'p2p_refund', 'p2p_purchase']

/** The REST query of fetchActivityRaw (no search), answered from the device copy. */
function queryMirror(m: Mirror, addr: string, o: {
  limit: number; offset: number; cursorCreatedAt?: string; cursorId?: string; activityType?: string
  status?: string; since?: string; includePendingBridge: boolean
}): any[] {
  const sinceUs = o.since ? tsMicros(o.since) : null
  const cursorUs = o.cursorCreatedAt && o.cursorId ? tsMicros(o.cursorCreatedAt) : null
  const rows = Object.values(m.rows).filter((r: any) => {
    if (String(r.wallet_address ?? '').toLowerCase() !== addr) return false
    const t = r.activity_type
    if (o.activityType === 'bridge') { if (!BRIDGE_TYPES.includes(t)) return false }
    else if (o.activityType === 'p2p') { if (!P2P_TYPES.includes(t)) return false }
    else if (o.activityType && t !== o.activityType) return false
    if (o.status && r.status !== o.status) return false
    if (sinceUs !== null && !(r.created_at && tsMicros(r.created_at) > sinceUs)) return false
    if (!o.includePendingBridge) {
      const meta = r.metadata ?? {}
      const keep = (t != null && !BRIDGE_TYPES.includes(t))
        || (r.status != null && r.status !== 'pending')
        || String(meta.ub_stuck_transfer) === 'true'
        || String(meta.ub_recovery) === 'true'
      if (!keep) return false
    }
    if (cursorUs !== null) {
      const c = tsMicros(r.created_at)
      if (!(c < cursorUs || (c === cursorUs && String(r.id) < String(o.cursorId)))) return false
    }
    return true
  })
  rows.sort((a: any, b: any) => {
    const d = tsMicros(b.created_at) - tsMicros(a.created_at)
    if (d) return d
    return String(b.id) < String(a.id) ? -1 : String(b.id) > String(a.id) ? 1 : 0
  })
  const start = cursorUs !== null ? 0 : o.offset
  return rows.slice(start, start + o.limit)
}

async function fetchActivityRaw(
  walletAddress: string,
  opts: FetchOptions = {},
): Promise<ActivityRecord[]> {
  const SUPA_URL  = (import.meta.env.VITE_SUPABASE_URL  as string) || ''
  const { limit = 100, offset = 0, cursorCreatedAt, cursorId, activityType, status, search, since, includePendingBridge = false } = opts

  const addr = walletAddress.toLowerCase()
  // Secondary sort key on `id` (not just `created_at.desc`) for the same
  // reason ActivityPage.tsx's own client-side sort now has one: Postgres
  // does not guarantee a stable row order for ties on a single column, and
  // `created_at` genuinely can tie at millisecond/microsecond resolution
  // for rows written back-to-back (e.g. a bulk payout's sent + received
  // legs). Without this, the exact same underlying rows could come back in
  // a different relative order across two otherwise-identical requests -
  // "history doesn't follow timestamp order" from the user's perspective,
  // even though every row's own timestamp was always correct. Matches the
  // tiebreak direction ActivityPage.tsx's client-side sort already uses.
  let url = `${SUPA_URL}/rest/v1/activity?wallet_address=eq.${encodeURIComponent(addr)}&order=created_at.desc,id.desc&limit=${limit}`
  if (cursorCreatedAt && cursorId) {
    // Strictly "before" the last-seen row in (created_at, id) DESC order:
    // either an older created_at, OR the same created_at with a smaller id
    // (the same tiebreak the ORDER BY itself uses) - a single PostgREST
    // `or` filter expresses that exact composite condition.
    url += `&or=(created_at.lt.${encodeURIComponent(cursorCreatedAt)},and(created_at.eq.${encodeURIComponent(cursorCreatedAt)},id.lt.${encodeURIComponent(cursorId)}))`
  } else {
    url += `&offset=${offset}`
  }
  if (activityType === 'bridge') {
    // 'withdraw' included here too - the ONLY thing that ever writes that
    // activity_type is the UB fund-recovery flow (lib/ubFundRecovery.ts),
    // which is itself a byproduct of a failed multichain transfer. It
    // belongs in the same "Multichain" bucket as bridge/claim, both for
    // the pending-exclusion below and so MultichainPage.tsx's own activity
    // view (and the failure screen's "View Recovery Status" link, which
    // navigates to this same filter) can actually find and show it.
    url += `&activity_type=in.(bridge,claim,withdraw)`
  } else if (activityType === 'p2p') {
    url += `&activity_type=in.(p2p_sell_order,p2p_refund,p2p_purchase)`
  } else if (activityType) {
    url += `&activity_type=eq.${activityType}`
  }
  if (status) url += `&status=eq.${status}`
  if (since) url += `&created_at=gt.${encodeURIComponent(since)}`

  // ── Search: username / wallet address / tx hash, across every activity type ──
  // The `search` option was previously accepted but never actually applied
  // to the query (dead param) - this wired it up for real.
  //
  // Username isn't a column on `activity` at all (it's resolved client-side
  // afterward, see Pass 4 below), so a username search first resolves it to
  // matching users' wallet addresses via the same partial-match lookup the
  // Send flow's "as you type" search already uses (searchUsersPartialDb),
  // then matches those wallets against counterparty_address. A wallet/hash
  // -shaped term matches directly against tx_hash / destination_tx_hash /
  // counterparty_address - no need to guess which one, since ilike across
  // all three catches whichever it actually is. Runs across every activity
  // type (send/receive/swap/bridge/bulk/p2p/etc.) - the activityType filter
  // above (if any) narrows further, it doesn't gate search away from any
  // one type.
  let searchOrClause = ''
  const rawSearch = (search ?? '').trim()
  if (rawSearch) {
    // Strip characters that would break out of the PostgREST OR-group
    // syntax (`,` `(` `)`) - everything else is passed through as-is.
    // Still fully scoped to this wallet's own rows (wallet_address=eq.
    // above), so at worst a stray character just narrows/broadens the
    // match, it can never reach another wallet's data.
    const term = rawSearch.replace(/[,()]/g, '')
    if (term) {
      const parts = [
        `tx_hash.ilike.*${term}*`,
        `destination_tx_hash.ilike.*${term}*`,
        `counterparty_address.ilike.*${term}*`,
      ]
      try {
        const matchedUsers = await searchUsersPartialDb(term, undefined, 10)
        for (const u of matchedUsers) {
          const w = (u.wallet_address || '').replace(/[,()]/g, '')
          if (w) parts.push(`counterparty_address.ilike.*${w}*`)
        }
      } catch (e) {
        console.error('[ActivityService] username search lookup failed:', (e as any)?.message)
      }
      searchOrClause = `or(${parts.join(',')})`
    }
  }

  // Pending multichain transfers/claims already have a dedicated, purpose
  // -built home: MultichainPage.tsx's own all/pending/success/failed view,
  // which shows live progress and lets the user tap through to the actual
  // in-flight claim/transfer screen. The main navigation Activity list is a
  // history of what's happened, not a progress tracker - a pending bridge
  // row sitting there (sometimes for many minutes on a slow chain) reads
  // as clutter, not information, and there's nothing useful to tap into
  // from a plain history row anyway. Excluded here by default; callers
  // that genuinely need pending bridge/claim rows (MultichainPage.tsx,
  // MultichainClaimPage.tsx's own internal claimed-hash tracking) opt back
  // in explicitly with includePendingBridge: true. Once a bridge/claim
  // row's status leaves 'pending', it's a completed part of the wallet's
  // history and shows up in the main list exactly like anything else -
  // no special-casing needed there, this only ever filters the pending state.
  // Except recoveries: a transfer waiting in Recover, or a 7-day withdrawal
  // under way, is money that has left the wallet - it stays in the history.
  const pendingClause = 'or(activity_type.not.in.(bridge,claim,withdraw),status.neq.pending,metadata->>ub_stuck_transfer.eq.true,metadata->>ub_recovery.eq.true)'
  if (searchOrClause) {
    // Both conditions must hold at once, and PostgREST only allows one
    // top-level `or=` per query - nest both OR-groups under a single `and=`
    // instead of sending two competing `or=` params (the second would just
    // silently overwrite the first).
    url += includePendingBridge
      ? `&${searchOrClause}`
      : `&and=(${pendingClause},${searchOrClause})`
  } else if (!includePendingBridge) {
    url += `&${pendingClause}`
  }

  try {
    // The device copy answers whenever it can (no text search, wallet small
    // enough); otherwise - or when it can't sync - the server, as before.
    const mirror = rawSearch || !mirrorEnabled ? null : await syncMirror(addr)
    let data: any[] | null = mirror?.complete
      ? queryMirror(mirror, addr, { limit, offset, cursorCreatedAt, cursorId, activityType, status, since, includePendingBridge })
      : null
    if (data === null) {
      const { authHeaders } = await import('./chatService')
      const res = await fetch(url, {
        headers: {
          ...(await authHeaders()),
          'Accept': 'application/json',
        },
      })
      if (!res.ok) {
        const txt = await res.text()
        console.error('[ActivityService] fetchActivity REST FAILED:', res.status, txt)
        if (opts.meta) opts.meta.failed = true
        return []
      }
      data = await res.json()
    }
    const rows: ActivityRecord[] = (data ?? []).map(fromRow)
    if (opts.meta) {
      opts.meta.rawCount = rows.length
      const lastRow = rows[rows.length - 1]
      if (lastRow?.createdAt && lastRow?.id) opts.meta.lastRaw = { createdAt: lastRow.createdAt, id: lastRow.id }
    }

    // Pass 1: deduplicate by (activityType + txHash) - using activityType too
    // means a self-transfer's send-leg and receive-leg (same wallet, same
    // clean on-chain hash) are still treated as distinct rows here for
    // send/receive, since those legs have different activityType values
    // ('send' vs 'receive').
    //
    // BUG FIX: that reasoning does NOT hold for a self-included BulkPay.
    // Both the sent summary and the payer's own received leg are stored
    // with the SAME activityType ('bulk') and the SAME clean hash -
    // they're only distinguished by metadata.direction ('sent' vs
    // 'received'), which this key never looked at. The query returns
    // newest-first, and the received leg is always written a few hundred
    // ms after the sent summary, so it always won this filter and the
    // sent row was silently dropped right here - before it ever reached
    // ActivityPage's own (already direction-aware) dedup, which never got
    // a chance to see both rows. Folding direction into the key fixes
    // this the same way it was already fixed in ActivityPage.tsx's
    // dedupeAndSortActivityRecords and useActivity.ts's
    // mergeOnchainIntoRecords - this was the one remaining place using
    // the old, non-direction-aware key.
    const seenHash = new Set<string>()
    const pass1 = rows.filter(r => {
      if (!r.txHash) return true
      const direction = (r as any).metadata?.direction
      const key = `${r.activityType}:${r.txHash}:${direction || ''}`
      if (seenHash.has(key)) return false
      seenHash.add(key)
      return true
    })

    // Pass 2: deduplicate bridge/claim - burn+mint can create two rows when
    // a hash is briefly missing on insert. Same fix as Pass 3 below: only
    // apply this fuzzy (type+amount+chain, 2-minute window) heuristic to
    // rows that don't already have a real txHash. Bridge/claim rows always
    // carry a real, unique burn hash (see Activity.bridge/Activity.claim
    // above) once fully recorded, and Pass 1 already dedupes exactly on
    // that - applying the fuzzy heuristic unconditionally would silently
    // hide two genuinely separate transfers/claims of the same amount from
    // the same chain sent within 2 minutes of each other.
    const seenKey2 = new Map<string, number>()
    const pass2 = pass1.filter(r => {
      if (r.activityType !== 'claim' && r.activityType !== 'bridge') return true
      if (r.txHash) return true // has a real, unique hash - Pass 1 already handled it correctly
      const chain = r.sourceChain || r.destinationChain || ''
      const key   = `${r.activityType}:${r.amount}:${chain}`
      const t     = new Date(r.createdAt).getTime()
      const last  = seenKey2.get(key)
      if (last !== undefined && Math.abs(t - last) < 2 * 60 * 1000) return false
      seenKey2.set(key, t)
      return true
    })

    // Pass 3: catch LEGACY duplicates only - rows from before txHash was
    // reliably recorded on every send/receive row. Every current row always
    // gets a real, unique hash (`send_${hash}` / `recv_${hash}` - see
    // Activity.send/Activity.receive above), and Pass 1 already dedupes
    // exactly on that. This heuristic used to run unconditionally on EVERY
    // send/receive row regardless of whether it had a real hash, which meant
    // two genuinely separate payments - same recipient, same amount, sent
    // back-to-back - got silently collapsed into one on both the sender's
    // and the recipient's Activity page. Now gated to only rows with no
    // txHash at all, which is what "legacy duplicates" actually meant.
    const seenLegacy = new Map<string, number>()
    const pass3 = pass2.filter(r => {
      if (r.activityType !== 'send' && r.activityType !== 'receive') return true
      if (r.txHash) return true // has a real, unique hash - Pass 1 already handled it correctly
      const cp = (r.counterpartyAddress || '').toLowerCase().slice(0, 10)
      const key = `${r.activityType}:${r.amount}:${cp}`
      const t = new Date(r.createdAt).getTime()
      const last = seenLegacy.get(key)
      if (last !== undefined && Math.abs(t - last) < 60_000) return false
      seenLegacy.set(key, t)
      return true
    })

    // Pass 4: counterparty addresses → MeshPort usernames (one batch query).
    await primeCounterpartyNames(pass3.filter(needsCounterpartyName).map(r => r.counterpartyAddress!))
    return withKnownCounterpartyNames(pass3)
  } catch (e: any) {
    console.error('[ActivityService] fetchActivity ERROR:', e?.message)
    if (opts.meta) opts.meta.failed = true
    return []
  }
}


// ── Fetch single activity record by ID ───────────────────────────────────────
export async function fetchActivityById(
  id: string,
): Promise<ActivityRecord | null> {
  const { data, error } = await supabase
    .from('activity')
    .select('*')
    .eq('id', id)
    .single()
  if (error) { console.error('[ActivityService] fetchActivityById error:', error.message); return null }
  return data ? fromRow(data) : null
}

// ── Realtime subscription ─────────────────────────────────────────────────────
//
// Uses subscribeWithRetry (see chatService.ts) instead of a bare
// `.subscribe()`. A plain subscription has no built-in recovery: if the
// socket drops (tab backgrounded, brief network blip, an auth token
// refresh invalidating the channel) it goes silent and nothing ever tells
// the page to reconnect - new activity keeps landing in Supabase fine, but
// the open tab stops hearing about it until the page happens to remount.
// That's what "history doesn't appear instantly, only after reopening the
// page" was - the row was never actually late, the listener was dead.
//
// On every reconnect (including the very first connect) this also runs a
// catch-up fetch for anything created since the last row we actually saw,
// so a gap the socket missed while disconnected gets backfilled instead of
// silently dropped.
export function subscribeToActivity(
  walletAddress: string,
  onNew: (record: ActivityRecord) => void,
  // Optional: status/metadata changes to existing rows (pending → completed
  // / failed). Lets an open history list update in place.
  onUpdate?: (record: ActivityRecord) => void,
): () => void {
  const addr = walletAddress.toLowerCase()
  // Seeded to "now", not null. subscribeToActivity's own catchUp() below
  // deliberately only runs on a genuine RECONNECT (see its onReconnect
  // comment) - callers are expected to do their own initial fetch first
  // (HomePage.tsx's own separate catch-up IIFE does exactly this, and
  // additionally respects the user's notifications_cleared_at watermark,
  // which this function has no way to know about). But leaving this null
  // at setup meant a reconnect happening shortly after page load - a brief
  // mobile network blip is enough - ran catchUp() with no lower time bound
  // at all, re-fetching and re-delivering the last 50 rows regardless of
  // whether the caller's own initial fetch had just handled them seconds
  // earlier. That produced a real, reproducible duplicate notification for
  // any receive landing right around a reconnect. Seeding to "now" here
  // means catchUp() can only ever pick up rows created AFTER the
  // subscription itself was established - exactly the reconnect-gap it's
  // meant to cover - never anything from before it, which is the caller's
  // own initial fetch's job.
  let lastSeenAt: string | null = new Date().toISOString()

  const touchLastSeen = (createdAt: string) => {
    if (!lastSeenAt || new Date(createdAt).getTime() > new Date(lastSeenAt).getTime()) {
      lastSeenAt = createdAt
    }
  }

  const catchUp = async () => {
    try {
      const missed = await fetchActivity(addr, { limit: 50, since: lastSeenAt ?? undefined })
      // fetchActivity returns newest-first - replay oldest-first so onNew's
      // prepend-to-list callers end up with correct ordering.
      for (const rec of [...missed].reverse()) {
        touchLastSeen(rec.createdAt)
        onNew(rec)
      }
    } catch (e: any) {
      console.error('[ActivityService] catch-up fetch failed:', e?.message)
    }
  }

  const unsub = subscribeWithRetry(
    supabase,
    `activity:${addr}`,
    (channel) => channel.on(
      'postgres_changes',
      {
        event:  'INSERT',
        schema: 'public',
        table:  'activity',
        filter: `wallet_address=eq.${addr}`,
      },
      (payload) => {
        mirrorActivityRow(payload.new)
        const rec = fromRow(payload.new)
        touchLastSeen(rec.createdAt)
        onNew(rec)
      },
    ).on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'activity', filter: `wallet_address=eq.${addr}` },
      (payload) => { mirrorActivityRow(payload.new); if (onUpdate) onUpdate(fromRow(payload.new)) },
    ),
    {
      // Fires on the very first successful subscribe too is NOT desired
      // (that would double-deliver rows the initial fetchActivity() already
      // loaded) - subscribeWithRetry only calls this for attempt > 1, i.e.
      // genuine reconnects after a drop.
      onReconnect: () => { catchUp() },
    },
  )

  return unsub
}

// ── Display helpers ───────────────────────────────────────────────────────────

/** "Recovered via UB" / "Recovered via CCTP" when a row finished through Recover. */
export function recoveredViaLabel(r: { activityType: ActivityType; metadata?: Record<string, any>; status?: ActivityStatus }): string | null {
  const m = r.metadata ?? {}
  const done = !r.status || r.status === 'completed'
  if (r.activityType === 'withdraw' && m.ub_recovery) {
    if (done) return 'Recovered via UB'
    const when = m.eligible_at ? new Date(m.eligible_at).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' }) : null
    return when ? `7-day withdrawal · returns ${when}` : '7-day withdrawal in progress'
  }
  // "Recovered via …" only once the recovery actually finished.
  if ((m.recovered_via === 'ub' || m.recovered_via === 'cctp') && done) return `Recovered via ${String(m.recovered_via).toUpperCase()}`
  // Who it was going to (the address), not just the chain.
  if (r.activityType === 'withdraw' && m.ub_stuck_transfer) {
    const to = typeof m.destination_address === 'string' && m.destination_address.length > 14 ? `${m.destination_address.slice(0, 6)}…${m.destination_address.slice(-4)}` : (m.destination_label ?? 'chain')
    return `Transfer to ${to} · waiting in Recover`
  }
  return null
}

/** MeshPortRefunds on Arc (lib/merchantRefunds.ts): a business's refund comes from it. */
const REFUNDS_CONTRACT_ADDR = '0x53e5c71290dc5147089b7b40679f3d6a164c8c2b'

/**
 * A refund a business sent this user: the receive the refund created
 * (merchant-refund marks it with receiveKind 'merchant_refund', the business
 * name, order and reason; before that, it's known by its sender - the
 * refunds contract). null for any other row.
 */
export function merchantRefundInfo(r: { activityType: ActivityType; metadata?: Record<string, any>; counterpartyAddress?: string | null }):
  { from: string; order: string | null; reason: string | null } | null {
  if (r.activityType !== 'receive') return null
  const m = r.metadata ?? {}
  const viaContract = String(r.counterpartyAddress ?? '').toLowerCase() === REFUNDS_CONTRACT_ADDR
  if (m.receiveKind !== 'merchant_refund' && !viaContract) return null
  return {
    from: typeof m.merchantName === 'string' && m.merchantName.trim() ? m.merchantName.trim() : 'a business',
    order: typeof m.merchantOrder === 'string' && m.merchantOrder ? m.merchantOrder : null,
    reason: typeof m.refundReason === 'string' && m.refundReason ? m.refundReason : null,
  }
}

export function activityLabel(type: ActivityType): string {
  const MAP: Record<ActivityType, string> = {
    send:    'Sent',
    receive: 'Received',
    swap:    'Swap',
    bridge:  'Transfer',
    claim:   'Bring',
    deposit: 'Bridge Deposit',
    withdraw:'Withdraw',
    bulk:    'Bulk Payment',
    earn:    'Earn',
    p2p_sell_order: 'P2P Sell Order Created',
    p2p_refund:     'P2P Refund',
    p2p_purchase:   'P2P Amount Credited',
  }
  return MAP[type] ?? type
}

export function activitySign(type: ActivityType, direction?: string): '+' | '-' | '↔' {
  if (type === 'receive' || type === 'claim' || type === 'p2p_refund' || type === 'p2p_purchase') return '+'  // Received / Multichain Received / P2P refund / P2P purchase = +
  if (type === 'bulk' && direction === 'received') return '+'  // Paid to me via someone else's bulk payout = +
  if (type === 'send' || type === 'bulk' || type === 'bridge' || type === 'p2p_sell_order') return '-'  // Sent / Multichain Sent / P2P escrow lock = -
  if (type === 'earn') return direction === 'out' ? '+' : '-'
  if (type === 'deposit') return '↔'  // Multichain Sent UB = no sign
  return '↔'
}

export function activityColor(type: ActivityType, status: ActivityStatus, direction?: string): string {
  if (status === 'failed') return 'text-danger'
  if (type === 'receive' || type === 'claim' || type === 'p2p_refund' || type === 'p2p_purchase') return 'text-success'  // + success
  if (type === 'bulk' && direction === 'received') return 'text-success'  // + success
  if (type === 'send' || type === 'bulk' || type === 'bridge' || type === 'p2p_sell_order') return 'text-danger'  // - danger
  if (type === 'earn') return direction === 'out' ? 'text-success' : 'text-text-primary'
  if (type === 'deposit') return 'text-text-primary'  // Multichain Sent UB = no sign neutral
  return 'text-accent-text'
}


// ── Backfill activity from messages table ─────────────────────────────────────
// Called on login/import - syncs historical sends & receives from chat messages
export async function backfillActivityFromMessages(
  walletAddress: string,
  userId: string,
): Promise<void> {
  const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''
  const SUPA_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY as string) || ''
  if (!SUPA_URL || !SUPA_KEY || !walletAddress || !userId) return

  const addr = walletAddress.toLowerCase()
  const { authHeaders } = await import('./chatService')
  const headers = { ...(await authHeaders()), 'Content-Type': 'application/json' }

  try {
    // Fetch existing activity txHashes to avoid duplicates
    const existRes = await fetch(
      `${SUPA_URL}/rest/v1/activity?wallet_address=eq.${encodeURIComponent(addr)}&select=tx_hash&limit=500`,
      { headers }
    )
    const existRows = existRes.ok ? await existRes.json() : []
    // Normalised (lowercase, no send_/recv_ prefix): a chat payment is
    // normally already stored under its plain hash by the payment flow.
    const norm = (h: string) => h.toLowerCase().replace(/^(send_|recv_)/, '')
    const existingHashes = new Set<string>((existRows as any[]).map((r: any) => r.tx_hash).filter(Boolean).map(norm))
    // Beyond the 500 rows loaded above, ask the DB for this exact hash in
    // every stored form before backfilling - never create a second row.
    const alreadyStored = async (h: string): Promise<boolean> => {
      if (existingHashes.has(h)) return true
      try {
        const q = `${SUPA_URL}/rest/v1/activity?wallet_address=eq.${encodeURIComponent(addr)}&tx_hash=in.(${h},send_${h},recv_${h})&select=id&limit=1`
        const r = await fetch(q, { headers })
        if (!r.ok) return true // can't tell → don't risk a duplicate
        const rows: any[] = await r.json()
        return rows.length > 0
      } catch { return true }
    }

    // Fetch payment_sent messages sent BY this user (sends)
    const sentRes = await fetch(
      `${SUPA_URL}/rest/v1/messages?type=eq.payment_sent&sender_id=eq.${userId}&select=*&limit=200&order=created_at.desc`,
      { headers }
    )
    const sentRows: any[] = sentRes.ok ? await sentRes.json() : []
    for (const msg of sentRows) {
      // Only backfill messages that carry a real on-chain tx hash. A message
      // with no tx_hash never actually settled on-chain, so it must not be
      // shown as a completed transaction (was previously faked as `msg_<id>`).
      // The column is payment_tx_hash (msg.tx_hash never existed).
      const h = String(msg.payment_tx_hash || '').toLowerCase()
      if (!h || !msg.payment_amount) continue
      if (await alreadyStored(h)) continue
      existingHashes.add(h)
      const txHash = `send_${h}`
      // Get recipient wallet from conversation partner
      let toAddress: string | undefined
      let toUsername: string | undefined
      try {
        const convRes2 = await fetch(`${SUPA_URL}/rest/v1/conversations?id=eq.${msg.conversation_id}&select=participant_a,participant_b`, { headers })
        const convData: any[] = convRes2.ok ? await convRes2.json() : []
        if (convData[0]) {
          const otherId = convData[0].participant_a === userId ? convData[0].participant_b : convData[0].participant_a
          const uRes = await fetch(`${SUPA_URL}/rest/v1/users?id=eq.${otherId}&select=wallet_address,username`, { headers })
          const uData: any[] = uRes.ok ? await uRes.json() : []
          toAddress = uData[0]?.wallet_address
          toUsername = uData[0]?.username
        }
      } catch {}
      await saveActivity({
        walletAddress: addr, userId, txHash,
        activityType: 'send', amount: msg.payment_amount,
        tokenSymbol: msg.token_symbol || 'USDC', status: 'completed',
        counterpartyAddress: toAddress,
        metadata: { backfilled: true, toUsername },
      }).catch(() => {})
    }

    // Fetch payment_sent messages received BY this user (receives)
    // These are messages where type=payment_sent but sender_id != userId (other person sent to us)
    // We find them via conversations where we are a participant
    const convRes = await fetch(
      `${SUPA_URL}/rest/v1/conversations?or=(participant_a.eq.${userId},participant_b.eq.${userId})&select=id&limit=100`,
      { headers }
    )
    const convRows: any[] = convRes.ok ? await convRes.json() : []
    const convIds = convRows.map((c: any) => c.id)

    for (const convId of convIds) {
      const recvRes = await fetch(
        `${SUPA_URL}/rest/v1/messages?conversation_id=eq.${convId}&type=eq.payment_sent&sender_id=neq.${userId}&select=*&limit=100&order=created_at.desc`,
        { headers }
      )
      const recvRows: any[] = recvRes.ok ? await recvRes.json() : []
      for (const msg of recvRows) {
        // Same rule as sends: no real tx_hash means no real on-chain transfer,
        // so don't fabricate a "completed" receive activity for it.
        const h = String(msg.payment_tx_hash || '').toLowerCase()
        if (!h || !msg.payment_amount) continue
        if (await alreadyStored(h)) continue
        existingHashes.add(h)
        const txHash = `recv_${h}`
        // Get sender wallet address
        let fromAddress: string | undefined
        let fromUsername: string | undefined
        try {
          const sRes = await fetch(`${SUPA_URL}/rest/v1/users?id=eq.${msg.sender_id}&select=wallet_address,username`, { headers })
          const sData: any[] = sRes.ok ? await sRes.json() : []
          fromAddress = sData[0]?.wallet_address
          fromUsername = sData[0]?.username
        } catch {}
        await saveActivity({
          walletAddress: addr, userId, txHash,
          activityType: 'receive', amount: msg.payment_amount,
          tokenSymbol: msg.token_symbol || 'USDC', status: 'completed',
          counterpartyAddress: fromAddress,
          metadata: { backfilled: true, fromUsername },
        }).catch(() => {})
      }
    }
  } catch {}
}
