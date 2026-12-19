/**
 * lib/ubFundRecovery.ts
 *
 * ── Why this exists ─────────────────────────────────────────────────────────
 * A Unified Balance (Circle Gateway) transfer has two legs: deposit (Arc
 * wallet → Unified Balance) then spend (Unified Balance → destination
 * chain). If spend fails and can't be resumed, the deposited USDC is stuck
 * in Unified Balance with no forward path - MeshPort previously only
 * offered "Retry anyway (may double-send)", with no way to actually get the
 * money back. Circle's SDK provides a trustless escape hatch for exactly
 * this: initiateRemoveFund() starts a 7-day (EVM) withdrawal timelock back
 * to the SAME account/chain used at deposit time, and removeFund() completes
 * it once that window passes. Since every deposit in this app uses
 * `from: { adapter, chain: 'Arc_Testnet' }` (see MultichainTransferPage.tsx),
 * a completed removal lands right back in the user's Arc wallet balance -
 * exactly where the money started.
 *
 * ── Design ───────────────────────────────────────────────────────────────
 * - initiateUBRecovery(): the trustless last resort, started only when the
 *   user taps "Withdraw without Circle" in Recover (MultichainRecoveryPage)
 *   and confirms - a failed spend is first offered an instant send on or
 *   back to Arc (resolveUbStuckTransfer), with no 7-day lock. Safe to call
 *   even if spend secretly DID succeed despite the error (a real
 *   possibility on a bad connection - see MultichainTransferPage.tsx's
 *   mintMayHaveSucceeded): Circle's own ledger is the source of truth for
 *   what's actually sitting in Unified Balance, so if spend already drained
 *   it, there's nothing left to initiate a removal for; per Circle's docs
 *   this is a routine "nothing to withdraw" outcome, not a crash - it's not
 *   a silent no-op some other part of this app depends on.
 * - checkAndCompleteUBRecoveries(): called on every app open / tab
 *   refocus (see AppLayout.tsx), same trigger pattern as
 *   claim-recovery-scan. Looks for this wallet's pending recoveries whose
 *   7-day window has passed and completes them. This is what makes
 *   "automatic" true from the user's side: they never have to remember to
 *   come back and claim anything, it just happens quietly the next time
 *   they have the app open with their wallet unlocked (removeFund is a
 *   signed transaction from the original depositing address - no backend
 *   here ever holds that key, so it can only run client-side).
 *
 * Tracked via the shared `activity` table (activity_type: 'withdraw') rather
 * than a new table - keeps this visible in the user's own Activity history
 * for free, and reuses the existing dedupe/upsert conventions the rest of
 * ActivityService.ts already relies on.
 */

import type { WalletAccount } from '@/wallet'
import { CIRCLE } from './circleNetwork'

const RECOVERY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000 // Circle's documented EVM removeFund timelock

// Derive the Arc chain key and explorer base from env, matching ubClaim.ts.
// Hardcoding 'Arc_Testnet' here caused every recovery row on a mainnet
// deployment to show a testnet explorer link and target the wrong chain.
const ARC_CHAIN_KEY = (import.meta.env.VITE_NETWORK_ENV as string | undefined) === 'mainnet'
  ? 'Arc'
  : 'Arc_Testnet'
const ARC_EXPLORER = (import.meta.env.VITE_NETWORK_ENV as string | undefined) === 'mainnet'
  ? 'https://explorer.arc.io'
  : 'https://explorer.testnet.arc.io'

let _sdkModules: { AppKit: any; JsonRpcProvider: any; FallbackProvider: any } | null = null
async function loadSdk() {
  if (_sdkModules) return _sdkModules
  // adapter-ethers-v6 is loaded (unused here) so createWalletAdapter finds it cached.
  const [{ AppKit }, , { JsonRpcProvider, FallbackProvider }] = await Promise.all([
    import('@circle-fin/app-kit'),
    import('@circle-fin/adapter-ethers-v6'),
    import('ethers'),
  ])
  _sdkModules = { AppKit, JsonRpcProvider, FallbackProvider }
  return _sdkModules
}

// Only Arc_Testnet is ever needed here - both initiateRemoveFund and
// removeFund operate against the same chain the original deposit used, and
// every deposit in this app is from Arc. Simpler than MultichainTransferPage.tsx's
// getProvider (which also has to handle arbitrary destination chains).
let _arcProvider: any = null
export async function getArcProvider() {
  if (_arcProvider) return _arcProvider
  const { JsonRpcProvider } = await loadSdk()
  const { ARC_RPCS, ARC_NETWORK } = await import('@/lib/arc')
  // Relative paths (e.g. '/api/arc-rpc') are safe to hand ethers as-is
  // when running in a browser - fetch resolves them against the current
  // origin automatically. The old `window.location.origin` join silently
  // produced a broken URL in SSR/test environments where window is undefined
  // (it fell back to the unjoined relative path, which ethers then tried to
  // use as a host name and failed to connect). Using the URL constructor
  // with a fallback origin resolves correctly in all environments.
  const toAbsolute = (url: string) => {
    if (/^[a-z]+:\/\//i.test(url)) return url
    const base = typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost'
    return new URL(url.startsWith('/') ? url : '/' + url, base).href
  }
  // Reads through arcRpcJson (timeout, retry, second route), sends through the relay (lib/arcRelaySend).
  const { arcKitProvider } = await import('./arcRelaySend')
  _arcProvider = arcKitProvider(new JsonRpcProvider(toAbsolute(ARC_RPCS[0]), ARC_NETWORK, { staticNetwork: true, pollingInterval: 200 }))
  return _arcProvider
}

// ── On-chain withdrawal state (Circle Gateway wallet on Arc) ──────────────
// The 7-day wait is enforced ON-CHAIN in blocks (withdrawalDelay), not in
// wall-clock days - the saved eligible_at is only an estimate, and Arc's
// block pace makes the real unlock land hours later. Starting a new
// withdrawal also moves the unlock block for everything being withdrawn.
// So readiness is read from the contract itself.
export const GATEWAY_WALLET = CIRCLE.gatewayWallet
const ARC_USDC = '0x3600000000000000000000000000000000000000'
export type UbWithdrawalStatus = {
  /** USDC currently in the withdrawal (all pending withdrawals together). */
  withdrawing: number
  /** Blocks until it can be completed (0 = ready now). */
  blocksLeft: number
  /** Estimated time until ready, from Arc's recent block pace. */
  etaMs: number
}
export async function getUbWithdrawalStatus(walletAddress: string): Promise<UbWithdrawalStatus | null> {
  try {
    const provider = await getArcProvider()
    const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0')
    const args = pad(ARC_USDC) + pad(walletAddress)
    const [unlockHex, withdrawingHex, head] = await Promise.all([
      provider.call({ to: GATEWAY_WALLET, data: '0xfefeec13' + args }),   // withdrawalBlock(token, depositor)
      provider.call({ to: GATEWAY_WALLET, data: '0xdf0c6690' + args }),   // withdrawingBalance(token, depositor)
      provider.getBlock('latest'),
    ])
    const unlock = Number(BigInt(unlockHex))
    const withdrawing = Number(BigInt(withdrawingHex)) / 1e6
    const current = Number(head?.number ?? 0)
    const blocksLeft = Math.max(0, unlock - current)
    let msPerBlock = 500
    if (blocksLeft > 0 && current > 20000) {
      const past = await provider.getBlock(current - 20000).catch(() => null)
      if (past?.timestamp && head?.timestamp) msPerBlock = Math.max(50, ((Number(head.timestamp) - Number(past.timestamp)) * 1000) / 20000)
    }
    return { withdrawing, blocksLeft, etaMs: Math.round(blocksLeft * msPerBlock) }
  } catch (e) {
    console.warn('[ubFundRecovery] could not read withdrawal status:', e instanceof Error ? e.message : e)
    return null
  }
}

/**
 * The wallet's Arc Unified Balance as the Gateway contract holds it
 * (availableBalance). Circle's API can read lower: it keeps the amount of a
 * signed delivery nobody minted reserved, sometimes for a day or more. The
 * contract doesn't know about that hold, so this is what the 7-day
 * withdrawal can take back. null when it can't be read.
 */
export async function getArcGatewayOnChainBalance(walletAddress: string): Promise<number | null> {
  try {
    const provider = await getArcProvider()
    const pad = (a: string) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0')
    const raw = await provider.call({ to: GATEWAY_WALLET, data: '0x3ccb64ae' + pad(ARC_USDC) + pad(walletAddress) })   // availableBalance(token, depositor)
    return Number(BigInt(raw)) / 1e6
  } catch (e) {
    console.warn('[ubFundRecovery] could not read the on-chain Unified Balance:', e instanceof Error ? e.message : e)
    return null
  }
}

/**
 * A recovery shows in Activity when its money landed, not when the transfer
 * that got stuck was first tried (that can be days earlier, far down the
 * list). The first try is kept as metadata.started_at for the detail sheet.
 */
function landedNow(createdAt: string | null | undefined, metadata: Record<string, any> | null | undefined) {
  return {
    created_at: new Date().toISOString(),
    metadata: { started_at: metadata?.started_at ?? createdAt ?? null },
  }
}

async function getKitAndAdapter(signer: WalletAccount, chain: string = ARC_CHAIN_KEY) {
  const { AppKit } = await loadSdk()
  const { createWalletAdapter } = await import('@/wallet')
  const kit = new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
  // Arc: pinned to MeshPort's Arc RPC list. Any other chain (a withdrawal of
  // Unified Balance held on e.g. Base): the SDK's own RPCs for that chain.
  const adapter = chain === ARC_CHAIN_KEY
    ? await createWalletAdapter({ account: signer, getProvider: async () => getArcProvider() })
    : await createWalletAdapter({ account: signer })
  return { kit, adapter }
}

/**
 * Initiates a fund recovery for `amount` USDC sitting in this wallet's
 * Unified Balance - called immediately after a UB spend() is confirmed to
 * have failed with no resumable path. Fire-and-forget from the caller's
 * perspective: failures here are logged, not thrown, since this runs
 * inside an already-failed transfer's error handling and shouldn't produce
 * a second, more confusing error on top of the first.
 */
export async function initiateUBRecovery(params: {
  walletAddress: string
  signer: WalletAccount
  amount: string // human-readable decimal string, matching the deposited amount
  destinationChainLabel: string // for context in Activity - what the transfer was originally headed to
  chain?: string                // chain the Unified Balance sits on (default Arc)
  replaceRowId?: string         // a stuck-transfer row this withdrawal takes over
  throwOnError?: boolean
}): Promise<boolean> {
  const { walletAddress, signer, amount, destinationChainLabel } = params
  const chain = params.chain ?? ARC_CHAIN_KEY
  try {
    // Starting the withdrawal is an on-chain tx from the user's own wallet
    // on that chain (it can't be relayed); outside Arc it needs native gas there.
    const { kit, adapter } = await getKitAndAdapter(signer, chain)
    const result: any = await kit.unifiedBalance.initiateRemoveFund({
      from: { adapter, chain: chain as any },
      amount,
      token: 'USDC',
    })
    const eligibleAt = new Date(Date.now() + RECOVERY_WINDOW_MS).toISOString()
    const initHash: string = result?.txHash || result?.data?.txHash || ''

    const { supabase } = await import('@/lib/supabase')
    const withdrawMeta = {
      ub_recovery: true,
      ub_stuck_transfer: false,
      eligible_at: eligibleAt,
      withdrawal_block: result?.withdrawalBlock ?? null,
      init_tx_hash: initHash,
      withdraw_chain: chain,
      original_destination: destinationChainLabel,
      note: `Trustless withdrawal (7 days) back to your wallet on ${chain.replace(/_/g, ' ')}`,
    }
    if (params.replaceRowId) {
      // The stuck transfer becomes this withdrawal - one row, no duplicate.
      const { data: row } = await supabase.from('activity').select('metadata').eq('id', params.replaceRowId).maybeSingle()
      await supabase.from('activity').update({
        destination_chain: chain,
        explorer_url: initHash && chain === ARC_CHAIN_KEY ? `${ARC_EXPLORER}/tx/${initHash}` : null,
        metadata: { ...((row as any)?.metadata ?? {}), ...withdrawMeta },
      }).eq('id', params.replaceRowId)
      return true
    }
    await supabase.from('activity').upsert({
      wallet_address: walletAddress.toLowerCase(),
      tx_hash: `ubrecover_${initHash || crypto.randomUUID()}`,
      activity_type: 'withdraw',
      amount: parseFloat(amount),
      usd_value: parseFloat(amount),
      token_symbol: 'USDC',
      source_chain: chain,
      destination_chain: chain,
      status: 'pending',
      explorer_url: initHash && chain === ARC_CHAIN_KEY ? `${ARC_EXPLORER}/tx/${initHash}` : null,
      metadata: withdrawMeta,
    }, { onConflict: 'tx_hash,wallet_address', ignoreDuplicates: true })

    return true
  } catch (e) {
    console.error('[ubFundRecovery] initiateUBRecovery failed:', e instanceof Error ? e.message : e)
    if (params.throwOnError) throw e
    return false
  }
}

/**
 * Checks this wallet's pending UB recoveries and completes any whose 7-day
 * window has passed, crediting the funds back into the Arc wallet balance.
 * Call on every app open / tab refocus - see AppLayout.tsx. Safe to call
 * often: nothing happens if there's nothing pending or nothing eligible yet.
 */
export type UbCompleteResult = { completed: number; notReadyEtaMs?: number; error?: string }

// One run at a time: the app runs this by itself on open/refocus, and the
// Recover button runs it too. Two overlapping runs used to both send
// removeFund - the first paid out, the second failed with "No pending
// withdrawal" and left the card stuck. Overlapping callers now share a run.
let inFlight: Promise<UbCompleteResult> | null = null
export function checkAndCompleteUBRecoveries(params: { walletAddress: string; signer: WalletAccount }): Promise<UbCompleteResult> {
  if (!inFlight) inFlight = runUbCompletion(params).finally(() => { inFlight = null })
  return inFlight
}

const isArcRow = (row: any) => (row.metadata?.withdraw_chain ?? ARC_CHAIN_KEY) === ARC_CHAIN_KEY

async function runUbCompletion(params: { walletAddress: string; signer: WalletAccount }): Promise<UbCompleteResult> {
  const { walletAddress, signer } = params
  const out: UbCompleteResult = { completed: 0 }
  try {
    const { supabase } = await import('@/lib/supabase')
    const nowIso = new Date().toISOString()
    const { data: pending, error } = await supabase
      .from('activity')
      .select('id, tx_hash, amount, metadata, created_at')
      .eq('wallet_address', walletAddress.toLowerCase())
      .eq('activity_type', 'withdraw')
      .eq('status', 'pending')
      .contains('metadata', { ub_recovery: true })
    if (error) { console.error('[ubFundRecovery] pending lookup failed:', error.message); return { completed: 0, error: 'Could not load your withdrawals - try again.' } }

    const rows = pending ?? []
    const arcRows = rows.filter(isArcRow)
    const otherRows = rows.filter(r => !isArcRow(r))

    const markDone = async (row: any, amount: number, hash: string, extra: Record<string, any> = {}) => {
      const chain: string = row.metadata?.withdraw_chain ?? ARC_CHAIN_KEY
      const { error: upErr } = await supabase.from('activity').update({
        status: 'completed',
        amount,
        usd_value: amount,
        ...(hash ? { explorer_url: chain === ARC_CHAIN_KEY ? `${ARC_EXPLORER}/tx/${hash}` : null } : {}),
        ...landedNow(row.created_at, row.metadata),
        metadata: { ...row.metadata, ...landedNow(row.created_at, row.metadata).metadata, ...(hash ? { completed_tx_hash: hash } : {}), completed_at: new Date().toISOString(), ...extra },
      }).eq('id', row.id)
      if (upErr) console.error('[ubFundRecovery] could not mark withdrawal completed:', upErr.message)
      out.completed += 1
    }
    const notify = async (amount: number, id: string) => {
      const { notifyUBFundsRecovered } = await import('@/lib/notifications')
      notifyUBFundsRecovered({ amount, id: `ub_recovery_${id}` })
    }
    const errText = (e: unknown) => {
      const msg = e instanceof Error ? (e as any).shortMessage || e.message : String(e)
      return /insufficient funds|gas/i.test(msg) ? 'Not enough USDC on Arc to pay the network fee for this withdrawal.' : `Couldn't complete the withdrawal: ${msg.slice(0, 160)}`
    }

    // ── Arc: the Gateway keeps ONE withdrawal per wallet (every started
    // withdrawal adds to it) and one removeFund pays all of it out. So the
    // chain decides, and a single call settles every Arc row.
    if (arcRows.length) {
      const onchain = await getUbWithdrawalStatus(walletAddress)
      if (onchain && onchain.withdrawing <= 0) {
        // Nothing left in the withdrawal: it was already paid out to the
        // wallet (an earlier run went through). Just catch the records up.
        for (const row of arcRows) await markDone(row, Number(row.amount), '', { reconciled_from_chain: true })
      } else if (onchain && onchain.blocksLeft > 0) {
        out.notReadyEtaMs = onchain.etaMs
      } else if (onchain || arcRows.some(r => r.metadata?.eligible_at && r.metadata.eligible_at <= nowIso)) {
        try {
          const { kit, adapter } = await getKitAndAdapter(signer, ARC_CHAIN_KEY)
          const result: any = await kit.unifiedBalance.removeFund({ from: { adapter, chain: ARC_CHAIN_KEY as any }, token: 'USDC' })
          const hash: string = result?.txHash || result?.data?.txHash || ''
          const total = parseFloat(result?.amount) || onchain?.withdrawing || arcRows.reduce((a, r) => a + Number(r.amount), 0)
          if (arcRows.length === 1) await markDone(arcRows[0], total, hash)
          else for (const row of arcRows) await markDone(row, Number(row.amount), hash)
          await notify(total, arcRows[0].id)
        } catch (e) {
          // It may still have gone through (e.g. the confirmation timed out,
          // or another device finished it) - ask the chain before erroring.
          const after = await getUbWithdrawalStatus(walletAddress)
          if (after && after.withdrawing <= 0) {
            for (const row of arcRows) await markDone(row, Number(row.amount), '', { reconciled_from_chain: true })
          } else {
            console.warn('[ubFundRecovery] removeFund not yet completable:', e instanceof Error ? e.message : e)
            out.error = errText(e)
          }
        }
      }
    }

    // ── Other chains: one withdrawal each, completed separately.
    for (const row of otherRows) {
      const eligibleAt = row.metadata?.eligible_at
      if (!eligibleAt || eligibleAt > nowIso) continue
      try {
        const chain: string = row.metadata?.withdraw_chain
        const { kit, adapter } = await getKitAndAdapter(signer, chain)
        const result: any = await kit.unifiedBalance.removeFund({ from: { adapter, chain: chain as any }, token: 'USDC' })
        const hash: string = result?.txHash || result?.data?.txHash || ''
        const amount = parseFloat(result?.amount ?? row.amount) || Number(row.amount)
        await markDone(row, amount, hash)
        await notify(amount, row.id)
      } catch (e) {
        console.warn('[ubFundRecovery] removeFund not yet completable for', row.id, ':', e instanceof Error ? e.message : e)
        out.error = errText(e)
      }
    }
  } catch (e) {
    console.error('[ubFundRecovery] checkAndCompleteUBRecoveries failed:', e instanceof Error ? e.message : e)
    out.error = 'Something went wrong - try again.'
  }
  return out
}

/**
 * No signing needed: if the Gateway shows nothing left in this wallet's Arc
 * withdrawal, any Arc withdrawal still "pending" here was already paid out
 * (on another device, or a run whose confirmation got lost) - mark it done.
 * Returns how many records were caught up.
 */
export async function reconcileUbWithdrawals(walletAddress: string, status?: UbWithdrawalStatus | null): Promise<number> {
  const onchain = status === undefined ? await getUbWithdrawalStatus(walletAddress) : status
  if (!onchain || onchain.withdrawing > 0) return 0
  const { supabase } = await import('@/lib/supabase')
  const { data } = await supabase
    .from('activity')
    .select('id, metadata')
    .eq('wallet_address', walletAddress.toLowerCase())
    .eq('activity_type', 'withdraw')
    .eq('status', 'pending')
    .contains('metadata', { ub_recovery: true })
  let n = 0
  for (const row of (data ?? []).filter(isArcRow)) {
    const { error } = await supabase.from('activity').update({
      status: 'completed',
      metadata: { ...(row as any).metadata, completed_at: new Date().toISOString(), reconciled_from_chain: true },
    }).eq('id', (row as any).id)
    if (!error) n++
  }
  return n
}

// ── Stuck UB transfers: user chooses where the money goes ─────────────────
// When a UB transfer's spend leg fails, the deposited USDC sits in the
// user's Unified Balance on Arc. Instead of auto-starting the 7-day
// withdrawal (which also locks the funds), we record the ORIGINAL
// destination and let the user pick in Multichain Hub → Recover:
//   • Send back to my wallet  → spend to their own Arc wallet
//   • Send to <destination>   → spend to the original chain + address
// Destination chain and address are fixed to what the user confirmed; the
// Recover screen shows them but never lets them be edited.

export type UbStuckTransfer = {
  id: string
  amount: number
  createdAt: string
  destinationChain: string        // App Kit chain id, e.g. Base_Sepolia
  destinationLabel: string        // e.g. "Base Sepolia"
  destinationAddress: string
  depositTx?: string
  metadata: Record<string, any>
}

/** The stuck-transfer row's key (activity.tx_hash): its deposit, or a fresh id. */
export function ubStuckKey(depositTx?: string): string {
  return `ubstuck_${(depositTx || crypto.randomUUID()).toLowerCase()}`
}

export async function recordUbStuckTransfer(p: {
  walletAddress: string; amount: string; destinationChain: string; destinationLabel: string
  destinationAddress: string; depositTx?: string; key?: string
}): Promise<boolean> {
  try {
    const { supabase } = await import('@/lib/supabase')
    const { error } = await supabase.from('activity').upsert({
      wallet_address: p.walletAddress.toLowerCase(),
      tx_hash: p.key ?? ubStuckKey(p.depositTx),
      activity_type: 'withdraw',
      amount: parseFloat(p.amount),
      usd_value: parseFloat(p.amount),
      token_symbol: 'USDC',
      source_chain: ARC_CHAIN_KEY,
      destination_chain: p.destinationChain,
      counterparty_address: p.destinationAddress.toLowerCase(),
      status: 'pending',
      metadata: {
        ub_stuck_transfer: true,
        destination_chain: p.destinationChain,
        destination_label: p.destinationLabel,
        destination_address: p.destinationAddress,
        deposit_tx: p.depositTx ?? null,
        note: 'Unified Balance transfer did not reach its destination - waiting for the user to choose',
      },
    }, { onConflict: 'tx_hash,wallet_address', ignoreDuplicates: true })
    if (error) throw error
    return true
  } catch (e) {
    console.error('[ubFundRecovery] recordUbStuckTransfer failed:', e instanceof Error ? e.message : e)
    return false
  }
}

/**
 * A resumed send delivered the stuck deposit after all: its Recover card goes.
 * The row leaves Recover and Activity (ub_stuck_transfer off, still pending,
 * which history skips); the resumed send's own row is the transfer. Left as
 * it was, Recover kept offering to send money that had already arrived.
 */
export async function closeUbStuckOnResume(walletAddress: string, key: string, spendTx?: string): Promise<boolean> {
  try {
    const { supabase } = await import('@/lib/supabase')
    const wallet = walletAddress.toLowerCase()
    const { data, error } = await supabase.from('activity')
      .select('id, metadata')
      .eq('wallet_address', wallet).eq('tx_hash', key).eq('status', 'pending')
      .contains('metadata', { ub_stuck_transfer: true })
    if (error) throw error
    for (const row of data ?? []) {
      const { error: upErr } = await supabase.from('activity').update({
        metadata: { ...(row.metadata ?? {}), ub_stuck_transfer: false, resolution: 'sent_on_resume', completed_tx_hash: spendTx ?? null, completed_at: new Date().toISOString() },
      }).eq('id', row.id)
      if (upErr) throw upErr
    }
    return true
  } catch (e) {
    console.error('[ubFundRecovery] closeUbStuckOnResume failed:', e instanceof Error ? e.message : e)
    return false
  }
}

export async function listUbStuckTransfers(walletAddress: string): Promise<UbStuckTransfer[]> {
  const { supabase } = await import('@/lib/supabase')
  const { data, error } = await supabase.from('activity')
    .select('id, amount, created_at, metadata')
    .eq('wallet_address', walletAddress.toLowerCase())
    .eq('activity_type', 'withdraw').eq('status', 'pending')
    .contains('metadata', { ub_stuck_transfer: true })
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []).map((r: any) => ({
    id: r.id,
    amount: Number(r.amount),
    createdAt: r.created_at,
    destinationChain: r.metadata?.destination_chain,
    destinationLabel: r.metadata?.destination_label ?? String(r.metadata?.destination_chain ?? '').replace(/_/g, ' '),
    destinationAddress: r.metadata?.destination_address,
    depositTx: r.metadata?.deposit_tx ?? undefined,
    metadata: r.metadata ?? {},
  }))
}

/** Arc_Testnet chain id → MeshPort activity chain key. */
const APP_CHAIN: Record<string, string> = { Polygon_Amoy_Testnet: 'Polygon_Sepolia' }

/**
 * Finishes a stuck UB transfer the way the user chose. The destination is
 * always the one stored on the row - never a value from the UI.
 * `available` = the Arc Unified Balance currently confirmed (caps the spend).
 */
export async function resolveUbStuckTransfer(p: {
  walletAddress: string; signer: WalletAccount; item: UbStuckTransfer; mode: 'refund' | 'forward'; available: number
}): Promise<{ received: number; txHash?: string }> {
  const { item, mode } = p
  const { kit, adapter } = await getKitAndAdapter(p.signer)
  // Re-read the balance here rather than trusting the screen's copy, which
  // can be stale - e.g. read while Circle still held a failed delivery.
  const { getUnifiedBalances } = await import('@/lib/ubClaim')
  const fresh = (await getUnifiedBalances(kit, p.walletAddress))
    .filter(r => r.chain === ARC_CHAIN_KEY).reduce((s, r) => s + r.confirmed, 0)
  const amount = Math.min(item.amount, p.available, fresh)
  if (amount <= 0) throw new Error('Nothing left in your Unified Balance for this transfer')
  const { spendUnifiedTo } = await import('@/lib/ubClaim')
  const toChain = mode === 'refund' ? ARC_CHAIN_KEY : item.destinationChain
  const recipient = mode === 'refund' ? p.walletAddress : item.destinationAddress
  if (!toChain || !recipient) throw new Error('This transfer has no saved destination')
  // `adapter` above is pinned to Arc RPCs (it signs the Arc allocation). A
  // mint on the destination goes through MeshPort's relayer on that chain.
  const { createWalletAdapter } = await import('@/wallet')
  const { relayedProviderFor } = await import('@/lib/relayedProvider')
  const destAdapter = await createWalletAdapter({ account: p.signer, getProvider: async ({ chain }: any) => relayedProviderFor(chain) })
  const out = await spendUnifiedTo({
    kit, adapter, destAdapter,
    fromChain: ARC_CHAIN_KEY, amount, toChain, recipient,
  })

  const { supabase } = await import('@/lib/supabase')
  const landed = landedNow(item.createdAt, item.metadata)
  const metadata = {
    ...item.metadata, ...landed.metadata, ub_stuck_transfer: false, recovered_via: 'ub', resolution: mode,
    completed_tx_hash: out.txHash ?? null, completed_at: new Date().toISOString(),
  }
  if (mode === 'refund') {
    // Shows as "Recovered via UB" (withdraw + ub_recovery) in Activity and the Hub.
    await supabase.from('activity').update({
      status: 'completed', amount: out.received, usd_value: out.received, destination_chain: ARC_CHAIN_KEY, created_at: landed.created_at,
      // The Arc mint - where the deposit scanners look, so it isn't also
      // recorded as a separate "Received from 0x0000…".
      ...(out.txHash && /^0x[0-9a-fA-F]{64}$/.test(out.txHash) ? { destination_tx_hash: out.txHash.toLowerCase() } : {}),
      metadata: { ...metadata, ub_recovery: true },
      explorer_url: out.txHash ? `${ARC_EXPLORER}/tx/${out.txHash}` : null,
    }).eq('id', item.id)
  } else {
    // Becomes the transfer it was meant to be: "Transfer to <chain> · Recovered via UB".
    await supabase.from('activity').update({
      activity_type: 'bridge', status: 'completed', amount, usd_value: amount, arrived_amount: out.received, created_at: landed.created_at,
      destination_chain: APP_CHAIN[item.destinationChain] ?? item.destinationChain,
      counterparty_address: item.destinationAddress.toLowerCase(),
      metadata,
    }).eq('id', item.id)
  }
  return out
}
