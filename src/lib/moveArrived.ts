// moveArrived.ts
// What the receiver of a Transfer actually got, from Circle's own record of
// the burn (14 Dec 2026). A CCTP v2 message carries the amount burned and
// feeExecuted - the fee Circle took on delivery (fast transfer and
// forwarding) - so the receiver got amount - feeExecuted. Transfers used to
// save only the amount sent, so their receipts couldn't show it.
import { fetchIrisMessage } from './cctpTracker'

/** Byte offsets in a CCTP v2 message (developers.circle.com/cctp/references/technical-guide). */
const BODY = 148, AMOUNT = 68, FEE_EXECUTED = 164

/** The burned amount and the fee Circle charged, read from a CCTP v2 message (hex). Pure. */
export function burnAmounts(message: string | null | undefined, decimals: number): { amount: number; fee: number } | null {
  const h = String(message ?? '').replace(/^0x/i, '')
  const at = (off: number) => h.slice((BODY + off) * 2, (BODY + off + 32) * 2)
  const a = at(AMOUNT), f = at(FEE_EXECUTED)
  if (!/^[0-9a-fA-F]{64}$/.test(a) || !/^[0-9a-fA-F]{64}$/.test(f)) return null
  const amount = BigInt('0x' + a), fee = BigInt('0x' + f)
  if (amount <= BigInt(0) || fee > amount) return null
  const unit = 10 ** decimals
  return { amount: Number(amount) / unit, fee: Number(fee) / unit }
}

/**
 * The burned amount and Circle's fee from an Iris record: its decoded body
 * first - USDC (decodedMessageBody) or EURC / cirBTC over CCTPx
 * (decodedCctpXMessageBody, a different layout) - else the raw USDC
 * message. Pure.
 */
export function irisAmounts(msg: any, decimals: number): { amount: number; fee: number } | null {
  const body = msg?.decodedMessage?.decodedMessageBody ?? msg?.decodedMessage?.decodedCctpXMessageBody
  if (body && /^\d+$/.test(String(body.amount ?? ''))) {
    const amount = BigInt(String(body.amount)), fee = BigInt(/^\d+$/.test(String(body.feeExecuted ?? '')) ? String(body.feeExecuted) : '0')
    if (amount <= BigInt(0) || fee > amount) return null
    return { amount: Number(amount) / 10 ** decimals, fee: Number(fee) / 10 ** decimals }
  }
  // No decoded body: only a USDC message has the fixed layout read here.
  return msg?.decodedMessage?.decodedCctpXMessageBody === undefined ? burnAmounts(msg?.message, decimals) : null
}

const decimalsOf = (token?: string) => (token === 'cirBTC' ? 8 : 6)
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

/**
 * How much of `token` left `wallet` in a transaction (its ERC-20 Transfer
 * logs), in token units. For a Transfer through MeshPort's router that is the
 * amount burned plus MeshPort's fee (one pull, 14 Dec 2026). Pure.
 */
export function paidFromReceipt(receipt: any, wallet: string, tokenAddress: string, decimals: number): number | null {
  const logs: any[] = Array.isArray(receipt?.logs) ? receipt.logs : []
  const from = '0x' + wallet.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  let sum = BigInt(0), seen = false
  for (const l of logs) {
    if (String(l?.address ?? '').toLowerCase() !== tokenAddress.toLowerCase()) continue
    if (String(l?.topics?.[0] ?? '').toLowerCase() !== TRANSFER_TOPIC || String(l?.topics?.[1] ?? '').toLowerCase() !== from) continue
    try { sum += BigInt(l.data); seen = true } catch { /* not a value */ }
  }
  return seen ? Number(sum) / 10 ** decimals : null
}

export interface TransferArrival {
  /** What the receiver got: burned - Circle's fee. */
  arrived: number
  /** MeshPort's fee, paid on top of the amount burned (0 when none). */
  meshportFee: number
}

// One look per burn for the session, shared by whoever asks first.
const lookups = new Map<string, Promise<TransferArrival | null>>()

/**
 * A finished Transfer out of Arc: what the receiver got (Circle's record:
 * amount - feeExecuted) and MeshPort's fee (what left the wallet in the burn
 * transaction, minus the amount burned). null when Circle doesn't know the
 * burn (a Gateway move, a network error) or hasn't attested it. Never throws.
 */
export function transferArrival(burnTxHash: string | undefined, wallet: string | undefined, token = 'USDC'): Promise<TransferArrival | null> {
  if (!burnTxHash || !wallet) return Promise.resolve(null)
  const key = burnTxHash.toLowerCase()
  let p = lookups.get(key)
  if (!p) {
    const dec = decimalsOf(token)
    p = (async () => {
      const [{ ARC_CHAIN_KEY }, { ARC_TOKENS }] = await Promise.all([import('./chainExplorers'), import('@/blockchain/chains')])
      const msg = await fetchIrisMessage(ARC_CHAIN_KEY, burnTxHash)
      if (msg?.status !== 'complete') return null
      const b = irisAmounts(msg, dec)
      if (!b) return null
      let meshportFee = 0
      const tokenAddress = (ARC_TOKENS as Record<string, { contract?: string }>)[token]?.contract
      if (tokenAddress) {
        try {
          const { arcRpcJson } = await import('./arc')
          const r = await arcRpcJson({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [burnTxHash] })
          const paid = paidFromReceipt(r?.result, wallet, tokenAddress, dec)
          if (paid != null && paid > b.amount) meshportFee = round(paid - b.amount, dec)
        } catch { /* the fee stays unknown (0); what arrived is still right */ }
      }
      return { arrived: round(b.amount - b.fee, dec), meshportFee }
    })().catch(() => null)
    p.then(v => { if (v == null) lookups.delete(key) })
    lookups.set(key, p)
  }
  return p
}

/** How much of `token` a transaction paid to `recipient` (its ERC-20 Transfer logs; a mint is one). Pure. */
export function receivedFromReceipt(receipt: any, recipient: string, tokenAddress: string, decimals: number): number | null {
  const logs: any[] = Array.isArray(receipt?.logs) ? receipt.logs : []
  const to = '0x' + recipient.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  let sum = BigInt(0)
  for (const l of logs) {
    if (String(l?.address ?? '').toLowerCase() !== tokenAddress.toLowerCase()) continue
    if (String(l?.topics?.[0] ?? '').toLowerCase() !== TRANSFER_TOPIC || String(l?.topics?.[2] ?? '').toLowerCase() !== to) continue
    try { sum += BigInt(l.data) } catch { /* not a value */ }
  }
  return sum > BigInt(0) ? Number(sum) / 10 ** decimals : null
}

/** What the delivery transaction on `destChain` paid the receiver in USDC. EVM chains only; never throws. */
async function deliveredOnChain(destChain?: string, destTxHash?: string, recipient?: string): Promise<number | null> {
  if (!destChain || !destTxHash || !recipient || !/^0x[0-9a-fA-F]{64}$/.test(destTxHash)) return null
  try {
    const key = destChain === 'Polygon_Amoy_Testnet' ? 'Polygon_Sepolia' : destChain
    const { EXTERNAL_CHAINS } = await import('@/blockchain/chains')
    const chain = EXTERNAL_CHAINS[key]
    if (!chain) return null
    const { getClient } = await import('@/blockchain/ProviderManager')
    const receipt = await getClient(key as never).getTransactionReceipt({ hash: destTxHash as `0x${string}` })
    return receivedFromReceipt(receipt, recipient, chain.usdc, chain.decimals)
  } catch {
    return null
  }
}

/**
 * transferArrival, else (USDC) what the delivery transaction paid: a Unified
 * Balance transfer has no CCTP record, and transfer-worker only gets to it
 * hours later (its job idles while no transfer is pending).
 */
export async function transferReceived(p: {
  txHash?: string; wallet?: string; token?: string
  destChain?: string; destTxHash?: string; recipient?: string
}): Promise<TransferArrival | null> {
  const token = p.token || 'USDC'
  const circle = await transferArrival(p.txHash, p.wallet, token)
  if (circle || token !== 'USDC') return circle
  const arrived = await deliveredOnChain(p.destChain, p.destTxHash, p.recipient)
  return arrived == null ? null : { arrived, meshportFee: 0 }
}

const bringLookups = new Map<string, Promise<number | null>>()

/**
 * A finished Bring into Arc: what landed (Circle's record: amount -
 * feeExecuted). null when Circle doesn't know the burn (a Unified Balance
 * move, a network error) or hasn't attested it. Never throws.
 */
export function bringArrival(srcChain: string | undefined, burnTxHash: string | undefined, token = 'USDC'): Promise<number | null> {
  if (!srcChain || !burnTxHash) return Promise.resolve(null)
  const key = `${srcChain}:${burnTxHash.toLowerCase()}`
  let p = bringLookups.get(key)
  if (!p) {
    const dec = decimalsOf(token)
    p = fetchIrisMessage(srcChain, burnTxHash).then(msg => {
      if (msg?.status !== 'complete') return null
      const b = irisAmounts(msg, dec)
      return b ? round(b.amount - b.fee, dec) : null
    }).catch(() => null)
    p.then(v => { if (v == null) bringLookups.delete(key) })
    bringLookups.set(key, p)
  }
  return p
}
