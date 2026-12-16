// A business paid from another chain straight into its Arc balance (15 Dec 2026).
//
// The payer's wallet calls Circle's TokenMessengerV2.depositForBurnWithHook on
// its own chain: the business's Arc address as mintRecipient, Arc (domain 26)
// as destination, and the Forwarding Service hook - Circle then mints on Arc by
// itself. Nothing reaches the business on the source chain, so the usual
// "USDC Transfer to the merchant" check finds nothing; this reads the burn
// instead, from the transaction's own call data (the payer calls the
// messenger directly), and only counts it when the burn succeeded.
//
// What the business gets is at least amount - maxFee (Circle never takes more
// than maxFee), which is what's credited. The order it pays is named after the
// forwarding hook: 32-byte memo ids, the same ones an Arc payment's memo uses.
// Pure - unit tested (src/lib/cctpDirect.test.ts).

export const TOKEN_MESSENGER_V2 = '0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa'
/** depositForBurnWithHook(uint256,uint32,bytes32,address,bytes32,uint256,uint32,bytes) */
export const BURN_WITH_HOOK_SELECTOR = '0x779b432d'
export const ARC_CCTP_DOMAIN = 26
/** Circle's Forwarding Service hook: "cctp-forward", version 0, no extra Circle data (32 bytes). */
export const FORWARD_HOOK = '636374702d666f72776172640000000000000000000000000000000000000000'

export type CctpToArc = { amount: number; from: string; memoIds: string[] }

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

/**
 * Did USDC actually leave the payer in this transaction? The largest USDC
 * Transfer out of `from`, from the token's own logs, in base units. A call to
 * an address with no contract also "succeeds" (status 0x1) while moving
 * nothing - Circle has no TokenMessengerWithFees on some testnets (Monad, EDGE,
 * Injective, Morph, Pharos) - so the call data alone is never enough. Pure.
 */
export function usdcOutOf(receipt: any, usdc: string, from: string): bigint {
  let most = 0n
  for (const log of Array.isArray(receipt?.logs) ? receipt.logs : []) {
    if (String(log?.address ?? '').toLowerCase() !== usdc.toLowerCase()) continue
    const t = log?.topics ?? []
    if (String(t[0] ?? '').toLowerCase() !== TRANSFER_TOPIC || t.length < 3) continue
    if (('0x' + String(t[1]).slice(-40)).toLowerCase() !== from) continue
    try {
      const v = BigInt(String(log.data ?? '0x0') === '0x' ? '0x0' : String(log.data))
      if (v > most) most = v
    } catch { /* malformed: not counted */ }
  }
  return most
}

const word = (hex: string, i: number) => hex.slice(i * 64, i * 64 + 64)
const addrOf = (w: string) => '0x' + w.slice(24).toLowerCase()

/**
 * The USDC this transaction sends to `recipient` on Arc through CCTP with
 * Circle's forwarder, or null when it isn't one. `tx` is eth_getTransactionByHash,
 * `receipt` its receipt.
 */
export function cctpToArc(tx: any, receipt: any, usdc: string, recipient: string): CctpToArc | null {
  if (!tx || !receipt || receipt.status !== '0x1') return null
  if (TOKEN_MESSENGERS_WITH_FEES.has(String(tx.to ?? '').toLowerCase())) return upfrontToArc(tx, receipt, usdc, recipient)
  if (String(tx.to ?? '').toLowerCase() !== TOKEN_MESSENGER_V2) return null
  const input = String(tx.input ?? tx.data ?? '').toLowerCase()
  if (!input.startsWith(BURN_WITH_HOOK_SELECTOR)) return null
  const body = input.slice(10)
  if (body.length < 64 * 9) return null
  try {
    const amount = BigInt('0x' + word(body, 0))
    const domain = Number(BigInt('0x' + word(body, 1)))
    const mintRecipient = addrOf(word(body, 2))
    const burnToken = addrOf(word(body, 3))
    const destinationCaller = BigInt('0x' + word(body, 4))
    const maxFee = BigInt('0x' + word(body, 5))
    const hookAt = Number(BigInt('0x' + word(body, 7))) * 2
    const hookLen = Number(BigInt('0x' + body.slice(hookAt, hookAt + 64))) * 2
    const hook = body.slice(hookAt + 64, hookAt + 64 + hookLen)
    if (domain !== ARC_CCTP_DOMAIN) return null
    if (mintRecipient !== recipient.toLowerCase()) return null
    if (burnToken !== usdc.toLowerCase()) return null
    // The forwarder only mints when anyone may call receiveMessage.
    if (destinationCaller !== 0n) return null
    if (!hook.startsWith(FORWARD_HOOK)) return null
    if (maxFee >= amount) return null
    const memoIds: string[] = []
    for (let k = FORWARD_HOOK.length; k + 64 <= hook.length; k += 64) memoIds.push('0x' + hook.slice(k, k + 64))
    const from = String(tx.from ?? '').toLowerCase()
    if (!/^0x[0-9a-f]{40}$/.test(from)) return null
    if (usdcOutOf(receipt, usdc, from) < amount) return null // nothing was burned
    return { amount: Number(amount - maxFee) / 1e6, from, memoIds }
  } catch {
    return null
  }
}

// ── Circle's fee paid upfront (TokenMessengerWithFees) ──────────────────────
// The payer burns exactly what the business gets and pays Circle's fee
// separately, so the whole burned amount is credited. Hook data is version-1
// frames: Circle's cctp-forward frame (required: without it nothing reaches
// Arc) and MeshPort's meshport-order frame carrying the order's memo id.

/** TokenMessengerWithFees: testnets, mainnets. */
export const TOKEN_MESSENGERS_WITH_FEES = new Set(['0x8745d906d67c346e5eb1aeeed38eb87f34df0c0a', '0x71f54f818671cd0d7ea140da213e5c8b5c92a408'])
/** depositForBurnWithHookAndFees(uint256,uint32,bytes32,address,bytes32,bytes,(bytes,address)) */
export const BURN_WITH_HOOK_AND_FEES_SELECTOR = '0xc62fa55e'

const nameHex = (name: string) => [...new TextEncoder().encode(name)].map(b => b.toString(16).padStart(2, '0')).join('').padEnd(48, '0')
const FORWARD_NAME = nameHex('cctp-forward')
const ORDER_NAME = nameHex('meshport-order')

/** Version-1 hook frames as [name hex, payload hex]; null if malformed. */
export function hookFrames(hook: string): [string, string][] | null {
  const out: [string, string][] = []
  let i = 0
  while (i < hook.length) {
    if (i + 64 > hook.length) return null
    const name = hook.slice(i, i + 48)
    const version = parseInt(hook.slice(i + 48, i + 56), 16)
    const len = parseInt(hook.slice(i + 56, i + 64), 16) * 2
    if (version !== 1 || i + 64 + len > hook.length) return null
    out.push([name, hook.slice(i + 64, i + 64 + len)])
    i += 64 + len
  }
  return out
}

function upfrontToArc(tx: any, receipt: any, usdc: string, recipient: string): CctpToArc | null {
  const input = String(tx.input ?? tx.data ?? '').toLowerCase()
  if (!input.startsWith(BURN_WITH_HOOK_AND_FEES_SELECTOR)) return null
  const body = input.slice(10)
  if (body.length < 64 * 7) return null
  try {
    const amount = BigInt('0x' + word(body, 0))
    const domain = Number(BigInt('0x' + word(body, 1)))
    const mintRecipient = addrOf(word(body, 2))
    const burnToken = addrOf(word(body, 3))
    const destinationCaller = BigInt('0x' + word(body, 4))
    const hookAt = Number(BigInt('0x' + word(body, 5))) * 2
    const hookLen = Number(BigInt('0x' + body.slice(hookAt, hookAt + 64))) * 2
    const hook = body.slice(hookAt + 64, hookAt + 64 + hookLen)
    if (domain !== ARC_CCTP_DOMAIN || mintRecipient !== recipient.toLowerCase() || burnToken !== usdc.toLowerCase()) return null
    if (destinationCaller !== 0n || !(amount > 0n)) return null
    const frames = hookFrames(hook)
    if (!frames || !frames.some(([n]) => n === FORWARD_NAME)) return null
    const memoIds = frames.filter(([n, p]) => n === ORDER_NAME && p.length === 64).map(([, p]) => '0x' + p)
    const from = String(tx.from ?? '').toLowerCase()
    if (!/^0x[0-9a-f]{40}$/.test(from)) return null
    if (usdcOutOf(receipt, usdc, from) < amount) return null // nothing was burned
    return { amount: Number(amount) / 1e6, from, memoIds }
  } catch {
    return null
  }
}
