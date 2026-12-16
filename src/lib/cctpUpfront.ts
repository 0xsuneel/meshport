// src/lib/cctpUpfront.ts
//
// CCTP with Circle's fees paid upfront (TokenMessengerWithFees, 15 Dec 2026).
// The payer's wallet burns exactly the amount that should arrive and pays
// Circle's Forwarding Service (and Fast Transfer) fee separately, from a
// signed quote that fixes the fee for ~2 minutes. Circle then mints on Arc by
// itself. Also how post-mint actions are paid (Earn from another chain):
// Circle forwards those only with upfront fees.
// Circle docs: cctp/concepts/upfront-fees, cctp/concepts/upfront-fee-quotes,
// cctp/post-mint-actions/*.

import { concat, encodeAbiParameters, encodeFunctionData, erc20Abi, pad, size, stringToHex, toHex, type Hex } from 'viem'
import { IRIS, fastBurnAllowance } from './cctpTracker'
import { CIRCLE } from './circleNetwork'

/** TokenMessengerWithFees: one address on every supported chain of this build's network (lib/circleContracts). */
export const TOKEN_MESSENGER_WITH_FEES = CIRCLE.tokenMessengerWithFees as Hex
/** Circle's post-mint executor and deposit handler on supported testnets (Arc Testnet included).
 *  Testnet only: Circle's docs give no mainnet addresses for these yet. */
export const POST_MINT_EXECUTOR = '0xEdC81040756AcCfF070c21D37b265b9D0b5Ba45e' as Hex
export const DEPOSIT_HANDLER = '0xD05E7D2E7d30b92c5F17d7d0fC575fce231F1A48' as Hex

/** Sources without TokenMessengerWithFees, so no upfront fees (Circle docs,
 *  CCTP contract addresses: not listed on Monad, EDGE, Injective, Morph or
 *  Pharos testnets). These pay through TokenMessengerV2 with the fee capped in
 *  the burn instead. Edge, Injective, Morph and Pharos added 16 Dec 2026. */
const NO_UPFRONT = new Set(['Monad_Testnet', 'Edge_Testnet', 'Injective_Testnet', 'Morph_Testnet', 'Pharos_Testnet'])
/** Sources where Fast Transfer helps (the rest finalize quickly anyway) - Circle
 *  docs, supported chains: "Source (Fast transfer)". Edge and Morph added 16 Dec. */
export const FAST_SOURCES = new Set([
  'Ethereum_Sepolia', 'Arbitrum_Sepolia', 'Base_Sepolia', 'Optimism_Sepolia', 'Linea_Sepolia',
  'Unichain_Sepolia', 'World_Chain_Sepolia', 'Ink_Testnet', 'Codex_Testnet', 'Plume_Testnet',
  'Edge_Testnet', 'Morph_Testnet',
])

export const upfrontFeesOn = (chainKey: string) => !NO_UPFRONT.has(chainKey)

/** One version-1 hook frame: 24-byte name, version 1, payload length, payload. */
export function hookFrame(name: string, payload: Hex = '0x'): Hex {
  return concat([stringToHex(name, { size: 24 }), toHex(1, { size: 4 }), toHex(size(payload), { size: 4 }), payload])
}
export const FORWARD_FRAME = hookFrame('cctp-forward')
/** MeshPort's order tag: the order's 32-byte memo id, read back by merchant-pay. */
export const ORDER_FRAME_NAME = 'meshport-order'

/** The post-mint action frame for Circle's deposit handler: deposit(amount, receiver) into `vault`. */
export function vaultDepositFrame(vault: Hex, receiver: Hex): Hex {
  const depositCalldata = encodeFunctionData({
    abi: [{ type: 'function', name: 'deposit', stateMutability: 'nonpayable', inputs: [{ name: 'assets', type: 'uint256' }, { name: 'receiver', type: 'address' }], outputs: [{ type: 'uint256' }] }],
    functionName: 'deposit', args: [0n, receiver],
  })
  // The handler writes the minted amount at byte 4 (the `assets` word).
  const handlerCalldata = encodeAbiParameters(
    [{ type: 'address' }, { type: 'address' }, { type: 'bytes' }, { type: 'uint256[]' }],
    [vault, vault, depositCalldata, [4n]],
  )
  const payload = encodeAbiParameters(
    [{ type: 'uint8' }, { type: 'bytes32' }, { type: 'address' }, { type: 'bytes' }],
    [1, pad(receiver, { size: 32 }), DEPOSIT_HANDLER, handlerCalldata],
  )
  return hookFrame('circle-generic-executor', payload)
}

export type UpfrontQuote = { signedQuote: Hex; feeUnits: bigint; expiresAt: number | null; fast: boolean }

/**
 * Should this burn ask Circle for Fast Transfer? Only from a fast source, and
 * not when Circle's Fast Transfer allowance (when it can say) is below the
 * amount - Circle would attest it at standard speed, so the fast fee would buy
 * nothing. Pure.
 */
export function wantFast(chainKey: string, amountUnits: bigint, allowanceUsdc: number | null): boolean {
  if (!FAST_SOURCES.has(chainKey)) return false
  return !(allowanceUsdc !== null && Number(amountUnits) / 1e6 > allowanceUsdc)
}

/**
 * Circle's signed fee quote for this exact burn (amount, hook data, destination caller).
 * Fast where it helps; when Circle won't quote fast for this route, a standard
 * quote instead, so the payment still goes through (slower, no fast fee).
 */
export async function upfrontQuote(p: {
  chainKey: string; srcDomain: number; dstDomain: number; amountUnits: bigint; usdc: string; hookData: Hex; destinationCaller?: Hex
}): Promise<UpfrontQuote | null> {
  if (!FAST_SOURCES.has(p.chainKey)) return requestUpfrontQuote(p, false)
  // The fast quote and Circle's allowance at once: no extra wait in the usual case.
  const [q, allowance] = await Promise.all([requestUpfrontQuote(p, true), fastBurnAllowance()])
  if (q && wantFast(p.chainKey, p.amountUnits, allowance)) return q
  // No fast quote, or the allowance is short: standard (the fast quote only if that fails too).
  return (await requestUpfrontQuote(p, false)) ?? q
}

async function requestUpfrontQuote(p: {
  srcDomain: number; dstDomain: number; amountUnits: bigint; usdc: string; hookData: Hex; destinationCaller?: Hex
}, fast: boolean): Promise<UpfrontQuote | null> {
  const forward: Record<string, unknown> = { hookData: p.hookData }
  if (p.destinationCaller) forward.destinationCaller = p.destinationCaller
  try {
    const r = await fetch(`${IRIS}/v2/quote/burn/usdc/${p.srcDomain}/${p.dstDomain}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: p.amountUnits.toString(), feeToken: p.usdc,
        requests: [{ type: 'FORWARD', params: forward }, ...(fast ? [{ type: 'PRE_FINALITY' }] : [])],
      }),
    })
    if (!r.ok) return null
    const q = await r.json()
    if (typeof q?.signedQuote !== 'string' || q.feeTotalAmount == null) return null
    const exp = q.expiry?.mode === 'TIMESTAMP' && Number(q.expiry.expiresAt) > 0 ? Number(q.expiry.expiresAt) * 1000 : null
    return { signedQuote: q.signedQuote as Hex, feeUnits: BigInt(q.feeTotalAmount), expiresAt: exp, fast }
  } catch { return null }
}

const BURN_WITH_HOOK_AND_FEES_ABI = [{
  type: 'function', name: 'depositForBurnWithHookAndFees', stateMutability: 'payable', outputs: [],
  inputs: [
    { name: 'amount', type: 'uint256' }, { name: 'destinationDomain', type: 'uint32' },
    { name: 'mintRecipient', type: 'bytes32' }, { name: 'burnToken', type: 'address' },
    { name: 'destinationCaller', type: 'bytes32' }, { name: 'hookData', type: 'bytes' },
    { name: 'claim', type: 'tuple', components: [{ name: 'signedQuote', type: 'bytes' }, { name: 'refundAddress', type: 'address' }] },
  ],
}] as const

export function burnWithHookAndFeesData(p: {
  amountUnits: bigint; dstDomain: number; mintRecipient: Hex; usdc: string; destinationCaller?: Hex; hookData: Hex; signedQuote: Hex; refundAddress: Hex
}): Hex {
  return encodeFunctionData({
    abi: BURN_WITH_HOOK_AND_FEES_ABI, functionName: 'depositForBurnWithHookAndFees',
    args: [p.amountUnits, p.dstDomain, pad(p.mintRecipient, { size: 32 }), p.usdc as Hex,
      p.destinationCaller ? pad(p.destinationCaller, { size: 32 }) : pad('0x0', { size: 32 }), p.hookData,
      { signedQuote: p.signedQuote, refundAddress: p.refundAddress }],
  })
}

async function waitForReceipt(provider: any, hash: string, what: string, timeoutMs = 120_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const r = await provider.request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null)
    if (r) {
      if (r.status !== '0x1') throw new Error(`The ${what} failed in your wallet. Nothing was paid.`)
      return
    }
    await new Promise(res => setTimeout(res, 1500))
  }
  throw new Error(`The ${what} is taking long to confirm. Try again in a minute.`)
}

/**
 * Sends an upfront-fee burn from a browser wallet (EIP-1193 provider):
 * approve if needed (amount + fee, with room for the fee to move), a fresh
 * quote when the first is about to expire, then the burn. Returns its hash.
 */
export async function sendUpfrontBurn(provider: any, from: Hex, p: {
  chainKey: string; srcDomain: number; dstDomain: number; amountUnits: bigint; usdc: string
  mintRecipient: Hex; destinationCaller?: Hex; hookData: Hex; quote?: UpfrontQuote | null
}): Promise<string> {
  const fresh = () => upfrontQuote(p).then(q => { if (!q) throw new Error("Couldn't get Circle's fee right now. Try again in a moment."); return q })
  let quote = p.quote ?? await fresh()
  const allowanceData = encodeFunctionData({ abi: erc20Abi, functionName: 'allowance', args: [from, TOKEN_MESSENGER_WITH_FEES] })
  const readAllowance = async () => {
    const raw: string = await provider.request({ method: 'eth_call', params: [{ to: p.usdc, data: allowanceData }, 'latest'] }).catch(() => '0x0')
    return BigInt(raw && raw !== '0x' ? raw : '0x0')
  }
  if (await readAllowance() < p.amountUnits + quote.feeUnits) {
    // Room for the fee to rise between this quote and the one used to burn.
    const approve = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [TOKEN_MESSENGER_WITH_FEES, p.amountUnits + quote.feeUnits * 2n] })
    const ah: string = await provider.request({ method: 'eth_sendTransaction', params: [{ from, to: p.usdc, data: approve }] })
    await waitForReceipt(provider, ah, 'approval')
  }
  // A quote is good for ~2 minutes: take a new one if under 40 s are left.
  if (quote.expiresAt == null || quote.expiresAt - Date.now() < 40_000) quote = await fresh()
  if (await readAllowance() < p.amountUnits + quote.feeUnits) throw new Error("Circle's fee went up while you approved. Try again.")
  const data = burnWithHookAndFeesData({ ...p, signedQuote: quote.signedQuote, refundAddress: from })
  return provider.request({ method: 'eth_sendTransaction', params: [{ from, to: TOKEN_MESSENGER_WITH_FEES, data }] })
}
