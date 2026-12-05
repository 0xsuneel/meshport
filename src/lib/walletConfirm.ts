// ── Confirming inside the wallet ─────────────────────────────────────────────
// The passcode step of a value-moving action happens in the wallet frame's
// own page (wallet-frame/confirm.html), shown in the app's passcode sheet as
// an iframe (components/wallet/WalletConfirmFrame). The passcode is typed -
// or the fingerprint used - inside the wallet's origin and checked there; the
// app never sees it, so nothing running in the app can record it.
//
//   With an intent (Pay): the wallet decodes the transaction itself, shows
//   recipient, amount and token from it, and signs only that transaction,
//   once (wallet/account.ts bindConfirmation). No approval window opens.
//   With a scope (swap, bridge, claim, P2P...: their transactions are built
//   by Circle's SDK or the screen after the passcode): a spend limit. For 2
//   minutes the wallet decodes every signature and counts what it moves
//   against it; one over the limit, or one it can't read, is refused and
//   then confirmed on its own (lib/walletApproval).
//   With a request: one exact signature request (WalletApprovalPrompt).
//   The app's summary is shown beside these, as the app's own words.
//
// The existing screens keep their flow: once approved, the sheet hands the
// screen a token in place of the passcode (`isWalletConfirmToken`). The
// passcode checks (security.verifyPasscode), wallet opening
// (restoreWallet.restorePrivateKey) and approvals (walletApproval) accept it
// as "the wallet checked the passcode" - the frame already opened the key.

import { PAY_MAX_FEE } from './payFee'
import { useAuthStore } from '@/store'
import type { ConfirmIntent, ConfirmRequest, ConfirmScope, ConfirmSummary } from '@/wallet/protocol'
import { issueWalletConfirmToken } from './walletConfirmToken'
import { routerAddressesRaw } from './gaslessRouters'

export { isWalletConfirmToken, walletConfirmTokenValid } from './walletConfirmToken'

const FRAME_SOURCES = new Set(['create', 'import-seed', 'import-privkey'])

// The frame doesn't have confirm.html yet (it's deployed on its own): the
// app's own keypad, for the rest of this session.
let unsupported = false
export function noteConfirmUnsupported(): void { unsupported = true }

/** The signed-in wallet's address when it can confirm in the wallet frame. */
export function walletConfirmAddress(): string | null {
  if (unsupported || typeof BroadcastChannel === 'undefined') return null
  const { walletAddress, walletSource, passcode } = useAuthStore.getState()
  if (!walletAddress || !walletSource || !FRAME_SOURCES.has(walletSource) || !passcode) return null
  return walletAddress
}

/** Start a confirmation for the signed-in wallet: the iframe URL and its ticket. */
export interface WalletConfirmWhat { intent?: ConfirmIntent | null; scope?: ConfirmScope | null; request?: ConfirmRequest | null; summary: ConfirmSummary }
/** `slot`: the name of the confirm page the app already opened (confirm.html#slot=), so it can take the passcode while this runs. */
export async function startWalletConfirm(what: WalletConfirmWhat, theme: 'dark' | 'light', slot?: string): Promise<{ ticket: string; url: string; address: string }> {
  const address = walletConfirmAddress()
  if (!address) throw new Error('unavailable')
  const { biometricEnabled } = useAuthStore.getState()
  const biometric = biometricEnabled ? await import('./biometric').then(m => m.biometricSealFor(address)).catch(() => null) : null
  const { beginConfirm } = await import('@/wallet')
  const { ticket, url } = await beginConfirm(address, {
    intent: what.intent ?? undefined, scope: what.scope ?? undefined, request: what.request ?? undefined, summary: what.summary, biometric, slot,
  }, theme)
  return { ticket, url, address }
}

/** The wallet approved `ticket`: bind it (intent) or note the spend limit, and return the token. */
export async function finishWalletConfirm(address: string, ticket: string, what: { intent?: ConfirmIntent | null; scope?: ConfirmScope | null }): Promise<string> {
  if (what.intent) {
    const { bindConfirmation } = await import('@/wallet/account')
    bindConfirmation(address, what.intent, ticket)
  } else if (what.scope) {
    const { noteWalletApproved } = await import('./walletApproval')
    noteWalletApproved(address)
  }
  return issueWalletConfirmToken(ticket)
}

type Asset = ConfirmScope['limits'][number]['asset']
const ASSET_DECIMALS: Record<Asset, number> = { USDC: 6, EURC: 6, cirBTC: 8 }
/** Up to 5% over the screen's figure (rates move between quote and signing), plus `extra` (fees taken in the token). */
const SCOPE_MARGIN = 1.05
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

/**
 * A spend limit for a screen's action: what may leave the wallet in the
 * next 2 minutes, per asset, and MeshPort contracts (not Circle's - the
 * wallet knows those) the action calls. Null when an amount isn't known.
 */
export function spendScope(limits: Array<{ asset: Asset; amount: number; extra?: number }>, contracts: Array<{ address?: string | null; label: string }> = []): ConfirmScope | null {
  const out: ConfirmScope['limits'] = []
  for (const l of limits) {
    if (!(l.asset in ASSET_DECIMALS) || !Number.isFinite(l.amount) || l.amount < 0) return null
    const d = ASSET_DECIMALS[l.asset]
    // Rounded up to the token's smallest unit, after dropping float noise (10 × 1.05 = 10.500000000000002).
    const v = Math.ceil(Number(((l.amount * SCOPE_MARGIN + Math.max(0, l.extra ?? 0)) * 10 ** d).toFixed(3))) / 10 ** d
    const s = v.toFixed(d)
    out.push({ asset: l.asset, amount: s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s })
  }
  if (!out.length) return null
  const seen = new Set<string>()
  const named = contracts
    .filter(c => !!c.address && ADDRESS.test(c.address) && !seen.has(c.address.toLowerCase()) && !!seen.add(c.address.toLowerCase()))
    .map(c => ({ address: c.address!, label: c.label }))
  return { limits: out, contracts: named.length ? named : undefined }
}

// Read straight from the env (as the escrow and router modules do) so a
// screen's passcode step doesn't load the wallet library.
const P2P_ESCROW = String((import.meta.env.VITE_P2P_ESCROW_CONTRACT as string | undefined) ?? '').trim()

/** A P2P step: `amount` USDC may go into escrow (0 for a cancel, release, edit), calls to the escrow contract. */
export function p2pScope(amount: number): ConfirmScope | null {
  return spendScope([{ asset: 'USDC', amount }], [{ address: P2P_ESCROW, label: 'MeshPort P2P escrow' }])
}

/** A cross-chain send of `amount` (+ up to `fee` taken in the token on the way), through MeshPort's routers where configured. */
export function bridgeScope(asset: Asset, amount: number, fee: number): ConfirmScope | null {
  const arc = String((import.meta.env.VITE_ARC_ROUTER as string | undefined) ?? '').trim()
  const routers = [arc, ...Object.values(routerAddressesRaw())].map(address => ({ address, label: 'MeshPort router' }))
  return spendScope([{ asset, amount, extra: fee }], routers)
}

/**
 * Bring from Solana: the account's Solana wallet signs the burn, a signature the
 * wallet can't read (it moves Solana USDC, not anything counted here). So the
 * limit names it - one signature in the 2 minutes - or the wallet asks again.
 */
export function withSolana(scope: ConfirmScope | null, isSolana: boolean): ConfirmScope | null {
  if (!isSolana) return scope
  const base = scope ?? spendScope([{ asset: 'USDC', amount: 0 }])
  return base ? { ...base, solana: 1 } : null
}

/**
 * A cross-chain send of EURC / cirBTC (Circle CCTPx). Unlike USDC, the fee is
 * not taken out of the token: CrossChainTokenService.crossChainTransfer takes
 * it as the chain's native coin - USDC on Arc - sent as the call's value. So
 * the limit covers the token amount and, separately, that USDC fee; without
 * the USDC limit the wallet refused the transfer's last call and asked for
 * the passcode again.
 */
export function tokenBridgeScope(asset: Asset, amount: number, nativeFeeUsdc: number): ConfirmScope | null {
  if (asset === 'USDC') return bridgeScope(asset, amount, nativeFeeUsdc)
  const arc = String((import.meta.env.VITE_ARC_ROUTER as string | undefined) ?? '').trim()
  const routers = [arc, ...Object.values(routerAddressesRaw())].map(address => ({ address, label: 'MeshPort router' }))
  return spendScope([{ asset, amount }, { asset: 'USDC', amount: 0, extra: Math.max(0, nativeFeeUsdc) }], routers)
}

/** Multicall3 (the same address on every chain): Bulk Pay / Pay staff send every payment through one aggregate3Value call. */
const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11'

/**
 * A batch payout of `amount` USDC (+ fee) through Multicall3. The wallet counts
 * the call's value as USDC; Multicall3 holds no allowance from the wallet, so
 * naming it lets the limit cover the call without covering anything more.
 * Without it the wallet refused the batch as "a contract it doesn't know" and
 * asked for the passcode a second time.
 */
export function batchPayScope(amount: number): ConfirmScope | null {
  return spendScope([{ asset: 'USDC', amount }], [{ address: MULTICALL3, label: 'Multicall3 (batch payments)' }])
}

/** MeshPortRefunds on Arc (lib/merchantRefunds REFUNDS_CONTRACT; kept as text here so the passcode step doesn't load viem). */
export const REFUNDS_CONTRACT_ADDRESS = '0x53e5c71290dc5147089b7b40679f3d6a164c8c2b'

/**
 * A business refund of `amount` USDC: sent with the call to MeshPortRefunds
 * (an Arc refund), or burned through Circle's CCTP (back to the payment's
 * chain, + Circle's fee). The bridge limit alone didn't name the refunds
 * contract, so the wallet refused the refund as "a contract it doesn't know"
 * and asked for the passcode a second time (Business > Payments, 3 Dec).
 */
export function refundScope(amount: number, fee = 1): ConfirmScope | null {
  return spendScope([{ asset: 'USDC', amount, extra: fee }], [{ address: REFUNDS_CONTRACT_ADDRESS, label: 'MeshPort refunds' }])
}

// A Pay send's fees stay far under this (≈0.005 USDC on Arc); the wallet
// shows it as the most the payment may spend on fees. The send keeps its fee
// cap inside it (lib/payFee).

/** The exact transaction a Pay send will sign (arcService payTx), for the wallet to confirm. */
export async function payConfirmIntent(token: 'USDC' | 'EURC' | 'cirBTC', to: string, amount: number, memo?: { code: string; label: string } | null): Promise<ConfirmIntent | null> {
  try {
    const [{ payTx, isValidAddress, ARC_CHAIN_INLINE }, { getAddress }] = await Promise.all([import('./arcService'), import('@/lib/viemLazy')])
    if (!isValidAddress(to) || !(amount > 0)) return null
    const tx = payTx(token, getAddress(to), amount, token === 'USDC' ? memo ?? null : null)
    return { chainId: ARC_CHAIN_INLINE.id, to: tx.to, value: String(tx.value ?? 0n), data: (tx.data ?? '0x') as `0x${string}`, maxFee: String(PAY_MAX_FEE) }
  } catch {
    return null
  }
}

/**
 * Loads the wallet's confirm page hidden, so its code, styles and font are
 * cached before the first payment and the passcode step opens at once.
 * Without a ticket the page only says the link expired; nothing is started or
 * signed.
 *
 * `refresh`: load it again (at most every 45 s) - when a money screen opens
 * or the app comes back to the front. Mobile networks drop idle connections
 * without telling the phone, and the first request on such a dead connection
 * hangs ~10 s: field, Bring (12 Nov) - the passcode page never even loaded
 * for 9.6 s; the next try loaded in 1.5 s. A small reload here finds (and
 * replaces) the dead connection while the amount is still being typed, not
 * after Confirm.
 */
let prewarmed = false
let warmedAt = 0
let warming = false
const REWARM_MS = 45_000
/** `force`: warm now even if it was warmed in the last 45 s - the network
 *  just changed (3G → 4G, Wi-Fi → mobile, back online), which drops the open
 *  connection: the next passcode page waited ~10 s for it to time out
 *  (chat Pay, 12 Nov: 1.1 s, then 30 s later on 4G 11 s). */
export function prewarmWalletConfirm(theme: 'dark' | 'light', opts: { refresh?: boolean; force?: boolean } = {}): void {
  // Not "done" until it actually loaded the page: a try before the wallet
  // could confirm there (no passcode yet) is tried again later.
  if (typeof document === 'undefined' || !walletConfirmAddress()) return
  // Where the browser can move a loaded page (Chrome 133+): keep one passcode
  // page loaded and ready (components/wallet/confirmStandby) - the next
  // payment takes it, so tapping Pay fetches nothing. Called on every warm-up
  // (start-up, every 45 s in use, back to the front, network changes); a
  // fresh ready page is left alone, a stale or stuck one replaced.
  const short = typeof window !== 'undefined' && !!window.matchMedia?.('(max-height: 700px)').matches
  void import('@/components/wallet/confirmStandby')
    .then(m => m.ensureConfirmStandby(theme, short, { replaceUnready: !!opts.force })).catch(() => {})
  if (warming) return
  if (prewarmed && !opts.force && !(opts.refresh && Date.now() - warmedAt > REWARM_MS)) return
  prewarmed = true
  warming = true
  warmedAt = Date.now()
  void import('@/wallet').then(({ walletOrigin }) => {
    const f = document.createElement('iframe')
    f.src = `${walletOrigin()}/confirm.html#theme=${theme}`
    f.title = ''
    f.tabIndex = -1
    f.setAttribute('aria-hidden', 'true')
    f.setAttribute('referrerpolicy', 'no-referrer')
    // Laid out (so the font is fetched too) but out of sight and untouchable.
    Object.assign(f.style, { position: 'fixed', left: '-10000px', top: '0', width: '320px', height: '120px', border: '0', visibility: 'hidden', pointerEvents: 'none' })
    const done = () => { warming = false; warmedAt = Date.now() }
    const drop = () => { done(); setTimeout(() => f.remove(), 3000) }
    f.addEventListener('load', drop, { once: true })
    setTimeout(() => { done(); f.remove() }, 20_000) // never left behind
    document.body.appendChild(f)
  }).catch(() => { prewarmed = false; warming = false })
}
