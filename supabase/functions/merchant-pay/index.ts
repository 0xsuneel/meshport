// supabase/functions/merchant-pay/index.ts
//
// Merchant payment requests - the only place a request's status changes.
//
//   POST { action: 'get',    code }                 public: what the pay page shows
//   POST { action: 'submit', code, chain, txHash, orderNumber?, amount? }
//                                                   a customer's payment tx → verified on-chain,
//                                                   confirmed against the order number + amount
//   POST { action: 'verify', code, chain, txHash }  same, called by the merchant (paste a tx)
//   POST { action: 'cancel', code }                 merchant only, while nothing is paid
//   POST { action: 'watch' }                        cron, once a minute (service role): watches for
//                                                   ~55s - direct deposits → orders, receipts
//   POST { action: 'nudge', chain }                 business app: scan one chain now
//   POST { action: 'assign', depositId, code }      merchant picks the order for a deposit
//   POST { action: 'dismiss', depositId }           merchant: not an order payment
//   POST { action: 'complete', code, note? }        merchant marks an order completed (settled another way)
//   POST { action: 'reopen', code }                 merchant: a cancelled / expired order is open again
//                                                   (money paid after the cancel counts towards it)
//
// Nothing is trusted from the client except "look at this transaction":
// the receipt is fetched from the chain, the USDC Transfer to the merchant's
// wallet is read from its logs, and one chain tx can only ever count once
// per merchant (merchant_payments unique source_chain + tx_hash + merchant_wallet).
// Other chains are credited only once the block is CONFIRMATIONS deep.
//
// Routes:
//   Arc_Testnet                → paid immediately (direct Arc transfer, no UB)
//   a Unified Balance chain    → "processing": the USDC sits at the merchant's
//                                address on that chain until the merchant's
//                                auto-collect moves it to Arc with the existing
//                                UB claim; the ub_claim_intents trigger then
//                                marks it paid (see the migration).

import { checkoutPaid, CHECKOUT_PAID_TOPIC } from './checkout.ts'
import { cctpToArc, TOKEN_MESSENGER_V2, TOKEN_MESSENGERS_WITH_FEES } from './cctpDirect.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { handleOptionsFor, jsonFor } from '../_shared/cors.ts'
import { isCronOrLegacyServiceCaller } from '../_shared/cronAuth.ts'
import { isKnownInternalContract } from '../_shared/knownInternalContracts.ts'
import { jsonRows, viaSql } from './directDb.ts'

const DRPC_KEY = Deno.env.get('DRPC_KEY') ?? ''
const ARC_RPCS = [
  ...((Deno.env.get('ARC_RPC_URL') ?? '').trim() ? [(Deno.env.get('ARC_RPC_URL') ?? '').trim()] : []),
  ...(DRPC_KEY ? [`https://lb.drpc.live/arc-testnet/${DRPC_KEY}`] : []),
  'https://rpc.testnet.arc.io',
  'https://rpc.blockdaemon.testnet.arc.io',
  'https://rpc.drpc.testnet.arc.io',
  'https://rpc.quicknode.testnet.arc.io',
]
const d = (net: string) => (DRPC_KEY ? [`https://lb.drpc.live/${net}/${DRPC_KEY}`] : [])

// Chains a customer can pay on. Arc = direct; the rest are other chains with
// a known chain id + USDC contract (same values the app uses in
// src/blockchain/chains.ts). Nothing here is guessed. route 'ub' just means
// "another chain" (stored as method external_ub); merchants collect them to
// Arc over CCTP with Claim All.
type ChainDef = { label: string; chainId: number; usdc: string; rpcs: string[]; route: 'direct' | 'ub' }
export const PAY_CHAINS: Record<string, ChainDef> = {
  Arc_Testnet:      { label: 'Arc',       chainId: 5042002,  usdc: '0x3600000000000000000000000000000000000000', rpcs: ARC_RPCS, route: 'direct' },
  Ethereum_Sepolia: { label: 'Ethereum',  chainId: 11155111, usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', rpcs: [...d('sepolia'), 'https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'], route: 'ub' },
  Base_Sepolia:     { label: 'Base',      chainId: 84532,    usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', rpcs: [...d('base-sepolia'), 'https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'], route: 'ub' },
  Arbitrum_Sepolia: { label: 'Arbitrum',  chainId: 421614,   usdc: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', rpcs: [...d('arbitrum-sepolia'), 'https://arbitrum-sepolia-rpc.publicnode.com', 'https://sepolia-rollup.arbitrum.io/rpc'], route: 'ub' },
  Optimism_Sepolia: { label: 'Optimism',  chainId: 11155420, usdc: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7', rpcs: [...d('optimism-sepolia'), 'https://optimism-sepolia-rpc.publicnode.com', 'https://sepolia.optimism.io'], route: 'ub' },
  Polygon_Sepolia:  { label: 'Polygon',   chainId: 80002,    usdc: '0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582', rpcs: [...d('polygon-amoy'), 'https://polygon-amoy-bor-rpc.publicnode.com'], route: 'ub' },
  Avalanche_Fuji:   { label: 'Avalanche', chainId: 43113,    usdc: '0x5425890298aed601595a70AB815c96711a31Bc65', rpcs: [...d('avalanche-fuji'), 'https://api.avax-test.network/ext/bc/C/rpc', 'https://avalanche-fuji-c-chain-rpc.publicnode.com'], route: 'ub' },
  HyperEVM_Testnet: { label: 'HyperEVM',  chainId: 998,      usdc: '0x2B3370eE501B4a559b57D449569354196457D8Ab', rpcs: [...d('hyperliquid-testnet'), 'https://hyperliquid-testnet.drpc.org', 'https://998.rpc.thirdweb.com', 'https://rpc.hyperliquid-testnet.xyz/evm', 'https://rpcs.chain.link/hyperevm/testnet'], route: 'ub' },
  Sei_Testnet:      { label: 'Sei',       chainId: 1328,     usdc: '0x4fCF1784B31630811181f670Aea7A7bEF803eaED', rpcs: [...d('sei-testnet'), 'https://evm-rpc-testnet.sei-apis.com'], route: 'ub' },
  Unichain_Sepolia: { label: 'Unichain',  chainId: 1301,     usdc: '0x31d0220469e10c4E71834a79b1f276d740d3768F', rpcs: [...d('unichain-sepolia'), 'https://sepolia.unichain.org'], route: 'ub' },
  // MeshPort bridge-router (CCTP) chains - values copied from src/blockchain/chains.ts.
  Sonic_Testnet: { label: 'Sonic', chainId: 14601, usdc: '0x0BA304580ee7c9a980CF72e55f5Ed2E9fd30Bc51', rpcs: ['https://rpc.testnet.soniclabs.com', 'https://sonic-testnet.rpc.thirdweb.com'], route: 'ub' },
  World_Chain_Sepolia: { label: 'World Chain', chainId: 4801, usdc: '0x66145f38cBAC35Ca6F1Dfb4914dF98F1614aeA88', rpcs: ['https://worldchain-sepolia.g.alchemy.com/public', 'https://worldchain-sepolia.rpc.thirdweb.com'], route: 'ub' },
  Linea_Sepolia: { label: 'Linea', chainId: 59141, usdc: '0xFEce4462D57bD51A6A552365A011b95f0E16d9B7', rpcs: ['https://rpc.sepolia.linea.build'], route: 'ub' },
  Ink_Testnet: { label: 'Ink', chainId: 763373, usdc: '0xFabab97dCE620294D2B0b0e46C68964e326300Ac', rpcs: ['https://rpc-gel-sepolia.inkonchain.com', 'https://rpc-qnd-sepolia.inkonchain.com'], route: 'ub' },
  Monad_Testnet: { label: 'Monad', chainId: 10143, usdc: '0x534b2f3A21130d7a60830c2Df862319e593943A3', rpcs: ['https://testnet-rpc.monad.xyz'], route: 'ub' },
  Morph_Testnet: { label: 'Morph', chainId: 2910, usdc: '0x7433b41C6c5e1d58D4Da99483609520255ab661B', rpcs: ['https://rpc-hoodi.morphl2.io'], route: 'ub' },
  Pharos_Testnet: { label: 'Pharos', chainId: 688689, usdc: '0xcfC8330f4BCAB529c625D12781b1C19466A9Fc8B', rpcs: ['https://atlantic.dplabs-internal.com'], route: 'ub' },
  Plume_Testnet: { label: 'Plume', chainId: 98867, usdc: '0xcB5f30e335672893c7eb944B374c196392C19D18', rpcs: ['https://testnet-rpc.plume.org'], route: 'ub' },
  Codex_Testnet: { label: 'Codex', chainId: 812242, usdc: '0x6d7f141b6819C2c9CC2f818e6ad549E7Ca090F8f', rpcs: ['https://rpc.codex-stg.xyz'], route: 'ub' },
  Injective_Testnet: { label: 'Injective', chainId: 1439, usdc: '0x0C382e685bbeeFE5d3d9C29e29E341fEE8E84C5d', rpcs: ['https://k8s.testnet.json-rpc.injective.network'], route: 'ub' },
  XDC_Apothem: { label: 'XDC', chainId: 51, usdc: '0xb5AB69F7bBada22B28e79C8FFAECe55eF1c771D4', rpcs: ['https://rpc.apothem.network', 'https://erpc.apothem.network'], route: 'ub' },
}

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

// Blocks a payment must be under the chain head before it's credited (reorg
// safety). Arc has deterministic finality: a block is final when produced.
// The receipt, the "Payment received" pop-up, the voice alert and the phone
// push all wait on this, so it is sized like a UPI sound box - announced as
// soon as the payment is in a block: rollups (one sequencer, no reorgs in
// practice) and instant-finality chains at 0, Ethereum Sepolia one block on
// top (~12s), Polygon - which does reorg a few blocks - a small margin.
export const CONFIRMATIONS: Record<string, number> = {
  Arc_Testnet: 0,
  Ethereum_Sepolia: 1, // ~12s
  Base_Sepolia: 0, Optimism_Sepolia: 0, Unichain_Sepolia: 0, World_Chain_Sepolia: 0, Ink_Testnet: 0, Linea_Sepolia: 0, Arbitrum_Sepolia: 0,
  Polygon_Sepolia: 6, // ~12s
  Avalanche_Fuji: 0, Sonic_Testnet: 0, Sei_Testnet: 0, Injective_Testnet: 0, // instant finality
  XDC_Apothem: 1, HyperEVM_Testnet: 1,
}
export const DEFAULT_CONFIRMATIONS = 1
export const confirmationsFor = (chainId: string) => CONFIRMATIONS[chainId] ?? DEFAULT_CONFIRMATIONS

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (legacy) return legacy
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const p = JSON.parse(raw)
      const c = p?.service_role ?? p?.SUPABASE_SERVICE_ROLE_KEY ?? Object.values(p ?? {})[0]
      if (typeof c === 'string' && c) return c
    } catch { /* fall through */ }
  }
  throw new Error('No Supabase service role key found')
}
const db = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey())

const errText = (e: unknown) => e instanceof Error ? e.message : typeof e === 'object' ? JSON.stringify(e) : String(e)

async function rpc(urls: string[], method: string, params: unknown[], timeoutMs = 8000): Promise<any> {
  // Every endpoint's refusal is kept, not just the last one: a node's
  // "pruned history" answer followed by a dead fallback's timeout must still
  // read as pruned history to scanLogs.
  const errors: string[] = []
  for (const url of urls) {
    if (!url || url.endsWith('/')) continue
    try {
      const r = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const j = await r.json()
      if (j.error) { errors.push(errText(j.error)); continue }
      return j.result
    } catch (e) { errors.push(errText(e)) }
  }
  throw new Error(errors.join(' | ') || `${method} failed`)
}

async function caller(req: Request): Promise<{ authUid: string; userId: string | null; wallet: string | null; username: string | null } | null> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  if (!jwt) return null
  const { data } = await db.auth.getUser(jwt).catch(() => ({ data: null as any }))
  const uid = data?.user?.id
  if (!uid) return null
  const { data: u } = await db.from('users').select('id, wallet_address, username').eq('auth_uid', uid).maybeSingle()
  return { authUid: uid, userId: u?.id ? String(u.id) : null, wallet: u?.wallet_address?.toLowerCase() ?? null, username: u?.username ?? null }
}

function effectiveStatus(i: any): string {
  if ((i.status === 'pending') && i.expires_at && new Date(i.expires_at).getTime() < Date.now()) return 'expired'
  return i.status
}

// How an order is named (same as the app's src/lib/orderLabels.ts):
// "Bill #42" / "Request #43" / "Requested Payment #44" / "Payment #45" (Shop QR).
// Stored numbers count from 100001; they're shown as #N from #1.
function orderDisplay(n: string | null | undefined): string {
  const m = /^ORD-(\d+)$/i.exec(n || '')
  if (!m || Number(m[1]) <= 100000) return n || ''
  return `#${Number(m[1]) - 100000}`
}
function orderName(i: any): string {
  const no = orderDisplay(i.order_number)
  // Shop QR orders have no number (new ones get none): just "Payment".
  const name = i.kind === 'invoice' ? 'Bill' : i.via === 'shop_qr' ? 'Payment' : i.personal === false ? 'Requested Payment' : 'Request'
  return i.via === 'shop_qr' || !no ? name : `${name} ${no}`
}

function publicView(i: any, payments: any[]) {
  return {
    code: i.code, orderNumber: i.order_number ?? null, merchantName: i.merchant_name, merchantWallet: i.merchant_wallet,
    merchantUsername: i._merchant_username ?? null, merchantAvatar: i._merchant_avatar ?? null,
    amount: Number(i.requested_amount), received: Number(i.received_amount), overpaid: Number(i.overpaid_amount ?? 0), currency: i.currency,
    note: i.note, customerUsername: i.customer_username, status: effectiveStatus(i),
    kind: i.kind ?? 'request', personal: typeof i.personal === 'boolean' ? i.personal : null, items: Array.isArray(i.items) ? i.items : null,
    via: i.via ?? null,
    storeName: i._store_name ?? null,
    // A business's tax ID - only on an approved business's orders.
    storeTaxId: i.personal === false ? (i._store_tax_id ?? null) : null,
    taxPercent: Number(i.tax_percent ?? 0),
    createdAt: i.created_at, expiresAt: i.expires_at, paidAt: i.paid_at, dueDate: i.due_date ?? null,
    completedByMerchant: !!i.completed_by_merchant, completedNote: i.completed_note ?? null,
    chains: [
      ...Object.entries(PAY_CHAINS).map(([id, c]) => ({ id, label: c.label, chainId: c.chainId, usdc: c.usdc, route: c.route })),
      // Solana when the payee has a Solana address: pay there with a Solana Pay QR.
      ...(i._merchant_solana ? [{ id: SOLANA_CHAIN, label: SOLANA_PAY_CHAIN.label, chainId: 0, usdc: SOLANA_USDC_MINT, route: SOLANA_PAY_CHAIN.route }] : []),
    ],
    merchantSolana: i._merchant_solana ?? null,
    payments: payments.map(p => ({ chain: p.source_chain, amount: Number(p.amount), status: p.status, txHash: p.tx_hash, method: p.method, late: !!p.late, createdAt: p.created_at })),
  }
}

async function loadIntent(code: string) {
  const { data } = await db.from('merchant_payment_intents').select('*').eq('code', code).maybeSingle()
  if (data?.merchant_user_id) {
    const { data: u } = await db.from('users').select('username, avatar_url').eq('id', data.merchant_user_id).maybeSingle()
    ;(data as any)._merchant_username = u?.username ?? null
    ;(data as any)._merchant_avatar = u?.avatar_url ?? null
    // Its Solana address, when it has one (a separate read: an error here -
    // e.g. the column not added yet - only means no Solana option).
    const { data: s, error: sErr } = await db.from('users').select('solana_address').eq('id', data.merchant_user_id).maybeSingle()
    ;(data as any)._merchant_solana = !sErr && s?.solana_address ? String(s.solana_address) : null
  }
  // The store (branch) it's for, shown with the business name on the pay page
  // and link previews: the order's own store, else the business's main store.
  // Customers see its reviewed public name (null until approved - just the
  // business name then), its tax ID (GSTIN, VAT, EIN, ABN …) on bills, and
  // its approved logo.
  if (data?.merchant_auth_uid) {
    const q = data.store_id
      ? db.from('business_stores').select('public_name, tax_id, public_logo_url').eq('id', data.store_id)
      : db.from('business_stores').select('public_name, tax_id, public_logo_url').eq('owner_auth_uid', data.merchant_auth_uid).eq('is_default', true)
    const { data: st } = await q.limit(1).maybeSingle()
    ;(data as any)._store_name = st?.public_name ?? null
    ;(data as any)._store_tax_id = st?.tax_id ?? null
    // A business's order shows its store's approved logo (else the business photo).
    if (data.personal === false && st?.public_logo_url) (data as any)._merchant_avatar = st.public_logo_url
  }
  return data
}

async function loadPayments(intentId: string) {
  const { data } = await db.from('merchant_payments').select('*').eq('intent_id', intentId).order('created_at', { ascending: true })
  return data ?? []
}

// Arc: USDC is the native coin. Every native movement - a plain native send
// (what MeshPort Pay/Chat Pay does) and the native leg of an ERC-20
// transfer() - emits a standard Transfer log from the EIP-7708 system
// emitter, in 18 decimals. A plain native send emits NOTHING on the ERC-20
// contract (0x3600…), so reading only that contract misses it. Arc docs:
// https://docs.arc.io/arc/references/usdc-system-events
const ARC_NATIVE_EMITTER = '0xfffffffffffffffffffffffffffffffffffffffe'
// Testnet blocks before the Zero5 hard fork used a custom event instead.
const ARC_LEGACY_AUTHORITY = '0x1800000000000000000000000000000000000000'
const ARC_LEGACY_TOPIC = '0x62f084c00a442dcf51cdbb51beed2839bf42a268da8474b0e98f38edb7db5a22'

/** Sum of USDC sent to `to` in this tx (as a 6-decimal amount), plus the sender. */
function usdcToMerchant(receipt: any, usdc: string, to: string, chainId: string): { amount: number; from: string | null } {
  const want = '0x' + to.replace(/^0x/, '').toLowerCase().padStart(64, '0')
  const sum = (emitter: string, topic0: string, decimals: 6 | 18) => {
    let atomic = 0n
    let from: string | null = null
    for (const log of receipt?.logs ?? []) {
      if (String(log.address).toLowerCase() !== emitter) continue
      if (String(log.topics?.[0]).toLowerCase() !== topic0) continue
      if (String(log.topics?.[2]).toLowerCase() !== want) continue
      try { atomic += BigInt(log.data) } catch { continue }
      from = from ?? ('0x' + String(log.topics?.[1]).slice(-40)).toLowerCase()
    }
    // 18 → 6 decimals without float error, then to a number.
    const six = decimals === 18 ? atomic / 1_000_000_000_000n : atomic
    return { amount: Number(six) / 1e6, from }
  }
  if (chainId === 'Arc_Testnet') {
    // Native emitter only - an ERC-20 transfer() also logs on 0x3600…, and
    // counting both would double the amount.
    const native = sum(ARC_NATIVE_EMITTER, TRANSFER_TOPIC, 18)
    if (native.amount > 0) return native
    const legacy = sum(ARC_LEGACY_AUTHORITY, ARC_LEGACY_TOPIC, 18)
    if (legacy.amount > 0) return legacy
  }
  return sum(usdc.toLowerCase(), TRANSFER_TOPIC, 6)
}

// ── Solana (docs/SOLANA.md) ─────────────────────────────────────────────
// Not EVM, so not in PAY_CHAINS (receipts, logs, block cursors): a Solana
// payment is read from its transaction - the USDC that reached the payee's
// USDC account (token balances before / after) - and is tied to an order by
// its Solana Pay reference, a key derived from the order code that the
// payer's wallet adds to the transfer (solana:…&reference=…). The pay page
// and this function derive the same key (src/lib/solanaPay.ts).
export const SOLANA_CHAIN = 'Solana_Devnet'
const SOLANA_USDC_MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'
const SOLANA_RPCS = ['https://api.devnet.solana.com']
const SOLANA_PAY_CHAIN: ChainDef = { label: 'Solana', chainId: 0, usdc: SOLANA_USDC_MINT, rpcs: SOLANA_RPCS, route: 'ub' }
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
function base58(bytes: Uint8Array): string {
  const digits: number[] = []
  for (const byte of bytes) {
    let carry = byte
    for (let k = 0; k < digits.length; k++) { carry += digits[k] << 8; digits[k] = carry % 58; carry = (carry / 58) | 0 }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0 }
  }
  let out = ''
  for (const b of bytes) { if (b !== 0) break; out += '1' }
  for (let k = digits.length - 1; k >= 0; k--) out += B58[digits[k]]
  return out
}
export const isSolanaSignature = (s: string) => /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(s)
/** The order's Solana Pay reference: base58(sha256("meshport-pay-ref:" + code)). */
export async function solanaReference(code: string): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('meshport-pay-ref:' + code.toLowerCase()))
  return base58(new Uint8Array(h))
}
type SolanaRead = { pending: true } | { error: string } | { amount: number; from: string | null; minedAt: number; namesOrder: boolean }
/** USDC that reached `payee`'s USDC account in this Solana transaction. */
async function readSolanaPayment(signature: string, payee: string, reference: string): Promise<SolanaRead> {
  const t = await rpc(SOLANA_RPCS, 'getTransaction', [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0, commitment: 'confirmed' }]).catch(() => null)
  if (!t) return { pending: true }
  if (t.meta?.err) return { error: 'The transaction failed on-chain.' }
  const delta = new Map<number, { owner: string; atomic: bigint }>()
  const add = (rows: any[] | undefined, sign: 1n | -1n) => {
    for (const r of rows ?? []) {
      if (r?.mint !== SOLANA_USDC_MINT || !r?.owner) continue
      const cur = delta.get(r.accountIndex) ?? { owner: String(r.owner), atomic: 0n }
      try { cur.atomic += sign * BigInt(r.uiTokenAmount?.amount ?? '0') } catch { continue }
      delta.set(r.accountIndex, cur)
    }
  }
  add(t.meta?.postTokenBalances, 1n)
  add(t.meta?.preTokenBalances, -1n)
  let toPayee = 0n
  let from: string | null = null
  let biggestOut = 0n
  for (const { owner, atomic } of delta.values()) {
    if (owner === payee) toPayee += atomic
    else if (atomic < biggestOut) { biggestOut = atomic; from = owner }
  }
  const keys: string[] = (t.transaction?.message?.accountKeys ?? []).map((k: any) => String(k?.pubkey ?? k))
  return { amount: Number(toPayee) / 1e6, from, minedAt: t.blockTime ? t.blockTime * 1000 : 0, namesOrder: keys.includes(reference) }
}

// ── Incoming payment screening ───────────────────────────────────────────
// Two independent checks on the paying address, run in parallel:
//   1. USDC's own blocklist (FiatToken isBlacklisted(address) → bool) on the
//      chain the money came in on - authoritative for USDC freezes.
//   2. Circle's Compliance Engine (address screening) - sanctions, frozen
//      wallets and other high-risk categories USDC's own list doesn't cover.
// A hit is still recorded (the money arrived) but flagged, and the merchant
// is told. Cached per address for a while. Circle's richer flag wins when
// present; the on-chain result stands otherwise.
export type ScreenFlag = 'usdc_blocklisted' | 'sanctions' | 'frozen' | 'high_risk'
const screenCache = new Map<string, { at: number; flag: ScreenFlag | null }>()
const SCREEN_TTL_MS = 10 * 60_000

const CIRCLE_API_KEY = Deno.env.get('CIRCLE_API_KEY') ?? ''
// MeshPort chain → Circle Compliance Engine chain enum. Circle has no Arc
// value (and no Base/Optimism/… testnet), but every MeshPort chain is EVM and
// Circle's address risk is address-keyed: a sanctions/blocklist hit is the
// same address on any EVM chain. So unmapped chains screen under ETH-SEPOLIA
// as an EVM proxy rather than going unscreened.
const CIRCLE_CHAIN: Record<string, string> = {
  Ethereum_Sepolia: 'ETH-SEPOLIA',
  Arbitrum_Sepolia: 'ARB-SEPOLIA',
  Polygon_Sepolia:  'MATIC-AMOY',
  Avalanche_Fuji:   'AVAX-FUJI',
  Unichain_Sepolia: 'UNI-SEPOLIA',
  Solana_Devnet:    'SOL-DEVNET',
}
const circleChainFor = (chainId: string) => CIRCLE_CHAIN[chainId] ?? 'ETH-SEPOLIA'

// Best-effort: any failure (no key, network, timeout, unexpected shape, a
// non-DENIED result) returns null so the on-chain check still stands and
// payment recording never blocks on screening.
async function screenWithCircle(chainId: string, addr: string): Promise<ScreenFlag | null> {
  if (!CIRCLE_API_KEY) return null
  try {
    const res = await fetch('https://api.circle.com/v1/w3s/compliance/screening/addresses', {
      method: 'POST',
      headers: { Authorization: `Bearer ${CIRCLE_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: crypto.randomUUID(), address: addr, chain: circleChainFor(chainId) }),
      signal: AbortSignal.timeout(6000),
    })
    if (!res.ok) return null
    // Response is wrapped: { data: { result, decision: { reasons: [{ riskCategories }] } } }.
    const d = (await res.json().catch(() => null) as any)?.data
    if (!d || d.result !== 'DENIED') return null
    const cats: string[] = (d.decision?.reasons ?? []).flatMap((r: any) => r?.riskCategories ?? [])
    if (cats.includes('SANCTIONS') || cats.includes('TERRORIST_FINANCING')) return 'sanctions'
    if (cats.includes('FROZEN')) return 'frozen'
    return 'high_risk'
  } catch { return null }
}

async function screenSender(chainId: string, from: string | null): Promise<ScreenFlag | null> {
  // Solana: Circle's screening only (USDC's blocklist read below is an EVM call).
  if (chainId === SOLANA_CHAIN) return from ? screenWithCircle(chainId, from) : null
  const chain = PAY_CHAINS[chainId]
  if (!chain || !from || !/^0x[0-9a-f]{40}$/i.test(from) || /^0x0{40}$/i.test(from)) return null
  const key = `${chainId}:${from.toLowerCase()}`
  const hit = screenCache.get(key)
  if (hit && Date.now() - hit.at < SCREEN_TTL_MS) return hit.flag
  const data = '0xfe575a87' + from.replace(/^0x/, '').toLowerCase().padStart(64, '0')
  const [out, circleFlag] = await Promise.all([
    rpc(chain.rpcs, 'eth_call', [{ to: chain.usdc, data }, 'latest']).catch(() => null),
    screenWithCircle(chainId, from),
  ])
  const onchainReadable = typeof out === 'string' && /^0x[0-9a-f]+$/i.test(out)
  const onchain: ScreenFlag | null = onchainReadable && BigInt(out as string) !== 0n ? 'usdc_blocklisted' : null
  // Circle's richer flag wins when present; otherwise the on-chain result.
  const flag: ScreenFlag | null = circleFlag ?? onchain
  // Cache only a definitive read: if the on-chain call was unreadable and
  // Circle gave nothing, a null here might be a false "clear" - don't cache.
  if (onchainReadable || circleFlag) screenCache.set(key, { at: Date.now(), flag })
  return flag
}

// Merchant-facing wording for each screening flag.
function screenMsg(flag: ScreenFlag): { title: string; why: string } {
  switch (flag) {
    case 'sanctions': return { title: 'Payment from a sanctioned address', why: 'is on a sanctions blocklist' }
    case 'frozen':    return { title: 'Payment from a frozen wallet',       why: 'is a frozen wallet' }
    case 'high_risk': return { title: 'Payment flagged by screening',       why: 'was flagged as high-risk by compliance screening' }
    default:          return { title: 'Payment from a blocked address',     why: "is on USDC's blocklist" }
  }
}

const usd2 = (n: number) => '$' + n.toFixed(2)
const short = (a: string) => a.slice(0, 6) + '…' + a.slice(-4)
async function notifyMerchant(wallet: string, type: string, title: string, message: string) {
  await db.rpc('merchant_notify', { p_wallet: wallet, p_type: type, p_title: title, p_message: message }).then(() => {}, () => {})
}

type OrderCheck = { orderNumber: string | null; amount: number | null }
type MatchedBy = 'customer' | 'merchant' | 'watcher'

type RecordOpts = { minedAt?: number }
async function recordPayment(req: Request | null, i: any, chainId: string, txHash: string, who: Awaited<ReturnType<typeof caller>>, order: OrderCheck, matchedBy: MatchedBy = 'customer', opts: RecordOpts = {}) {
  const isSol = chainId === SOLANA_CHAIN
  const chain = isSol ? SOLANA_PAY_CHAIN : PAY_CHAINS[chainId]
  if (!chain) return { error: "This network isn't supported for this payment.", status: 400 }
  // Solana pays the merchant's own Solana address (users.solana_address).
  const solPayee: string | null = isSol ? (i._merchant_solana ?? null) : null
  if (isSol && !solPayee) return { error: `${i.merchant_name ?? 'This business'} can't receive on Solana yet.`, status: 400 }
  // Personal requests can be paid on another chain too: the USDC lands in the
  // requester's own wallet there (same address), shows in their Multichain
  // Hub, and they bring it to Arc - the order is paid on arrival either way.
  if (isSol ? !isSolanaSignature(txHash) : !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return { error: 'Invalid transaction', status: 400 }
  // Solana signatures are case-sensitive (base58): kept as they are.
  const tx = isSol ? txHash : txHash.toLowerCase()

  // Already counted (idempotent: same answer, never a second credit).
  // (Per merchant: one tx can pay two different merchants.)
  const merchantWallet = String(i.merchant_wallet).toLowerCase()
  const { data: dup } = await db.from('merchant_payments').select('*').eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', merchantWallet).maybeSingle()
  // Counted as a direct payment (no order fitted when it arrived) - it may
  // belong to this order after all. It only moves here once every check
  // below has passed (never on a request that is then refused, pending or
  // unproven: the direct sale must not be lost), and not if it was refunded.
  let moveFrom: { row: any; intentId: string } | null = null
  if (dup) {
    if (dup.intent_id === i.id) return { ok: true, duplicate: true }
    const { data: prev } = await db.from('merchant_payment_intents').select('id, direct').eq('id', dup.intent_id).maybeSingle()
    const { data: refunded } = await db.from('merchant_refunds').select('id').eq('payment_id', dup.id).limit(1)
    if (!prev?.direct || i.direct || refunded?.length) return { error: 'This transaction was already used for another payment.', status: 409 }
    moveFrom = { row: dup, intentId: String(prev.id) }
  }

  // Confirm against the order: the order number must be this request's,
  // the amount must be exactly what's due, and a paid order takes no more.
  const due = Math.max(0, Number(i.requested_amount) - Number(i.received_amount))
  // Paid again (the customer paid twice, or someone else paid it too): the
  // money is still the business's and is recorded against the order as an
  // overpayment, so it can be seen and refunded instead of being lost. A
  // direct sale is never pulled onto an order that is already paid.
  const alreadyPaid = effectiveStatus(i) === 'paid' || (Number(i.received_amount) > 0 && due <= 0.000001)
  if (alreadyPaid && moveFrom) return { error: `${orderName(i)} is already paid.`, status: 409 }
  if (order.orderNumber && order.orderNumber.toUpperCase() !== String(i.order_number).toUpperCase()) {
    return { error: `That number doesn't match this payment (${orderName(i)}).`, status: 409 }
  }
  if (!alreadyPaid && order.amount != null && Math.abs(order.amount - due) > 0.000001) {
    return { error: `Amount doesn't match ${orderName(i)} - $${due.toFixed(2)} USDC is due.`, status: 409 }
  }
  let receipt: any = null
  let amount = 0
  let from: string | null = null
  // Solana: read at 'confirmed'; named this order with its Solana Pay reference.
  let solNamesOrder = false
  let solMinedAt = 0
  // Paid from another chain straight into the business's Arc balance (CCTP + Circle's forwarder).
  let viaCctp: ReturnType<typeof cctpToArc> = null
  if (isSol) {
    const r = await readSolanaPayment(tx, solPayee!, await solanaReference(String(i.code)))
    if ('pending' in r) return { pending: true }
    if ('error' in r) return { error: r.error, status: 409 }
    ;({ amount, from } = r)
    solNamesOrder = r.namesOrder
    solMinedAt = r.minedAt
  } else {
    receipt = await rpc(chain.rpcs, 'eth_getTransactionReceipt', [tx]).catch(() => null)
    if (!receipt) return { pending: true }
    if (receipt.status !== '0x1') return { error: 'The transaction failed on-chain.', status: 409 }
    // Other chains: credited once the block is deep enough (the watcher only
    // scans that deep already).
    const depth = confirmationsFor(chainId)
    if (depth > 0 && matchedBy !== 'watcher') {
      const head = parseInt(await rpc(chain.rpcs, 'eth_blockNumber', []).catch(() => '0x0'), 16)
      if (!(head - parseInt(receipt.blockNumber, 16) >= depth)) return { pending: true }
    }
    ;({ amount, from } = usdcToMerchant(receipt, chain.usdc, i.merchant_wallet, chainId))
    // Paid through MeshPortCheckout: the order gets the full price, from the real payer.
    const paid = checkoutPaid(receipt, i.merchant_wallet, MESHPORT_CHECKOUT)
    if (paid) { amount = paid.price; from = paid.payer }
    if (!(amount > 0) && chain.route === 'ub') {
      const t = await rpc(chain.rpcs, 'eth_getTransactionByHash', [tx]).catch(() => null)
      viaCctp = cctpToArc(t, receipt, chain.usdc, i.merchant_wallet)
      if (viaCctp) { amount = viaCctp.amount; from = viaCctp.from }
    }
  }
  if (!(amount > 0) || !from) return { error: `This transaction didn't send USDC to ${i.merchant_name ?? 'the business'} on ${chain.label}.`, status: 409 }
  if (order.amount != null && amount + 0.000001 < order.amount) {
    return { error: `This transaction sent $${amount} USDC, but ${orderName(i)} is for $${order.amount} USDC.`, status: 409 }
  }

  // When the transfer was mined (for the customer checks and "late").
  let minedAtCache = opts.minedAt ?? solMinedAt
  const blockTime = async () => {
    if (!minedAtCache && receipt) {
      const block = await rpc(chain.rpcs, 'eth_getBlockByNumber', [receipt.blockNumber, false]).catch(() => null)
      minedAtCache = block?.timestamp ? parseInt(block.timestamp, 16) * 1000 : 0
    }
    return minedAtCache
  }

  // A payer claiming a transfer for an order must show it's really theirs and
  // really for this order - otherwise anyone could point an order at someone
  // else's (or an old) transfer into the merchant's wallet and get it marked paid.
  // (Merchant 'verify'/'assign' and the watcher are trusted paths.)
  if (matchedBy === 'customer' && isSol) {
    // Solana: only a payment that names this order (its Solana Pay
    // reference) is confirmed here - the payer's Solana wallet isn't tied
    // to a MeshPort session. Anything else waits for the merchant to verify.
    if (!solNamesOrder) return { pending: true }
    const createdAt = new Date(i.created_at).getTime()
    if (!solMinedAt) return { pending: true }
    if (solMinedAt + 60_000 < createdAt) return { error: 'This transaction was sent before the order was created.', status: 409 }
  } else if (matchedBy === 'customer') {
    if (who?.wallet && who.wallet !== from) return { error: "This transaction wasn't sent from your wallet.", status: 409 }
    // Only a customer the business named locks the order; one filled in from
    // an earlier part payment doesn't stop someone else paying the rest.
    if (i.customer_wallet && !i.customer_wallet_from_payment && String(i.customer_wallet).toLowerCase() !== from) return { error: "This transaction wasn't sent by this order's customer.", status: 409 }
    if (!who?.wallet && order.amount == null) return { error: 'Amount is required to confirm this payment.', status: 400 }
    // Without a session nothing ties the sender to whoever is asking, so a
    // transfer only confirms here when it names this order (Arc memo).
    // Anything else waits for the watcher, which matches it on its own.
    if (!who?.wallet) {
      const ids = chain.route === 'direct' ? await txMemoIds(chain.rpcs, tx) : viaCctp ? viaCctp.memoIds : []
      if (!ids.includes(memoIdOf(String(i.code)))) return { pending: true }
    }
    const minedAt = await blockTime()
    const createdAt = new Date(i.created_at).getTime()
    if (!minedAt) return { pending: true }
    if (minedAt + 60_000 < createdAt) return { error: 'This transaction was sent before the order was created.', status: 409 }
    if (!who?.wallet && Date.now() - minedAt > 30 * 60_000) {
      return { error: 'This transaction is too old to confirm here - ask the business to verify it.', status: 409 }
    }
  }

  // Who paid: the signed-in MeshPort user if it was their own wallet; else a
  // MeshPort account that owns the sending address; else just the address.
  let customerUserId: string | null = null
  let customerUsername: string | null = null
  if (who?.wallet && who.wallet === from) { customerUserId = who.userId; customerUsername = who.username }
  else if (isSol) {
    // A MeshPort account whose Solana address sent it (several possible: first).
    const { data: us } = await db.from('users').select('id, username').eq('solana_address', from).limit(1)
    const u = us?.[0]
    if (u) { customerUserId = String(u.id); customerUsername = u.username ?? null }
  } else {
    const { data: u } = await db.from('users').select('id, username').ilike('wallet_address', from).maybeSingle()
    if (u) { customerUserId = String(u.id); customerUsername = u.username ?? null }
  }
  const method = viaCctp ? 'external_arc' : chain.route === 'ub' ? 'external_ub' : (customerUserId && who?.wallet === from ? 'arc_direct' : 'external_arc')

  // Late: paid after the order expired, or onto an order that was already
  // cancelled / marked expired. Still recorded against the order.
  const statusNow = String(i.status)
  const expiresAt = i.expires_at ? new Date(i.expires_at).getTime() : null
  const minedAt = (statusNow === 'cancelled' || statusNow === 'expired' || expiresAt != null) ? await blockTime() : minedAtCache
  const late = statusNow === 'cancelled' || statusNow === 'expired' || (expiresAt != null && minedAt > 0 && minedAt > expiresAt)
  const screenFlag = await screenSender(chainId, from)

  // Every check passed: the direct sale moves to this order now.
  if (moveFrom) {
    const { data: refundedNow } = await db.from('merchant_refunds').select('id').eq('payment_id', moveFrom.row.id).limit(1)
    if (refundedNow?.length) return { error: 'This transaction was already used for another payment.', status: 409 }
    const { data: gone, error: delErr } = await db.from('merchant_payments').delete()
      .eq('id', moveFrom.row.id).eq('intent_id', moveFrom.intentId).select('id')
    if (delErr || !gone?.length) return { error: 'This transaction was already used for another payment.', status: 409 }
  }
  const { error: insErr } = await db.from('merchant_payments').insert({
    intent_id: i.id, merchant_wallet: merchantWallet, source_chain: chainId, tx_hash: tx, from_address: from,
    amount, method, status: 'confirmed', customer_user_id: customerUserId, customer_username: customerUsername,
    order_number: i.order_number, matched_by: matchedBy, late, screen_flag: screenFlag,
    ...(chain.route === 'direct' ? { arc_tx_hash: tx } : {}),
  })
  if (insErr) {
    // Put the direct sale back as it was, so a failed move loses nothing.
    if (moveFrom) await db.from('merchant_payments').insert(moveFrom.row).then(() => {}, () => {})
    if (/duplicate|unique/i.test(insErr.message)) return { ok: true, duplicate: true }
    throw insErr
  }
  if (moveFrom) await db.from('merchant_payment_intents').delete().eq('id', moveFrom.intentId)
  // The same transfer recorded as a plain receive on another chain is this
  // order's payment now - named, so it isn't counted (or refunded) twice.
  await db.from('merchant_chain_receipts').update({ order_number: i.order_number })
    .eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', merchantWallet).is('order_number', null)
  // A deposit the watcher parked as "needs review" is settled now.
  await db.from('merchant_unmatched_deposits').update({ status: 'assigned', assigned_code: i.code, updated_at: new Date().toISOString() })
    .eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', merchantWallet).eq('status', 'needs_review')

  // Received total, overpayment and status in one locked step in the
  // database (no read-then-write race with a concurrent payment). A
  // cancelled order stays cancelled; paid on arrival otherwise, whichever
  // chain - only the conversion to Arc waits for the merchant's Claim All.
  const { error: rcErr } = await db.rpc('merchant_intent_recompute', { p_intent: i.id })
  if (rcErr) throw rcErr

  const label = `${usd2(amount)} USDC${chain.route === 'direct' ? '' : viaCctp ? ` from ${chain.label}` : ` on ${chain.label}`}`
  if (screenFlag) {
    const m = screenMsg(screenFlag)
    await notifyMerchant(merchantWallet, 'merchant_payment_screened', m.title,
      `${label} for ${orderName(i)} came from ${short(from)}, which ${m.why}. Check before you hand over goods or refund.`)
  }
  if (alreadyPaid) {
    await notifyMerchant(merchantWallet, 'merchant_payment_extra', `Extra payment for ${orderName(i)}`,
      `${label} from ${customerUsername ? `${customerUsername}.arc` : short(from)} arrived after ${orderName(i)} was already paid. Refund it from the order if it was sent by mistake.`)
  }
  if (late && statusNow === 'cancelled') {
    await notifyMerchant(merchantWallet, 'merchant_payment_late', `Payment for cancelled ${orderName(i)}`,
      `${label} from ${customerUsername ? `${customerUsername}.arc` : short(from)} arrived after ${orderName(i)} was cancelled - reopen it in Orders to count the payment, or refund it.`)
  }
  return { ok: true }
}

// ── Direct-deposit watcher ─────────────────────────────────────────────────
// Customers who send USDC straight to the merchant's address leave no order
// number on-chain. Every minute (cron) this reads USDC Transfer logs to the
// addresses of merchants with open orders and links a deposit to an order
// only when exactly ONE open order is due that exact amount (and, if the
// order names a customer, the sender is that customer's wallet). Several
// matches → "needs review" for the merchant; none → an ordinary transfer.
// Arc: native USDC Transfer logs come from the EIP-7708 system emitter
// (18 decimals) - https://docs.arc.io/integrate/exchanges/deposits
// World Chain's and Monad's public RPCs only answer eth_getLogs for 100 blocks.
// HyperEVM: its RPC refuses log ranges over 100 blocks. The Transfer read
// already fell back to 100 blocks after the refusal, but the CCTP burn read
// beside it has no fallback, so it failed (and logged) on every run.
const SCAN_RANGE: Record<string, number> = { Arc_Testnet: 3000, World_Chain_Sepolia: 100, Monad_Testnet: 100, HyperEVM_Testnet: 100 }
const DEFAULT_RANGE = 1000
const START_LOOKBACK = 300
// Fallbacks when a node refuses a log query (see scanLogs).
const SMALL_RANGE = 100
const PRUNED_JUMP = 1000

/**
 * eth_getLogs for [from, to], recovering from the two refusals public RPCs
 * give: "pruned history" (the node no longer keeps blocks that old - the
 * cursor fell behind, e.g. Ethereum Sepolia's publicnode keeps ~10k blocks,
 * which left this watcher stuck there for days) → skip ahead to recent
 * blocks; and a block-range limit → retry with a 100-block window.
 * Returns the range actually read, so the cursor moves on from there.
 */
async function scanLogs(rpcs: string[], filter: Record<string, unknown>, from: number, to: number, latest: number, timeoutMs?: number): Promise<{ fromBlock: number; toBlock: number; logs: any[] }> {
  const query = async (f: number, t: number) => (await rpc(rpcs, 'eth_getLogs', [{ ...filter, fromBlock: hex(f), toBlock: hex(t) }], timeoutMs)) ?? []
  try {
    return { fromBlock: from, toBlock: to, logs: await query(from, to) }
  } catch (e) {
    const msg = errText(e)
    if (/prun|history|not available|missing trie/i.test(msg) && latest - from > PRUNED_JUMP) {
      const f = latest - PRUNED_JUMP + 1, t = Math.min(latest, f + (to - from))
      console.warn('[merchant-pay/watch] history pruned - skipping ahead to block', f)
      return { fromBlock: f, toBlock: t, logs: await query(f, t) }
    }
    if (/range|limit|too many|exceed/i.test(msg) && to - from + 1 > SMALL_RANGE) {
      const t = from + SMALL_RANGE - 1
      return { fromBlock: from, toBlock: t, logs: await query(from, t) }
    }
    throw e
  }
}
const ZERO = '0x0000000000000000000000000000000000000000'
// CCTP V2 DepositForBurn(address indexed burnToken, uint256 amount, address
// indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, ...):
// a payer on another chain sending straight into a business's Arc balance.
// Nothing lands in the business's wallet on that chain, so the Transfer scan
// never sees it; these burns are read beside it (best effort) and recorded
// here, not only when the payer's own browser reports them.
const DEPOSIT_FOR_BURN_TOPIC = '0x0c8c1cbdc5190613ebd485511d4e2812cfa45eecb79d845893331fedad5130a5'
const BURN_MESSENGERS = [TOKEN_MESSENGER_V2, ...TOKEN_MESSENGERS_WITH_FEES]
// A CCTP mint counts as the merchant's own transfer if they sent from Arc to
// that chain within this window (the mint lands minutes after the burn).
const OWN_TRANSFER_WINDOW_MS = 6 * 3600_000
// The merchant's Transfer Funds is written to activity only once it has
// arrived, so its mint can be scanned a few seconds before that row exists
// (seen: Base receipt 21:40:21, activity row 21:40:26 -> wrongly "from a
// bridge"). An unexplained mint younger than this is left for the next run
// (cron, every minute) instead of being recorded as someone else's payment.
const OWN_TRANSFER_HOLD_MS = 5 * 60_000
// Circle Gateway wallet + minter (same on every EVM testnet).
const GATEWAY_CONTRACTS = new Set(['0x0077777d7eba4688bdef3e311b846f25870a19b9', '0x0022222abe238cc2c7bb1f21003f0a260052475b'])
// The P2P escrow (its release pays the buyer): the secrets the chain webhook
// reads, plus the address seen releasing trade c28765d3 (tx 0xf28e429a…, 21 Oct)
// in case they aren't set for this function.
const P2P_ESCROWS = [Deno.env.get('P2P_ESCROW_CONTRACT') ?? '', ...(Deno.env.get('P2P_ESCROW_CONTRACTS_LEGACY') ?? '').split(','),
  '0x5f88b9edc2d6805ea7a6975aeb151ceebb334022']
  .map(s => s.trim().toLowerCase()).filter(Boolean)

// Key-migration cutover: this used to decode the bearer token's JWT payload
// and trust its `role` claim without verifying the signature - only safe
// while verify_jwt=true already verified that signature upstream. Now that
// verify_jwt is coming off (the new sb_secret_... key format isn't a JWT and
// can never pass that gate), a decode-without-verify check would be
// forgeable by anyone sending a JWT-shaped string with the right claim and
// no valid signature. Delegates to the shared exact-string-match check
// instead - see _shared/cronAuth.ts.
function isServiceCaller(req: Request): boolean {
  return isCronOrLegacyServiceCaller(req)
}

// Arc Memo contract: a payment sent with the order code as memoId is matched
// to that order directly - https://docs.arc.io/arc/concepts/transaction-memos
const ARC_MEMO_CONTRACT = '0x5294e9927c3306dcbadb03fe70b92e01ccede505'
const MEMO_TOPIC = '0xeb15ee720798341c37739df41be53acfbbf70ae6802dade35457beec6e47a5e4'
const memoIdOf = (code: string) => '0x' + [...new TextEncoder().encode(code.toLowerCase())].map(b => b.toString(16).padStart(2, '0')).join('').padEnd(64, '0')

// MeshPortCheckout (contracts/MeshPortCheckout.sol): an order paid through it
// sends the merchant the price minus MeshPort's fee from the CONTRACT, so the
// merchant's Transfer log shows the contract as sender and the net amount.
// Its Paid(payer, merchant, orderRef, price, fee) event says who paid, for
// which order, and the full price - that is what the order is credited with
// (the fee is the merchant's cost, not an underpayment).
const MESHPORT_CHECKOUT = (Deno.env.get('MESHPORT_CHECKOUT') ?? '').trim().toLowerCase()

/** memoIds the sender attached to this transaction (Memo events, or the checkout's order reference). */
async function txMemoIds(rpcs: string[], tx: string): Promise<string[]> {
  const receipt = await rpc(rpcs, 'eth_getTransactionReceipt', [tx]).catch(() => null)
  const logs = receipt?.logs ?? []
  return [
    ...logs.filter((l: any) => String(l.address).toLowerCase() === ARC_MEMO_CONTRACT && String(l.topics?.[0]).toLowerCase() === MEMO_TOPIC),
    ...(MESHPORT_CHECKOUT ? logs.filter((l: any) => String(l.address).toLowerCase() === MESHPORT_CHECKOUT && String(l.topics?.[0]).toLowerCase() === CHECKOUT_PAID_TOPIC) : []),
  ].map((l: any) => String(l.topics?.[3] ?? '').toLowerCase())
}

// A payment up to a day after an order expired (or was cancelled) is still
// recorded against it, flagged late.
const LATE_WINDOW_MS = 86400_000

const pad = (a: string) => '0x' + a.replace(/^0x/, '').toLowerCase().padStart(64, '0')

// The watch runs every 15 seconds and every chain is read at once, so a run
// lasts as long as its slowest chain. A few public testnet RPCs hang or
// answer garbage for long stretches; with an 8s timeout per endpoint they
// kept every run at 3-30s. Background reads get a short timeout, and a chain
// that failed is left out for a while (doubling, up to 5 min) - its cursor
// doesn't move, so nothing is missed: it catches up once its RPC answers.
const WATCH_RPC_TIMEOUT_MS = 3500
const BACKOFF_BASE_MS = 15_000
const BACKOFF_MAX_MS = 5 * 60_000
const chainBackoff = new Map<string, { fails: number; until: number }>()
const chainFailed = (chainId: string) => {
  const fails = (chainBackoff.get(chainId)?.fails ?? 0) + 1
  chainBackoff.set(chainId, { fails, until: Date.now() + Math.min(BACKOFF_BASE_MS * 2 ** (fails - 1), BACKOFF_MAX_MS) })
}
const hex = (n: number) => '0x' + n.toString(16)

// Watch loop - how wallet backends (MetaMask, OKX) see incoming money: not a
// webhook per transfer, a server that keeps asking each chain for transfers
// to its own users' addresses only. One cron call a minute keeps watching for
// ~55s, every chain every 4s. A payment is recorded - receipt, pop-up,
// voice, push - seconds after its block, with a quarter of the function
// calls of the old 15s schedule.
// (Circle's event monitors push every USDC transfer on a contract - ~490k
// calls a day on Arc alone - which is why chain-transfer-webhook moved off
// them; the same holds on these testnets.)
const WATCH_LOOP_MS = 57_000
const WATCH_HANDOVER_MS = 20_000
const WATCH_PASS_MS = 4_000
// Two loops side by side, so the testnets with slow endpoints (Morph, XDC,
// Injective… a read there can take 2-4s) never hold back the busy chains: a
// pass waits for every chain in it. Arc is in the busy group: an order paid
// there from an outside wallet (no pay page, so no instant 'submit') is
// matched here, and Arc's scan only covers wallets with open orders.
const BUSY_CHAINS = new Set(['Arc_Testnet', 'Ethereum_Sepolia', 'Base_Sepolia', 'Arbitrum_Sepolia', 'Optimism_Sepolia', 'Polygon_Sepolia', 'Avalanche_Fuji', 'Unichain_Sepolia'])
const WATCH_GROUPS: Array<(chainId: string) => boolean> = [id => BUSY_CHAINS.has(id), id => !BUSY_CHAINS.has(id)]

// Chain positions for one watch loop, kept in memory between its 4-second
// passes (14 Nov 2026: reading and rewriting merchant_deposit_cursors on every
// pass of both groups was ~1,800 requests an hour and helped drain the Nano
// disk IO budget). Read once when the loop starts, saved at most every
// CURSOR_SAVE_MS and when the loop ends. Only one loop (or nudge) runs at a
// time (merchant_watch_lock), so nothing else moves these rows meanwhile. If
// a loop dies between saves, the next one starts from the last saved block:
// those blocks are read again and every write they lead to is idempotent
// (recordPayment dedupes, receipts upsert with ignoreDuplicates).
const CURSOR_SAVE_MS = 30_000
type WatchCursors = {
  loaded: Promise<Map<string, number>> | null
  dirty: Map<string, { chain: string; last_block: number; updated_at: string }>
  savedAt: number
}
const newWatchCursors = (): WatchCursors => ({ loaded: null, dirty: new Map(), savedAt: Date.now() })

// The lists both watch groups need, read once for the two of them (17 Nov
// 2026: each group read open orders, approved shops, business accounts and
// order customers on every 4 s pass - ~120 reads a minute, the largest share
// of the database's traffic). Open orders are shared for ORDERS_SHARE_MS
// only: enough for the two groups' passes that start together to read once,
// never stale enough that a payment is matched against an order list from
// before a new order (it would miss it, or pick an older order with the same
// amount). Shop and business
// wallets change only when an account is approved or switched: re-read every
// MERCHANTS_REFRESH_MS, the same delay as the indexer's new sign-ups. A
// failed read is not kept, so the next pass reads again.
const ORDERS_SHARE_MS = 4_000
const MERCHANTS_REFRESH_MS = 60_000
type OpenOrders = { intents: any[]; custWallet: Map<string, string> }
type Shared<T> = { at: number; p: Promise<T> } | null
const watchShared = new WeakMap<WatchCursors, { orders: Shared<OpenOrders>; merchants: Shared<Set<string>> }>()
function sharedRead<T>(mem: WatchCursors | undefined, key: 'orders' | 'merchants', maxAge: number, read: () => Promise<T>): Promise<T> {
  if (!mem) return read()
  let box = watchShared.get(mem)
  if (!box) { box = { orders: null, merchants: null }; watchShared.set(mem, box) }
  const hit = box[key] as Shared<T>
  if (hit && Date.now() - hit.at < maxAge) return hit.p
  const entry = { at: Date.now(), p: read() }
  ;(box as any)[key] = entry
  entry.p.catch(() => { if ((box as any)[key] === entry) (box as any)[key] = null })
  return entry.p
}
async function readOpenOrders(): Promise<OpenOrders> {
  // Open orders, plus orders that expired or were cancelled within the last
  // day: a payment for one of those is still recorded against it (late).
  // The late-window rule is applied in SQL too, so only orders that can still
  // be paid are read - not every order of the last 30 days on every pass.
  // Shop QR orders are left out: a Shop QR payment is a plain payment to the
  // shop, not an order to match. Matching by amount against the leftover
  // orders of earlier scans is what produced "Payment needs review" for a
  // payment that needed no review. Only Charge / Bill / Request orders (the
  // shop asked for a set amount) and payment-link orders (a link's own price,
  // title and payer details) are matched here.
  const dayAgo = Date.now() - LATE_WINDOW_MS
  const dayAgoIso = new Date(dayAgo).toISOString()
  // Orders paid within the last day are read too, only so a second payment
  // that names one (Arc memo) is recorded against it as an overpayment.
  const monthAgoIso = new Date(Date.now() - 30 * 86400_000).toISOString()
  // Same filter over Postgres (no API log line per pass) or, as before, the API.
  const open = await viaSql('open orders', sql => jsonRows(sql`
    select coalesce(json_agg(t), '[]')::text as j from (
      select * from public.merchant_payment_intents
       where status in ('pending', 'partially_paid', 'expired', 'cancelled', 'paid')
         and direct = false
         and (via is null or via <> 'shop_qr' or link_id is not null)
         and created_at > ${monthAgoIso}::timestamptz
         and ((status = 'paid' and paid_at > ${dayAgoIso}::timestamptz)
           or (status = 'cancelled' and updated_at > ${dayAgoIso}::timestamptz)
           or (status = 'cancelled' and updated_at is null and created_at > ${dayAgoIso}::timestamptz)
           or (status not in ('cancelled', 'paid') and expires_at is null)
           or (status not in ('cancelled', 'paid') and expires_at > ${dayAgoIso}::timestamptz))
    ) t`), async () => {
    const { data, error } = await db.from('merchant_payment_intents').select('*')
      .in('status', ['pending', 'partially_paid', 'expired', 'cancelled', 'paid'])
      .eq('direct', false)
      .or('via.is.null,via.neq.shop_qr,link_id.not.is.null')
      .gt('created_at', monthAgoIso)
      .or(`and(status.eq.paid,paid_at.gt."${dayAgoIso}"),and(status.eq.cancelled,updated_at.gt."${dayAgoIso}"),and(status.eq.cancelled,updated_at.is.null,created_at.gt."${dayAgoIso}"),and(status.not.in.(cancelled,paid),expires_at.is.null),and(status.not.in.(cancelled,paid),expires_at.gt."${dayAgoIso}")`)
    if (error) throw new Error(`open orders read failed: ${error.message}`)
    return data
  })
  const intents = (open ?? []).filter((i: any) => i.status === 'paid'
    ? !!i.paid_at && new Date(i.paid_at).getTime() > dayAgo
    : i.status === 'cancelled'
    ? new Date(i.updated_at ?? i.created_at).getTime() > dayAgo
    : !i.expires_at || new Date(i.expires_at).getTime() > dayAgo)
  // Customer wallets for orders that name a customer.
  const custIds = [...new Set(intents.map((i: any) => (i.customer_user_from_payment ? null : i.customer_user_id)).filter(Boolean))]
  const custWallet = new Map<string, string>()
  if (custIds.length) {
    const us = await viaSql('customer wallets', sql => jsonRows(sql`
      select coalesce(json_agg(t), '[]')::text as j from (
        select id, wallet_address from public.users
         where id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(custIds)}::text::jsonb))
      ) t`), async () => (await db.from('users').select('id, wallet_address').in('id', custIds)).data)
    for (const u of us ?? []) if (u.wallet_address) custWallet.set(String(u.id), String(u.wallet_address).toLowerCase())
  }
  return { intents, custWallet }
}
// Every approved merchant's address is watched on the other chains, so any
// payment there (order or not) is recorded and notified ("Payment received
// on Base"). It stays on that chain until the merchant's auto-convert.
// Business accounts too (approved or not): their Business tab shows these.
async function readMerchantWallets(): Promise<Set<string>> {
  const rows = await viaSql('merchant wallets', sql => jsonRows(sql`
    select coalesce(json_agg(t), '[]')::text as j from (
      select wallet_address from public.merchant_applications where status = 'approved'
      union all
      select wallet_address from public.users where account_type = 'business' and wallet_address is not null
    ) t`), async () => {
    const [apps, biz] = await Promise.all([
      db.from('merchant_applications').select('wallet_address').eq('status', 'approved'),
      db.from('users').select('wallet_address').eq('account_type', 'business').not('wallet_address', 'is', null),
    ])
    if (apps.error || biz.error) throw new Error(`merchant wallets read failed: ${(apps.error ?? biz.error)!.message}`)
    return [...(apps.data ?? []), ...(biz.data ?? [])]
  })
  return new Set(rows.map((a: any) => String(a.wallet_address ?? '').toLowerCase()).filter(Boolean))
}
async function saveWatchCursors(mem: WatchCursors) {
  if (mem.dirty.size === 0) return
  const rows = [...mem.dirty.values()]
  mem.dirty.clear()
  mem.savedAt = Date.now()
  const error = await viaSql('cursor save', async sql => {
    await sql`
      insert into public.merchant_deposit_cursors (chain, last_block, updated_at)
      select chain, last_block, updated_at
        from json_to_recordset(${JSON.stringify(rows)}::text::json) as r(chain text, last_block bigint, updated_at timestamptz)
      on conflict (chain) do update set last_block = excluded.last_block, updated_at = excluded.updated_at`
    return null
  }, async () => (await db.from('merchant_deposit_cursors').upsert(rows)).error)
  if (error) {
    console.error('[merchant-pay/watch] cursor save failed:', error.message)
    // Try again next time, unless a newer position came in meanwhile.
    for (const r of rows) if (!mem.dirty.has(r.chain)) mem.dirty.set(r.chain, r)
  }
}
const readWatchCursors = async () => {
  const data = await viaSql('cursor read', sql => jsonRows(sql`
    select coalesce(json_agg(t), '[]')::text as j from (select chain, last_block from public.merchant_deposit_cursors) t`), async () => {
    const { data, error } = await db.from('merchant_deposit_cursors').select('chain, last_block')
    if (error) throw new Error(`cursor read failed: ${error.message}`)
    return data
  })
  return new Map((data ?? []).map((c: any) => [c.chain, Number(c.last_block)]))
}

/** `pick`: only these chains this pass (default: all). */
// Solana: each open order whose payee has a Solana address is looked up by
// its Solana Pay reference (getSignaturesForAddress) - the wallet put that
// key in the payment, so a hit is this order's payment. Public devnet RPC
// is rate-limited: at most SOLANA_WATCH_MAX orders per pass, oldest first,
// rotating through the rest on later passes.
const SOLANA_WATCH_MAX = 25
const SOLANA_PASS_MS = 15_000
let solanaRotate = 0
async function watchSolana() {
  const twoDaysAgoIso = new Date(Date.now() - 2 * 86400_000).toISOString()
  const open = await viaSql('solana orders', sql => jsonRows(sql`
    select coalesce(json_agg(t), '[]')::text as j from (
      select * from public.merchant_payment_intents
       where status in ('pending', 'partially_paid', 'expired', 'cancelled')
         and created_at > ${twoDaysAgoIso}::timestamptz
       order by created_at asc
    ) t`), async () => (await db.from('merchant_payment_intents').select('*')
    .in('status', ['pending', 'partially_paid', 'expired', 'cancelled'])
    .gt('created_at', twoDaysAgoIso)
    .order('created_at', { ascending: true })).data)
  const dayAgo = Date.now() - LATE_WINDOW_MS
  const live = (open ?? []).filter((i: any) => i.merchant_user_id && (i.status === 'cancelled'
    ? new Date(i.updated_at ?? i.created_at).getTime() > dayAgo
    : !i.expires_at || new Date(i.expires_at).getTime() > dayAgo))
  if (!live.length) return { scanned: 0, matched: 0 }
  const ids = [...new Set(live.map((i: any) => i.merchant_user_id))]
  // deno-lint-ignore no-explicit-any
  const { data: us, error } = await viaSql<{ data: any[] | null; error: unknown }>('solana addresses', async sql => ({ data: await jsonRows(sql`
    select coalesce(json_agg(t), '[]')::text as j from (
      select id, solana_address from public.users
       where id in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::text::jsonb))
         and solana_address is not null
    ) t`), error: null }), async () => await db.from('users').select('id, solana_address').in('id', ids).not('solana_address', 'is', null))
  if (error) return { scanned: 0, matched: 0 } // column not added yet
  const sol = new Map((us ?? []).map((u: any) => [String(u.id), String(u.solana_address)]))
  const candidates = live.filter((i: any) => sol.has(String(i.merchant_user_id)))
  const start = solanaRotate % Math.max(1, candidates.length)
  const batch = [...candidates.slice(start), ...candidates.slice(0, start)].slice(0, SOLANA_WATCH_MAX)
  solanaRotate += batch.length
  let matched = 0
  for (const i of batch) {
    const ref = await solanaReference(String(i.code))
    const sigs = await rpc(SOLANA_RPCS, 'getSignaturesForAddress', [ref, { limit: 10, commitment: 'confirmed' }], WATCH_RPC_TIMEOUT_MS).catch(() => null)
    for (const s of Array.isArray(sigs) ? sigs : []) {
      if (s?.err || !s?.signature) continue
      const intent = { ...i, _merchant_solana: sol.get(String(i.merchant_user_id)) }
      const out: any = await recordPayment(null, intent, SOLANA_CHAIN, String(s.signature), null, { orderNumber: null, amount: null }, 'watcher').catch((e: unknown) => ({ error: errText(e) }))
      if (out?.ok && !out.duplicate) matched++
    }
  }
  return { scanned: batch.length, matched }
}

/** `mem`: the loop's in-memory positions (none: read and save them right here, e.g. a nudge). */
async function watchDeposits(pick?: (chainId: string) => boolean, mem?: WatchCursors) {
  const runStart = Date.now()
  if (mem && !mem.loaded) {
    mem.loaded = readWatchCursors()
    mem.loaded.catch(() => { mem.loaded = null }) // read again next pass
  }
  const [orders, merchantWallets, cursorOf] = await Promise.all([
    sharedRead(mem, 'orders', ORDERS_SHARE_MS, readOpenOrders),
    sharedRead(mem, 'merchants', MERCHANTS_REFRESH_MS, readMerchantWallets),
    mem ? mem.loaded! : readWatchCursors(),
  ])
  // This pass's own copy: an order paid below is refreshed or dropped in it.
  const intents = [...orders.intents]
  const custWallet = orders.custWallet
  if (intents.length === 0 && merchantWallets.size === 0) return { scanned: 0, matched: 0, review: 0 }

  const orderWallets = [...new Set(intents.map((i: any) => String(i.merchant_wallet).toLowerCase()))]

  let scanned = 0, matched = 0, review = 0
  // Every chain's new cursor, written in one upsert at the end instead of one
  // round trip per chain.
  const cursorRows: Array<{ chain: string; last_block: number; updated_at: string }> = []
  const moveCursor = (chain: string, last_block: number) => cursorRows.push({ chain, last_block, updated_at: new Date().toISOString() })
  // Read every chain at the same time (the slow part is the RPC round
  // trips), then handle the payments one chain after another.
  type Fetched = { fromBlock: number; toBlock: number; logs: any[] | null; burns?: any[] | null } | { error: unknown } | null
  const chainMs: Array<[string, number]> = []
  const chainsToRead = Object.entries(PAY_CHAINS).filter(([id]) => !pick || pick(id))
  const fetched = new Map<string, Fetched>(await Promise.all(chainsToRead.map(async ([chainId, chain]): Promise<[string, Fetched]> => {
    if ((chainBackoff.get(chainId)?.until ?? 0) > Date.now()) return [chainId, null]
    const t0 = Date.now()
    try { return await readChain() } finally { chainMs.push([chainId, Date.now() - t0]) }
    async function readChain(): Promise<[string, Fetched]> {
      const isArc = chainId === 'Arc_Testnet'
      // Arc: open orders only (plain Arc receives are handled by the app).
      const wallets = isArc ? orderWallets : [...new Set([...orderWallets, ...merchantWallets])]
      // One RPC endpoint per chain per run for the head, the logs and the
      // check below, so the logs come from a node that has reached toBlock
      // (two load-balanced endpoints can be at different heights, and a
      // lagging one would let the cursor skip blocks it hadn't indexed).
      let lastErr: unknown = null
      for (const url of chain.rpcs.filter(u => u && !u.endsWith('/'))) {
        try {
          const head = parseInt(await rpc([url], 'eth_blockNumber', [], WATCH_RPC_TIMEOUT_MS), 16)
          if (!Number.isFinite(head)) throw new Error('bad eth_blockNumber')
          // Only blocks deep enough to be safe from reorgs (Arc: final at once).
          const latest = head - confirmationsFor(chainId)
          const fromBlock = (cursorOf.get(chainId) ?? (latest - START_LOOKBACK)) + 1
          const toBlock = Math.min(latest, fromBlock + (SCAN_RANGE[chainId] ?? DEFAULT_RANGE) - 1)
          if (fromBlock > toBlock) return [chainId, null]
          if (wallets.length === 0) return [chainId, { fromBlock, toBlock, logs: null }]
          // The node that answered must have the last block it was asked about -
          // asked alongside the logs instead of after them.
          const hasBlock = async (n: number) => {
            const end = await rpc([url], 'eth_getBlockByNumber', [hex(n), false], WATCH_RPC_TIMEOUT_MS)
            if (!end?.hash) throw new Error(`node behind block ${n}`)
          }
          // CCTP burns into Arc from this chain (best effort: a failed read
          // only skips them, the payer's app still reports its own).
          // "beyond current head": a load-balanced node behind the one that
          // gave the head. Not logged here; retried once below, after
          // hasBlock has seen toBlock, and logged only if that fails too.
          let burnsBehindHead = false
          const burnsIn = (f: number, t: number) => chain.route !== 'ub' ? Promise.resolve(null)
            : rpc([url], 'eth_getLogs', [{ address: BURN_MESSENGERS, topics: [DEPOSIT_FOR_BURN_TOPIC, pad(chain.usdc)], fromBlock: hex(f), toBlock: hex(t) }], WATCH_RPC_TIMEOUT_MS)
              .then((l: any) => (Array.isArray(l) ? l : null), (e: unknown) => {
                const msg = errText(e)
                if (!burnsBehindHead && /beyond current head/i.test(msg)) { burnsBehindHead = true; return null }
                console.warn('[merchant-pay/watch] burns', chainId, msg); return null
              })
          const [read, , burnsFull] = await Promise.all([
            scanLogs([url], {
              address: isArc ? ARC_NATIVE_EMITTER : chain.usdc,
              topics: [TRANSFER_TOPIC, null, wallets.map(pad)],
            }, fromBlock, toBlock, latest, WATCH_RPC_TIMEOUT_MS),
            hasBlock(toBlock),
            burnsIn(fromBlock, toBlock),
          ])
          // A pruned-history skip can read past toBlock: check that end too.
          if (read.toBlock > toBlock) await hasBlock(read.toBlock)
          // The Transfer read may have covered a different range: burns for that one.
          const burns = read.fromBlock === fromBlock && read.toBlock === toBlock
            ? (burnsFull === null && burnsBehindHead ? await burnsIn(fromBlock, toBlock) : burnsFull)
            : await burnsIn(read.fromBlock, read.toBlock)
          return [chainId, { ...read, burns }]
        } catch (e) {
          lastErr = e
        }
      }
      return [chainId, { error: lastErr ?? new Error('no RPC answered') }]
    }
  })))
  const readMs = Date.now() - runStart

  for (const [chainId, chain] of chainsToRead) {
    try {
      const f = fetched.get(chainId)
      if (!f) continue
      if ('error' in f) { chainFailed(chainId); throw f.error }
      chainBackoff.delete(chainId)
      const { toBlock } = f
      const isArc = chainId === 'Arc_Testnet'
      if (f.logs === null) {
        moveCursor(chainId, toBlock)
        continue
      }
      const logs = f.logs
      scanned += 1
      const blockTime = new Map<string, number>()
      // One CCTP burn into `to`'s Arc balance: the order it names (or the one
      // order it exactly pays), parked for review when several could fit, or
      // else a shop payment. Returns 1 when something was recorded.
      const recordBurn = async (tx: string, to: string, blockNumber: string): Promise<number> => {
        const [{ data: known }, { data: queued }] = await Promise.all([
          db.from('merchant_payments').select('id').eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).maybeSingle(),
          db.from('merchant_unmatched_deposits').select('id').eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).maybeSingle(),
        ])
        if (known || queued) return 0
        const [t, r] = await Promise.all([
          rpc(chain.rpcs, 'eth_getTransactionByHash', [tx]).catch(() => null),
          rpc(chain.rpcs, 'eth_getTransactionReceipt', [tx]).catch(() => null),
        ])
        const via = cctpToArc(t, r, chain.usdc, to)
        if (!via) return 0
        const from = via.from
        if (from === to || GATEWAY_CONTRACTS.has(from) || isKnownInternalContract(from, P2P_ESCROWS)) return 0
        if (!blockTime.has(blockNumber)) {
          const b = await rpc(chain.rpcs, 'eth_getBlockByNumber', [blockNumber, false]).catch(() => null)
          blockTime.set(blockNumber, b?.timestamp ? parseInt(b.timestamp, 16) * 1000 : Date.now())
        }
        const at = blockTime.get(blockNumber)!
        const mine = intents.filter((i: any) => String(i.merchant_wallet).toLowerCase() === to && new Date(i.created_at).getTime() <= at + 60_000)
        const isLate = (i: any) => i.status === 'cancelled' || i.status === 'expired' || (!!i.expires_at && new Date(i.expires_at).getTime() < at)
        const custOf = (i: any) => (i.customer_user_id && !i.customer_user_from_payment ? custWallet.get(String(i.customer_user_id)) : null) ?? null
        const paidOnes = mine.filter((i: any) => i.status === 'paid')
        const live = mine.filter((i: any) => i.status !== 'paid' && !isLate(i))
        const lateOnes = mine.filter((i: any) => i.status !== 'paid' && isLate(i))
        const ids = new Set(via.memoIds)
        const byMemo = (list: any[]) => list.find((i: any) => ids.has(memoIdOf(String(i.code))) && (!custOf(i) || custOf(i) === from))
        let target: any = ids.size ? (byMemo(live) ?? byMemo(lateOnes) ?? byMemo(paidOnes)) : undefined
        if (!target) {
          const dueOf = (i: any) => Number(i.requested_amount) - Number(i.received_amount)
          const allowed = live.filter((i: any) => { const cw = custOf(i); return !cw || cw === from })
          const exact = allowed.filter((i: any) => Math.abs(dueOf(i) - via.amount) <= 0.000001)
          const theirs = live.filter((i: any) => custOf(i) === from)
          const close = allowed.filter((i: any) => !custOf(i) && Math.abs(dueOf(i) - via.amount) <= Math.max(0.1 * dueOf(i), 0.01))
          if (exact.length === 1) target = exact[0]
          else if (theirs.length === 1) target = theirs[0]
          else if (exact.length || theirs.length || close.length) {
            const list = exact.length ? exact : theirs.length ? theirs : close
            await db.from('merchant_unmatched_deposits').insert({
              merchant_wallet: to, source_chain: chainId, tx_hash: tx, from_address: from, amount: via.amount,
              reason: exact.length ? 'multiple_orders' : 'amount_mismatch', candidate_codes: list.map((c: any) => c.code),
            })
            review += 1
            return 0
          }
        }
        if (target) {
          const out: any = await recordPayment(null, target, chainId, tx, null, { orderNumber: null, amount: null }, 'watcher', { minedAt: at })
          if (!out?.ok || out.duplicate) return 0
          const { data: fresh } = await db.from('merchant_payment_intents').select('*').eq('id', target.id).maybeSingle()
          const k = intents.indexOf(target)
          if (k >= 0) { if (fresh && ['pending', 'partially_paid', 'expired', 'paid'].includes(fresh.status)) intents[k] = fresh; else intents.splice(k, 1) }
          return 1
        }
        if (!merchantWallets.has(to)) return 0
        // No order: a shop payment into the business's Arc balance (stored as
        // external_arc, like the payer's app reports it - see shop_pay).
        const screen = await screenSender(chainId, from)
        const { data: out, error: dErr } = await db.rpc('merchant_record_direct', {
          p_wallet: to, p_tx: tx, p_from: from, p_amount: via.amount, p_screen: screen, p_chain: chainId,
        })
        if (dErr) { console.error('[merchant-pay/watch] burn direct', chainId, tx, dErr.message); return 0 }
        if (out !== 'recorded') return 0
        await db.from('merchant_payments').update({ method: 'external_arc' })
          .eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).eq('method', 'external_ub')
        return 1
      }
      // Lowest block holding a mint we couldn't explain yet: rescanned next run.
      let holdBlock: number | null = null
      for (const log of logs ?? []) {
        const to = ('0x' + String(log.topics?.[2]).slice(-40)).toLowerCase()
        let from = ('0x' + String(log.topics?.[1]).slice(-40)).toLowerCase()
        if (from === to) continue // self-sends
        // MeshPortCheckout's payout to the merchant: the payment is the customer's,
        // for the full price (its Paid event) - not the contract's net transfer.
        let checkoutPrice: number | null = null
        if (isArc && MESHPORT_CHECKOUT && from === MESHPORT_CHECKOUT) {
          const r = await rpc(chain.rpcs, 'eth_getTransactionReceipt', [log.transactionHash]).catch(() => null)
          const paid = r ? checkoutPaid(r, to, MESHPORT_CHECKOUT) : null
          if (!paid) continue // the fee wallet's share, or not a payment to this merchant
          from = paid.payer
          checkoutPrice = paid.price
        }
        if (GATEWAY_CONTRACTS.has(from)) continue // the business's own Unified Balance withdrawals
        // MeshPort's own contracts - a P2P escrow release, a swap's output, a
        // BulkPay payout - are never a customer paying an order.
        if (isKnownInternalContract(from, P2P_ESCROWS)) continue
        // A mint (from 0x0) on another chain is USDC arriving through CCTP:
        // usually the merchant's own Transfer Funds from Arc, otherwise
        // someone paying through a bridge. Recorded (own transfers with the
        // merchant's own address as sender, bridge payments with 0x0) and
        // never auto-matched to an order - there's no paying wallet to check.
        const minted = from === ZERO
        if (minted && (isArc || !merchantWallets.has(to))) continue
        let atomic = 0n
        try { atomic = BigInt(log.data) } catch { continue }
        const amount = checkoutPrice ?? Number(isArc ? atomic / 1_000_000_000_000n : atomic) / 1e6
        if (!(amount > 0)) continue
        const tx = String(log.transactionHash).toLowerCase()

        const { data: known } = await db.from('merchant_payments').select('id').eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).maybeSingle()
        const { data: queued } = await db.from('merchant_unmatched_deposits').select('id').eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).maybeSingle()
        const matchOrder = async () => {
        // A P2P trade's release (the buyer's USDC from escrow) is not an order
        // payment, even when it's exactly what an open order is due.
        const { data: p2p } = await db.from('p2p_trades').select('id').ilike('tx_hash', tx).limit(1)
        if (p2p?.length) return

        if (!blockTime.has(log.blockNumber)) {
          const b = await rpc(chain.rpcs, 'eth_getBlockByNumber', [log.blockNumber, false]).catch(() => null)
          blockTime.set(log.blockNumber, b?.timestamp ? parseInt(b.timestamp, 16) * 1000 : Date.now())
        }
        const at = blockTime.get(log.blockNumber)!

        // This merchant's orders that existed when the deposit landed: open
        // ones, and (as a last resort, recorded late) ones that had expired
        // within a day or were cancelled.
        const mine = intents.filter((i: any) => {
          if (String(i.merchant_wallet).toLowerCase() !== to) return false
          if (new Date(i.created_at).getTime() > at + 60_000) return false
          return true
        })
        const isLate = (i: any) => i.status === 'cancelled' || i.status === 'expired'
          || (!!i.expires_at && new Date(i.expires_at).getTime() < at)
        const paidOnes = mine.filter((i: any) => i.status === 'paid')
        const live = mine.filter((i: any) => i.status !== 'paid' && !isLate(i))
        const lateOnes = mine.filter((i: any) => i.status !== 'paid' && isLate(i)
          && (i.status === 'cancelled' || !i.expires_at || at - new Date(i.expires_at).getTime() <= LATE_WINDOW_MS))
        const dueOf = (i: any) => Number(i.requested_amount) - Number(i.received_amount)
        // The customer an order was made for (not one filled in from a part payment).
        const custOf = (i: any) => (i.customer_user_id && !i.customer_user_from_payment ? custWallet.get(String(i.customer_user_id)) : null) ?? null
        // An order naming a customer only ever takes deposits from that customer.
        const allowed = live.filter((i: any) => { const cw = custOf(i); return !cw || cw === from })

        const record = async (i: any) => {
          const out: any = await recordPayment(null, i, chainId, tx, null, { orderNumber: null, amount: null }, 'watcher', { minedAt: at })
          if (out?.ok && !out.duplicate) {
            matched += 1
            // Refresh what's still due for the next deposit in this run.
            const { data: fresh } = await db.from('merchant_payment_intents').select('*').eq('id', i.id).maybeSingle()
            const k = intents.indexOf(i)
            if (k >= 0) { if (fresh && ['pending', 'partially_paid', 'expired', 'paid'].includes(fresh.status)) intents[k] = fresh; else intents.splice(k, 1) }
          }
        }
        const park = async (list: any[], reason: 'multiple_orders' | 'amount_mismatch') => {
          await db.from('merchant_unmatched_deposits').insert({
            merchant_wallet: to, source_chain: chainId, tx_hash: tx, from_address: from, amount, reason,
            candidate_codes: list.map((c: any) => c.code),
          })
          review += 1
        }

        // 0) Sent with the order attached (Arc memo): that order, whatever the
        //    amount - also an expired or cancelled one (recorded late), or one
        //    already paid (recorded as an overpayment).
        if (isArc && mine.length) {
          const ids = new Set(await txMemoIds(chain.rpcs, tx))
          // An order made for a named customer still only takes that customer's payment.
          const byMemo = (list: any[]) => list.find((i: any) => ids.has(memoIdOf(String(i.code))) && (!custOf(i) || custOf(i) === from))
          const named = ids.size ? (byMemo(live) ?? byMemo(lateOnes) ?? byMemo(paidOnes)) : undefined
          if (named) { await record(named); return }
        }

        // 1) Exact amount.
        const exact = allowed.filter((i: any) => Math.abs(dueOf(i) - amount) <= 0.000001)
        if (exact.length === 1) { await record(exact[0]); return }
        if (exact.length > 1) { await park(exact, 'multiple_orders'); return }

        // 2) From the customer an order was made for: partial / split payment
        //    (less than due) or overpayment (more) - linked to that order.
        const theirs = live.filter((i: any) => custOf(i) === from)
        if (theirs.length === 1) { await record(theirs[0]); return }
        if (theirs.length > 1) { await park(theirs, 'amount_mismatch'); return }

        // 3) Anyone else, within ±10% of what an order is due → merchant decides.
        const close = allowed
          .filter((i: any) => !custOf(i) && Math.abs(dueOf(i) - amount) <= Math.max(0.1 * dueOf(i), 0.01))
          .sort((a: any, b: any) => Math.abs(dueOf(a) - amount) - Math.abs(dueOf(b) - amount))
        if (close.length > 0) { await park(close, 'amount_mismatch'); return }

        // 4) No open order fits: one that expired within a day or was
        //    cancelled, for exactly this amount (or from its named customer),
        //    gets it - recorded late. Ambiguous → left as a plain transfer.
        const lateAllowed = lateOnes.filter((i: any) => { const cw = custOf(i); return !cw || cw === from })
        const lateExact = lateAllowed.filter((i: any) => Math.abs(dueOf(i) - amount) <= 0.000001)
        if (lateExact.length === 1) { await record(lateExact[0]); return }
        const lateTheirs = lateOnes.filter((i: any) => custOf(i) === from)
        if (lateExact.length === 0 && lateTheirs.length === 1) { await record(lateTheirs[0]); return }
        // 5) Nothing close - not an order payment. On another chain it is a
        //    Shop payment: recorded now (marked direct), one alert, counted in
        //    Payments and totals. (Arc transfers like this are picked up by
        //    business-direct.) Never sent for review: no order, nothing to pick.
        if (!isArc && !minted && merchantWallets.has(to)) {
          const screenFlag = from !== to ? await screenSender(chainId, from) : null
          const { error: dErr } = await db.rpc('merchant_record_direct', {
            p_wallet: to, p_tx: tx, p_from: from, p_amount: amount, p_screen: screenFlag, p_chain: chainId,
          })
          if (dErr) console.error('[merchant-pay/watch] direct record', chainId, tx, dErr.message)
          else matched += 1
        }
        }
        if (!known && !queued && !minted) await matchOrder()

        // Other chains: record the payment for the merchant (notified as
        // "Payment received on Base"; orders are named, so they aren't
        // notified twice). Moved to Arc by the merchant's Claim All.
        if (!isArc && merchantWallets.has(to)) {
          const { data: paid } = await db.from('merchant_payments').select('order_number').eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).maybeSingle()
          // Who sent a mint: the MeshPort transfer it is the arrival of. Its
          // row is the sender's (the merchant's own transfer, or a customer
          // paying through Multichain Transfer). This used to look only at the
          // merchant's own rows and then fall back to "any own transfer to
          // this chain in the last 6h" - so a customer's payment counted as
          // the merchant's own USDC: wrong wording, and no "Payment received".
          let sender = from
          if (minted) {
            const chains = [chainId, chainId === 'Polygon_Sepolia' ? 'Polygon_Amoy_Testnet' : chainId]
            // 1) The transfer whose arrival this exact mint is (any wallet).
            const { data: exact } = await db.from('activity').select('wallet_address')
              .eq('activity_type', 'bridge').ilike('destination_tx_hash', tx).limit(1)
            let by: string | null = exact?.[0]?.wallet_address ? String(exact[0].wallet_address).toLowerCase() : null
            if (!by) {
              // 2) Its arrival isn't written yet: an open transfer to this chain,
              //    from the merchant or naming the merchant, sending this amount
              //    plus Circle's fee (under 1 USDC).
              const { data: open } = await db.from('activity').select('wallet_address, amount, created_at')
                .eq('activity_type', 'bridge').in('destination_chain', chains).is('destination_tx_hash', null)
                .or(`wallet_address.ilike.${to},counterparty_address.ilike.${to}`)
                .gte('amount', amount).lte('amount', amount + 1)
                .gte('created_at', new Date(Date.now() - OWN_TRANSFER_WINDOW_MS).toISOString())
                .order('created_at', { ascending: false }).limit(1)
              by = open?.[0]?.wallet_address ? String(open[0].wallet_address).toLowerCase() : null
            }
            if (!by) {
              // Held only with a known block time - an unreadable one must never stall the cursor.
              const b = await rpc(chain.rpcs, 'eth_getBlockByNumber', [log.blockNumber, false]).catch(() => null)
              const minedAt = b?.timestamp ? parseInt(b.timestamp, 16) * 1000 : NaN
              if (Number.isFinite(minedAt) && Date.now() - minedAt < OWN_TRANSFER_HOLD_MS) {
                const bn = parseInt(String(log.blockNumber), 16)
                if (Number.isFinite(bn)) holdBlock = holdBlock == null ? bn : Math.min(holdBlock, bn)
                continue
              }
            }
            // The merchant's own transfer keeps the merchant as sender; a
            // customer's names them; a bridge from outside MeshPort stays 0x0.
            sender = by ?? ZERO
          }
          const { data: already } = await db.from('merchant_chain_receipts').select('id')
            .eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', to).maybeSingle()
          if (!already) {
            const screenFlag = sender !== to ? await screenSender(chainId, sender) : null
            const { data: added } = await db.from('merchant_chain_receipts').upsert({
              merchant_wallet: to, source_chain: chainId, tx_hash: tx, from_address: sender, amount,
              order_number: paid?.order_number ?? null, screen_flag: screenFlag,
            }, { onConflict: 'source_chain,tx_hash,merchant_wallet', ignoreDuplicates: true }).select('id')
            // An order payment was already flagged (and notified) by recordPayment.
            if (screenFlag && added?.length && !paid) {
              const m = screenMsg(screenFlag)
              await notifyMerchant(to, 'merchant_payment_screened', m.title,
                `${usd2(amount)} USDC on ${chain.label} came from ${short(sender)}, which ${m.why}. Check before you hand over goods or refund.`)
            }
          }
        }
      }
      // CCTP burns paying a business straight into its Arc balance.
      if (!isArc && f.burns?.length) {
        const watched = new Set([...orderWallets, ...merchantWallets])
        const done = new Set<string>()
        for (const bl of f.burns) {
          const tx = String(bl?.transactionHash ?? '').toLowerCase()
          if (!/^0x[0-9a-f]{64}$/.test(tx) || done.has(tx)) continue
          done.add(tx)
          // Any 32-byte word of the event that is a watched address (the
          // mint recipient); cctpToArc below checks the burn itself.
          const data = String(bl.data ?? '').replace(/^0x/, '').toLowerCase()
          const recipients = new Set<string>()
          for (let k = 0; k + 64 <= data.length; k += 64) {
            const w = data.slice(k, k + 64)
            if (w.startsWith('000000000000000000000000') && watched.has('0x' + w.slice(24))) recipients.add('0x' + w.slice(24))
          }
          for (const to of recipients) {
            try { matched += await recordBurn(tx, to, String(bl.blockNumber)) }
            catch (e) { console.error('[merchant-pay/watch] burn', chainId, tx, errText(e)) }
          }
        }
      }
      // A held mint's block is read again next run (every write above is idempotent).
      moveCursor(chainId, holdBlock != null ? holdBlock - 1 : toBlock)
    } catch (e) {
      console.error('[merchant-pay/watch]', chainId, e instanceof Error ? e.message : e)
    }
  }
  if (mem) {
    for (const r of cursorRows) { cursorOf.set(r.chain, r.last_block); mem.dirty.set(r.chain, r) }
    if (Date.now() - mem.savedAt >= CURSOR_SAVE_MS) await saveWatchCursors(mem)
  } else if (cursorRows.length) {
    const { error } = await db.from('merchant_deposit_cursors').upsert(cursorRows)
    if (error) console.error('[merchant-pay/watch] cursor save failed:', error.message)
  }
  const totalMs = Date.now() - runStart
  if (totalMs > 2 * WATCH_PASS_MS) {
    const slow = chainMs.sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, ms]) => `${c}=${ms}ms`).join(' ')
    console.info(`[merchant-pay/watch] run ${totalMs}ms (reads done at ${readMs}ms) slowest: ${slow}`)
  }
  return { scanned, matched, review }
}

Deno.serve(async (req: Request) => {
  const preflight = handleOptionsFor(req)
  if (preflight) return preflight
  if (req.method !== 'POST') return jsonFor(req, { error: 'Method not allowed' }, 405)

  let b: Record<string, unknown> = {}
  try { b = await req.json() } catch { /* validated below */ }
  const action = String(b.action ?? '')

  if (action === 'watch') {
    if (!isServiceCaller(req)) return jsonFor(req, { error: 'Forbidden' }, 403)
    // Runs until ~57s after this call; the next minute's call waits (up to
    // 20s) for this one's last pass, so the loops hand over without a gap or
    // an overlap - and a slow last pass never makes a minute skip.
    const callStart = Date.now()
    const loop = (async () => {
      let got = false
      while (!got && Date.now() - callStart < WATCH_HANDOVER_MS) {
        const data = await viaSql('watch lock', async sql => (await sql`select public.merchant_watch_lock_acquire(${70}::int) as ok`)[0]?.ok,
          async () => (await db.rpc('merchant_watch_lock_acquire', { p_seconds: 70 })).data)
        got = data === true
        if (!got) await new Promise(r => setTimeout(r, 3_000))
      }
      if (!got) { console.warn('[merchant-pay/watch] previous loop still running - skipped'); return }
      const cursors = newWatchCursors()
      try {
        const end = callStart + WATCH_LOOP_MS
        // Each group writes only its own chains' cursors.
        // Solana runs beside them on its own, slower pass (rate-limited RPC).
        const groups: Array<{ run: () => Promise<unknown>; every: number; tag: string }> = [
          ...WATCH_GROUPS.map(inGroup => ({ run: () => watchDeposits(inGroup, cursors), every: WATCH_PASS_MS, tag: 'watch' })),
          { run: () => watchSolana(), every: SOLANA_PASS_MS, tag: 'watch-solana' },
        ]
        await Promise.all(groups.map(async g => {
          for (;;) {
            const t0 = Date.now()
            try { await g.run() }
            catch (e) { console.error(`[merchant-pay/${g.tag}]`, e instanceof Error ? e.message : e) }
            const wait = Math.max(0, g.every - (Date.now() - t0))
            if (Date.now() + wait >= end) break
            if (wait) await new Promise(r => setTimeout(r, wait))
          }
        }))
      } finally {
        await saveWatchCursors(cursors).catch(e => console.error('[merchant-pay/watch] cursor flush failed:', e instanceof Error ? e.message : e))
        await viaSql('watch unlock', async sql => { await sql`select public.merchant_watch_lock_release()` },
          () => db.rpc('merchant_watch_lock_release').then(() => {}, () => {})).catch(() => {})
      }
    })()
    // In the background - the cron caller hangs up after a few seconds.
    // @ts-ignore - EdgeRuntime is available in the Supabase Edge Functions runtime
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) { EdgeRuntime.waitUntil(loop); return jsonFor(req, { started: true }) }
    await loop
    return jsonFor(req, { done: true })
  }

  // Scan one chain now (a business's app saw money land there). Usually the
  // watch loop is already running and records it within seconds - then this
  // just answers busy.
  if (action === 'nudge') {
    const chainId = String(b.chain ?? '')
    if (!PAY_CHAINS[chainId] || chainId === 'Arc_Testnet') return jsonFor(req, { error: 'Unknown chain' }, 400)
    const who = await caller(req)
    if (!who?.wallet) return jsonFor(req, { error: 'Unauthorized' }, 401)
    const [{ data: app }, { data: biz }] = await Promise.all([
      db.from('merchant_applications').select('id').ilike('wallet_address', who.wallet).eq('status', 'approved').limit(1),
      db.from('users').select('id').eq('account_type', 'business').ilike('wallet_address', who.wallet).limit(1),
    ])
    if (!app?.length && !biz?.length) return jsonFor(req, { error: 'Forbidden' }, 403)
    const { data: got } = await db.rpc('merchant_watch_lock_acquire', { p_seconds: 30 })
    if (got !== true) return jsonFor(req, { skipped: 'busy' })
    try { return jsonFor(req, await watchDeposits(id => id === chainId)) }
    catch (e) { console.error('[merchant-pay/nudge]', e instanceof Error ? e.message : e); return jsonFor(req, { error: 'nudge failed' }, 500) }
    finally { await db.rpc('merchant_watch_lock_release').then(() => {}, () => {}) }
  }

  if (action === 'dismiss') {
    const who = await caller(req)
    const { data: dep } = await db.from('merchant_unmatched_deposits').select('*').eq('id', String(b.depositId ?? '')).maybeSingle()
    if (!who?.wallet || !dep || dep.merchant_wallet !== who.wallet) return jsonFor(req, { error: 'Not found' }, 404)
    await db.from('merchant_unmatched_deposits').update({ status: 'dismissed', updated_at: new Date().toISOString() }).eq('id', dep.id)
    return jsonFor(req, { ok: true })
  }

  // A signed-in MeshPort customer paid a business with no order (its Shop QR,
  // username or address): the app hands the transaction over once it is sent.
  // Checked on-chain - USDC to the business's wallet, sent from the caller's own
  // wallet - and recorded at once as a direct Shop payment with the store,
  // counter and note the QR carried, so the business is told straight away.
  // Nothing is created before the payment and nothing expires. If the
  // background recorder (business-direct) got there first, it only gets tagged.
  // A payment to a shop's fixed QR: no order, the store / counter / note come
  // with it. `shop_pay`: a signed-in MeshPort payer's own Arc transfer (the
  // sender must be the caller). `shop_pay_external`: a payer outside MeshPort
  // on any supported EVM chain - the transfer itself is the proof, and it can
  // only credit the business it paid.
  if (action === 'shop_pay' || action === 'shop_pay_external') {
    const external = action === 'shop_pay_external'
    const who = external ? null : await caller(req)
    if (!external && !who?.wallet) return jsonFor(req, { error: 'Unauthorized' }, 401)
    const chainId = external ? String(b.chain ?? '') : 'Arc_Testnet'
    const chain = PAY_CHAINS[chainId]
    if (!chain) return jsonFor(req, { error: "This network isn't supported." }, 400)
    const tx = String(b.txHash ?? '').toLowerCase()
    const username = String(b.username ?? '').trim().toLowerCase().replace(/\.arc$/, '')
    if (!/^0x[0-9a-f]{64}$/.test(tx) || !username) return jsonFor(req, { error: 'Invalid payment' }, 400)
    const uuidOrNull = (v: unknown) => (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v) ? v : null)
    const store = uuidOrNull(b.store)
    const counter = uuidOrNull(b.counter)
    const note = typeof b.note === 'string' ? b.note.trim().slice(0, 140) : ''
    try {
      const { data: owner } = await db.from('users').select('auth_uid').ilike('username', username.replace(/[\\%_]/g, c => '\\' + c)).maybeSingle()
      const { data: app } = owner?.auth_uid
        ? await db.from('merchant_applications').select('wallet_address').eq('auth_uid', owner.auth_uid).eq('status', 'approved')
            .order('created_at', { ascending: false }).limit(1).maybeSingle()
        : { data: null as any }
      const wallet = app?.wallet_address ? String(app.wallet_address).toLowerCase() : null
      if (!wallet) return jsonFor(req, { error: 'Not found' }, 404)
      const receipt = await rpc(chain.rpcs, 'eth_getTransactionReceipt', [tx]).catch(() => null)
      if (!receipt) return jsonFor(req, { pending: true })
      if (receipt.status !== '0x1') return jsonFor(req, { error: 'The transaction failed on-chain.' }, 409)
      // Other chains: wait for the same depth the watcher uses before counting.
      if (external && chainId !== 'Arc_Testnet') {
        const head = parseInt(String(await rpc(chain.rpcs, 'eth_blockNumber', []).catch(() => '0x0')), 16)
        if (!(head - parseInt(String(receipt.blockNumber), 16) >= confirmationsFor(chainId))) return jsonFor(req, { pending: true })
      }
      let { amount, from } = usdcToMerchant(receipt, chain.usdc, wallet, chainId)
      // Paid from this chain straight into the business's Arc balance.
      let viaCctp: ReturnType<typeof cctpToArc> = null
      if (!(amount > 0) && chain.route === 'ub') {
        const t = await rpc(chain.rpcs, 'eth_getTransactionByHash', [tx]).catch(() => null)
        viaCctp = cctpToArc(t, receipt, chain.usdc, wallet)
        if (viaCctp) { amount = viaCctp.amount; from = viaCctp.from }
      }
      if (!(amount > 0) || !from) return jsonFor(req, { error: "This transaction didn't send USDC to the business." }, 409)
      if (who && from !== who.wallet) return jsonFor(req, { error: "This transaction wasn't sent from your wallet." }, 409)
      // Naming an order (Arc memo): that order takes it, not a direct payment.
      if (chain.route === 'direct' && (await txMemoIds(chain.rpcs, tx)).length) return jsonFor(req, { ok: true, skipped: 'order' })
      const screen = await screenSender(chainId, from)
      const { data: out, error } = await db.rpc('merchant_record_direct', {
        p_wallet: wallet, p_tx: tx, p_from: from, p_amount: amount, p_screen: screen, p_chain: chainId,
        p_store: store, p_counter: counter, p_note: note || null,
      })
      if (error) throw error
      // Paid over CCTP straight into the business's Arc balance: nothing
      // landed in its wallet on that chain, so it isn't stored as an
      // other-chain deposit (external_ub, which waits for a Settle) but as
      // external_arc, like an order paid the same way. merchant_record_direct
      // writes external_ub for every non-Arc chain, so the type is set here.
      if (viaCctp && (out === 'recorded' || out === 'exists')) {
        const { error: mErr } = await db.from('merchant_payments').update({ method: 'external_arc' })
          .eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', wallet).eq('method', 'external_ub')
        if (mErr) console.error('[merchant-pay/shop_pay] cctp method', tx, mErr.message)
      }
      // Already recorded (the background recorder got there first): tag it
      // only while it's fresh and untagged. Anyone can call this with any old
      // transaction, so it must not move a past payment to another store or
      // counter.
      if (out === 'exists' && (store || counter || note)) {
        const { data: pr } = await db.from('merchant_payments').select('intent_id')
          .eq('source_chain', chainId).eq('tx_hash', tx).eq('merchant_wallet', wallet).limit(1).maybeSingle()
        const { data: it } = pr?.intent_id
          ? await db.from('merchant_payment_intents').select('direct, store_id, counter_id, created_at').eq('id', pr.intent_id).maybeSingle()
          : { data: null as any }
        const fresh = it?.created_at && Date.now() - Date.parse(String(it.created_at)) < 30 * 60_000
        if (it?.direct && !it.store_id && !it.counter_id && fresh) {
          await db.rpc('merchant_tag_direct', { p_wallet: wallet, p_tx: tx, p_store: store, p_counter: counter, p_note: note || null, p_chain: chainId })
        }
      }
      return jsonFor(req, { ok: true, result: out })
    } catch (e) {
      console.error(`[merchant-pay/${action}]`, e instanceof Error ? e.message : e)
      return jsonFor(req, { error: 'Something went wrong - try again' }, 500)
    }
  }

  // MeshPort scanned a wallet payment QR (address + amount, no link): the
  // newest open order for that wallet with exactly that amount due, if any.
  if (action === 'find') {
    // Signed-in MeshPort users only (the in-app scanner) - open order codes
    // must not be enumerable by anyone walking amounts for a public wallet.
    const finder = await caller(req)
    if (!finder?.userId) return jsonFor(req, { order: null })
    const wallet = String(b.wallet ?? '').toLowerCase()
    const amt = Number(b.amount)
    if (!/^0x[0-9a-f]{40}$/.test(wallet) || !(Number.isFinite(amt) && amt > 0)) return jsonFor(req, { order: null })
    try {
      const { data } = await db.from('merchant_payment_intents').select('code, order_number, requested_amount, received_amount, expires_at')
        .eq('merchant_wallet', wallet).in('status', ['pending', 'partially_paid'])
        .gt('created_at', new Date(Date.now() - 30 * 86400_000).toISOString())
        .order('created_at', { ascending: false }).limit(50)
      const hit = (data ?? []).find((i: any) =>
        (!i.expires_at || new Date(i.expires_at).getTime() > Date.now())
        && Math.abs(Number(i.requested_amount) - Number(i.received_amount) - amt) <= 1e-6)
      return jsonFor(req, { order: hit ? { code: hit.code, orderNumber: hit.order_number ?? null } : null })
    } catch { return jsonFor(req, { order: null }) }
  }

  const code = String(b.code ?? '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32)
  if (!code) return jsonFor(req, { error: 'Missing payment code' }, 400)

  try {
    const i = await loadIntent(code)
    if (!i) return jsonFor(req, { error: 'Payment request not found' }, 404)

    if (action === 'get') return jsonFor(req, publicView(i, await loadPayments(i.id)))

    if (action === 'assign') {
      // The merchant picks which order a "needs review" deposit paid.
      const who = await caller(req)
      if (who?.authUid !== i.merchant_auth_uid) return jsonFor(req, { error: 'Not found' }, 404)
      const { data: dep } = await db.from('merchant_unmatched_deposits').select('*').eq('id', String(b.depositId ?? '')).maybeSingle()
      if (i.status === 'cancelled') return jsonFor(req, { error: 'This order was cancelled.' }, 409)
      if (!dep || dep.status !== 'needs_review' || dep.merchant_wallet !== String(i.merchant_wallet).toLowerCase()) return jsonFor(req, { error: 'Deposit not found' }, 404)
      const out: any = await recordPayment(req, i, dep.source_chain, dep.tx_hash, who, { orderNumber: null, amount: null }, 'merchant')
      if (out.error) return jsonFor(req, { error: out.error }, out.status ?? 400)
      if (out.pending) return jsonFor(req, { error: 'Not confirmed on-chain yet - try again shortly' }, 409)
      await db.from('merchant_unmatched_deposits').update({ status: 'assigned', assigned_code: i.code, updated_at: new Date().toISOString() }).eq('id', dep.id)
      const fresh = await loadIntent(code)
      return jsonFor(req, publicView(fresh, await loadPayments(i.id)))
    }

    if (action === 'complete') {
      // Merchant marks the order completed (paid in cash, settled elsewhere…).
      // No payment is invented: received_amount stays what was really paid.
      const who = await caller(req)
      if (who?.authUid !== i.merchant_auth_uid) return jsonFor(req, { error: 'Not found' }, 404)
      const st = effectiveStatus(i)
      if (st === 'paid') return jsonFor(req, { error: `${orderName(i)} is already completed.` }, 409)
      if (st === 'cancelled') return jsonFor(req, { error: 'This order was cancelled.' }, 409)
      const note = typeof b.note === 'string' ? b.note.trim().slice(0, 140) : ''
      const now = new Date().toISOString()
      await db.from('merchant_payment_intents').update({
        status: 'paid', paid_at: i.paid_at ?? now, completed_by_merchant: true, completed_at: now, completed_note: note || null,
      }).eq('id', i.id)
      const fresh = await loadIntent(code)
      return jsonFor(req, publicView(fresh, await loadPayments(i.id)))
    }

    if (action === 'submit' || action === 'verify') {
      const who = await caller(req)
      if (action === 'verify' && who?.authUid !== i.merchant_auth_uid) return jsonFor(req, { error: 'Not found' }, 404)
      if (i.status === 'cancelled') return jsonFor(req, { error: 'This payment request was cancelled.' }, 409)
      const orderNumber = typeof b.orderNumber === 'string' ? b.orderNumber.trim().slice(0, 32) : ''
      const amt = b.amount == null ? null : Number(b.amount)
      if (amt != null && !(Number.isFinite(amt) && amt > 0)) return jsonFor(req, { error: 'Invalid amount' }, 400)
      const out: any = await recordPayment(req, i, String(b.chain ?? ''), String(b.txHash ?? ''), who, { orderNumber: orderNumber || null, amount: amt }, action === 'verify' ? 'merchant' : 'customer')
      if (out.error) return jsonFor(req, { error: out.error }, out.status ?? 400)
      const fresh = await loadIntent(code)
      return jsonFor(req, { ...publicView(fresh, await loadPayments(i.id)), pending: !!out.pending })
    }

    if (action === 'cancel') {
      const who = await caller(req)
      // The owner, or the active staff member who made this charge (staff mode
      // shows Cancel payment on their own charges).
      const ownStaffCharge = !!who?.authUid && who.authUid === i.created_by_staff
        && !!(await db.from('business_staff').select('id').eq('owner_auth_uid', i.merchant_auth_uid)
          .eq('staff_auth_uid', who.authUid).eq('status', 'active').maybeSingle()).data
      if (who?.authUid !== i.merchant_auth_uid && !ownStaffCharge) return jsonFor(req, { error: 'Not found' }, 404)
      if (!['pending', 'expired'].includes(effectiveStatus(i)) || Number(i.received_amount) > 0) return jsonFor(req, { error: 'A payment was already made on this request.' }, 409)
      // Only from the state just read and with nothing received, so a payment
      // that lands meanwhile is never overwritten by the cancel.
      const { data: moved, error: cErr } = await db.from('merchant_payment_intents').update({ status: 'cancelled' })
        .eq('id', i.id).eq('status', i.status).or('received_amount.is.null,received_amount.eq.0').select('id')
      if (cErr) throw cErr
      if (!moved?.length) return jsonFor(req, { error: 'A payment just arrived on this request - refresh to see it.' }, 409)
      // A payment recorded a moment before (its total not counted yet): put
      // the order back as it was and count it, instead of cancelling over it.
      const { data: paidNow } = await db.from('merchant_payments').select('id').eq('intent_id', i.id).limit(1)
      if (paidNow?.length) {
        await db.from('merchant_payment_intents').update({ status: i.status }).eq('id', i.id).eq('status', 'cancelled')
        const { error: rcErr } = await db.rpc('merchant_intent_recompute', { p_intent: i.id })
        if (rcErr) throw rcErr
        return jsonFor(req, { error: 'A payment just arrived on this request - refresh to see it.' }, 409)
      }
      return jsonFor(req, publicView({ ...i, status: 'cancelled' }, []))
    }

    if (action === 'reopen') {
      // Owner only. The order is open again with no expiry; what was paid on
      // it (late payments included) is counted, so a sale paid after a
      // cancel becomes paid / part paid instead of only refundable.
      // Refused once anything on it was refunded: those payments are no
      // longer the merchant's to count.
      const who = await caller(req)
      if (who?.authUid !== i.merchant_auth_uid) return jsonFor(req, { error: 'Not found' }, 404)
      const st = effectiveStatus(i)
      const pastExpiry = !!i.expires_at && new Date(i.expires_at).getTime() < Date.now()
      if (!(st === 'cancelled' || st === 'expired' || (pastExpiry && (st === 'pending' || st === 'partially_paid')))) {
        return jsonFor(req, { error: `${orderName(i)} is still open.` }, 409)
      }
      const { data: refunded } = await db.from('merchant_refunds').select('id').eq('intent_id', i.id).limit(1)
      if (refunded?.length) return jsonFor(req, { error: `Money on ${orderName(i)} was refunded - create a new order instead.` }, 409)
      // Only from the state just read, so a concurrent cancel / reopen can't be undone.
      const { data: moved } = await db.from('merchant_payment_intents').update({ status: 'pending', expires_at: null })
        .eq('id', i.id).eq('status', i.status).select('id')
      if (!moved?.length) return jsonFor(req, { error: 'This order just changed - refresh and try again.' }, 409)
      const { error: rcErr } = await db.rpc('merchant_intent_recompute', { p_intent: i.id })
      if (rcErr) throw rcErr
      const fresh = await loadIntent(code)
      return jsonFor(req, publicView(fresh, await loadPayments(i.id)))
    }

    return jsonFor(req, { error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('[merchant-pay]', e instanceof Error ? e.message : e)
    return jsonFor(req, { error: 'Something went wrong - try again' }, 500)
  }
})
