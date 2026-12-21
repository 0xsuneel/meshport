// src/lib/merchantPay.ts
//
// Merchant payment requests (client side).
//   Merchant: create a request (amount, optional customer, note, expiry) →
//             link /paylink/r/<code> + QR; follow its status live; Manage money data.
//   Customer: open the link and pay -
//     • MeshPort user with Arc USDC  → the normal Pay/Send flow on Arc
//     • external wallet on Arc       → a USDC transfer on Arc, signed in the wallet
//     • external wallet on a UB chain→ a USDC transfer to the merchant's
//       address on that chain; the merchant's auto-collect brings it to Arc
//       through Unified Balance.
// Payments are only ever confirmed by the merchant-pay Edge Function, which
// reads the transaction from the chain. Nothing here marks anything paid.

import { ARC_MEMO_CONTRACT, memoTransferData as encodeMemoTransfer, checkoutAddress, checkoutPayData } from './arcMemo'
export { ARC_MEMO_CONTRACT, orderMemoId } from './arcMemo'
import { encodeFunctionData, parseUnits, createPublicClient, http, erc20Abi, pad, concat, type Hex } from 'viem'
import { CCTP_DOMAINS } from '@/blockchain/chains'
import { TOKEN_MESSENGER_V2, maxFeeFromIris } from './fastCctp'
import { FORWARD_HOOK, FAST_FINALITY, ARC_DOMAIN } from './gaslessBridge'
import { IRIS } from './cctpTracker'
import { orderMemoId as orderMemoIdOf } from './arcMemo'
import { FORWARD_FRAME, ORDER_FRAME_NAME, hookFrame, upfrontFeesOn, upfrontQuote, sendUpfrontBurn, type UpfrontQuote } from './cctpUpfront'
import { supabase, invokeLinked } from './supabase'
import { pageAll } from './pageAll'
import { subscribeWithRetry } from './chatService'
import { describeFunctionsError } from './describeFunctionsError'
import { ARC_EXPLORER, ARC_CHAIN_KEY } from './chainExplorers'

/** confirmed = paid on the customer's chain · in_ledger = in the merchant's Unified Balance · collected = on Arc */
export type PaymentStage = 'confirmed' | 'in_ledger' | 'collected'

/** Where a merchant payment is right now, in merchant words. */
export function paymentStageLabel(p: { method: string; status: PaymentStage }): string {
  if (p.method !== 'external_ub') return 'Received'
  return p.status === 'confirmed' ? 'Received on another chain · waiting to settle' : p.status === 'in_ledger' ? 'Moving to Arc' : 'In Arc balance'
}
/**
 * Still on its way. A payment on another chain is already received the moment
 * it lands in the merchant's wallet there (their other-chain money) - moving it to Arc is
 * the merchant's own Claim All later. Only a transfer already moving to Arc
 * (older Unified Balance runs) is "arriving".
 */
export const isArriving = (p: { method: string; status: PaymentStage }) => p.method === 'external_ub' && p.status === 'in_ledger'

import type { PayChain } from './merchantPayBasics'
export type { PayChain } from './merchantPayBasics'

/** One line on a bill. The server recomputes totals from qty × price. */
export type InvoiceItem = { name: string; qty: number; price: number; total?: number }

export type PaymentView = {
  code: string
  /** Unique order number (ORD-100001…), assigned by the database. */
  orderNumber: string | null
  merchantName: string | null
  merchantWallet: string
  /** The payee's Solana address, when it has one: the request can be paid on Solana. */
  merchantSolana?: string | null
  merchantUsername: string | null
  merchantAvatar: string | null
  amount: number
  received: number
  currency: string
  note: string | null
  customerUsername: string | null
  kind?: 'request' | 'invoice'
  /** A normal user's request (true) vs an approved merchant's (false); unknown on older servers. */
  personal?: boolean | null
  /** 'shop_qr': opened from a business's Shop QR (a plain payment, not a request). */
  via?: string | null
  /** The business's store (branch) the order is for - its own, else the main store. */
  storeName?: string | null
  /** The business's tax ID (GSTIN, VAT number, EIN, ABN …) for that store - shown on bills. */
  storeTaxId?: string | null
  items?: InvoiceItem[] | null
  /** Tax rate on a bill (percent); the amount is tax-inclusive. 0 = none. */
  taxPercent?: number
  status: 'pending' | 'payment_detected' | 'processing' | 'paid' | 'partially_paid' | 'expired' | 'failed' | 'cancelled'
  createdAt: string
  expiresAt: string | null
  paidAt: string | null
  /** Pay-by date (YYYY-MM-DD) the business set; null = none or an older server. */
  dueDate?: string | null
  /** The merchant marked the order completed themselves (settled another way). */
  completedByMerchant?: boolean
  completedNote?: string | null
  chains: PayChain[]
  payments: Array<{ chain: string; amount: number; status: PaymentStage; txHash: string; method: string; createdAt: string }>
  pending?: boolean
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await invokeLinked('merchant-pay', body)
  if (error) throw new Error(await describeFunctionsError(error, 'Payment service unavailable'))
  if (data?.error) throw new Error(data.error)
  return data as T
}

/** Open order for this wallet with exactly this amount due (wallet QR scanned in MeshPort). */
export const findOpenOrder = (wallet: string, amount: number) =>
  call<{ order: { code: string; orderNumber: string | null } | null }>({ action: 'find', wallet, amount }).then(r => r.order, () => null)

export const getPayment = (code: string) => call<PaymentView>({ action: 'get', code })
export const cancelPayment = (code: string) => call<PaymentView>({ action: 'cancel', code })
/** Merchant: a cancelled / expired order is open again; what was paid on it counts. */
export const reopenOrder = (code: string) => call<PaymentView>({ action: 'reopen', code })

/**
 * Hands a payment transaction to the server for on-chain verification.
 * Retries while the transaction isn't mined yet.
 */
export async function submitPayment(code: string, chain: string, txHash: string, opts: { merchantVerify?: boolean; orderNumber?: string; amount?: number } = {}): Promise<PaymentView> {
  let last: PaymentView | null = null
  for (let attempt = 0; attempt < 20; attempt++) {
    // The customer's payment is confirmed against the order: the server
    // checks this order number and amount before counting the transaction.
    last = await call<PaymentView>({
      action: opts.merchantVerify ? 'verify' : 'submit', code, chain, txHash,
      ...(opts.orderNumber ? { orderNumber: opts.orderNumber } : {}),
      ...(opts.amount != null ? { amount: opts.amount } : {}),
    })
    if (!last.pending) return last
    await new Promise(r => setTimeout(r, 3000))
  }
  return last!
}

/**
 * A payment to a business that carried no order (its Shop QR, username or
 * address): hand the transaction over so the business is told at once, with the
 * store and counter the QR carried (none: its primary store). Signed-in payers
 * only; the server checks the transfer on-chain and that it came from this wallet.
 * Retries while the transaction isn't mined yet. Never throws - if it fails the
 * business's background recorder still counts the payment (on the primary store).
 */
export async function recordShopPayment(p: { username: string; txHash: string; store?: string | null; counter?: string | null; note?: string }): Promise<void> {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const r = await call<{ pending?: boolean }>({
        action: 'shop_pay', username: p.username, txHash: p.txHash,
        ...(p.store ? { store: p.store } : {}), ...(p.counter ? { counter: p.counter } : {}),
        ...(p.note ? { note: p.note } : {}),
      })
      if (!r.pending) return
    } catch (e) {
      console.warn('[merchantPay] shop payment record failed (counted by the server later):', e)
      return
    }
    await new Promise(r => setTimeout(r, 3000))
  }
}

/** Paid from outside MeshPort (any wallet, any supported chain): the server verifies the transfer and records it for the store. */
export async function recordExternalShopPayment(p: { username: string; chain: string; txHash: string; store?: string | null; counter?: string | null; note?: string }): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      const r = await call<{ pending?: boolean }>({ action: 'shop_pay_external', username: p.username, chain: p.chain, txHash: p.txHash, ...(p.store ? { store: p.store } : {}), ...(p.counter ? { counter: p.counter } : {}), ...(p.note ? { note: p.note } : {}) })
      if (!r.pending) return true
    } catch (e) { console.warn('[shop_pay_external]', e); return false }
    await new Promise(r => setTimeout(r, 3000))
  }
  return false
}

export function paymentLink(code: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://meshport.xyz'
  return `${origin}/paylink/r/${code}`
}

/** Amount still due on an order (6 dp). */
export const orderDue = (v: { amount: number; received: number }) => Math.max(0, Math.round((v.amount - v.received) * 1e6) / 1e6)
/** The order can still be paid. */
export const isOrderPayable = (v: { status: string; amount: number; received: number }) =>
  ['pending', 'partially_paid'].includes(v.status) && orderDue(v) > 0

/**
 * MeshPort's pay screen for an order: recipient, amount (what's due) and the
 * order number are fixed - the payer can't change them.
 */
export function orderPaySendUrl(v: PaymentView): string {
  const name = v.merchantUsername ?? v.merchantWallet
  const to = `${name}|${v.merchantWallet}|${v.merchantName ?? name}|${v.merchantAvatar ?? ''}`
  return `/pay?to=${encodeURIComponent(to)}&amount=${encodeURIComponent(String(orderDue(v)))}&merchantPay=${encodeURIComponent(v.code)}`
    + (v.orderNumber ? `&order=${encodeURIComponent(v.orderNumber)}` : '')
}

/** Merchant QR: the order link plus the network the customer's wallet pays on. */
export function orderChainPayLink(code: string, orderNumber: string | null | undefined, chain: string): string {
  const link = orderPayLink(code, orderNumber)
  return `${link}${link.includes('?') ? '&' : '?'}chain=${encodeURIComponent(chain)}`
}

/** Pay link for an order that also carries its order number (QR / share / copy). */
export function orderPayLink(code: string, orderNumber?: string | null): string {
  return paymentLink(code) + (orderNumber ? `?order=${encodeURIComponent(orderNumber)}` : '')
}

// Set when this device creates a payment request, so the generic "Received
// from" notification defers to the order's own notification (see
// lib/notifications.ts) for non-merchants too.
// In merchantPayBasics.ts (no viem - notifications loads at app start).
export { markPaymentRequestCreated, hasRecentPaymentRequest } from './merchantPayBasics'
import { markPaymentRequestCreated } from './merchantPayBasics'

/** Short, human bill / request number (first 6 of the code) - only a
 *  fallback for requests created before order numbers existed. */
export function billNumber(code: string): string {
  return code.slice(0, 6).toUpperCase()
}

/** The stored order number of a request / bill (links, matching, anchors).
 *  To SHOW it, use orderTitle / orderDisplay. */
export function orderLabel(v: { code: string; orderNumber?: string | null }): string {
  return v.orderNumber || billNumber(v.code)
}

// How orders are named on screen: src/lib/orderLabels.ts (pure, no network).
export {
  displayOrderNumber, shortOrderNumber, orderKindOf, orderTitle, PAYMENT_ORDER_TAG, paymentOrderTag, parsePaymentOrderTag,
  paidTitleFromTag, orderCardPreview, shopFrom, shopReceivedTitle, type OrderKind,
} from './orderLabels'
import { displayOrderNumber, orderKindOf, type OrderKind } from './orderLabels'
export const orderDisplay = (v: { code: string; orderNumber?: string | null }) => displayOrderNumber(orderLabel(v))

/**
 * "Expires 7:53 PM" (today) / "Expires Oct 12, 7:53 PM" for a request with an
 * expiry, "Expired" once it has passed, null when it never expires.
 */
export function expiryText(expiresAt: string | null | undefined, now = Date.now()): string | null {
  if (!expiresAt) return null
  const t = new Date(expiresAt)
  if (Number.isNaN(t.getTime())) return null
  if (t.getTime() <= now) return 'Expired'
  const time = t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const sameDay = t.toDateString() === new Date(now).toDateString()
  return `Expires ${sameDay ? time : `${t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`}`
}

/** Chat message text for a payment request (not a bill) sent to a customer. */
export function paymentRequestMessage(i: { code: string; orderNumber?: string | null; amount: number; note?: string | null }, amountText: string): string {
  return `💸 Payment request · Order #${orderLabel(i)} · $${amountText} USDC${i.note ? `\n${i.note}` : ''}\n${paymentLink(i.code)}`
}

/** Chat message text for a bill: "🧾 Bill · Order #… · $8.2 USDC", its items,
 *  the note, then the link - the chat renders it as the live bill card. */
export function billCardMessage(i: { code: string; orderNumber?: string | null; amount: number; note?: string | null; items?: { name: string; qty: number }[] | null }, amountText: string): string {
  const lines = (i.items ?? []).map(x => `${x.name} × ${x.qty}`).join(', ')
  return `🧾 Bill · Order #${orderLabel(i)} · $${amountText} USDC${lines ? `\n${lines}` : ''}${i.note ? `\n${i.note}` : ''}\n${paymentLink(i.code)}`
}

/** The chat card for an order: a bill card for a bill, else a payment request card. */
export function chatCardMessage(i: { kind?: 'request' | 'invoice'; code: string; orderNumber?: string | null; amount: number; note?: string | null; items?: { name: string; qty: number }[] | null }, amountText: string): string {
  return i.kind === 'invoice' ? billCardMessage(i, amountText) : paymentRequestMessage(i, amountText)
}

/** Chat → pay a bill in-chat (ChatPage listens and opens its pay sheet). */
export const BILL_PAY_EVENT = 'meshport:bill-pay'
/** Chat cards / the pending strip refresh at once. detail: the order's code,
 *  its fresh PaymentView (used as is), or nothing (every order re-reads). */
export const BILL_UPDATED_EVENT = 'meshport:bill-updated'

// Paid in this app, before the server has confirmed it: shown at once, and
// kept over an older server reading for a short while (the server confirms
// within seconds; after that its reading wins).
const PAID_LOCALLY_MS = 2 * 60 * 1000
const _paidLocally = new Map<string, number>()
/** This app just paid what was due on order `code` (the transfer is confirmed on-chain). */
export function notePaidLocally(code: string) {
  _paidLocally.set(code, Date.now())
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(BILL_UPDATED_EVENT, { detail: code }))
}
/** Order `code` was paid in full in this app and the server may not show it yet. */
export function paidLocally(code: string): boolean {
  const at = _paidLocally.get(code)
  if (at == null) return false
  if (Date.now() - at > PAID_LOCALLY_MS) { _paidLocally.delete(code); return false }
  return true
}
/** A server reading with this app's own unconfirmed payment counted in. */
export function withLocalPayment(v: PaymentView): PaymentView {
  if (!paidLocally(v.code) || ['paid', 'expired', 'cancelled', 'failed'].includes(v.status)) return v
  return { ...v, received: Math.max(v.received, v.amount), status: 'paid' }
}

/** Pulls the request code out of a MeshPort payment link (for chat cards). */
export function codeFromLink(text: string): string | null {
  const m = /\/pay(?:link)?\/r\/([a-z0-9]{6,32})/i.exec(text)
  return m ? m[1].toLowerCase() : null
}

export const STATUS_LABEL: Record<PaymentView['status'], string> = {
  pending: 'Waiting for payment',
  payment_detected: 'Payment detected',
  processing: 'Payment arriving',
  paid: 'Paid',
  partially_paid: 'Partially paid',
  expired: 'Expired',
  failed: 'Failed',
  cancelled: 'Cancelled',
}

// ── Merchant side ──────────────────────────────────────────────────────────
export type MerchantIntent = {
  id: string; code: string; orderNumber: string | null; amount: number; received: number; note: string | null
  customerUsername: string | null; customerWallet: string | null; status: PaymentView['status']
  sourceChain: string | null; paymentMethod: string | null; createdAt: string; expiresAt: string | null; paidAt: string | null
  kind: 'request' | 'invoice'; items: InvoiceItem[] | null
  completedByMerchant: boolean; completedNote: string | null
  personal?: boolean | null
  /** Business → Stores: the store it was made for. */
  storeId?: string | null
  /** 'shop_qr' = opened by a customer from the Shop QR (open amount). */
  via?: string | null
  /** Paid straight to the business's username or wallet - no QR, no order (28 Nov). */
  direct?: boolean
  /** Pay by this local date (YYYY-MM-DD); null = no due date. */
  dueDate?: string | null
  reminderCount?: number
  lastRemindedAt?: string | null
  /** Reminders the server sent by itself (due day, then every 3 days; 3 at most). */
  autoReminderCount?: number
  /** The MeshPort customer's user id (a reminder card goes to your chat with them). */
  customerUserId?: string | null
  /** Paid more than asked (the extra can be refunded). 0 when not. */
  overpaid?: number
  /** Tax rate on a bill (percent). The amount is tax-inclusive. 0 = none. */
  taxPercent?: number
  /** A bill's lines as the server worked them out (null on older bills). */
  bill?: BillDetails | null
  /** Someone not on MeshPort the bill is for: a name and a phone or email. */
  billToName?: string | null
  billToContact?: string | null
  /** The staff member (auth uid) who made it, when staff did. */
  createdByStaff?: string | null
  /** The saved customer the bill is for (19 Dec). */
  savedCustomerId?: string | null
}
export type MerchantPayment = {
  id: string; intentId: string; chain: string; txHash: string; from: string; amount: number
  method: string; status: PaymentStage; customerUsername: string | null; createdAt: string; orderNumber: string | null
  /** How it was linked to its order: customer (pay link / chat), merchant (checked a tx), watcher (direct deposit auto-matched). */
  matchedBy: 'customer' | 'merchant' | 'watcher' | null
  /** Arrived after the order expired. */
  late?: boolean
  /** Paid on another network: the Settle all record that moved it to Arc. */
  settlementId?: string | null
  /** Paid on another network and still sitting in the business's own wallet
   *  there (its USDC landed on that chain and no Settle has moved it yet).
   *  False when it came straight into the Arc balance over CCTP (Circle's
   *  forwarder mints it on Arc - nothing waits on the other chain). Set by
   *  mergeSales from the business's receipts on that chain. */
  heldOnChain?: boolean
  /** Sender failed screening: 'usdc_blocklisted' (USDC's blocklist), 'sanctions', 'frozen' or 'high_risk' (Circle Compliance). */
  screenFlag?: string | null
  /** What its order was (bill, request, Shop QR), when known. */
  orderKind?: OrderKind | null
  /** What a charge or bill was for (its note), when it had one. */
  purpose?: string | null
  /** The staff member (auth uid) who took it, when staff did. */
  staffUid?: string | null
  /** The order's own number for refunds and support (even a Shop QR's); never its name. */
  reference?: string | null
  /** The counter whose QR took it, and the payment link it came from. */
  counterId?: string | null
  linkId?: string | null
  /** A link payer's name and phone (when the link asked). */
  payerName?: string | null
  /** Paid straight to the business's username or wallet address (28 Nov):
   *  counted like a Shop QR payment, shown as "Direct". */
  direct?: boolean
  /** Payment charges MeshPort kept (MeshPortCheckout's 0.6%, cap $3); 0 = none, null = not read yet. */
  fee?: number | null
}

/** A direct deposit that matched more than one open order - the merchant picks. */
export type UnmatchedDeposit = {
  id: string; chain: string; txHash: string; from: string; amount: number; candidateCodes: string[]; createdAt: string
  /** multiple_orders: exact amount, several orders; amount_mismatch: close but not exact. */
  reason: 'multiple_orders' | 'amount_mismatch'
}

// "My" lists filter on the signed-in login explicitly instead of trusting RLS
// alone: RLS also lets admins read every merchant's rows (mpi_admin, mp_admin,
// mud_admin, mcr_select_own), so an admin's My requests / Manage money showed other
// accounts' orders. Each filter mirrors that table's own-row policy.
export async function myAuthUid(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.user?.id ?? null
}

/** Wallets of my approved merchant applications (as stored and lowercased). */
async function myMerchantWallets(uid: string): Promise<string[]> {
  // Approved merchant wallet(s), plus a business account's own wallet.
  // Own profile via RPC - users.auth_uid isn't readable from the app.
  const [{ data }, { data: meRows }] = await Promise.all([
    supabase.from('merchant_applications').select('wallet_address').eq('auth_uid', uid).eq('status', 'approved'),
    supabase.rpc('my_profile'),
  ])
  const me = ((Array.isArray(meRows) ? meRows : meRows ? [meRows] : []) as any[]).filter(r => r?.account_type === 'business')
  const raw = [...(data ?? []), ...me].map((r: any) => r.wallet_address).filter(Boolean) as string[]
  return [...new Set([...raw, ...raw.map(w => w.toLowerCase())])]
}

export async function listUnmatchedDeposits(): Promise<UnmatchedDeposit[]> {
  const uid = await myAuthUid()
  if (!uid) return []
  const wallets = await myMerchantWallets(uid)
  if (!wallets.length) return []
  const { data } = await supabase.from('merchant_unmatched_deposits').select('*').in('merchant_wallet', wallets)
    .eq('status', 'needs_review').order('created_at', { ascending: false }).limit(50)
  return (data ?? []).map((r: any) => ({
    id: r.id, chain: r.source_chain, txHash: r.tx_hash, from: r.from_address, amount: Number(r.amount),
    candidateCodes: Array.isArray(r.candidate_codes) ? r.candidate_codes : [], createdAt: r.created_at,
    reason: r.reason === 'amount_mismatch' ? 'amount_mismatch' : 'multiple_orders',
  }))
}
export const assignDeposit = (depositId: string, code: string) => call<PaymentView>({ action: 'assign', depositId, code })
/** Merchant marks an order completed (paid in cash, settled elsewhere…). */
export const completeOrder = (code: string, note?: string) => call<PaymentView>({ action: 'complete', code, ...(note ? { note } : {}) })
export const dismissDeposit = (depositId: string) => call<{ ok: boolean }>({ action: 'dismiss', depositId })

export function mapIntent(r: any): MerchantIntent {
  const expired = r.status === 'pending' && r.expires_at && new Date(r.expires_at).getTime() < Date.now()
  return {
    id: r.id, code: r.code, orderNumber: r.order_number ?? null, amount: Number(r.requested_amount), received: Number(r.received_amount), note: r.note,
    customerUsername: r.customer_username, customerWallet: r.customer_wallet, status: expired ? 'expired' : r.status,
    sourceChain: r.source_chain, paymentMethod: r.payment_method, createdAt: r.created_at, expiresAt: r.expires_at, paidAt: r.paid_at,
    kind: r.kind === 'invoice' ? 'invoice' : 'request', personal: typeof r.personal === 'boolean' ? r.personal : null,
    completedByMerchant: !!r.completed_by_merchant, completedNote: r.completed_note ?? null, storeId: r.store_id ?? null, via: r.via ?? null, direct: r.direct === true,
    dueDate: r.due_date ?? null, reminderCount: Number(r.reminder_count) || 0, lastRemindedAt: r.last_reminded_at ?? null,
    autoReminderCount: Number(r.auto_reminder_count) || 0, customerUserId: r.customer_user_id ?? null,
    overpaid: Number(r.overpaid_amount) > 0 ? Number(r.overpaid_amount) : 0,
    taxPercent: Number(r.tax_percent) || 0, createdByStaff: r.created_by_staff ?? null,
    bill: r.kind === 'invoice' ? mapBillDetails({ subtotal: r.subtotal_amount, discountType: r.discount_type, discountValue: r.discount_value,
      discountAmount: r.discount_amount, taxName: r.tax_name, taxInclusive: r.tax_inclusive, taxAmount: r.tax_amount,
      billToName: r.bill_to_name, footer: r.footer_note, storeAddress: null }) : null,
    billToName: r.bill_to_name ?? null, billToContact: r.bill_to_contact ?? null, savedCustomerId: r.saved_customer_id ?? null,
    items: Array.isArray(r.items) ? r.items.map((i: any) => ({ name: i.name, qty: Number(i.qty), price: Number(i.price), total: Number(i.total) })) : null,
  }
}

/** A bill's lines beyond its items (bill_details / the intent's columns). */
export type BillDetails = {
  subtotal: number | null
  discountType: 'percent' | 'amount' | null; discountValue: number | null; discountAmount: number | null
  taxName: string | null; taxInclusive: boolean; taxAmount: number | null
  billToName: string | null; footer: string | null; storeAddress: string | null
}
const numOrNull = (v: unknown) => v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null)
export function mapBillDetails(r: any): BillDetails {
  return {
    subtotal: numOrNull(r?.subtotal),
    discountType: r?.discountType === 'percent' || r?.discountType === 'amount' ? r.discountType : null,
    discountValue: numOrNull(r?.discountValue), discountAmount: numOrNull(r?.discountAmount),
    taxName: r?.taxName || null, taxInclusive: !!r?.taxInclusive, taxAmount: numOrNull(r?.taxAmount),
    billToName: r?.billToName || null, footer: r?.footer || null, storeAddress: r?.storeAddress || null,
  }
}
/** The pay page / chat card: a bill's discount, tax name, address and footer. */
export async function fetchBillDetails(code: string): Promise<BillDetails | null> {
  const { data, error } = await supabase.rpc('bill_details', { p_code: code })
  if (error || !data) return null
  return mapBillDetails(data)
}

export type BillLine = { label: string; amount: number; kind: 'subtotal' | 'discount' | 'tax' | 'total'; note?: string }
/** The lines under a bill's items - Subtotal, Discount, Tax, Total - from what
 *  the server stored, else (older bills) from the tax rate alone. */
export function billLines(items: InvoiceItem[], total: number, taxPercent = 0, d?: BillDetails | null): BillLine[] {
  const subtotal = d?.subtotal ?? invoiceTotal(items)
  const lines: BillLine[] = []
  const disc = d?.discountAmount ?? 0
  const tax = d?.taxAmount ?? (taxPercent > 0 ? Math.max(0, Number((total - subtotal).toFixed(6))) : 0)
  if (disc > 0 || tax > 0) lines.push({ label: 'Subtotal', amount: subtotal, kind: 'subtotal' })
  if (disc > 0) lines.push({ label: d?.discountType === 'percent' ? `Discount ${Number(d.discountValue)}%` : 'Discount', amount: -disc, kind: 'discount' })
  if (tax > 0) lines.push({ label: `${d?.taxName || 'Tax'} ${Number(taxPercent)}%`, amount: tax, kind: 'tax', note: d?.taxInclusive ? 'included' : undefined })
  lines.push({ label: 'Total', amount: total, kind: 'total' })
  return lines
}

/** What the composer shows before the bill is made - the server's sums. */
export function billBreakdown(items: InvoiceItem[], o: { discountType?: 'percent' | 'amount' | null; discountValue?: number; taxPercent?: number; taxInclusive?: boolean } = {}) {
  const cents = (n: number) => Math.round(n * 100) / 100
  const subtotal = invoiceTotal(items)
  const v = o.discountValue && o.discountValue > 0 ? o.discountValue : 0
  const discount = o.discountType === 'percent' && v ? cents(subtotal * Math.min(v, 100) / 100)
    : o.discountType === 'amount' && v ? Math.min(v, subtotal) : 0
  const base = Number((subtotal - discount).toFixed(6))
  const pct = Math.min(100, Math.max(0, o.taxPercent || 0))
  if (pct > 0 && o.taxInclusive) return { subtotal, discount, tax: cents(base - base / (1 + pct / 100)), total: base, inclusive: true }
  const tax = pct > 0 ? cents(base * pct / 100) : 0
  return { subtotal, discount, tax, total: Number((base + tax).toFixed(6)), inclusive: false }
}

/** Bill subtotal = Σ qty × price (rounded like the server). */
export function invoiceTotal(items: InvoiceItem[]): number {
  return Number(items.reduce((s, i) => s + Math.round((i.qty || 0) * (i.price || 0) * 1e6) / 1e6, 0).toFixed(6))
}

/** Subtotal, tax and tax-inclusive total for a bill (same rounding as the server). */
export function invoiceBreakdown(items: InvoiceItem[], taxPercent = 0): { subtotal: number; tax: number; total: number } {
  const subtotal = invoiceTotal(items)
  const pct = Math.min(100, Math.max(0, taxPercent || 0))
  const total = Math.round(subtotal * (1 + pct / 100) * 1e6) / 1e6
  return { subtotal, tax: Number((total - subtotal).toFixed(6)), total }
}

export async function createPaymentRequest(p: { amount: number; customer?: string; note?: string; expiresInMinutes?: number | null; items?: InvoiceItem[]; storeId?: string | null
  /** Tax rate on a bill (percent); the server makes the total tax-inclusive. */ taxPercent?: number
  /** Bills: discount, the tax's name and whether prices include it, and someone not on MeshPort. */
  discountType?: 'percent' | 'amount' | null; discountValue?: number
  taxName?: string | null; taxInclusive?: boolean
  billToName?: string | null; billToContact?: string | null
  /** A pay link from the credit book: entered there when it's paid. */
  ledgerCustomerId?: string | null
  /** The saved customer a bill is for (19 Dec): it shows on their page and in Owes you. */
  savedCustomerId?: string | null
  /** Pay-by date (YYYY-MM-DD) */ dueDate?: string | null }): Promise<MerchantIntent> {
  const items = p.items?.filter(i => i.name.trim() && i.qty > 0 && i.price >= 0).map(i => ({ name: i.name.trim().slice(0, 80), qty: i.qty, price: i.price }))
  const amount = items?.length ? invoiceTotal(items) : p.amount
  if (!(amount > 0)) throw new Error(items ? 'Add at least one item with a price' : 'Enter an amount')
  const taxPercent = items?.length && p.taxPercent && p.taxPercent > 0 ? Math.min(100, p.taxPercent) : null
  const { data, error } = await supabase.from('merchant_payment_intents').insert({
    requested_amount: Number(amount.toFixed(6)),
    ...(items?.length ? { items } : {}),
    ...(taxPercent ? { tax_percent: taxPercent, tax_name: p.taxName?.trim().slice(0, 20) || null, tax_inclusive: !!p.taxInclusive } : {}),
    ...(items?.length && p.discountType && p.discountValue && p.discountValue > 0 ? { discount_type: p.discountType, discount_value: p.discountValue } : {}),
    ...(p.ledgerCustomerId ? { ledger_customer_id: p.ledgerCustomerId } : {}),
    ...(p.savedCustomerId ? { saved_customer_id: p.savedCustomerId } : {}),
    ...(items?.length && !p.customer && p.billToName?.trim() ? { bill_to_name: p.billToName.trim().slice(0, 80), bill_to_contact: p.billToContact?.trim().slice(0, 120) || null } : {}),
    customer_username: p.customer?.trim().replace(/^@/, '') || null,
    note: p.note?.trim().slice(0, 140) || null,
    expires_at: p.expiresInMinutes ? new Date(Date.now() + p.expiresInMinutes * 60_000).toISOString() : null,
    ...(p.storeId ? { store_id: p.storeId } : {}),
    ...(p.dueDate ? { due_date: p.dueDate } : {}),
  }).select('*').single()
  if (error) throw new Error(/business accounts/i.test(error.message) ? 'Only business accounts can send bills.' : error.message)
  markPaymentRequestCreated()
  return mapIntent(data)
}

/**
 * An order the business asked to be paid (a request or a bill). A Shop QR
 * order is the customer paying an amount they typed - a payment, not a
 * request - so it stays out of request lists and "still to collect".
 */
export const isAskedOrder = (i: { via?: string | null }) => i.via !== 'shop_qr'

export async function listMyIntents(limit = 200): Promise<MerchantIntent[]> {
  const uid = await myAuthUid()
  if (!uid) return []
  const { rows: data } = await pageAll<any>((a, b) => supabase.from('merchant_payment_intents').select('*').eq('merchant_auth_uid', uid)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b), limit)
  // Shop QR orders the customer opened but never paid aren't the merchant's
  // requests - leave them out (paid ones are real orders and stay).
  return (data ?? []).map(mapIntent).filter(i => i.via !== 'shop_qr' || i.received > 0)
}

// ─── Admin panel only ─────────────────────────────────────────────────────────
// Every account's requests and bills, for Admin → Orders. Readable only by
// admins (RLS mpi_admin / mp_admin). The normal app never calls these - an
// admin's own My requests / Manage money use the listMy* functions above.
export type AdminOrder = MerchantIntent & {
  merchantUsername: string | null; merchantName: string | null; merchantWallet: string
}

export async function adminListOrders(limit = 500): Promise<AdminOrder[]> {
  const { data, error } = await supabase.from('merchant_payment_intents').select('*')
    .order('created_at', { ascending: false }).limit(limit)
  if (error) throw new Error(error.message)
  const rows = data ?? []
  const ids = [...new Set(rows.map((r: any) => r.merchant_user_id).filter(Boolean))]
  const names = new Map<string, string>()
  if (ids.length) {
    const { data: users } = await supabase.from('users').select('id, username').in('id', ids)
    for (const u of users ?? []) if (u.username) names.set(String(u.id), u.username)
  }
  return rows.map((r: any) => ({
    ...mapIntent(r),
    merchantUsername: names.get(String(r.merchant_user_id)) ?? null,
    merchantName: r.merchant_name ?? null,
    merchantWallet: r.merchant_wallet,
  }))
}

export async function adminListOrderPayments(intentId: string): Promise<MerchantPayment[]> {
  const { data, error } = await supabase.from('merchant_payments').select('*').eq('intent_id', intentId)
    .order('created_at', { ascending: true })
  if (error) throw new Error(error.message)
  return (data ?? []).map(mapPayment)
}

/**
 * Payments on my own orders, newest first. A failed read gives [] - or, with
 * `strict`, throws, so a screen can keep what it shows (and try again)
 * instead of showing no sales.
 */
export async function listMyPayments(limit = 500, opts: { strict?: boolean } = {}): Promise<MerchantPayment[]> {
  // Test build only (VITE_E2E): sample payments for screenshots - compiled out of the app.
  if (import.meta.env.VITE_E2E === '1') {
    try { if (localStorage.getItem('meshport_e2e_business') === '1') return e2eSamplePayments() } catch { /* storage off */ }
  }
  const uid = await myAuthUid()
  if (!uid) return []
  // Payments on my own orders (mp_select_own), via the intent_id foreign key.
  const { rows: data, error } = await pageAll<any>((a, b) => supabase.from('merchant_payments').select('*, merchant_payment_intents!inner(merchant_auth_uid, kind, via, personal, note, created_by_staff, order_number, counter_id, link_id, payer_name, direct)')
    .eq('merchant_payment_intents.merchant_auth_uid', uid).order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b), limit)
  if (error && opts.strict) throw new Error(error.message || 'Could not load payments')
  return (data ?? []).map(mapPayment)
}

function mapPayment(r: any): MerchantPayment {
  const orderKind = r.merchant_payment_intents ? orderKindOf(r.merchant_payment_intents) : null
  return {
    id: r.id, intentId: r.intent_id, chain: r.source_chain, txHash: r.tx_hash, from: r.from_address, amount: Number(r.amount),
    method: r.method, status: r.status, customerUsername: r.customer_username, createdAt: r.created_at,
    // A Shop QR payment isn't an order anyone asked for: no number on screen
    // (the database still numbers it; its store comes from intentId).
    orderNumber: orderKind === 'shop' ? null : r.order_number ?? null, matchedBy: r.matched_by ?? null,
    late: r.late === true, screenFlag: r.screen_flag ?? null,
    orderKind,
    purpose: r.merchant_payment_intents?.note ?? null,
    staffUid: r.merchant_payment_intents?.created_by_staff ?? null,
    reference: r.merchant_payment_intents?.order_number ?? r.order_number ?? null,
    counterId: r.merchant_payment_intents?.counter_id ?? null,
    linkId: r.merchant_payment_intents?.link_id ?? null,
    payerName: r.merchant_payment_intents?.payer_name ?? null,
    direct: r.merchant_payment_intents?.direct === true,
    fee: r.fee == null ? null : Number(r.fee),
  }
}

/** An open bill / payment request between me and the other person in a chat. */
export type ChatPendingOrder = {
  code: string; orderNumber: string | null; kind: 'invoice' | 'request'; amount: number; received: number
  note: string | null; merchantName: string | null; iAmMerchant: boolean; createdAt: string; expiresAt: string | null
  personal?: boolean | null
}

/** Open orders between me and `otherUserId` - whichever of us is the merchant. */
export async function listChatPendingOrders(otherUserId: string): Promise<ChatPendingOrder[]> {
  const { data, error } = await supabase.rpc('chat_pending_orders', { p_other: otherUserId })
  if (error) throw error
  return (data ?? []).map((r: any) => ({
    code: r.code, orderNumber: r.order_number ?? null, kind: r.kind === 'invoice' ? 'invoice' : 'request',
    amount: Number(r.amount), received: Number(r.received), note: r.note ?? null, merchantName: r.merchant_name ?? null,
    iAmMerchant: !!r.i_am_merchant, createdAt: r.created_at, expiresAt: r.expires_at ?? null,
    personal: typeof r.personal === 'boolean' ? r.personal : null,
  }))
}

// Which users are business accounts (chat list "Business" tag). Checked once
// a session; the last answers are also kept on the device so the tag is there
// on the first frame of the chat list instead of popping in a moment later
// (6 Dec 2026: it flickered on every open).
const MERCHANT_FLAGS_KEY = 'mp:merchantFlags'
const merchantFlagCache = new Map<string, boolean>()
let storedMerchantFlags: Record<string, boolean> | null = null
function storedFlags(): Record<string, boolean> {
  if (!storedMerchantFlags) {
    try { storedMerchantFlags = JSON.parse(localStorage.getItem(MERCHANT_FLAGS_KEY) || '{}') || {} } catch { storedMerchantFlags = {} }
  }
  return storedMerchantFlags!
}
/** What is known now, without a network call: this session's answers, else the last ones saved. */
export function cachedMerchantFlags(userIds: string[]): Set<string> {
  const stored = storedFlags()
  return new Set(userIds.filter(id => id && (merchantFlagCache.get(id) ?? stored[id] === true)))
}
export async function fetchMerchantFlags(userIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(userIds.filter(Boolean))]
  const missing = ids.filter(id => !merchantFlagCache.has(id))
  if (missing.length) {
    const { data, error } = await supabase.rpc('merchant_user_flags', { p_user_ids: missing })
    if (!error) {
      const yes = new Set((data ?? []).map((r: any) => String(r.user_id)))
      const stored = storedFlags()
      for (const id of missing) { merchantFlagCache.set(id, yes.has(id)); stored[id] = yes.has(id) }
      try { localStorage.setItem(MERCHANT_FLAGS_KEY, JSON.stringify(stored)) } catch { /* private mode: this session only */ }
    }
  }
  return new Set(ids.filter(id => merchantFlagCache.get(id) ?? storedFlags()[id] === true))
}

/** Live updates for this merchant's requests and payments. */
/** A payment row as the live feed delivers it (merchant_payments INSERT). */
export type LivePayment = { chain: string; txHash: string; amount: number; createdAt: string }

/**
 * onNewPayment (optional): called with each NEW payment row the moment the
 * live feed delivers it - before any reload - so the voice alert can speak at
 * once. Updates to existing rows don't call it.
 */
export function subscribeMerchantPayments(merchantWallet: string, onChange: () => void, onNewPayment?: (p: LivePayment) => void): () => void {
  const w = merchantWallet.toLowerCase()
  // Unique name per subscriber: the app shell and Manage money both subscribe,
  // and a shared name returns the already-joined channel, where adding
  // listeners throws ("cannot add postgres_changes callbacks after subscribe")
  // and crashed Manage money. Removing one must not remove the other either.
  return subscribeWithRetry(supabase, `merchant-pay-${w}`, c => c
    .on('postgres_changes', { event: '*', schema: 'public', table: 'merchant_payment_intents', filter: `merchant_wallet=eq.${w}` }, onChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'merchant_payments', filter: `merchant_wallet=eq.${w}` }, (e: any) => {
      const r = e?.new
      if (onNewPayment && e?.eventType === 'INSERT' && r?.tx_hash && r?.source_chain && Number(r.amount) > 0) {
        try { onNewPayment({ chain: r.source_chain, txHash: r.tx_hash, amount: Number(r.amount), createdAt: r.created_at }) } catch { /* the reload still shows it */ }
      }
      onChange()
    }), { onReconnect: onChange })
}

/**
 * Live feed of USDC landing on the merchant's wallet on ANOTHER chain
 * (merchant_chain_receipts). Its own channel on purpose: if the table is not in
 * the realtime publication yet, only this feed fails - the order/payment feed
 * above keeps working, and callers still poll as a fallback.
 */
export function subscribeChainReceipts(merchantWallet: string, onChange: () => void): () => void {
  const w = merchantWallet.toLowerCase()
  return subscribeWithRetry(supabase, `merchant-rcpt-${w}`, c => c
    .on('postgres_changes', { event: '*', schema: 'public', table: 'merchant_chain_receipts', filter: `merchant_wallet=eq.${w}` }, onChange),
    { onReconnect: onChange })
}

/** Live updates for one request (pay page / chat card). Polls - customers may not be signed in. */
export function watchPayment(code: string, onUpdate: (v: PaymentView) => void, everyMs = 5000): () => void {
  let stop = false
  let iv: ReturnType<typeof setInterval> | null = null
  const tick = async () => {
    try {
      const v = await getPayment(code)
      if (stop) return
      onUpdate(v)
      // Final states don't change any more - stop asking.
      if (['paid', 'expired', 'cancelled', 'failed'].includes(v.status) && iv) { clearInterval(iv); iv = null }
    } catch { /* keep last */ }
  }
  void tick()
  iv = setInterval(tick, everyMs)
  return () => { stop = true; if (iv) clearInterval(iv) }
}

// ── Customer: external browser wallets (EIP-6963 + window.ethereum) ────────
export type BrowserWallet = { id: string; name: string; icon?: string; provider: any }

/** Wallet extensions that announced themselves (MetaMask, OKX, Rabby, Bitget, …). */
export function discoverWallets(timeoutMs = 400): Promise<BrowserWallet[]> {
  return new Promise(resolve => {
    if (typeof window === 'undefined') return resolve([])
    const found = new Map<string, BrowserWallet>()
    const onAnnounce = (e: any) => {
      const d = e?.detail
      if (!d?.provider || !d?.info) return
      found.set(d.info.uuid ?? d.info.rdns ?? d.info.name, { id: d.info.rdns ?? d.info.uuid, name: d.info.name, icon: d.info.icon, provider: d.provider })
    }
    window.addEventListener('eip6963:announceProvider', onAnnounce as any)
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    setTimeout(() => {
      window.removeEventListener('eip6963:announceProvider', onAnnounce as any)
      const list = [...found.values()]
      const legacy = (window as any).ethereum
      if (list.length === 0 && legacy) list.push({ id: 'injected', name: legacy.isMetaMask ? 'MetaMask' : 'Browser wallet', provider: legacy })
      resolve(list)
    }, timeoutMs)
  })
}

const ARC_ADD_CHAIN = {
  chainId: `0x${(5042002).toString(16)}`,
  chainName: 'Arc Testnet',
  nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
  rpcUrls: ['https://rpc.testnet.arc.io'],
  blockExplorerUrls: [ARC_EXPLORER],
}

export async function connectWallet(w: BrowserWallet): Promise<string> {
  const accounts: string[] = await w.provider.request({ method: 'eth_requestAccounts' })
  if (!accounts?.[0]) throw new Error('No account connected')
  return accounts[0].toLowerCase()
}

// Networks a wallet may not have yet - added (the wallet asks the user) when
// switching fails. Public RPCs; explorers only where certain.
const ADD_CHAIN: Record<string, { chainName: string; nativeCurrency: { name: string; symbol: string; decimals: number }; rpcUrls: string[]; blockExplorerUrls?: string[] }> = {
  Arc_Testnet: ARC_ADD_CHAIN,
  Ethereum_Sepolia: { chainName: 'Sepolia', nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://ethereum-sepolia-rpc.publicnode.com'], blockExplorerUrls: ['https://sepolia.etherscan.io'] },
  Base_Sepolia: { chainName: 'Base Sepolia', nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://sepolia.base.org'], blockExplorerUrls: ['https://sepolia.basescan.org'] },
  Arbitrum_Sepolia: { chainName: 'Arbitrum Sepolia', nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://sepolia-rollup.arbitrum.io/rpc'], blockExplorerUrls: ['https://sepolia.arbiscan.io'] },
  Optimism_Sepolia: { chainName: 'OP Sepolia', nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://sepolia.optimism.io'], blockExplorerUrls: ['https://sepolia-optimism.etherscan.io'] },
  Polygon_Sepolia: { chainName: 'Polygon Amoy', nativeCurrency: { name: 'POL', symbol: 'POL', decimals: 18 }, rpcUrls: ['https://rpc-amoy.polygon.technology'], blockExplorerUrls: ['https://amoy.polygonscan.com'] },
  Avalanche_Fuji: { chainName: 'Avalanche Fuji', nativeCurrency: { name: 'Avalanche', symbol: 'AVAX', decimals: 18 }, rpcUrls: ['https://api.avax-test.network/ext/bc/C/rpc'], blockExplorerUrls: ['https://testnet.snowtrace.io'] },
  HyperEVM_Testnet: { chainName: 'HyperEVM Testnet', nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: ['https://rpc.hyperliquid-testnet.xyz/evm'] },
  Sei_Testnet: { chainName: 'Sei Testnet', nativeCurrency: { name: 'SEI', symbol: 'SEI', decimals: 18 }, rpcUrls: ['https://evm-rpc-testnet.sei-apis.com'] },
  Unichain_Sepolia: { chainName: 'Unichain Sepolia', nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://sepolia.unichain.org'], blockExplorerUrls: ['https://sepolia.uniscan.xyz'] },
  // The other MeshPort CCTP router chains (merchant QR networks). RPCs from
  // blockchain/chains.ts, explorers from lib/chainExplorers.ts, gas coins
  // from viem's chain definitions (Sonic / Morph testnets by family; Pharos
  // has no viem definition - its testnet coin is PHRS).
  Sonic_Testnet: { chainName: 'Sonic Testnet', nativeCurrency: { name: 'Sonic', symbol: 'S', decimals: 18 }, rpcUrls: ['https://rpc.testnet.soniclabs.com', 'https://sonic-testnet.rpc.thirdweb.com'], blockExplorerUrls: ['https://testnet.sonicscan.org'] },
  World_Chain_Sepolia: { chainName: 'World Chain Sepolia', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://worldchain-sepolia.g.alchemy.com/public', 'https://worldchain-sepolia.rpc.thirdweb.com'], blockExplorerUrls: ['https://sepolia.worldscan.org'] },
  Linea_Sepolia: { chainName: 'Linea Sepolia', nativeCurrency: { name: 'Linea Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://rpc.sepolia.linea.build'], blockExplorerUrls: ['https://sepolia.lineascan.build'] },
  Ink_Testnet: { chainName: 'Ink Sepolia', nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://rpc-gel-sepolia.inkonchain.com', 'https://rpc-qnd-sepolia.inkonchain.com'], blockExplorerUrls: ['https://explorer-sepolia.inkonchain.com'] },
  Monad_Testnet: { chainName: 'Monad Testnet', nativeCurrency: { name: 'Testnet MON Token', symbol: 'MON', decimals: 18 }, rpcUrls: ['https://testnet-rpc.monad.xyz'], blockExplorerUrls: ['https://testnet.monadscan.com'] },
  Morph_Testnet: { chainName: 'Morph Hoodi', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://rpc-hoodi.morphl2.io'], blockExplorerUrls: ['https://explorer-hoodi.morphl2.io'] },
  Pharos_Testnet: { chainName: 'Pharos Testnet', nativeCurrency: { name: 'Pharos', symbol: 'PHRS', decimals: 18 }, rpcUrls: ['https://atlantic.dplabs-internal.com'], blockExplorerUrls: ['https://atlantic.pharosscan.xyz'] },
  Plume_Testnet: { chainName: 'Plume Testnet', nativeCurrency: { name: 'Plume', symbol: 'PLUME', decimals: 18 }, rpcUrls: ['https://testnet-rpc.plume.org'], blockExplorerUrls: ['https://testnet-explorer.plume.org'] },
  Codex_Testnet: { chainName: 'Codex Testnet', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://rpc.codex-stg.xyz'], blockExplorerUrls: ['https://explorer.codex-stg.xyz'] },
  Injective_Testnet: { chainName: 'Injective EVM Testnet', nativeCurrency: { name: 'Injective', symbol: 'INJ', decimals: 18 }, rpcUrls: ['https://k8s.testnet.json-rpc.injective.network'], blockExplorerUrls: ['https://testnet.explorer.injective.network'] },
  XDC_Apothem: { chainName: 'XDC Apothem', nativeCurrency: { name: 'TXDC', symbol: 'TXDC', decimals: 18 }, rpcUrls: ['https://rpc.apothem.network', 'https://erpc.apothem.network'], blockExplorerUrls: ['https://testnet.xdcscan.com'] },
}
/** Coin the wallet pays gas with on `chainId` (for the hint under the Pay button). */
export const gasCoin = (chainId: string) => ADD_CHAIN[chainId]?.nativeCurrency.symbol === 'USDC' ? 'USDC' : ADD_CHAIN[chainId]?.nativeCurrency.symbol ?? 'the network coin'
/** Explorer transaction link, where known. */
export const txExplorerUrl = (chainId: string, hash: string) => {
  const base = ADD_CHAIN[chainId]?.blockExplorerUrls?.[0]
  return base ? `${base.replace(/\/$/, '')}/tx/${hash}` : null
}

export async function ensureChain(w: BrowserWallet, chain: PayChain) {
  const want = `0x${chain.chainId.toString(16)}`
  const onChain = async () => parseInt(String(await w.provider.request({ method: 'eth_chainId' })), 16) === chain.chainId
  if (await onChain()) return
  try {
    await w.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] })
  } catch (e: any) {
    if (e?.code === 4001) throw new Error(`Switch your wallet to ${chain.label} to pay.`)
    // Unknown network: wallets report it differently (4902, -32603, a
    // message…) - add it (the wallet asks the user) and switch.
    const add = ADD_CHAIN[chain.id]
    if (!add) throw new Error(`Switch your wallet to ${chain.label} to pay.`)
    await w.provider.request({ method: 'wallet_addEthereumChain', params: [{ chainId: want, ...add }] })
    if (!(await onChain())) await w.provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] }).catch(() => {})
  }
  if (!(await onChain())) throw new Error(`Switch your wallet to ${chain.label} to pay.`)
}

/** A wallet error from its network connection (not the person saying no, not a revert). */
export function isWalletRpcError(e: any): boolean {
  if (e?.code === 4001) return false
  const msg = String(e?.message ?? e ?? '')
  if (/reject|denied|cancel|revert/i.test(msg)) return false
  return e?.code === -32603 || e?.code === -32002 || e?.code === -32005
    || /rpc|network|fetch|timeout|timed out|unavailable|could not connect|failed to (?:get|send)|503|502|429/i.test(msg)
}

/**
 * eth_sendTransaction, retried once after re-adding the network when the
 * wallet's own connection to it fails. A wallet that saved a network earlier
 * keeps that RPC (for Arc Testnet often the retired rpc.testnet.arc.network),
 * and switching to the network never replaces it - so the send fails or never
 * opens. wallet_addEthereumChain offers the wallet the current RPC; wallets
 * that already have it do nothing.
 */
export async function sendFromWallet(w: BrowserWallet, chain: { id: string; chainId: number }, tx: Record<string, string>): Promise<string> {
  try {
    return await w.provider.request({ method: 'eth_sendTransaction', params: [tx] })
  } catch (e: any) {
    const add = ADD_CHAIN[chain.id]
    if (!add || !isWalletRpcError(e)) throw e
    try {
      await w.provider.request({ method: 'wallet_addEthereumChain', params: [{ chainId: `0x${chain.chainId.toString(16)}`, ...add }] })
    } catch (e2: any) {
      if (e2?.code === 4001) throw e2
      throw e
    }
    return await w.provider.request({ method: 'eth_sendTransaction', params: [tx] })
  }
}

/** Arc Testnet as a pay chain (USDC is the native coin). */
export { ARC_PAY_CHAIN } from './merchantPayBasics'
import { ARC_PAY_CHAIN, intoArcFrom } from './merchantPayBasics'

/**
 * Pay on Arc from the wallet this page is open in (MetaMask / OKX / Trust /
 * Coinbase in-app browser, or a desktop extension): adds Arc Testnet to the
 * wallet if needed, then a plain native USDC send - the wallet shows
 * "Send <amount> USDC to <address>".
 */
export async function payArcFromBrowserWallet(w: BrowserWallet, to: string, amount: number, memo?: { code: string; orderNumber?: string | null }): Promise<string> {
  const from = await connectWallet(w)
  await ensureChain(w, ARC_PAY_CHAIN)
  // Arc's Memo contract only accepts an EOA as the direct caller: from a
  // smart-contract wallet (Coinbase Smart Wallet, Safe, any ERC-4337 account)
  // Memo.memo() is sent and then REVERTS on-chain - gas spent, nothing paid -
  // and the plain-send fallback below never ran, since it only caught errors
  // raised before sending (docs.arc.io/arc/concepts/transaction-memos,
  // "Unsupported wallets"). Those wallets pay with a plain send; the order is
  // still matched by amount and address.
  // MeshPortCheckout when deployed: the order's full price to the contract,
  // which pays the merchant (minus MeshPort's merchant fee) in the same
  // transaction and records the order (its Paid event). Any wallet can call
  // it, contract wallets included.
  const checkout = memo ? checkoutAddress() : null
  if (memo && checkout) {
    const value = parseUnits(amount.toFixed(6), 18)
    try {
      return await sendFromWallet(w, ARC_PAY_CHAIN, { from, to: checkout, value: `0x${value.toString(16)}`, data: checkoutPayData(to, memo) })
    } catch (e: any) {
      if (e?.code === 4001 || /reject|denied|cancel/i.test(String(e?.message ?? ''))) throw e
      // A wallet that can't make the call still pays with a plain send below.
    }
  }
  if (memo && !checkout && await isEoaOnArc(from)) {
    // The order rides along on-chain (Arc Memo contract), so the payment is
    // matched to it even if this page closes before it reports back.
    try {
      return await sendFromWallet(w, ARC_PAY_CHAIN, { from, to: ARC_MEMO_CONTRACT, data: memoTransferData(to, amount, memo) })
    } catch (e: any) {
      if (e?.code === 4001 || /reject|denied|cancel/i.test(String(e?.message ?? ''))) throw e
      // A wallet that can't run the memo call still pays with a plain send.
    }
  }
  const value = parseUnits(amount.toFixed(6), 18)
  return await sendFromWallet(w, ARC_PAY_CHAIN, { from, to, value: `0x${value.toString(16)}` })
}

/**
 * Can `address` call Arc's Memo contract directly? True for a plain account
 * (no code) and for an EIP-7702 account (code 0xef0100…, still signed by its
 * own key - Arc's docs treat it as an EOA); false for contract wallets. Pure
 * on the code it is given.
 */
export function codeIsEoa(code: string | null | undefined): boolean {
  const c = (code ?? '0x').toLowerCase()
  return c === '0x' || c === '0x0' || c.startsWith('0xef0100')
}
async function isEoaOnArc(address: string): Promise<boolean> {
  try {
    const { arcRpcJson } = await import('./arc')
    const j = await arcRpcJson({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [address, 'latest'] }, 5000)
    return codeIsEoa(j?.result)
  } catch {
    // Unknown: a plain send works for every wallet; the memo is a bonus.
    return false
  }
}

/** A USDC transfer to `to`, wrapped in Memo.memo(...) with the order attached. */
export function memoTransferData(to: string, amount: number, memo: { code: string; orderNumber?: string | null }): Hex {
  return encodeMemoTransfer(to, amount, { code: memo.code, label: orderDisplay(memo) })
}

/** Deep links that open a page inside a wallet app's browser. */
export function walletAppLinks(url: string): Array<{ id: string; name: string; href: string }> {
  const bare = url.replace(/^https?:\/\//, '')
  const enc = encodeURIComponent(url)
  return [
    { id: 'metamask', name: 'MetaMask', href: `https://metamask.app.link/dapp/${bare}` },
    { id: 'okx', name: 'OKX Wallet', href: `okx://wallet/dapp/url?dappUrl=${enc}` },
    { id: 'trust', name: 'Trust Wallet', href: `https://link.trustwallet.com/open_url?coin_id=60&url=${enc}` },
    { id: 'coinbase', name: 'Coinbase Wallet', href: `https://go.cb-w.com/dapp?cb_url=${enc}` },
  ]
}

/** Customer pays from their browser wallet: a USDC transfer to the merchant on `chain`. */
export async function payWithBrowserWallet(w: BrowserWallet, chain: PayChain, merchantWallet: string, amount: number): Promise<string> {
  const from = await connectWallet(w)
  await ensureChain(w, chain)
  const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [merchantWallet as Hex, parseUnits(amount.toFixed(6), 6)] })
  const hash: string = await sendFromWallet(w, chain, { from, to: chain.usdc, data })
  return hash
}

// ── Paid from another chain straight into a business's Arc balance ─────────
// The payer's own wallet burns USDC on its chain through Circle's CCTP with
// the Forwarding Service hook, Arc as destination and the business as
// recipient: Circle mints on Arc by itself. Businesses only - personal
// accounts keep plain sends. The order's memo id rides in the hook so the
// server can match it (supabase/functions/merchant-pay/cctpDirect.ts).

/** CCTP standard finality: Circle attests once the source block is final. */
const STANDARD_FINALITY = 2000

const BURN_WITH_HOOK_ABI = [{
  type: 'function', name: 'depositForBurnWithHook', stateMutability: 'nonpayable', outputs: [],
  inputs: [
    { name: 'amount', type: 'uint256' }, { name: 'destinationDomain', type: 'uint32' },
    { name: 'mintRecipient', type: 'bytes32' }, { name: 'burnToken', type: 'address' },
    { name: 'destinationCaller', type: 'bytes32' }, { name: 'maxFee', type: 'uint256' },
    { name: 'minFinalityThreshold', type: 'uint32' }, { name: 'hookData', type: 'bytes' },
  ],
}] as const

/** Can a payer on `chainKey` pay a business straight into its Arc balance? */
export const canPayDirectToArc = intoArcFrom

export type DirectToArcQuote = {
  amount: number; fee: number; total: number; totalUnits: bigint
  /** Fee paid upfront from a signed quote: the business gets exactly `amount`. */
  upfront?: { quote: UpfrontQuote; hookData: Hex }
  /** Older route (no upfront fees on the source): fee capped inside the burn. */
  maxFee?: bigint
  /** Older route: Fast Transfer (minFinalityThreshold 1000), or standard (2000) where Circle prices no fast fee. */
  fast?: boolean
}

/** The hook for a payment: Circle's forward frame, and the order's memo id when there is one. */
function directHook(orderCode?: string | null): Hex {
  return orderCode ? concat([FORWARD_FRAME, hookFrame(ORDER_FRAME_NAME, orderMemoIdOf(orderCode))]) : FORWARD_FRAME
}

/** What the payer sends so the business gets `amount` on Arc (Circle's fee on top). */
export async function quoteDirectToArc(chainKey: string, amount: number, orderCode?: string | null, usdc?: string): Promise<DirectToArcQuote | null> {
  const src = CCTP_DOMAINS[chainKey]
  if (src == null || !(amount > 0)) return null
  const units = parseUnits(amount.toFixed(6), 6)
  if (upfrontFeesOn(chainKey) && usdc) {
    const hookData = directHook(orderCode)
    const quote = await upfrontQuote({ chainKey, srcDomain: src, dstDomain: ARC_DOMAIN, amountUnits: units, usdc, hookData })
    if (!quote) return null
    const totalUnits = units + quote.feeUnits
    return { amount, fee: Number(quote.feeUnits) / 1e6, total: Number(totalUnits) / 1e6, totalUnits, upfront: { quote, hookData } }
  }
  try {
    const r = await fetch(`${IRIS}/v2/burn/USDC/fees/${src}/${ARC_DOMAIN}?forward=true`)
    if (!r.ok) return null
    const json = await r.json()
    const rows = Array.isArray(json) ? json : json?.data ?? []
    const l1 = chainKey === 'Ethereum_Sepolia'
    // Fast where Circle prices it; standard otherwise, so the payment still goes
    // through (Circle also attests a fast burn at standard speed when its Fast
    // Transfer allowance is short - the cap holds either way).
    const fastFee = maxFeeFromIris(rows, units, { fast: true, forward: true, l1 })
    const fast = fastFee != null
    const maxFee = fastFee ?? maxFeeFromIris(rows, units, { fast: false, forward: true, l1 })
    if (maxFee == null) return null
    const totalUnits = units + maxFee
    return { amount, fee: Number(maxFee) / 1e6, total: Number(totalUnits) / 1e6, maxFee, totalUnits, fast }
  } catch { return null }
}

async function waitForReceipt(provider: any, hash: string, timeoutMs = 120_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const r = await provider.request({ method: 'eth_getTransactionReceipt', params: [hash] }).catch(() => null)
    if (r) {
      if (r.status !== '0x1') throw new Error('The approval failed in your wallet. Nothing was paid.')
      return
    }
    await new Promise(res => setTimeout(res, 1500))
  }
  throw new Error('The approval is taking long to confirm. Try again in a minute.')
}

/** Pays `q.amount` into the business's Arc balance from the wallet's chain; returns the burn hash. */
export async function payDirectToArcFromBrowserWallet(w: BrowserWallet, chain: PayChain, merchantWallet: string, q: DirectToArcQuote, orderCode?: string | null): Promise<string> {
  const from = await connectWallet(w)
  await ensureChain(w, chain)
  const recipient = merchantWallet.toLowerCase() as Hex
  if (q.upfront) {
    // Circle's fee upfront: exactly q.amount reaches the business.
    return sendUpfrontBurn(w.provider, from as Hex, {
      chainKey: chain.id, srcDomain: CCTP_DOMAINS[chain.id], dstDomain: ARC_DOMAIN,
      amountUnits: q.totalUnits - q.upfront.quote.feeUnits, usdc: chain.usdc,
      mintRecipient: recipient, hookData: q.upfront.hookData, quote: q.upfront.quote,
    })
  }
  if (q.maxFee == null) throw new Error("Couldn't get Circle's fee right now. Try again.")
  const allowanceData = encodeFunctionData({ abi: erc20Abi, functionName: 'allowance', args: [from as Hex, TOKEN_MESSENGER_V2] })
  const raw: string = await w.provider.request({ method: 'eth_call', params: [{ to: chain.usdc, data: allowanceData }, 'latest'] }).catch(() => '0x0')
  const allowance = BigInt(raw && raw !== '0x' ? raw : '0x0')
  if (allowance < q.totalUnits) {
    const approve = encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [TOKEN_MESSENGER_V2, q.totalUnits] })
    const ah: string = await sendFromWallet(w, chain, { from, to: chain.usdc, data: approve })
    await waitForReceipt(w.provider, ah)
  }
  const hook = (orderCode ? concat([FORWARD_HOOK, orderMemoIdOf(orderCode)]) : FORWARD_HOOK) as Hex
  const data = encodeFunctionData({
    abi: BURN_WITH_HOOK_ABI, functionName: 'depositForBurnWithHook',
    args: [q.totalUnits, ARC_DOMAIN, pad(recipient, { size: 32 }), chain.usdc as Hex, pad('0x0', { size: 32 }), q.maxFee, q.fast === false ? STANDARD_FINALITY : FAST_FINALITY, hook],
  })
  const hash: string = await sendFromWallet(w, chain, { from, to: TOKEN_MESSENGER_V2, data })
  return hash
}

// Browser-readable RPCs per chain (Arc goes through MeshPort's proxy).
const READ_RPCS: Record<string, string> = {
  Ethereum_Sepolia: 'https://ethereum-sepolia-rpc.publicnode.com',
  Base_Sepolia: 'https://base-sepolia-rpc.publicnode.com',
  Arbitrum_Sepolia: 'https://arbitrum-sepolia-rpc.publicnode.com',
  Optimism_Sepolia: 'https://optimism-sepolia-rpc.publicnode.com',
  Polygon_Sepolia: 'https://polygon-amoy-bor-rpc.publicnode.com',
  Avalanche_Fuji: 'https://api.avax-test.network/ext/bc/C/rpc',
  HyperEVM_Testnet: 'https://rpcs.chain.link/hyperevm/testnet',
  Sei_Testnet: 'https://evm-rpc-testnet.sei-apis.com',
  Unichain_Sepolia: 'https://sepolia.unichain.org',
}

/** The connected wallet's USDC on each payable chain (for "Pay with").
 *  Each chain is read from its public RPCs in turn (a dedicated one first, then
 *  the ones its wallet-add entry lists), as some public RPCs refuse browser
 *  requests. If every one fails and the wallet's own chain is this one, the
 *  wallet is asked directly (eth_call through its provider). */
export async function walletBalances(address: string, chains: PayChain[], provider?: any): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  await Promise.all(chains.map(async c => {
    const urls = c.id === ARC_CHAIN_KEY
      ? [`${typeof window !== 'undefined' ? window.location.origin : ''}/api/arc-rpc`]
      : [...new Set([READ_RPCS[c.id], ...(ADD_CHAIN[c.id]?.rpcUrls ?? [])].filter((u): u is string => !!u))]
    for (const url of urls) {
      try {
        const client = createPublicClient({ transport: http(url, { timeout: 6000 }) })
        const bal = await (client as any).readContract({ address: c.usdc as Hex, abi: erc20Abi, functionName: 'balanceOf', args: [address as Hex] }) as bigint
        out[c.id] = Number(bal) / 1e6
        return
      } catch { /* try the next RPC */ }
    }
    if (!provider?.request) return
    try {
      const onChain: string = await provider.request({ method: 'eth_chainId' })
      if (Number(onChain) !== c.chainId) return
      const data = encodeFunctionData({ abi: erc20Abi, functionName: 'balanceOf', args: [address as Hex] })
      const res: string = await provider.request({ method: 'eth_call', params: [{ to: c.usdc, data }, 'latest'] })
      out[c.id] = Number(BigInt(res)) / 1e6
    } catch { /* unknown → not shown as payable */ }
  }))
  return out
}

// ── Payments on other chains + Auto-convert ─────────────────────────────────
/** A USDC payment to the merchant's address on another chain (Base, Ethereum…). */
export type ChainReceipt = {
  id: string; chain: string; txHash: string; from: string | null; amount: number; orderNumber: string | null
  status: 'received' | 'converting' | 'converted'; createdAt: string; convertedAt: string | null
  /** Sender failed screening ('usdc_blocklisted', 'sanctions', 'frozen' or 'high_risk'). */
  screenFlag?: string | null
  /** The Settle all record that moved it to Arc. */
  settlementId?: string | null
}
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'
/** The merchant's own Transfer Funds from Arc to that chain (sender = their own address; older rows: no sender). */
export const isOwnReceipt = (r: Pick<ChainReceipt, 'from'>, ownWallet: string | null | undefined) =>
  !r.from || (!!ownWallet && r.from.toLowerCase() === ownWallet.toLowerCase())
/** Paid through a bridge (CCTP) by someone else - no paying wallet on this chain. */
export const isBridgeReceipt = (r: Pick<ChainReceipt, 'from'>) => r.from?.toLowerCase() === ZERO_ADDRESS

export async function listChainReceipts(limit = 50): Promise<ChainReceipt[]> {
  const uid = await myAuthUid()
  if (!uid) return []
  const wallets = await myMerchantWallets(uid)
  if (!wallets.length) return []
  const { rows: data } = await pageAll<any>((a, b) => supabase.from('merchant_chain_receipts').select('*').in('merchant_wallet', wallets)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b), limit)
  return (data ?? []).map((r: any) => ({
    id: r.id, chain: r.source_chain, txHash: r.tx_hash, from: r.from_address ?? null, amount: Number(r.amount),
    orderNumber: r.order_number ?? null, status: r.status, createdAt: r.created_at, convertedAt: r.converted_at ?? null,
    screenFlag: r.screen_flag ?? null, settlementId: r.settlement_id ?? null,
  }))
}

export type AutoConvert = { enabled: boolean; nextRunAt: string | null; lastRunAt: string | null; lastResult: string | null }
const mapAuto = (r: any): AutoConvert => ({
  enabled: !!r?.enabled, nextRunAt: r?.next_run_at ?? null, lastRunAt: r?.last_run_at ?? null, lastResult: r?.last_result ?? null,
})
export async function getAutoConvert(): Promise<AutoConvert> {
  const { data } = await supabase.from('merchant_auto_convert').select('*').maybeSingle()
  return mapAuto(data)
}
export async function setAutoConvert(enabled: boolean): Promise<AutoConvert> {
  const { data, error } = await supabase.rpc('merchant_auto_convert_set', { p_enabled: enabled })
  if (error) throw new Error(error.message)
  return mapAuto(data)
}

/** Test build only: a morning's payments of each kind (Shop QR, charge, bill, other network). */
function e2eSamplePayments(): MerchantPayment[] {
  const at = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString() }
  const base = { intentId: '', txHash: '0x' + '4be1'.padEnd(64, '0'), method: 'qr', status: 'collected' as PaymentStage, matchedBy: 'customer' as const, staffUid: null }
  return [
    { ...base, id: 'e1', chain: 'Arc_Testnet', from: '0x1111111111111111111111111111111111111111', amount: 12.5, fee: 0.075, customerUsername: 'riya', createdAt: at(14, 14), orderNumber: null, orderKind: 'shop', purpose: null, reference: 'ORD-100131', counterId: 'c1' },
    { ...base, id: 'e2', chain: 'Base_Sepolia', from: '0x8f3a00000000000000000000000000000000a21c', amount: 4, customerUsername: null, createdAt: at(13, 52), orderNumber: null, orderKind: 'shop', purpose: null, reference: 'ORD-100130', counterId: 'c2' },
    { ...base, id: 'e3', chain: 'Arc_Testnet', from: '0x2222222222222222222222222222222222222223', amount: 15, fee: 0.09, customerUsername: 'arjun', createdAt: at(13, 30), orderNumber: 'ORD-100129', orderKind: 'merchant_request', purpose: 'Haircut', reference: 'ORD-100129' },
    { ...base, id: 'e4', chain: 'Arc_Testnet', from: '0x3333333333333333333333333333333333333333', amount: 12.29, fee: 0.07374, customerUsername: 'meera', createdAt: at(12, 5), orderNumber: 'ORD-100124', orderKind: 'bill', purpose: null, reference: 'ORD-100124' },
    { ...base, id: 'e5', chain: 'Arc_Testnet', from: '0x4444444444444444444444444444444444444444', amount: 20, fee: 0.12, customerUsername: 'kiran', createdAt: at(11, 40), orderNumber: null, orderKind: 'shop', purpose: 'Weekly veg box', reference: 'ORD-100120', linkId: 'l1', counterId: 'c1' },
  ]
}

/** Payment charges given back on refunds (28 Nov,
 *  "Payment Charges Reversed"): sent so far, per payment id. */
export async function listFeeReturns(): Promise<Map<string, number>> {
  const { data } = await supabase.from('merchant_fee_returns').select('payment_id, amount, status').eq('status', 'sent')
  const m = new Map<string, number>()
  for (const r of (data ?? []) as Array<{ payment_id: string; amount: number | string }>) m.set(r.payment_id, (m.get(r.payment_id) ?? 0) + Number(r.amount))
  return m
}

/** A small dollar amount as it is: $0.006, $1.25 (charges are often under a cent). */
export function smallUsd(n: number): string {
  if (n > 0 && n < 0.01) return `$${n.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
