// src/lib/gaslessBridge.ts
//
// Gasless "Bring Funds" (CCTP, any supported chain → Arc) through
// MeshPortRouter (contracts/MeshPortRouter.sol):
//
//   1. ask /api/bridge-relay for a quote (MeshPort fee + CCTP maxFee)
//   2. sign ONE USDC ReceiveWithAuthorization locally - the wallet key never
//      leaves the device, and the user needs no gas on the source chain
//   3. /api/bridge-relay submits it; in one transaction the router pulls the
//      USDC, pays MeshPort's fee, and burns the rest. When the relayer offers
//      it (quote.relayerMint), the burn has no hook and MeshPort's relayer
//      mints on Arc - no Circle forwarding fee (~$0.02 a Bring); otherwise
//      Circle's forwarding hook, and Circle mints on Arc
//   4. the returned burn hash goes to the normal tracking (lib/cctpTracker)
//
// SECURITY: what gets signed is built HERE from values compiled into the app
// - the router and USDC addresses, the chain id, Arc's domain, the user's
// own address as recipient and the hook (none, or Circle's). Only the fee and
// maxFee come from the server, and both are capped below. A wrong or
// malicious server can therefore at most make the signature useless, never
// redirect the funds.
//
// Off until a router address is configured for a chain (VITE_BRIDGE_ROUTERS,
// JSON like {"Base_Sepolia":"0x…"}); Bring Funds then keeps its current flow.

import { encodeAbiParameters, keccak256, toHex, pad, getAddress, type Hex } from 'viem'
import type { WalletAccount } from '@/wallet'
import { EXTERNAL_CHAINS } from '@/blockchain/chains'
import { hasGaslessRouter, NO_SIGNING_DOMAIN } from './gaslessRouters'

export const ARC_DOMAIN = 26
/** Circle Forwarding Service hook: "cctp-forward", version 0, no extra data. */
export const FORWARD_HOOK: Hex = '0x636374702d666f72776172640000000000000000000000000000000000000000'
export const FAST_FINALITY = 1000
export const BRIDGE_TYPEHASH = keccak256(toHex(
  'MeshPortBridge(uint256 chainId,address router,address token,uint32 destinationDomain,bytes32 mintRecipient,uint256 fee,uint256 maxFee,uint32 minFinalityThreshold,bytes32 hookDataHash,bytes32 salt)',
))

/**
 * Chains gasless bridging can run on: every external chain whose numeric chain
 * id is verified in EXTERNAL_CHAINS (the id is part of what the user signs, so
 * an unverified one is never used). Which of these are actually ON is decided
 * by VITE_BRIDGE_ROUTERS (only chains the router was deployed to).
 */
export const GASLESS_CHAINS: Record<string, { chainId: number; usdc: Hex }> = Object.fromEntries(
  Object.entries(EXTERNAL_CHAINS)
    .filter(([, c]) => typeof c.chainId === 'number')
    .map(([k, c]) => [k, { chainId: c.chainId as number, usdc: getAddress(c.usdc) }]),
)

// Hard limits the app enforces whatever the server quotes.
// The share limits alone would refuse every normal quote on a small amount
// (a $1 bring: MeshPort's relayer gas can be up to 0.10, and Circle's
// forwarding fee to Arc is ~0.11-0.13 on every chain - quoted ~0.15 with the
// server's 20% margin), so small fixed allowances let those through - still
// far below anything a bad quote could take.
const MAX_FEE_SHARE = 0.05        // MeshPort fee ≤ 5% of the amount…
const MAX_FEE_SMALL = 100_000n    // …or up to 0.10 USDC (the relayer's own cap)…
const MAX_FEE_ABS = 2_000_000n    // …and never over 2 USDC
const MAX_CCTP_SHARE = 0.02       // CCTP maxFee ≤ 2% of the amount…
const MAX_CCTP_SMALL = 250_000n   // …or up to 0.25 USDC
const AUTH_WINDOW_SEC = 60 * 60   // signature valid for 1 hour
/** Same as api/bridge-relay MIN_TOTAL_UNITS (1 USDC). */
export const MIN_BRING_UNITS = 1_000_000n

function configuredRouters(): Record<string, Hex> {
  try {
    // Plain import.meta.env.VITE_… so Vite substitutes it at build time.
    const raw = import.meta.env.VITE_BRIDGE_ROUTERS as string | undefined
    if (!raw) return {}
    const parsed = JSON.parse(raw) as Record<string, string>
    const out: Record<string, Hex> = {}
    for (const [k, v] of Object.entries(parsed)) if (GASLESS_CHAINS[k] && !NO_SIGNING_DOMAIN.has(k) && /^0x[0-9a-fA-F]{40}$/.test(v)) out[k] = getAddress(v)
    return out
  } catch { return {} }
}

/** The router for a chain, or null when gasless bridging isn't set up there. */
export function gaslessRouter(chainId: string): Hex | null {
  return configuredRouters()[chainId] ?? null
}
export function isGaslessBridgeAvailable(chainId: string): boolean {
  return hasGaslessRouter(chainId)
}

/**
 * Bring Funds / Business collect can move this chain to Arc over CCTP:
 * an EVM chain with MeshPort's router, or Solana - not EVM, so no router;
 * MeshPort's Solana fee payer does that job there (lib/solanaBridge.ts).
 */
export function canBringOverCctp(chainId: string): boolean {
  return isGaslessBridgeAvailable(chainId) || chainId === 'Solana_Devnet'
}

export interface BridgeParams {
  token: Hex
  destinationDomain: number
  mintRecipient: Hex
  fee: bigint
  maxFee: bigint
  minFinalityThreshold: number
  hookData: Hex
  salt: Hex
}

/** Same hash as MeshPortRouter.bridgeNonce() - the EIP-3009 nonce the user signs. */
export function bridgeNonce(p: BridgeParams, chainId: number, router: Hex): Hex {
  return keccak256(encodeAbiParameters(
    [
      { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint32' }, { type: 'bytes32' },
      { type: 'uint256' }, { type: 'uint256' }, { type: 'uint32' }, { type: 'bytes32' }, { type: 'bytes32' },
    ],
    [BRIDGE_TYPEHASH, BigInt(chainId), router, p.token, p.destinationDomain, p.mintRecipient, p.fee, p.maxFee, p.minFinalityThreshold, keccak256(p.hookData), p.salt],
  ))
}

export interface BridgeQuote {
  fee: string            // MeshPort fee, USDC base units
  maxFee: string         // CCTP maxFee (protocol + forwarding), base units
  usdcName: string       // USDC's EIP-712 domain name on that chain
  usdcVersion: string
  /** MeshPort's relayer mints on Arc (no hook, no forwarding fee) - absent when it can't right now. */
  relayerMint?: { fee: string; maxFee: string }
}

/** Checks a quote against the app's own limits. Throws with a readable reason. */
export function checkQuote(q: BridgeQuote, amount: bigint): { fee: bigint; maxFee: bigint } {
  const fee = BigInt(q.fee), maxFee = BigInt(q.maxFee)
  if (fee < 0n || maxFee < 0n) throw new Error('Invalid quote')
  if (fee > MAX_FEE_ABS || (fee > MAX_FEE_SMALL && Number(fee) > Number(amount) * MAX_FEE_SHARE)) throw new Error('Network fee is unusually high right now - try again later')
  if (maxFee > MAX_CCTP_SMALL && Number(maxFee) > Number(amount) * MAX_CCTP_SHARE) throw new Error('Bridge fee is unusually high right now - try again later')
  if (maxFee >= amount) throw new Error('Amount too small to cover the bridge fee')
  return { fee, maxFee }
}

const toUnits = (usdc: number) => BigInt(Math.round(usdc * 1e6))

// The quote Review showed is reused when the user confirms a moment later
// (same chain and amount): the second fetch cost a round trip on every Bring
// and could show one fee on Review and sign a different one. The relayer still
// re-prices at submit time and refuses a fee that has fallen too far behind.
const QUOTE_REUSE_MS = 20_000
type CheckedQuote = { quote: BridgeQuote; fee: bigint; maxFee: bigint; hookData: Hex }
const recentQuotes = new Map<string, { at: number; value: CheckedQuote }>()

/**
 * Which way the Arc mint goes for this quote: MeshPort's relayer when it
 * offers to (cheaper - no forwarding fee), else Circle's forwarder.
 */
export function pickMint(q: BridgeQuote, amount: bigint): { fee: bigint; maxFee: bigint; hookData: Hex } {
  if (q.relayerMint) {
    try {
      const r = checkQuote({ ...q, fee: q.relayerMint.fee, maxFee: q.relayerMint.maxFee }, amount)
      return { ...r, hookData: '0x' }
    } catch { /* fall back to Circle's forwarder */ }
  }
  return { ...checkQuote(q, amount), hookData: FORWARD_HOOK }
}

/** Fetches the relayer's quote for moving `total` units and checks it against the app's limits. */
async function fetchCheckedQuote(chainId: string, total: bigint): Promise<CheckedQuote> {
  const key = `${chainId}|${total}`
  const hit = recentQuotes.get(key)
  if (hit && Date.now() - hit.at < QUOTE_REUSE_MS) return hit.value
  const { authApiHeaders } = await import('@/lib/supabase')
  const qr = await fetch(`/api/bridge-relay?action=quote&chain=${encodeURIComponent(chainId)}&amount=${total}`, { headers: await authApiHeaders() })
  const quote = await qr.json().catch(() => null) as (BridgeQuote & { error?: string }) | null
  if (!qr.ok || !quote) throw new Error(quote?.error || 'Could not get a fee quote')
  const { fee, maxFee, hookData } = pickMint(quote, total)
  if (fee >= total) throw new Error('Amount too small to cover the network fee')
  if (maxFee >= total - fee) throw new Error('Amount too small to cover the bridge fee')
  const value = { quote, fee, maxFee, hookData }
  recentQuotes.set(key, { at: Date.now(), value })
  if (recentQuotes.size > 20) recentQuotes.delete(recentQuotes.keys().next().value as string)
  return value
}

/** Drops the remembered quotes (a failed relay: the next try prices afresh). */
export function forgetBridgeQuotes(): void { recentQuotes.clear() }

/**
 * The fees a gasless bridge of `amountUsdc` will charge, in USDC: `networkFee`
 * is MeshPort's (the relayer's source-chain gas), `bridgeFee` is the most
 * Circle can take on mint (usually a little less). Read-only - signs nothing.
 */
export async function quoteGaslessBridge(chainId: string, amountUsdc: number): Promise<{ networkFee: number; bridgeFee: number }> {
  if (!gaslessRouter(chainId)) throw new Error('Gasless bridging is not available for this chain')
  const { fee, maxFee } = await fetchCheckedQuote(chainId, toUnits(amountUsdc))
  return { networkFee: Number(fee) / 1e6, bridgeFee: Number(maxFee) / 1e6 }
}

/**
 * Bring `amountUsdc` from `chainId` to the user's Arc wallet. `amountUsdc` is
 * what leaves the user's wallet (so "Max" = the whole balance): MeshPort's
 * fee comes out of it, the rest is burned, and Circle's own fee comes out of
 * the burn on Arc. Returns the burn transaction hash.
 */
export async function bringFundsGasless(p: {
  chainId: string
  amountUsdc: number
  signer: WalletAccount
  walletAddress: string
  onStatus?: (msg: string) => void
}): Promise<{ txHash: Hex; fee: number; maxFee: number; mint: 'relayer' | 'circle' }> {
  const chain = GASLESS_CHAINS[p.chainId]
  const router = gaslessRouter(p.chainId)
  if (!chain || !router) throw new Error('Gasless bridging is not available for this chain')
  const total = toUnits(p.amountUsdc)
  // The relayer's own floor (api/bridge-relay MIN_TOTAL_UNITS), checked
  // before anything is quoted or signed: a 0.000075 USDC Bring reached the
  // relayer (21 Nov) and came back as an unreadable error.
  if (total < MIN_BRING_UNITS) throw new Error(`The minimum to bring is ${Number(MIN_BRING_UNITS) / 1e6} USDC - nothing was sent.`)

  // Where a slow Bring's time went (lib/relayTiming, "[perf relay] bring …"):
  // the fee check and the signature as `wait`, then the relay request.
  const startedAt = performance.now()
  p.onStatus?.('Getting fee…')
  const { quote, fee, maxFee, hookData } = await fetchCheckedQuote(p.chainId, total)
  const quotedAt = performance.now()

  const account = p.signer
  if (account.address.toLowerCase() !== p.walletAddress.toLowerCase()) throw new Error('Wallet key does not match this account')

  const params: BridgeParams = {
    token: chain.usdc,
    destinationDomain: ARC_DOMAIN,
    mintRecipient: pad(account.address, { size: 32 }),
    fee, maxFee,
    minFinalityThreshold: FAST_FINALITY,
    hookData,
    salt: toHex(crypto.getRandomValues(new Uint8Array(32))),
  }
  const nonce = bridgeNonce(params, chain.chainId, router)
  const value = total // amount + fee; the router burns value - fee
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + AUTH_WINDOW_SEC)

  p.onStatus?.('Signing…')
  const signature = await account.signTypedData({
    domain: { name: quote.usdcName, version: quote.usdcVersion, chainId: chain.chainId, verifyingContract: chain.usdc },
    types: { ReceiveWithAuthorization: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
    ] },
    primaryType: 'ReceiveWithAuthorization',
    message: { from: account.address, to: router, value, validAfter: 0n, validBefore, nonce },
  })

  p.onStatus?.('Submitting…')
  const signedAt = performance.now()
  const { authApiHeaders } = await import('@/lib/supabase')
  const headers = await authApiHeaders()
  const headersAt = performance.now()
  const rr = await fetch('/api/bridge-relay', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      action: 'relay', chain: p.chainId,
      bridge: { ...params, fee: params.fee.toString(), maxFee: params.maxFee.toString() },
      authorization: { from: account.address, value: value.toString(), validAfter: '0', validBefore: validBefore.toString(), signature },
    }),
  })
  const out = await rr.json().catch(() => null) as { txHash?: Hex; error?: string; pending?: boolean; timing?: import('./relayTiming').RelayServerTiming } | null
  void import('./relayTiming').then(m => m.reportRelayTiming(
    `bring (quote ${((quotedAt - startedAt) / 1000).toFixed(2)}, sign ${((signedAt - quotedAt) / 1000).toFixed(2)})`, p.chainId,
    { waitMs: signedAt - startedAt, requestMs: performance.now() - headersAt, headersMs: headersAt - signedAt, server: out?.timing ?? null, ok: rr.ok && !!out?.txHash },
  )).catch(() => {})
  if (!rr.ok || !out?.txHash) { recentQuotes.clear(); throw new Error(out?.error || 'Relayer did not accept the transfer') }
  // The relayer gave up waiting for the receipt (slow chain) - wait for it
  // here, so "Burned" is only shown once the burn has really confirmed.
  if (out.pending) {
    p.onStatus?.('Confirming…')
    let receipt: any = null
    try {
      const { getClient } = await import('@/blockchain/ProviderManager')
      receipt = await getClient(p.chainId as any).waitForTransactionReceipt({ hash: out.txHash, timeout: 180_000 })
    } catch { /* RPC trouble - the claim worker still tracks this burn */ }
    if (receipt?.status === 'reverted') throw new Error('The transfer failed on-chain - nothing was moved')
  }
  const mint = hookData === '0x' ? 'relayer' as const : 'circle' as const
  // The relayer mints on Arc right after the burn (server side). As a backup
  // - its function ran out of time, a hiccup - the app asks again a minute
  // later; a message mints only once, so an already-minted one is refused at
  // simulation and costs nothing.
  if (mint === 'relayer') {
    const burnTxHash = out.txHash
    setTimeout(() => {
      void import('./cctpRecovery').then(m => m.finishCctpMintViaRelayer({ sourceChain: p.chainId, destinationChain: 'Arc_Testnet', burnTxHash, timeoutMs: 120_000 }))
        .catch(() => { /* already minted, or Recover finishes it */ })
    }, RELAYER_MINT_BACKUP_MS)
  }
  return { txHash: out.txHash, fee: Number(fee) / 1e6, maxFee: Number(maxFee) / 1e6, mint }
}

/** When the app double-checks a relayer mint on Arc (the relayer itself mints within seconds of the attestation). */
export const RELAYER_MINT_BACKUP_MS = 60_000
