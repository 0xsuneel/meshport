// Merchant refunds - Business → payment → Refund.
//
// The merchant's own wallet sends the refund (the key signs here and never
// leaves the device), always to the payer's own wallet on the network the
// customer paid on - never a swap. One of three ways:
//   'chain'  from the merchant's USDC on the chain the customer paid on (the
//            money is still there): an EIP-3009 transferWithAuthorization to
//            the payer, signed here and submitted by MeshPort's relayer
//            (/api/bridge-relay), so no gas token is needed. The relayer only
//            sends it for a real, unrefunded payment from that wallet.
//   'arc'    on Arc through the MeshPortRefunds contract (written, tested and
//            deployed with Arc Studio): refund(paymentRef, customer, reason)
//            with the USDC as the transaction value. The contract takes one
//            refund per reference per merchant, so refund n of a payment uses
//            its own reference (refundRef: the id for n = 1, `${id}:${n}`
//            after) - a payment can be refunded several times.
//   'cctp'   from the merchant's Arc balance to the payer's wallet on the
//            chain they paid from, over Circle CCTP (16 Dec): for a payment
//            that came in over CCTP straight to Arc, or one already settled
//            to Arc, so nothing is left on that chain. The same Arc -> chain
//            path as Transfer (lib/fastCctp): approve + depositForBurn signed
//            here (never through the router, so the burn names the business),
//            at standard finality - Arc finalizes in under a second, so Circle
//            attests at once and charges no protocol fee - minted by Circle's
//            forwarder, or by MeshPort's relayer where the forwarder's mint
//            fails (transferMintPlan). The business pays the fee on top: it
//            burns refund + Circle's exact fee (refundFeeFromIris, no headroom -
//            CCTP mints any unused fee to the customer), so the customer gets
//            exactly the refund.
//            Removed on 8 Dec because refunds stalled where no one minted and
//            were recorded with the fee cap as the fee; the forwarder/relayer
//            plan and standard finality are what fix both.
// merchant-refund then reads the transaction from Arc, checks it against
// the payment and records it. All refunds of a payment together never go
// above the payment (checked here, by merchant-refund and in the database).
import { createPublicClient, createWalletClient, encodeFunctionData, keccak256, toBytes, parseGwei, type Chain, type Hash, type Hex } from 'viem'
import type { WalletAccount } from '@/wallet'
import { supabase, invokeLinked } from '@/lib/supabase'
import { pageAll, BUSINESS_ROWS_CAP } from './pageAll'
import { subscribeWithRetry } from '@/lib/chatService'
import { arcTransport } from '@/lib/arc'
import { ARC_CHAIN_INLINE } from '@/blockchain/chains'
import { describeFunctionsError } from '@/lib/describeFunctionsError'
import { refundRefText, MIN_REFUND } from '@/lib/refundTotals'
import { CCTP_DOMAINS, fetchCctpProgress } from '@/lib/cctpTracker'

export const REFUNDS_CONTRACT = '0x53e5c71290dc5147089b7b40679f3d6a164c8c2b' as `0x${string}`
export const REFUND_REASONS = ['Order cancelled', 'Wrong amount', 'Item unavailable', 'Paid twice', 'Other']

const ABI = [{
  type: 'function', name: 'refund', stateMutability: 'payable',
  inputs: [{ name: 'paymentRef', type: 'bytes32' }, { name: 'customer', type: 'address' }, { name: 'reason', type: 'string' }], outputs: [],
}, {
  type: 'function', name: 'isRefunded', stateMutability: 'view',
  inputs: [{ name: 'merchant', type: 'address' }, { name: 'paymentRef', type: 'bytes32' }], outputs: [{ type: 'bool' }],
}] as const
/** 'chain': from USDC on the network the customer paid on · 'arc': on Arc · 'cctp': from Arc to the network they paid on. */
export type RefundRoute = 'chain' | 'arc' | 'cctp'
export type MerchantRefund = { id: string; paymentId: string; amount: number; reason: string; txHash: string; createdAt: string; chain: string; route: 'contract' | 'cctp' | 'chain' }
const mapRefund = (r: any): MerchantRefund => ({ id: r.id, paymentId: r.payment_id ?? `rcpt_${r.receipt_id}`, amount: Number(r.amount), reason: r.reason ?? '',
  txHash: r.tx_hash, createdAt: r.created_at, chain: r.refund_chain ?? 'Arc_Testnet', route: r.route ?? 'contract' })

/** The on-chain reference for a payment's first refund (same as merchant-refund). */
export const paymentRef = (id: string) => keccak256(toBytes(id))
/** The on-chain reference for refund number `n` of a payment (same as merchant-refund). */
export const refundRef = (id: string, n: number) => keccak256(toBytes(refundRefText(id, n)))

export async function listMyRefunds(): Promise<MerchantRefund[]> {
  const { rows: data } = await pageAll<any>((a, b) => supabase.from('merchant_refunds').select('*')
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b), BUSINESS_ROWS_CAP)
  const out = (data ?? []).map(mapRefund)
  forgetRecorded(out.map(r => r.txHash))
  resumeUnsavedRefunds()
  return out
}

export function subscribeMyRefunds(onChange: () => void): () => void {
  return subscribeWithRetry(supabase, 'merchant-refunds', c => c
    .on('postgres_changes', { event: '*', schema: 'public', table: 'merchant_refunds' }, onChange),
    { onReconnect: onChange })
}

async function record(target: { paymentId?: string; receiptId?: string }, txHash: string, route: 'contract' | 'chain' | 'cctp', reason: string, amount?: number): Promise<MerchantRefund> {
  for (let i = 0; i < 6; i++) {
    // `amount` is what the customer gets; the server checks the transaction sends exactly that.
    const { data, error } = await invokeLinked('merchant-refund', { action: 'record', ...target, txHash, route, reason, amount })
    if (error) throw new Error(await describeFunctionsError(error, 'Could not record the refund'))
    if (data?.refund) return mapRefund(data.refund)
    if (!data?.pending) throw new Error(data?.error || 'Could not record the refund')
    await new Promise(r => setTimeout(r, 2000))
  }
  throw new Error(REFUND_SENT_SAVING)
}

/** Shown when a refund went out but isn't saved yet: it keeps being saved, and can't be sent again meanwhile. */
export const REFUND_SENT_SAVING = 'Refund sent - it will show here in a moment'

// ── Refunds sent but not saved yet ─────────────────────────────────────────
// Once a refund transaction is out, the money has left. If merchant-refund
// can't save it yet (the chain can't be read, the network drops), the
// payment must not look refundable again: a second Confirm would pay the
// customer twice (the relayer and the contract only see saved refunds).
// Every sent refund is kept here (and in this browser's storage, so a reload
// keeps it) until merchant-refund has it, is saved again in the background,
// and counts as refunded on this device meanwhile.
type UnsavedRefund = { key: string; target: { paymentId?: string; receiptId?: string }; txHash: string; route: 'contract' | 'chain' | 'cctp'; reason: string; amount: number; at: number }
const UNSAVED_STORE = 'meshport:unsaved-refunds:v1'
const UNSAVED_KEEP_MS = 24 * 3600_000
const unsaved = new Map<string, UnsavedRefund>()
let unsavedLoaded = false
const storage = (): Storage | null => { try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null } }
function loadUnsaved() {
  if (unsavedLoaded) return
  unsavedLoaded = true
  try {
    const list = JSON.parse(storage()?.getItem(UNSAVED_STORE) ?? '[]') as UnsavedRefund[]
    for (const u of Array.isArray(list) ? list : []) if (u?.txHash && Date.now() - Number(u.at) < UNSAVED_KEEP_MS) unsaved.set(u.txHash.toLowerCase(), u)
  } catch { /* nothing kept */ }
}
function persistUnsaved() {
  try { storage()?.setItem(UNSAVED_STORE, JSON.stringify([...unsaved.values()])) } catch { /* memory only */ }
}
function keepUnsaved(u: UnsavedRefund) { loadUnsaved(); unsaved.set(u.txHash.toLowerCase(), u); persistUnsaved() }
function dropUnsaved(txHash: string) { loadUnsaved(); if (unsaved.delete(txHash.toLowerCase())) persistUnsaved() }
function forgetRecorded(txHashes: string[]) { loadUnsaved(); let changed = false; for (const h of txHashes) if (h && unsaved.delete(h.toLowerCase())) changed = true; if (changed) persistUnsaved() }
/** What this device has sent on a payment that merchant-refund hasn't saved yet (any route). */
export function unrecordedRefund(paymentId: string): number {
  loadUnsaved()
  let sum = 0
  for (const u of unsaved.values()) if (u.key === paymentId && Date.now() - u.at < UNSAVED_KEEP_MS) sum += u.amount
  return sum
}
/** Same as unrecordedRefund (kept for refunds from Arc). */
export const unrecordedArcRefund = unrecordedRefund
// merchant-refund's own refusals: this transaction can never be saved as a
// refund of this payment (or already is one), so it isn't kept. Anything else
// (a network error, a sign-in that lapsed, the chain not readable yet) may
// still be saved, so the refund stays kept and counted as sent.
const refused = (msg: string) => /failed on-chain|not a refund of|already recorded|fully refunded|larger than the payment|more than what's left|must be at least|this transaction refunds|sent before the payment|more than one (transfer|burn)|blocked by USDC|payment not found|came in on|not available|no wallet to refund|paid from a contract/i.test(msg)
const transient = (msg: string) => !refused(msg)
const saving = new Set<string>()
/** Saves a sent refund, retrying while merchant-refund says "not yet" (up to `forMs`); it stays kept if not saved by then. */
async function saveSent(u: UnsavedRefund, forMs: number): Promise<MerchantRefund> {
  const until = Date.now() + forMs
  for (;;) {
    try {
      const r = await record(u.target, u.txHash, u.route, u.reason, u.amount)
      dropUnsaved(u.txHash)
      return r
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      // Refused outright (it doesn't match the payment, or failed on-chain): nothing left to save.
      if (!transient(msg)) { dropUnsaved(u.txHash); throw e }
      if (Date.now() > until) throw e
      await new Promise(r => setTimeout(r, 5000))
    }
  }
}
/** Starts saving every refund this device sent that isn't saved yet (called when refunds are listed). */
export function resumeUnsavedRefunds() {
  loadUnsaved()
  for (const u of [...unsaved.values()]) {
    if (Date.now() - u.at >= UNSAVED_KEEP_MS) { dropUnsaved(u.txHash); continue }
    if (saving.has(u.txHash)) continue
    saving.add(u.txHash)
    void saveSent(u, 5 * 60_000).catch(() => {}).finally(() => saving.delete(u.txHash))
  }
}
/** Keeps a refund that is out, then saves it (a few minutes of retries here, then in the background). */
async function recordSent(target: { paymentId?: string; receiptId?: string }, txHash: string, route: UnsavedRefund['route'], reason: string, amount: number): Promise<MerchantRefund> {
  const u: UnsavedRefund = { key: target.paymentId ?? `rcpt_${target.receiptId}`, target, txHash, route, reason, amount, at: Date.now() }
  keepUnsaved(u)
  saving.add(txHash)
  let later = false
  try { return await saveSent(u, route === 'cctp' ? 5 * 60_000 : 0) }
  catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    later = transient(msg)
    throw later ? new Error(REFUND_SENT_SAVING) : e
  } finally {
    saving.delete(txHash)
    // Not saved yet: keep trying in the background (and on the next visit).
    if (later) resumeUnsavedRefunds()
  }
}

/** A payment on another network goes back on that network: from the USDC there, or from Arc by CCTP. */
export const REFUND_ON_ITS_NETWORK = 'Refunds go back to the customer on the network they paid on'

/** Shown when a refund was broadcast but isn't confirmed yet (it's recorded once it lands). */
export const REFUND_STILL_CONFIRMING = 'Refund sent - still confirming on-chain. Check again in a minute.'

// Arc's fee floor: a tx under 20 gwei max fee is dropped by the mempool.
const ARC_MIN_FEE = parseGwei('20')

type FeeReader = {
  getBlock: (args: { blockTag: 'latest' }) => Promise<{ [k: string]: unknown }>
  getGasPrice: () => Promise<bigint>
}
/** maxFeePerGas for Arc: twice the latest base fee (or the node's gas price), never under 20 gwei. */
async function arcFees(publicClient: FeeReader): Promise<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  const [block, gasPrice] = await Promise.all([
    publicClient.getBlock({ blockTag: 'latest' }).catch(() => null),
    publicClient.getGasPrice().catch(() => null),
  ])
  const base = typeof block?.baseFeePerGas === 'bigint' ? block.baseFeePerGas : null
  let maxFee = ARC_MIN_FEE
  if (base != null && base * 2n > maxFee) maxFee = base * 2n
  if (gasPrice != null && gasPrice > maxFee) maxFee = gasPrice
  const tip = parseGwei('1')
  return { maxFeePerGas: maxFee, maxPriorityFeePerGas: tip < maxFee ? tip : maxFee }
}

/**
 * Sends one Arc transaction and waits for it (up to 2 minutes). If it hasn't
 * landed by then it may still: `onLate` runs if it confirms later (so the
 * refund is still recorded) and this throws REFUND_STILL_CONFIRMING - never
 * "failed" for a transaction that may yet succeed.
 */
async function sendArcTx(account: WalletAccount, to: Hex, data: Hex, value = 0n, onLate?: (hash: Hash) => void, onSent?: (hash: Hash) => void) {
  const publicClient = createPublicClient({ transport: arcTransport({ retryCount: 3, timeout: 30000 }), pollingInterval: 1000 })
  const walletClient = createWalletClient({ account, chain: ARC_CHAIN_INLINE as unknown as Chain, transport: arcTransport() })
  const [nonce, gas, fees] = await Promise.all([
    publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' }),
    publicClient.estimateGas({ account: account.address, to, data, value }),
    arcFees(publicClient),
  ])
  const hash: Hash = await walletClient.sendTransaction({
    to, data, value, nonce, gas: (gas * 130n) / 100n,
    ...fees, chain: ARC_CHAIN_INLINE,
  } as unknown as Parameters<typeof walletClient.sendTransaction>[0])
  onSent?.(hash)
  let receipt: Awaited<ReturnType<typeof publicClient.waitForTransactionReceipt>> | null = null
  try {
    receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 })
  } catch {
    // Not seen yet: keep watching in the background, and record it if it lands.
    if (onLate) {
      void publicClient.waitForTransactionReceipt({ hash, timeout: 15 * 60_000 })
        .then(r => { if (r.status === 'success') onLate(hash) }).catch(() => {})
    }
    throw new Error(REFUND_STILL_CONFIRMING)
  }
  if (receipt.status !== 'success') { dropUnsaved(hash); throw new Error('The refund transaction failed on-chain') }
  return hash
}

/** Highest refund number per payment (same cap as merchant-refund). */
const MAX_REFUNDS = 200

type RefundReader = { readContract: (args: any) => Promise<unknown> }
/**
 * The first refund number whose reference this merchant hasn't used on the
 * contract yet. Read from the chain (not the database), so a refund that is
 * still being recorded is never reused.
 */
export async function nextRefundNo(client: RefundReader, merchant: string, id: string): Promise<number> {
  for (let n = 1; n <= MAX_REFUNDS; n++) {
    const used = await client.readContract({ address: REFUNDS_CONTRACT, abi: ABI, functionName: 'isRefunded', args: [merchant as Hex, refundRef(id, n)] })
    if (!used) return n
  }
  throw new Error('This payment has too many refunds')
}

/** Sends the refund from the merchant's wallet and records it. */
export async function refundPayment(p: {
  /** An order payment's id, or "rcpt_<id>" for a payment on another chain without an order. */
  paymentId: string; customer: string; amount: number; reason: string; signer: WalletAccount
  route?: RefundRoute; chain?: string
  /** What can still go back on this payment (amount minus its refunds so far). */
  remaining?: number
}): Promise<MerchantRefund> {
  if (!(p.amount > 0)) throw new Error('Nothing to refund')
  if (p.amount + 1e-9 < MIN_REFUND) throw new Error(`A refund must be at least $${MIN_REFUND.toFixed(2)}`)
  const remaining = p.remaining == null ? null : Math.max(0, p.remaining - unrecordedRefund(p.paymentId))
  if (remaining != null && p.amount > remaining + 1e-9) throw new Error(`You can refund up to $${remaining.toFixed(2)} more on this payment`)
  // A payment on another network goes back on that network, never on Arc.
  const offArc = !!p.chain && p.chain !== 'Arc_Testnet'
  if (offArc && p.route !== 'chain' && p.route !== 'cctp') throw new Error(REFUND_ON_ITS_NETWORK)
  if (!offArc && (p.route === 'chain' || p.route === 'cctp')) throw new Error('This payment came in on Arc - refund it on Arc')
  if (p.route === 'cctp' && !canRefundFromArc(p.chain)) throw new Error(`Refunds from Arc to ${p.chain} aren't available - refund from your USDC there`)
  const target = p.paymentId.startsWith('rcpt_') ? { receiptId: p.paymentId.slice(5) } : { paymentId: p.paymentId }
  const refId = target.receiptId ?? target.paymentId!
  const account = p.signer
  const publicClient = createPublicClient({ transport: arcTransport({ retryCount: 3, timeout: 30000 }), pollingInterval: 250 })
  const balance = await publicClient.getBalance({ address: account.address }) // 18 decimals
  const reason = p.reason.slice(0, 140)
  // A transfer to a blocklisted address reverts and still costs gas.
  const { isUsdcBlocked, BLOCKED_TEXT } = await import('@/lib/usdcBlocklist')
  const toChain = offArc ? p.chain! : 'Arc_Testnet'
  if (await isUsdcBlocked(p.customer, toChain)) throw new Error(BLOCKED_TEXT)

  if (p.route === 'cctp') return refundFromArc({ ...p, chain: p.chain!, reason, target, account, arcWei: balance })

  if (offArc) {
    const hash = await transferOnChain({ chain: p.chain!, account, to: p.customer as Hex, amount: p.amount, target })
    void import('@/blockchain/BlockchainManager').then(m => m.notifyExternalBalanceChanged(p.chain!, account.address, { spent: p.amount })).catch(() => {})
    return recordSent(target, hash, 'chain', reason, p.amount)
  }

  const value = BigInt(Math.round(p.amount * 1e6)) * 10n ** 12n // Arc native USDC has 18 decimals
  if (balance < value) throw new Error('Not enough USDC on Arc for this refund')
  // The next unused reference for this payment on the contract (refund 1, 2, …).
  const n = await nextRefundNo(publicClient, account.address, refId)
  const data = encodeFunctionData({ abi: ABI, functionName: 'refund', args: [refundRef(refId, n), p.customer as Hex, reason] })
  const keep = (h: string) => keepUnsaved({ key: target.paymentId ?? `rcpt_${target.receiptId}`, target, txHash: h, route: 'contract', reason, amount: p.amount, at: Date.now() })
  const hash = await sendArcTx(account, REFUNDS_CONTRACT, data, value, h => { void recordSent(target, h, 'contract', reason, p.amount).catch(() => {}) }, keep).catch((e: Error) => {
    throw new Error(/AlreadyRefunded/i.test(e.message) ? 'Another refund of this payment just went through - check it and try again' : /insufficient/i.test(e.message) ? 'Not enough USDC on Arc for this refund' : e.message)
  })
  return recordSent(target, hash, 'contract', reason, p.amount)
}

// ── Who can be refunded ───────────────────────────────────────────────────
// Only a payment sent straight from a person's own wallet can go back to
// that address: an exchange, a bridge, a Safe or any other contract may not
// belong to the customer on the refund chain (or can't receive at all).
// Checked on the chain it was paid on: a wallet has no contract code (or only
// an EIP-7702 delegation, 0xef0100…); bridge mints come from the zero address.
export type SenderCheck = { refundable: boolean; reason?: string }
const senderCache = new Map<string, SenderCheck>()

async function codeAt(chain: string, address: string): Promise<string | null> {
  const body = { jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [address, 'latest'] }
  if (chain === 'Arc_Testnet') {
    const { arcRpcJson } = await import('@/lib/arc')
    const j = await arcRpcJson(body).catch(() => null)
    return typeof j?.result === 'string' ? j.result : null
  }
  const { EXTERNAL_CHAINS } = await import('@/blockchain/chains')
  for (const url of EXTERNAL_CHAINS[chain]?.rpcs ?? []) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) })
      const j = await r.json()
      if (typeof j?.result === 'string') return j.result
    } catch { /* next RPC */ }
  }
  return null
}

export async function checkRefundableSender(chain: string, from: string): Promise<SenderCheck> {
  const key = `${chain}:${from.toLowerCase()}`
  const hit = senderCache.get(key)
  if (hit) return hit
  let out: SenderCheck
  if (!/^0x[0-9a-fA-F]{40}$/.test(from) || /^0x0{40}$/i.test(from)) {
    out = { refundable: false, reason: 'Paid through a bridge, so there is no wallet to send a refund back to.' }
  } else {
    const { KNOWN_INTERNAL_CONTRACTS } = await import('@/lib/onchainReceivedActivity')
    const code = KNOWN_INTERNAL_CONTRACTS.has(from.toLowerCase()) ? 'contract' : await codeAt(chain, from)
    const { isUsdcBlocked, BLOCKED_TEXT } = await import('@/lib/usdcBlocklist')
    out = code === null ? { refundable: false, reason: "Couldn't check who sent this payment. Try again in a moment." }
      : !(code === '0x' || code.toLowerCase().startsWith('0xef0100'))
        ? { refundable: false, reason: 'Paid from a contract (an exchange, bridge or smart account), so it can’t be refunded automatically. Contact the customer.' }
      : await isUsdcBlocked(from, chain) ? { refundable: false, reason: `Paid from a blocked address. ${BLOCKED_TEXT}` }
      : { refundable: true }
  }
  if (out.refundable || out.reason?.startsWith('Paid')) senderCache.set(key, out)
  return out
}

// ── Refund from the payment's own chain ──────────────────────────────────
const USDC_ABI = [
  { type: 'function', name: 'name', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'version', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transferWithAuthorization', stateMutability: 'nonpayable', outputs: [], inputs: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
    { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] },
] as const

/** USDC the merchant still holds on that chain (6 dp), or null when unreadable. */
export async function chainUsdcBalance(chain: string, wallet: string): Promise<number | null> {
  try {
    const { readExternalChainBalance } = await import('@/blockchain/BlockchainManager')
    return await readExternalChainBalance(chain as never, wallet)
  } catch { return null }
}

async function transferOnChain(p: { chain: string; account: WalletAccount; to: Hex; amount: number; target: { paymentId?: string; receiptId?: string } }): Promise<Hash> {
  const { EXTERNAL_CHAINS } = await import('@/blockchain/chains')
  const cfg = EXTERNAL_CHAINS[p.chain]
  if (!cfg || typeof cfg.chainId !== 'number') throw new Error('Refunds on this chain are not available')
  const { http, parseSignature, toHex } = await import('@/lib/viemLazy')
  const usdc = cfg.usdc as Hex
  const value = BigInt(Math.round(p.amount * 1e6))
  // Name/version for the EIP-712 domain and the balance, from the chain itself.
  let read: any = null
  for (const url of cfg.rpcs) {
    try {
      const c: any = createPublicClient({ transport: http(url, { timeout: 8000 }) })
      const [name, version, bal] = await Promise.all([
        c.readContract({ address: usdc, abi: USDC_ABI, functionName: 'name' }),
        c.readContract({ address: usdc, abi: USDC_ABI, functionName: 'version' }),
        c.readContract({ address: usdc, abi: USDC_ABI, functionName: 'balanceOf', args: [p.account.address] }),
      ])
      read = { name, version, bal }; break
    } catch { /* next RPC */ }
  }
  if (!read) throw new Error('Could not reach this chain - try again')
  if ((read.bal as bigint) < value) throw new Error('Not enough USDC left on this chain (it may already be settled to Arc)')

  const nonce = toHex(crypto.getRandomValues(new Uint8Array(32)))
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 60 * 60)
  const signature = await p.account.signTypedData({
    domain: { name: read.name, version: read.version, chainId: cfg.chainId, verifyingContract: usdc },
    types: { TransferWithAuthorization: [
      { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
      { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
    ] },
    primaryType: 'TransferWithAuthorization',
    message: { from: p.account.address, to: p.to, value, validAfter: 0n, validBefore, nonce },
  })
  const sig = parseSignature(signature)
  const data = encodeFunctionData({ abi: USDC_ABI, functionName: 'transferWithAuthorization',
    args: [p.account.address, p.to, value, 0n, validBefore, nonce, Number(sig.v ?? BigInt(27 + (sig.yParity ?? 0))), sig.r, sig.s] })

  const { authApiHeaders } = await import('@/lib/supabase')
  const r = await fetch('/api/bridge-relay', { method: 'POST', headers: await authApiHeaders(),
    body: JSON.stringify({ action: 'call', chain: p.chain, to: usdc, data, refundFor: p.target }) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.txHash) throw new Error(j.error || 'Could not send the refund')
  return j.txHash as Hash
}

// ── Refund from Arc to the payment's chain (CCTP) ────────────────────────
// Standard finality from Arc: Arc finalizes on commit, so Circle attests the
// burn as soon as its block exists (Arc docs, CCTP bridging: outbound) and
// charges no protocol fee - only the forwarder's fee when Circle mints.
const ARC_GAS_MARGIN_WEI = 50_000_000_000_000_000n // $0.05 of Arc gas (approve + burn)

/** Can a payment on `chain` be refunded from the Arc balance over CCTP? EVM chains with a CCTP domain. */
export function canRefundFromArc(chain: string | null | undefined): boolean {
  if (!chain || chain === 'Arc_Testnet' || /^Solana/.test(chain)) return false
  return CCTP_DOMAINS[chain] !== undefined
}

/**
 * What a refund of `amount` (USDC units) burns on Arc: the refund plus
 * Circle's fee cap, so the customer receives the refund in full. Pure.
 */
export function arcRefundBurn(amount: bigint, maxFee: bigint): bigint {
  if (amount <= 0n) throw new Error('Nothing to refund')
  if (maxFee < 0n) throw new Error('Bad fee')
  return amount + maxFee
}

export type ArcRefundQuote = {
  /** USDC (6 dp) the customer receives - the refund. */
  amount: number
  /** Circle's fee, paid on top by the business (USDC); 0 where MeshPort's relayer mints. */
  fee: number
  /** Arc gas for the approval and the burn (USDC), roughly. */
  gas: number
  /** Taken from the Arc balance in all: amount + fee (+ gas). */
  total: number
  /** Circle's forwarder mints on the customer's chain (else MeshPort's relayer). */
  useForwarder: boolean
  destMintGas: bigint
  maxFeeUnits: bigint
}

type IrisFeeRow = { finalityThreshold: number; minimumFee: number; forwardFee?: { low?: number; med?: number; high?: number } }

/**
 * Circle's fee for a refund of `amount` (USDC units) at standard finality,
 * exactly - no headroom - so the refund burns refund + fee and the customer
 * gets the refund, not a cent more or less. Whatever of maxFee Circle doesn't
 * charge is minted to the recipient (16 Dec: a $5 refund to Ethereum burned
 * $5.001 with a $0.001 cap, Circle charged nothing, the customer got $5.001).
 *   - the protocol fee: standard finality from Arc is free (minimumFee 0);
 *     if Circle ever sets one, its bps of the amount, rounded up.
 *   - Circle's forwarder: it spends all of maxFee left after the protocol fee
 *     (Circle docs, Forwarding Service "Fees and execution"), so its quote
 *     ('med', Circle's recommended level) is exactly what it takes.
 *   - MeshPort's relayer mints: no fee.
 * Null when Circle's table has no standard row (or no forwarder quote). Pure.
 */
export function refundFeeFromIris(rows: IrisFeeRow[] | null, amount: bigint, forward: boolean, onChainMin = 0n): bigint | null {
  if (!Array.isArray(rows)) return null
  const row = rows.find(r => r.finalityThreshold === 2000) ?? rows.find(r => r.finalityThreshold >= 2000)
  if (!row || typeof row.minimumFee !== 'number' || row.minimumFee < 0) return null
  const bpsX100 = BigInt(Math.ceil(row.minimumFee * 100))
  // TokenMessengerV2's own minimum for a standard transfer (0 on Arc today) wins if higher.
  const fromTable = (amount * bpsX100 + 999_999n) / 1_000_000n
  const protocol = onChainMin > fromTable ? onChainMin : fromTable
  if (!forward) return protocol
  const fwd = row.forwardFee?.med ?? row.forwardFee?.high
  if (typeof fwd !== 'number' || !(fwd >= 0)) return null
  return protocol + BigInt(Math.ceil(fwd))
}

/**
 * Circle's fee for sending `amount` from Arc to `chain`, read just before
 * the refund (fees move with the destination's gas). Throws when Circle's
 * fee table can't be read - a refund never burns on a guessed fee.
 */
export async function quoteArcRefund(p: { chain: string; amount: number; owner: string }): Promise<ArcRefundQuote> {
  if (!canRefundFromArc(p.chain)) throw new Error(`Refunds from Arc to ${p.chain} aren't available`)
  const { transferMintPlan, irisFeeRows, rpc, TOKEN_MESSENGER_V2 } = await import('@/lib/fastCctp')
  const plan = await transferMintPlan(p.chain)
  const units = BigInt(Math.round(p.amount * 1e6))
  const [rows, gasPriceHex, minHex] = await Promise.all([
    irisFeeRows(p.chain, plan.forward),
    rpc('eth_gasPrice', []).catch(() => null),
    // getMinFeeAmount(amount): TokenMessengerV2's minimum fee for a standard transfer.
    rpc('eth_call', [{ to: TOKEN_MESSENGER_V2, data: '0x516990e3' + units.toString(16).padStart(64, '0') }, 'latest']).catch(() => null),
  ])
  const onChainMin = typeof minHex === 'string' && /^0x[0-9a-f]{1,64}$/i.test(minHex) ? BigInt(minHex) : 0n
  const maxFee = refundFeeFromIris(rows, units, plan.forward, onChainMin)
  if (maxFee === null) throw new Error("Couldn't get Circle's fee for this refund right now. Nothing was sent - try again in a moment.")
  const gasPrice = gasPriceHex ? BigInt(gasPriceHex) : 20_000_000_000n
  const gas = Number(260_000n * gasPrice) / 1e18
  const fee = Number(maxFee) / 1e6
  return { amount: p.amount, fee, gas, total: p.amount + fee + gas, useForwarder: plan.forward, destMintGas: plan.destMintGas, maxFeeUnits: maxFee }
}

/** Where a refund sent from Arc is: on its way, or delivered to the customer's chain. Null when Circle can't say right now. */
export async function arcRefundDelivery(burnTxHash: string): Promise<'arriving' | 'delivered' | null> {
  const progress = await fetchCctpProgress('Arc_Testnet', burnTxHash).catch(() => null)
  if (!progress) return null
  return progress.stage === 'done' ? 'delivered' : progress.stage === 'error' ? null : 'arriving'
}

async function refundFromArc(p: {
  chain: string; customer: string; amount: number; reason: string; account: WalletAccount; arcWei: bigint
  target: { paymentId?: string; receiptId?: string }
}): Promise<MerchantRefund> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(p.customer) || /^0x0{40}$/i.test(p.customer)) throw new Error('This payment has no wallet to refund to')
  const quote = await quoteArcRefund({ chain: p.chain, amount: p.amount, owner: p.account.address })
  const amountUnits = BigInt(Math.round(p.amount * 1e6))
  const burn = arcRefundBurn(amountUnits, quote.maxFeeUnits)
  // Arc's native USDC has 18 decimals; the ERC-20 view (what is burned) has 6.
  if (p.arcWei < burn * 10n ** 12n + ARC_GAS_MARGIN_WEI) {
    throw new Error(`Not enough USDC on Arc: this refund needs about $${(Number(burn) / 1e6 + 0.05).toFixed(2)} with Circle's fee`)
  }
  const { fastCctpTransfer, FastCctpError } = await import('@/lib/fastCctp')
  let burnHash: string | null = null
  let recorded: Promise<MerchantRefund> | null = null
  // Recorded the moment the burn is out, so the payment can't be refunded
  // twice. Until merchant-refund has it, this device counts it as refunded.
  const onBurn = (h: string) => {
    if (burnHash) return
    burnHash = h
    recorded = recordSent(p.target, h, 'cctp', p.reason, p.amount)
    recorded.catch(() => {})
  }
  try {
    await fastCctpTransfer({
      account: p.account, destination: p.chain, recipient: p.customer,
      amount: (Number(burn) / 1e6).toFixed(6), maxFee: (Number(quote.maxFeeUnits) / 1e6).toFixed(6),
      speed: 'SLOW', useForwarder: quote.useForwarder, destMintGas: quote.destMintGas, direct: true,
      attestationTimeoutMs: 3 * 60_000,
      onStep: (step, payload) => { if (step === 'burn' && payload.values.txHash) onBurn(payload.values.txHash) },
      onBurnSent: onBurn,
    })
  } catch (e) {
    // Before the burn: nothing moved. After it, the refund is out and is
    // delivered on its own (Circle's forwarder, or MeshPort's relayer).
    if (!burnHash) throw e
    if (!(e instanceof FastCctpError && e.kind === 'settling')) console.warn('[refund] delivery not confirmed yet:', e)
  }
  return recorded!
}

