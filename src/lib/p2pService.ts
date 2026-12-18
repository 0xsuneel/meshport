// lib/p2pService.ts
//
// P2P Marketplace - TESTNET DEMO ONLY. See lib/p2pProviders.ts for the full
// explanation of what's real (testnet USDC transfers via EscrowProvider) vs
// simulated (every fiat/payment step, via PaymentProvider/FiatProvider).
// "Payment confirmed" is purely a status flag the buyer sets on the honor
// system, exactly as the demo spec requires.
//
// This file is the data/business-logic layer: offers, trades, chat,
// reputation, fraud protection, notifications, and admin actions. UI
// components (features/p2p/) call these functions and render results -
// they should never talk to Supabase or a provider directly.

import { supabase } from './supabase'
import { adminDb } from './adminDb'
import { authHeaders, subscribeWithRetry } from './chatService'
import { bootPart } from './homeBootstrap'
import { escrowProvider, paymentProvider } from './p2pProviders'
import { CURRENCY_REGISTRY, currencySymbol, formatFiat, getCurrency, type CurrencyEntry } from './currencyRegistry'
import { saveActivity } from './ActivityService'
import {
  classifyStuckRelease, STUCK_RELEASE_GRACE_MS, parseActivationCutoff, isEligibleForReconcile,
  type StuckReleaseVerdict, type StuckReleaseProbe, type StuckReleaseDecision,
} from './stuckReleasePolicy'

const SUPA_URL = (import.meta.env.VITE_SUPABASE_URL as string) || ''

// Re-exported for backward compatibility with existing UI imports -
// CURRENCY_REGISTRY in currencyRegistry.ts is the actual source of truth now.
export { CURRENCY_REGISTRY as CURRENCIES, currencySymbol, formatFiat, getCurrency, type CurrencyEntry }

export const DEMO_PAYMENT_METHODS = [
  'Bank Transfer (Demo)', 'PayPal (Demo)', 'Cash App (Demo)', 'Venmo (Demo)',
  'Wise (Demo)', 'Zelle (Demo)', 'Revolut (Demo)', 'UPI (Demo)', 'Cash in Person (Demo)',
]

export const COUNTRY_REGIONS = [
  'Global', 'United States', 'United Kingdom', 'European Union', 'India', 'Pakistan',
  'United Arab Emirates', 'Saudi Arabia', 'Japan', 'China', 'Singapore', 'Australia',
  'Canada', 'Switzerland', 'Turkey', 'Brazil', 'Nigeria', 'South Africa',
  'Philippines', 'Malaysia', 'Thailand', 'Indonesia',
]

export type OfferType = 'buy' | 'sell'
// 'cancelled' - seller withdrew real escrow via the contract (still had
//   funds at cancel time). 'deleted' - seller removed an offer that
//   already had ZERO remaining capacity (fully sold, or previously
//   emptied); no contract call is ever made for a 'deleted' offer. See
//   deleteOfferAndDisconnect()'s own doc comment for the full reasoning.
export type OfferStatus = 'active' | 'paused' | 'completed' | 'cancelled' | 'deleted'
// 'awaiting_seller_confirmation' - SELL-offer trades only. The contract's
// registerTrade() can only be signed by the offer's actual escrow
// depositor (the seller - see P2PMeshportEscrowV3.sol), but createTrade()
// runs on the ACCEPTING buyer's device. A trade starts here and only
// advances to 'waiting_for_buyer' once the seller's own device signs
// confirmSellTradeOnChain() below. See that function's own comment for
// the full story.
export type TradeStatus = 'awaiting_seller_confirmation' | 'waiting_for_buyer' | 'payment_sent' | 'released' | 'completed' | 'cancelled' | 'expired'
export type MerchantFilter = 'all' | 'verified' | 'community'
export type DisputeStatus = 'none' | 'open' | 'resolved_buyer' | 'resolved_seller'

export interface P2POffer {
  id: string
  userId: string
  walletAddress: string
  offerType: OfferType
  currency: string
  pricePerUsdc: number
  minAmount: number
  maxAmount: number
  // How much the seller wants to sell in TOTAL for this listing - what
  // actually gets deposited to escrow. Distinct from maxAmount, which is
  // only the ceiling on a single trade. See the p2p_offers_total_amount
  // migration for why these used to be conflated into one field.
  totalAmount: number
  paymentMethods: string[]
  countryRegion: string
  terms?: string
  status: OfferStatus
  isVerifiedMerchant: boolean
  lockedByTradeId?: string
  // How long a trade against THIS offer waits for the counterparty before
  // auto-expiring - see isTradeExpired/TRADE_WINDOW_MINUTES below and the
  // trade_window_minutes migration. Not an offer-level expiry; offers
  // themselves never expire.
  tradeWindowMinutes: number
  offerExpiresAt?: string
  escrowDepositTxHash?: string
  escrowWithdrawTxHash?: string
  escrowBalance?: number
  // Escrow V3: trades on this ad start on-chain the moment a buyer orders
  // (the relayer registers them) - no seller confirmation step.
  autoAccept: boolean
  // 'floating' = the live FX rate x (1 + floatMarginPct/100); the database
  // sets every trade's price from it (p2p_offer_live_price).
  priceType: 'fixed' | 'floating'
  floatMarginPct?: number
  autoReply?: string
  // The seller's saved payment accounts this ad accepts (pay-to details are
  // private - see fetchTradePayTo).
  paymentMethodIds: string[]
  createdAt: string
  updatedAt: string
  username?: string
  displayName?: string
  avatarUrl?: string
}

export interface P2PTrade {
  id: string
  offerId: string
  offerType: OfferType
  buyerId: string
  buyerWallet: string
  sellerId: string
  sellerWallet: string
  amountUsdc: number
  pricePerUsdc: number
  amountFiat: number
  currency: string
  paymentMethod: string
  paymentMethodId?: string
  status: TradeStatus
  expiresAt: string
  txHash?: string
  cancelReason?: string
  adminFrozen: boolean
  disputeStatus: DisputeStatus
  disputeReason?: string
  adminNote?: string
  createdAt: string
  paymentSentAt?: string
  releasedAt?: string
  completedAt?: string
}

export interface P2PMessage {
  id: string; tradeId: string; senderId: string; content: string; isSystem: boolean; createdAt: string
}

export interface UserReputation {
  totalTrades: number
  completionRate: number
  avgReleaseSeconds: number | null
  isVerifiedMerchant: boolean
  accountAgeDays: number
}

function offerFromRow(r: any): P2POffer {
  return {
    id: r.id, userId: r.user_id, walletAddress: r.wallet_address, offerType: r.offer_type,
    currency: r.currency, pricePerUsdc: parseFloat(r.price_per_usdc), minAmount: parseFloat(r.min_amount),
    maxAmount: parseFloat(r.max_amount),
    totalAmount: r.total_amount != null ? parseFloat(r.total_amount) : parseFloat(r.max_amount),
    paymentMethods: r.payment_methods ?? [], countryRegion: r.country_region,
    terms: r.terms ?? undefined, status: r.status, isVerifiedMerchant: !!r.is_verified_merchant,
    lockedByTradeId: r.locked_by_trade_id ?? undefined,
    // Falls back to the old fixed 15-minute default for any row created
    // before the trade_window_minutes column existed (the migration
    // backfills a DB default too, but this covers a stale cached row).
    tradeWindowMinutes: r.trade_window_minutes != null ? Number(r.trade_window_minutes) : TRADE_WINDOW_MINUTES,
    offerExpiresAt: r.offer_expires_at ?? undefined,
    escrowDepositTxHash: r.escrow_deposit_tx_hash ?? undefined, escrowWithdrawTxHash: r.escrow_withdraw_tx_hash ?? undefined,
    escrowBalance: r.escrow_balance != null ? parseFloat(r.escrow_balance) : undefined,
    autoAccept: !!r.auto_accept,
    priceType: r.price_type === 'floating' ? 'floating' : 'fixed',
    floatMarginPct: r.float_margin_pct != null ? Number(r.float_margin_pct) : undefined,
    autoReply: r.auto_reply ?? undefined,
    paymentMethodIds: r.payment_method_ids ?? [],
    createdAt: r.created_at, updatedAt: r.updated_at,
    username: r.username, displayName: r.display_name, avatarUrl: r.avatar_url,
  }
}

function tradeFromRow(r: any): P2PTrade {
  return {
    id: r.id, offerId: r.offer_id, offerType: r.offer_type, buyerId: r.buyer_id, buyerWallet: r.buyer_wallet,
    sellerId: r.seller_id, sellerWallet: r.seller_wallet, amountUsdc: parseFloat(r.amount_usdc),
    pricePerUsdc: parseFloat(r.price_per_usdc), amountFiat: parseFloat(r.amount_fiat), currency: r.currency,
    paymentMethod: r.payment_method, paymentMethodId: r.payment_method_id ?? undefined, status: r.status, expiresAt: r.expires_at, txHash: r.tx_hash ?? undefined,
    cancelReason: r.cancel_reason ?? undefined, adminFrozen: !!r.admin_frozen,
    disputeStatus: r.dispute_status ?? 'none', disputeReason: r.dispute_reason ?? undefined, adminNote: r.admin_note ?? undefined,
    createdAt: r.created_at, paymentSentAt: r.payment_sent_at ?? undefined,
    releasedAt: r.released_at ?? undefined, completedAt: r.completed_at ?? undefined,
  }
}

function messageFromRow(r: any): P2PMessage {
  return { id: r.id, tradeId: r.trade_id, senderId: r.sender_id, content: r.content, isSystem: r.is_system, createdAt: r.created_at }
}

/**
 * The single choke point for every P2P Activity write. Nothing in this file may
 * call saveActivity() with a p2p_* type directly - see the source assertion in
 * p2pService.backfill.test.ts, which fails the build if that rule is broken.
 *
 * ── Why a row without a tx hash must not exist ──────────────────────────────
 * A P2P activity row is a financial statement: "this much USDC moved, here."
 * Without a transaction hash there is nothing to verify it against, so it is
 * indistinguishable from a row describing money that never moved. That is not
 * hypothetical: one wallet accumulated 45 such rows, including a
 * "-100 USDC Sell Order Created" for an offer whose escrow was never funded -
 * getRemaining() returned 0 on BOTH deployed escrow contracts
 * (P2PEscrow 0xc44BcDa0…, P2PMeshportEscrow 0xe336E64c…) and no deposit
 * transaction for its offerKey exists on either.
 *
 * Hashless rows are also structurally undedupable. Every unique index on
 * `activity` is over (tx_hash, wallet_address), and Postgres treats NULLs as
 * distinct, so each hashless insert is an unguarded brand-new row. Six visits to
 * the Activity page produced six copies of the same event. Refusing to write
 * them is what makes the feed both verifiable AND idempotent.
 *
 * ── What this does NOT do ───────────────────────────────────────────────────
 * It never gates the P2P action itself. By the time any caller reaches here the
 * escrow deposit / withdrawal / release has already succeeded or already failed
 * on its own terms, and the offer/trade row has already been written. Skipping
 * the activity row changes only whether an unverifiable entry appears in the
 * feed - the offer is still created, the trade still completes, the funds still
 * move. p2p_offers and p2p_trades remain the source of truth for the event.
 *
 * Honor-system mode is the case that reaches here without a hash: with
 * VITE_P2P_ESCROW_CONTRACT unset, HonorSystemFallbackEscrowProvider returns
 * `{ success: true }` and no txHash for deposits, withdrawals and refunds (see
 * p2pProviders.ts), because nothing was actually locked on-chain.
 *
 * Returns true when a row was written (or was a benign duplicate), false when
 * the write was skipped for lack of proof, or failed after saveActivity's own
 * retries.
 */
export async function saveP2PActivity(
  params: Parameters<typeof saveActivity>[0],
): Promise<boolean> {
  if (!params.txHash) {
    console.warn(
      '[p2pService] P2P activity NOT recorded - no on-chain tx hash to verify it:',
      params.activityType,
      params.metadata?.kind ?? '',
      '- the P2P action itself was unaffected',
    )
    return false
  }
  return saveActivity(params).catch(() => false)
}

export async function isUserBanned(userId: string): Promise<boolean> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_banned_users?user_id=eq.${encodeURIComponent(userId)}&select=user_id`, { headers: await authHeaders() })
  if (!res.ok) return false
  const rows = await res.json()
  return rows.length > 0
}

/**
 * The P2P on/off kill switch admins can flip from P2PAdminPage - backed by
 * the same app_settings table (feature: 'p2p_enabled') every other feature
 * toggle in this app already uses (swap_enabled, chat_enabled, etc.), so it
 * gets Realtime sync across every connected client for free via
 * useSettingsStore, with no separate mechanism needed.
 *
 * Deliberately checked only in createOffer/createTrade - the entry points
 * for NEW P2P activity - and not in markPaymentSent/releaseTrade/
 * cancelTrade/openDispute. Disabling P2P should stop new trades from
 * starting, not strand people who already have money in an active trade
 * with no way to finish it out. (The route-level FeatureGate in App.tsx
 * follows the same split - see its comment there.)
 */
async function isP2PEnabled(): Promise<boolean> {
  const { useSettingsStore } = await import('../store/settingsStore')
  // Ensure settings have actually been loaded at least once - a fresh page
  // load might call this before AppLayout's own load() has resolved, and
  // isEnabled() would otherwise fall back to "true" for a row it hasn't
  // fetched yet, which happens to be safe here but would be a race either way.
  await useSettingsStore.getState().load()
  return useSettingsStore.getState().isEnabled('p2p_enabled')
}

// Matches the p2p_offers_trade_window_minutes_check DB constraint exactly
// - validated here too so a bad value fails with a clear message instead
// of a raw Postgres constraint-violation error surfacing to the user.
const VALID_TRADE_WINDOW_MINUTES = [15, 30, 60, 120, 360, 720, 1440] as const

export async function createOffer(p: {
  userId: string; walletAddress: string; offerType: OfferType; currency: string
  pricePerUsdc: number; minAmount: number; maxAmount: number; totalAmount: number
  paymentMethods: string[]; countryRegion: string; terms?: string
  offerExpiresInHours?: number
  tradeWindowMinutes?: number
  priceType?: 'fixed' | 'floating'; floatMarginPct?: number
  autoReply?: string; paymentMethodIds?: string[]
}): Promise<{ offer: P2POffer | null; error?: string }> {
  // Both checks at once (createTrade already does this).
  const [banned, enabled] = await Promise.all([isUserBanned(p.userId), isP2PEnabled()])
  if (banned) return { offer: null, error: 'Your account is restricted from the P2P marketplace.' }
  if (!enabled) return { offer: null, error: 'P2P trading is currently disabled by an admin.' }
  const tradeWindowMinutes = p.tradeWindowMinutes ?? TRADE_WINDOW_MINUTES
  if (!VALID_TRADE_WINDOW_MINUTES.includes(tradeWindowMinutes as any)) {
    return { offer: null, error: 'Invalid trade payment window.' }
  }
  // maxAmount is the per-trade ceiling; totalAmount is what actually gets
  // escrowed. A per-trade ceiling larger than the total being sold makes
  // no sense (a single trade could never actually reach it), so this is a
  // hard input-sanity check, not a business rule - the UI already prevents
  // this, this is just the server-side backstop.
  if (p.maxAmount > p.totalAmount) {
    return { offer: null, error: 'Max per trade can\u2019t be more than the total amount you\u2019re selling.' }
  }

  const offerExpiresAt = p.offerExpiresInHours
    ? new Date(Date.now() + p.offerExpiresInHours * 3600 * 1000).toISOString()
    : null

  // Escrow only applies to SELL offers AT CREATION TIME - its creator is
  // the one who will eventually release USDC to a buyer, so THEY are the
  // one who needs to lock funds up front. A BUY offer's creator wants to
  // RECEIVE USDC; they hold none to escrow at offer-creation time -
  // whoever accepts a buy offer becomes the seller for THAT trade instead,
  // and deposits at acceptance time (see createTrade()'s
  // `escrowProvider.depositForTrade` call). So buy offers ARE escrow-
  // backed end-to-end - just not until someone actually accepts one, since
  // there's no seller (and no funds) to escrow before that happens.
  let escrowDepositTxHash: string | null = null
  let escrowBalance: number | null = null
  const offerId = crypto.randomUUID()

  if (p.priceType === 'floating' && !(p.floatMarginPct !== undefined && p.floatMarginPct >= -20 && p.floatMarginPct <= 20)) {
    return { offer: null, error: 'Floating margin must be between -20% and +20%.' }
  }
  // Escrow V3: sell ads let MeshPort's relayer start each order on-chain the
  // moment a buyer orders (no seller tap), within the ad's own limits.
  let autoAccept: { operator: string; minAmount: number; maxAmount: number } | undefined
  if (p.offerType === 'sell') {
    const { getAutoAcceptOperator } = await import('./p2pEscrowContract')
    const operator = await getAutoAcceptOperator()
    if (!operator) return { offer: null, error: 'Instant orders are unavailable right now - please try again in a minute.' }
    autoAccept = { operator, minAmount: p.minAmount, maxAmount: p.maxAmount }
  }

  if (p.offerType === 'sell') {
    const { escrowProvider } = await import('./p2pProviders')
    // Deposit the TOTAL the seller wants to sell, not just the per-trade
    // ceiling - see this function's own header on why these are now two
    // separate numbers (p2p_offers_total_amount migration).
    const depositResult = await escrowProvider.depositForOffer(offerId, p.totalAmount, autoAccept)
    if (!depositResult.success) {
      return { offer: null, error: `Escrow deposit failed: ${depositResult.message}` }
    }
    escrowDepositTxHash = depositResult.txHash ?? null
    // The deposit that just succeeded IS the offer's opening escrow
    // balance - no need for a live contract read here, it can only be
    // p.totalAmount (this is a fresh offerId, never deposited against
    // before this call).
    escrowBalance = p.totalAmount
  }

  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_offers`, {
    method: 'POST',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
    body: JSON.stringify({
      id: offerId, user_id: p.userId, wallet_address: p.walletAddress.toLowerCase(), offer_type: p.offerType,
      currency: p.currency, price_per_usdc: p.pricePerUsdc, min_amount: p.minAmount, max_amount: p.maxAmount,
      total_amount: p.totalAmount, trade_window_minutes: tradeWindowMinutes,
      payment_methods: p.paymentMethods, country_region: p.countryRegion, terms: p.terms ?? null,
      offer_expires_at: offerExpiresAt, escrow_deposit_tx_hash: escrowDepositTxHash, escrow_balance: escrowBalance,
      auto_accept: !!autoAccept, price_type: p.priceType ?? 'fixed',
      float_margin_pct: p.priceType === 'floating' ? p.floatMarginPct : null,
      auto_reply: p.autoReply?.trim() || null, payment_method_ids: p.paymentMethodIds ?? [],
    }),
  })
  if (!res.ok) return { offer: null, error: 'Could not create offer - please try again.' }
  const rows = await res.json()
  const created = rows[0] ? offerFromRow(rows[0]) : null

  // Only for sell offers - a buy offer's creator hasn't escrowed anything
  // yet (see the comment above); logging this for buy offers would show a
  // "-" entry for money that hasn't actually moved.
  if (created && p.offerType === 'sell') {
    await saveP2PActivity({
      walletAddress: p.walletAddress, userId: p.userId, txHash: escrowDepositTxHash ?? undefined,
      activityType: 'p2p_sell_order', amount: p.totalAmount, status: 'completed',
      metadata: { offerId, kind: 'offer_created' },
    })
  }

  return { offer: created }
}

/**
 * Edit an existing offer's price, per-trade min/max, payment methods,
 * and/or terms.
 *
 * Deliberately does NOT allow changing offerType, currency, or totalAmount
 * here - offerType/currency are structural (changing them mid-listing
 * would be confusing for anyone who already saw the old version), and
 * totalAmount is governed by actual escrowed capacity, not just a number a
 * seller can freely edit (see topUpOfferEscrow below for the correct,
 * on-chain-backed way to raise it).
 *
 * minAmount/maxAmount ARE editable here - unlike totalAmount, they're pure
 * business-rule numbers with no on-chain backing of their own (see the
 * p2p_offers_total_amount migration: only totalAmount ties to real
 * escrowed funds), so there's no blockchain interaction needed to change
 * them, just the same validation createOffer already applies: minAmount >
 * 0, maxAmount >= minAmount, and maxAmount can never exceed totalAmount
 * (a per-trade ceiling above the total being sold could never actually be
 * reached by a real trade).
 *
 * Restricted to the offer's own owner (both the WHERE filter here AND
 * whatever RLS policy already exists on p2p_offers - this is defense in
 * depth, not the only check) and only while the offer is still 'active'
 * with no trade currently locking it - editing price/limits/payment
 * methods out from under an in-progress trade would be actively harmful to
 * whoever's mid-trade against the old terms.
 */
export async function updateOfferDetails(
  offer: P2POffer,
  userId: string,
  updates: {
    pricePerUsdc?: number; minAmount?: number; maxAmount?: number; paymentMethods?: string[]; terms?: string
    priceType?: 'fixed' | 'floating'; floatMarginPct?: number; autoReply?: string; paymentMethodIds?: string[]
  },
): Promise<{ success: boolean; message: string }> {
  if (offer.userId !== userId) return { success: false, message: 'You can only edit your own offers.' }
  if (offer.status !== 'active') return { success: false, message: 'Only active offers can be edited.' }
  if (offer.lockedByTradeId) return { success: false, message: 'This offer is locked by an active trade and can\u2019t be edited right now.' }

  const fields: Record<string, unknown> = {}
  if (updates.pricePerUsdc !== undefined) {
    if (!(updates.pricePerUsdc > 0)) return { success: false, message: 'Enter a valid price.' }
    fields.price_per_usdc = updates.pricePerUsdc
  }
  // minAmount/maxAmount are edited together (the form always sends both, or
  // neither) so they can be validated as a pair against each other AND
  // against the offer's actual total capacity, the same way createOffer
  // does. Falls back to the offer's current value for whichever one wasn't
  // included, so a caller can't accidentally validate a new max against a
  // stale min (or vice versa) from before this edit.
  if (updates.minAmount !== undefined || updates.maxAmount !== undefined) {
    const newMin = updates.minAmount ?? offer.minAmount
    const newMax = updates.maxAmount ?? offer.maxAmount
    if (!(newMin > 0)) return { success: false, message: 'Enter a valid minimum amount.' }
    if (newMax < newMin) return { success: false, message: 'Max per trade can\u2019t be less than min per trade.' }
    if (newMax > offer.totalAmount) return { success: false, message: `Max per trade can\u2019t be more than your total amount to sell (${offer.totalAmount} USDC).` }
    fields.min_amount = newMin
    fields.max_amount = newMax
  }
  if (updates.paymentMethods !== undefined) {
    if (updates.paymentMethods.length === 0) return { success: false, message: 'Select at least one payment method.' }
    fields.payment_methods = updates.paymentMethods
  }
  if (updates.terms !== undefined) fields.terms = updates.terms || null
  if (updates.priceType !== undefined) {
    if (updates.priceType === 'floating' && !(updates.floatMarginPct !== undefined && updates.floatMarginPct >= -20 && updates.floatMarginPct <= 20)) {
      return { success: false, message: 'Floating margin must be between -20% and +20%.' }
    }
    fields.price_type = updates.priceType
    fields.float_margin_pct = updates.priceType === 'floating' ? updates.floatMarginPct : null
  }
  if (updates.autoReply !== undefined) fields.auto_reply = updates.autoReply.trim() || null
  if (updates.paymentMethodIds !== undefined) fields.payment_method_ids = updates.paymentMethodIds
  if (Object.keys(fields).length === 0) return { success: true, message: 'Nothing to update.' }

  // Instant-order ad (escrow V3): the relayer may only start orders within
  // the limits stored on-chain, so new limits go on-chain first (seller-signed).
  if (offer.autoAccept && (fields.min_amount !== offer.minAmount || fields.max_amount !== offer.maxAmount) && fields.min_amount !== undefined) {
    try {
      const signer = await p2pReadySigner()
      if (!signer) return { success: false, message: "Couldn't access your wallet on this device to update the ad's limits." }
      const { getAutoAcceptOperator, setAutoAcceptLimits } = await import('./p2pEscrowContract')
      const operator = await getAutoAcceptOperator()
      if (!operator) return { success: false, message: 'Could not update the limits right now - please try again.' }
      await setAutoAcceptLimits(signer, offer.id, fields.min_amount as number, fields.max_amount as number, operator)
    } catch (e: any) {
      return { success: false, message: `Could not update the limits on-chain: ${e?.message ?? 'please try again'}` }
    }
  }

  const res = await fetch(
    `${SUPA_URL}/rest/v1/p2p_offers?id=eq.${offer.id}&user_id=eq.${userId}&status=eq.active`,
    {
      method: 'PATCH',
      headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
      body: JSON.stringify(fields),
    },
  )
  if (!res.ok) return { success: false, message: 'Could not update offer \u2014 please try again.' }
  const rows = await res.json()
  if (!Array.isArray(rows) || rows.length === 0) {
    return { success: false, message: 'This offer changed (no longer active, or no longer yours) and can\u2019t be edited right now.' }
  }
  return { success: true, message: 'Offer updated.' }
}

/**
 * Add more USDC to a SELL offer's escrow \u2014 a real on-chain deposit (see
 * P2PEscrow.sol's deposit(), which is additive: calling it again on the
 * same offerKey adds to `remaining` rather than replacing it), followed by
 * raising totalAmount by the same amount in the DB.
 *
 * BUG FIX: this used to raise maxAmount instead of totalAmount, because
 * maxAmount used to BE the only "how much capacity does this offer have"
 * number. Now that totalAmount is the real total-capacity figure (see the
 * p2p_offers_total_amount migration), a top-up needs to grow totalAmount -
 * raising maxAmount here would have silently also raised the per-trade
 * ceiling, letting a single buyer take more per trade than the seller ever
 * configured, just because they added more total funds to sell.
 *
 * offerRemainingAmount() (what buyers actually see as available capacity)
 * is computed purely as `totalAmount - consumed`, with NO live read of
 * escrow_balance. So topping up on-chain alone would leave buyers unable
 * to actually draw the newly deposited capacity \u2014 totalAmount is the
 * real ceiling, escrow_balance is just a display mirror of it. Both have
 * to move together or the top-up would be invisible to the marketplace.
 *
 * BUY offers are explicitly rejected \u2014 their creator doesn't escrow
 * anything at offer-creation time in the first place (see createOffer's
 * own comment on this), so there's nothing here to top up; whoever
 * accepts a buy offer deposits at trade-acceptance time instead.
 */
export async function topUpOfferEscrow(
  offer: P2POffer,
  userId: string,
  additionalUsdc: number,
): Promise<{ success: boolean; message: string }> {
  if (offer.userId !== userId) return { success: false, message: 'You can only top up your own offers.' }
  if (offer.offerType !== 'sell') return { success: false, message: 'Only sell offers hold escrow that can be topped up.' }
  // Fully-sold offers (status 'completed', zero remaining capacity) can
  // still be topped up - that's how a seller relists the same offer
  // instead of creating a new one. 'cancelled'/'deleted' offers cannot:
  // those are terminal, and 'deleted' specifically means "already
  // disconnected from the escrow contract on purpose" (see
  // deleteOfferAndDisconnect) - depositing into it here would silently
  // reconnect it, which is exactly what deleting was meant to prevent.
  if (offer.status !== 'active' && offer.status !== 'completed') {
    return { success: false, message: 'This offer can no longer be topped up.' }
  }
  if (!(additionalUsdc > 0)) return { success: false, message: 'Enter an amount greater than zero.' }

  const { escrowProvider } = await import('./p2pProviders')
  const depositResult = await escrowProvider.depositForOffer(offer.id, additionalUsdc)
  if (!depositResult.success) return { success: false, message: `Top-up failed: ${depositResult.message}` }

  const newTotal = offer.totalAmount + additionalUsdc
  const newEscrowBalance = (offer.escrowBalance ?? offer.totalAmount) + additionalUsdc
  const res = await fetch(
    `${SUPA_URL}/rest/v1/p2p_offers?id=eq.${offer.id}&user_id=eq.${userId}`,
    {
      method: 'PATCH',
      headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
      // Fresh USDC landed in escrow, so a depleted offer needs to go back
      // to 'active' or it stays invisible to buyers (fetchOffers only
      // lists status=eq.active) despite genuinely having capacity again.
      body: JSON.stringify({ total_amount: newTotal, escrow_balance: newEscrowBalance, status: 'active' }),
    },
  )
  // The on-chain deposit already succeeded and is real money moved \u2014 even
  // if this DB sync call fails, don't report the top-up as failed (that
  // would be actively misleading: the funds ARE there on-chain). Surface
  // it as a success with a caveat instead; the balance will self-correct
  // next time anything re-reads the contract directly.
  if (!res.ok) {
    return { success: true, message: 'USDC deposited on-chain, but the listing may take a moment to reflect the new amount \u2014 refresh shortly.' }
  }

  // Recorded as its own activity row (not a duplicate "Sell Order Created")
  // - see metadata.kind: 'offer_topped_up', which ActivityPage.tsx checks
  // to label this "Escrow Top-up" instead of reusing the offer-creation
  // title. The toast in P2PPage.tsx already confirms success to the user
  // instantly; this row is the audit trail for it.
  await saveP2PActivity({
    walletAddress: offer.walletAddress, userId, txHash: depositResult.txHash,
    activityType: 'p2p_sell_order', amount: additionalUsdc, status: 'completed',
    metadata: { offerId: offer.id, kind: 'offer_topped_up' },
  })

  return { success: true, message: `Added ${additionalUsdc} USDC to your offer\u2019s escrow.` }
}

async function attachUserProfiles(offers: P2POffer[]): Promise<void> {
  const ids = [...new Set(offers.map(o => o.userId).filter(Boolean))]
  if (ids.length === 0) return
  try {
    const uRes = await fetch(`${SUPA_URL}/rest/v1/users?id=in.(${ids.join(',')})&select=id,username,display_name,avatar_url`, { headers: await authHeaders() })
    if (!uRes.ok) return
    const users: any[] = await uRes.json()
    const byId = new Map(users.map(u => [u.id, u]))
    for (const o of offers) {
      const u = byId.get(o.userId)
      if (u) { o.username = u.username; o.displayName = u.display_name; o.avatarUrl = u.avatar_url }
    }
  } catch { /* non-fatal */ }
}

export async function fetchOffers(filters: {
  offerType: OfferType; currency?: string; countryRegion?: string; paymentMethod?: string
  excludeUserId?: string; merchantFilter?: MerchantFilter; limit?: number
}): Promise<P2POffer[]> {
  // Was locked_by_trade_id=is.null - hid an offer from EVERYONE the moment
  // one trade started on it, even the same buyer wanting a second trade on
  // it, and even when most of its capacity was still uncommitted. Now
  // shows as long as any capacity remains; accept_p2p_offer_lock (called
  // from createTrade) is what actually enforces "no other buyer can race
  // in while someone else's trade is active" - see that function's own
  // comment for why the enforcement moved from a display filter to there.
  let url = `${SUPA_URL}/rest/v1/p2p_offers?offer_type=eq.${filters.offerType}&status=eq.active&available_amount=gt.0&order=created_at.desc&limit=${filters.limit ?? 50}`
  if (filters.currency) url += `&currency=eq.${encodeURIComponent(filters.currency)}`
  if (filters.countryRegion && filters.countryRegion !== 'Global') url += `&country_region=eq.${encodeURIComponent(filters.countryRegion)}`
  if (filters.paymentMethod) url += `&payment_methods=cs.{${encodeURIComponent(filters.paymentMethod)}}`
  if (filters.excludeUserId) url += `&user_id=neq.${encodeURIComponent(filters.excludeUserId)}`
  if (filters.merchantFilter === 'verified') url += `&is_verified_merchant=eq.true`
  if (filters.merchantFilter === 'community') url += `&is_verified_merchant=eq.false`

  const res = await fetch(url, { headers: await authHeaders() })
  if (!res.ok) { console.error('[p2pService] fetchOffers failed:', await res.text()); return [] }
  const rows = await res.json()
  const offers = (rows as any[]).map(offerFromRow)
  await attachUserProfiles(offers)
  return offers
}

export async function fetchOfferById(offerId: string): Promise<P2POffer | null> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_offers?id=eq.${offerId}`, { headers: await authHeaders() })
  if (!res.ok) return null
  const rows = await res.json()
  if (!rows[0]) return null
  const offer = offerFromRow(rows[0])
  await attachUserProfiles([offer])
  return offer
}

export async function fetchMyOffers(userId: string): Promise<P2POffer[]> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_offers?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc`, { headers: await authHeaders() })
  if (!res.ok) return []
  const rows = await res.json()
  return (rows as any[]).map(offerFromRow)
}

/**
 * Admin oversight view - every offer regardless of type/status, unlike
 * fetchOffers() (marketplace browse, active+unlocked only, single type at
 * a time) or fetchMyOffers() (one user's own offers only). Used by
 * P2PAdminPage.tsx's live Offers panel.
 */
export async function fetchAllOffersAdmin(limit = 200): Promise<P2POffer[]> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_offers?order=created_at.desc&limit=${limit}`, { headers: await authHeaders() })
  if (!res.ok) return []
  const rows = await res.json()
  const offers = (rows as any[]).map(offerFromRow)
  await attachUserProfiles(offers)
  return offers
}

/** Live updates for the admin Offers panel - new offers, cancellations, depletion (status flipping to 'completed'), all appear instantly. */
export function subscribeToAllOffers(onChange: (offer: P2POffer) => void): () => void {
  return subscribeWithRetry(adminDb, 'p2p-admin-offers', channel =>
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'p2p_offers' },
      (payload: any) => onChange(offerFromRow(payload.new ?? payload.old))))
}

/**
 * Live updates for "my trades" (marketplace History panel, My Trades list,
 * admin trades panel) - a payment marked sent, a release, a dispute, or a
 * brand-new trade against one of your offers should all appear instantly,
 * not just at the next full page load/reload.
 *
 * Postgres realtime's row filter only supports a single equality check, not
 * an OR across two columns - this trade could be *either* buyer_id or
 * seller_id for this user - so this opens two separate subscriptions (one
 * per side) and calls onChange for either. Both go through the same proven
 * subscribeWithRetry helper chat/P2P trade-detail already use, so this
 * survives a tab switch/network drop exactly the same way those do.
 */
export function subscribeToMyTrades(userId: string, onChange: (trade: P2PTrade) => void): () => void {
  const unsubBuyer = subscribeWithRetry(supabase, `p2p-my-trades-buyer-${userId}`, channel =>
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'p2p_trades', filter: `buyer_id=eq.${userId}` },
      (payload: any) => onChange(tradeFromRow(payload.new ?? payload.old))))
  const unsubSeller = subscribeWithRetry(supabase, `p2p-my-trades-seller-${userId}`, channel =>
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'p2p_trades', filter: `seller_id=eq.${userId}` },
      (payload: any) => onChange(tradeFromRow(payload.new ?? payload.old))))
  return () => { unsubBuyer(); unsubSeller() }
}

/**
 * How much of each offer's total capacity (totalAmount) has already been
 * consumed by trades that actually completed. This is the piece that was
 * missing entirely - an offer's min/max were only ever the ORIGINAL
 * limits set at creation, with nothing tracking how much had already been
 * bought/sold against it, so a $100 sell offer kept showing "$100
 * available" forever, even after $10 of it had already been sold.
 *
 * Deliberately does NOT touch p2p_offers.escrow_balance as the source of
 * truth - that field is only ever set for sell offers (at creation and at
 * cancellation), never updated per-trade, and buy offers don't have one at
 * all. Computing consumed amount directly from completed trades works
 * identically for both offer types and doesn't require a schema change.
 *
 * Only 'completed'/'released' trades count - a cancelled or expired trade
 * never actually transferred anything, so it doesn't reduce what's left.
 */
export async function fetchOfferConsumedAmounts(offerIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  const ids = [...new Set(offerIds)].filter(Boolean)
  if (ids.length === 0) return map
  try {
    const res = await fetch(
      `${SUPA_URL}/rest/v1/p2p_trades?offer_id=in.(${ids.join(',')})&status=in.(completed,released)&select=offer_id,amount_usdc`,
      { headers: await authHeaders() },
    )
    if (!res.ok) return map
    const rows: { offer_id: string; amount_usdc: number | string }[] = await res.json()
    for (const r of rows) {
      map.set(r.offer_id, (map.get(r.offer_id) ?? 0) + parseFloat(String(r.amount_usdc)))
    }
  } catch { /* non-fatal - callers fall back to showing the original totalAmount */ }
  return map
}

/**
 * Remaining TOTAL capacity for a single offer, given its already-consumed
 * amount. Clamped at 0 - never negative even if something briefly
 * over-consumed.
 *
 * BUG FIX: this used to compute against offer.maxAmount - the PER-TRADE
 * ceiling, not the total being sold. A $100 offer capped at $60/trade
 * showed only "$60 available" total (and depleted to $0 after a single
 * $60 trade) instead of "$100 available, up to $60 per trade." Now
 * computed against totalAmount, the actual total sellable capacity - see
 * the p2p_offers_total_amount migration for the full history.
 */
export function offerRemainingAmount(offer: P2POffer, consumed: number): number {
  return Math.max(0, offer.totalAmount - consumed)
}

/**
 * Called right after a trade against this offer completes. If what's left
 * can no longer even satisfy the offer's own minimum trade size, there's no
 * point leaving it listed as 'active' - nobody could accept it anyway (the
 * remaining-capacity check in createTrade() would just reject them), so it
 * would otherwise sit in the marketplace forever showing a stale "Limit:
 * $X–$Y" that's no longer actually obtainable. Marking it 'completed' here
 * (an existing, valid OfferStatus) removes it from fetchOffers()'s
 * `status=eq.active` listing automatically - no separate cleanup job needed.
 */
async function retireOfferIfDepleted(offerId: string): Promise<void> {
  try {
    const offer = await fetchOfferById(offerId)
    if (!offer || offer.status !== 'active') return
    const consumed = (await fetchOfferConsumedAmounts([offerId])).get(offerId) ?? 0
    if (offerRemainingAmount(offer, consumed) < offer.minAmount) {
      await updateOfferStatus(offerId, 'completed')
    }
  } catch { /* non-fatal - worst case the offer just stays listed until the next trade attempt is rejected by the remaining-capacity check */ }
}

/**
 * PATCHes one offer and says whether the database REALLY changed it. A request
 * the database refuses (a trigger error, a 4xx) or one that matches no row (a
 * row-level-security filter) used to be ignored, so a cancel that never
 * happened showed a success check and the offer stayed in the ads.
 */
async function patchOffer(offerId: string, body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/p2p_offers?id=eq.${offerId}&select=id`, {
      method: 'PATCH',
      headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
      body: JSON.stringify({ ...body, updated_at: new Date().toISOString() }),
    })
    if (!res.ok) {
      const j = await res.json().catch(() => null)
      return { ok: false, error: j?.message || `HTTP ${res.status}` }
    }
    const rows = await res.json().catch(() => null)
    if (!Array.isArray(rows) || rows.length === 0) return { ok: false, error: 'the offer was not updated (no permission, or it no longer exists)' }
    return { ok: true }
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network error' }
  }
}

/** Sets an offer's status; true only if the database really changed it. */
export async function updateOfferStatus(offerId: string, status: OfferStatus): Promise<boolean> {
  return (await patchOffer(offerId, { status })).ok
}

/**
 * The real function the "Cancel Offer" button should call - plain
 * updateOfferStatus() only flips the status flag; this ALSO reclaims any
 * USDC still sitting in escrow for a sell offer (via EscrowProvider's
 * withdrawRemaining, which calls the real contract when one is deployed).
 * A locked offer (mid-trade) can't be cancelled this way - that has to go
 * through cancelling the trade itself first, same as before.
 */
export async function cancelOfferAndWithdrawEscrow(offer: P2POffer, opts?: { adminTriggered?: boolean }): Promise<{ success: boolean; message: string }> {
  if (offer.lockedByTradeId) {
    return { success: false, message: 'This offer has an active trade - cancel that trade first.' }
  }
  // 'deleted' offers were removed specifically BECAUSE they had zero
  // remaining escrow, with the explicit goal of never touching the
  // contract for them again (see deleteOfferAndDisconnect). Defensive
  // guard - the UI shouldn't offer a Cancel button for one of these, but
  // don't let a stale/replayed request slip through and fire a
  // withdrawRemaining() call on an offer key that's meant to be inert.
  if (offer.status === 'deleted') {
    return { success: false, message: 'This offer was already deleted.' }
  }
  if (offer.offerType === 'sell') {
    // ROOT-CAUSE FIX: this used to unconditionally sign withdrawRemaining
    // with whatever wallet is in this session - correct for a seller
    // cancelling their OWN offer, but silently broken for an
    // admin-triggered cancellation. That comment used to claim this
    // "matches contracts/P2PEscrow.sol's own authorization" (msg.sender ==
    // e.seller || msg.sender == admin) - true of the legacy V1 contract,
    // but P2PMeshportEscrowV3.sol deliberately REMOVED that admin bypass
    // (see its file header, vulnerability 3: "no withdrawAll/sweep/drain
    // function exists anywhere in this contract"). withdrawRemaining() on
    // V2 is strictly `msg.sender == e.seller` - there is no path for admin
    // to move a single unit of an offer's escrow. Worse, offerKeyFor()
    // derives the key from the CALLER's own address
    // (keccak256(offerId, callerAddress)), so signing with the admin's key
    // doesn't even compute the real offerKey for this offer - it queries
    // an empty, unrelated storage slot and reverts with "no active escrow
    // for this offer" (or previously "not the offer's seller"). Every
    // admin-triggered Cancel Offer click on a sell offer that still held
    // escrow was therefore a guaranteed-revert transaction dressed up as a
    // normal action - exactly the "admin console isn't working" symptom
    // this fixes: fail immediately with an accurate explanation instead of
    // burning the admin's gas on a call that could never succeed.
    if (opts?.adminTriggered) {
      const consumedMap = await fetchOfferConsumedAmounts([offer.id])
      const stillEscrowed = offerRemainingAmount(offer, consumedMap.get(offer.id) ?? 0)
      if (stillEscrowed > 0) {
        return {
          success: false,
          message: `This offer still holds ${stillEscrowed} USDC in escrow that only the seller's own wallet can withdraw - P2PMeshportEscrowV3 has no admin bypass for offer-level funds (Investigate/Resolve only apply to a registered trade). Use "Freeze Offer" to block new trades against it in the meantime; the seller must cancel it themselves to get the funds back.`,
        }
      }
      // Nothing left in escrow - safe to just flip status, no contract
      // call needed (same reasoning as deleteOfferAndDisconnect).
      const done = await patchOffer(offer.id, { status: 'cancelled' })
      if (!done.ok) return { success: false, message: `Could not cancel the offer: ${done.error}` }
      return { success: true, message: 'Offer cancelled by admin (no funds were held in escrow).' }
    }
    // withdrawRemaining is offer-keyed, not trade-keyed like every other
    // EscrowProvider method - called via the low-level contract module
    // directly here, same pattern depositForOffer already establishes for
    // offer-level (rather than trade-level) escrow operations.
    const { isEscrowContractDeployed, withdrawRemainingFromEscrow, isEscrowPaused, getOfferFrozenOnChain, probeOfferEscrowRemaining } = await import('./p2pEscrowContract')
    if (isEscrowContractDeployed()) {
      if (await isEscrowPaused().catch(() => false)) {
        return { success: false, message: 'P2P escrow is currently paused by an admin. Please try again shortly.' }
      }
      // SECURITY FIX mirror (P2PMeshportEscrowV3.sol): withdrawRemaining()
      // now reverts on-chain if a Pauser has frozen this specific offer -
      // previously a seller could drain a frozen offer's available balance
      // out from under an active dispute/investigation. Check the same
      // on-chain flag the admin console reads (getOfferFrozenOnChain) so
      // this fails with a clear message up front instead of a guaranteed
      // on-chain revert.
      if (await getOfferFrozenOnChain(offer.id, offer.walletAddress).catch(() => false)) {
        return { success: false, message: 'This offer is currently frozen by an admin (an active dispute may be in progress) - it cannot be cancelled or withdrawn until unfrozen.' }
      }
      // Nothing left on-chain to withdraw - an earlier cancel already returned
      // the escrow but could not save the status. Just finish marking it cancelled.
      if ((await probeOfferEscrowRemaining(offer.id, offer.walletAddress)) === 0) {
        const finished = await patchOffer(offer.id, { status: 'cancelled', escrow_balance: 0 })
        return finished.ok
          ? { success: true, message: 'Offer cancelled.' }
          : { success: false, message: `Could not cancel the offer: ${finished.error}` }
      }
      try {
        const signer = await p2pReadySigner()
        if (!signer) return { success: false, message: "Couldn't access your wallet on this device to withdraw escrow." }
        const txHash = await withdrawRemainingFromEscrow(signer, offer.id)
        const saved = await patchOffer(offer.id, { status: 'cancelled', escrow_withdraw_tx_hash: txHash, escrow_balance: 0 })
        // BUG FIX: previously logged `offer.escrowBalance` - the offer's
        // ORIGINAL deposit ceiling, only ever set at creation, never
        // updated per-trade (see fetchOfferConsumedAmounts/
        // offerRemainingAmount's own comments). For a partially-sold
        // offer, withdrawRemaining() only ever returns what's actually
        // still in escrow - maxAmount minus whatever already sold - so
        // logging escrowBalance overstated the refund by exactly however
        // much had already been sold before cancelling. The backfill sweep
        // further down this file already computes this correctly
        // (`refunded = maxAmount - soldAgainstOffer(...)`, with its own
        // comment on this exact trap); this live path just never matched
        // it. Same computation here, live, matching what the "Available:
        // X USDC left" label the seller saw right before cancelling
        // already showed.
        const consumedMap = await fetchOfferConsumedAmounts([offer.id])
        const actuallyRefunded = offerRemainingAmount(offer, consumedMap.get(offer.id) ?? 0)
        await saveP2PActivity({
          walletAddress: offer.walletAddress, userId: offer.userId, txHash,
          activityType: 'p2p_refund', amount: actuallyRefunded, status: 'completed',
          metadata: { offerId: offer.id, kind: opts?.adminTriggered ? 'admin_cancelled_offer' : 'offer_cancelled' },
        })
        // The USDC really came back (the activity above is true), but if the
        // database refused the status change the offer is still listed: say so.
        if (!saved.ok) return { success: false, message: `Your escrowed USDC was returned to your wallet, but the offer could not be marked cancelled (${saved.error}). Tap Cancel again to finish.` }
        return { success: true, message: opts?.adminTriggered ? 'Offer cancelled by admin - escrowed USDC returned to the seller.' : 'Offer cancelled and escrowed USDC returned to your wallet.' }
      } catch (e: any) {
        return { success: false, message: e?.message ?? 'Could not withdraw escrow - please try again.' }
      }
    }
  }
  const cancelled = await patchOffer(offer.id, { status: 'cancelled' })
  if (!cancelled.ok) return { success: false, message: `Could not cancel the offer: ${cancelled.error}` }
  return { success: true, message: opts?.adminTriggered ? 'Offer cancelled by admin.' : 'Offer cancelled.' }
}

/**
 * Admin-only variant - same underlying logic as cancelOfferAndWithdrawEscrow
 * (no separate implementation to keep in sync), just tagged for Activity/
 * audit purposes and exposed with an admin-specific name so
 * P2PAdminPage.tsx's intent is clear at the call site. There's no
 * ownership check to bypass here - cancelOfferAndWithdrawEscrow never
 * enforced "only the owner" itself (the regular My Offers UI is what
 * limits a normal user to their own offers); this function documents that
 * an admin calling it for someone else's offer is intentional.
 */
export async function adminCancelOffer(offer: P2POffer): Promise<{ success: boolean; message: string }> {
  return cancelOfferAndWithdrawEscrow(offer, { adminTriggered: true })
}

/**
 * Removes a DEPLETED offer (zero remaining capacity - fully sold, or
 * already emptied some other way) without ever touching the escrow
 * contract. This is deliberately a different action from
 * cancelOfferAndWithdrawEscrow(), not just a different label on the same
 * one:
 *
 *   - Cancel is for an offer that still holds funds. It MUST call the
 *     contract (withdrawRemaining) or the seller's USDC stays locked
 *     on-chain forever.
 *   - Delete is for an offer that doesn't. Calling the contract here would
 *     be a pointless transaction (gas spent to move zero USDC) at best,
 *     and at worst a confusing on-chain no-op the seller has to explain to
 *     themselves later. So this function never imports p2pProviders /
 *     escrowProvider at all - there is no code path here that CAN reach
 *     the contract, not just a check that happens to skip it.
 *
 * Sets status to 'deleted' rather than reusing 'cancelled', so it's
 * possible to tell, from the row alone, "this offer was removed with a
 * real refund" apart from "this offer was removed because there was
 * nothing left to refund." Every other function that could act on an
 * offer's escrow (topUpOfferEscrow, cancelOfferAndWithdrawEscrow, and
 * createTrade's own offer-locking query, which only matches
 * status=eq.active) already refuses anything that isn't 'active' (or, for
 * top-up, 'completed') - so once an offer is 'deleted', nothing in this
 * file will ever call the contract using its offer key again.
 */
export async function deleteOfferAndDisconnect(
  offer: P2POffer,
  userId: string,
): Promise<{ success: boolean; message: string }> {
  if (offer.userId !== userId) return { success: false, message: 'You can only delete your own offers.' }
  if (offer.lockedByTradeId) return { success: false, message: 'This offer has an active trade - resolve that first.' }
  if (offer.status === 'deleted') return { success: true, message: 'Offer already deleted.' }

  // Re-check remaining capacity against live trade data right before
  // deleting - never trust a stale client-side number for the one check
  // that decides whether a contract call gets skipped. If anything is
  // still left, refuse and point the seller at Cancel instead, which
  // actually returns it.
  const consumedMap = await fetchOfferConsumedAmounts([offer.id])
  const remaining = offerRemainingAmount(offer, consumedMap.get(offer.id) ?? 0)
  if (remaining > 0) {
    return { success: false, message: 'This offer still has USDC in escrow - use Cancel instead so those funds are returned to your wallet.' }
  }

  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_offers?id=eq.${offer.id}&user_id=eq.${userId}`, {
    method: 'PATCH',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
    body: JSON.stringify({ status: 'deleted', updated_at: new Date().toISOString() }),
  })
  if (!res.ok) return { success: false, message: 'Could not delete this offer - please try again.' }
  return { success: true, message: 'Offer deleted.' }
}

/**
 * OFFERS THEMSELVES NEVER EXPIRE - only a TRADE created against one does
 * (see TRADE_WINDOW_MINUTES / isTradeExpired below, and the offer's own
 * tradeWindowMinutes field). This sweep only exists for pre-existing rows
 * that still carry an offer_expires_at from before that distinction was
 * made, and is scoped to BUY offers only (nothing is ever escrowed for a
 * buy offer at creation time, so flipping its status here can never orphan
 * funds - see createOffer's own comment on why). Nothing in the app writes
 * offer_expires_at anymore; this is a no-op for every offer created going
 * forward.
 */
export async function expireStaleOffers(): Promise<void> {
  await fetch(`${SUPA_URL}/rest/v1/p2p_offers?status=eq.active&offer_type=eq.buy&offer_expires_at=lt.${new Date().toISOString()}`, {
    method: 'PATCH',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
    body: JSON.stringify({ status: 'cancelled', updated_at: new Date().toISOString() }),
  }).catch(() => {})
}

/**
 * Safety net for a real gap in the offer-locking mechanism: if the request
 * that locks an offer is interrupted (network drop, browser closed) after
 * the lock succeeds but before the trade row is actually created, that
 * offer would stay locked forever with no trade to ever unlock it. This
 * releases any lock older than ORPHANED_LOCK_THRESHOLD_MS where no trade
 * with that id actually exists - a genuine, currently-active trade always
 * has a real row, so this only ever touches locks that were never backed
 * by one. Call alongside expireStaleOffers (same "check on read" shape).
 */
const ORPHANED_LOCK_THRESHOLD_MS = 3 * 60 * 1000

export async function releaseOrphanedLocks(): Promise<void> {
  try {
    const cutoff = new Date(Date.now() - ORPHANED_LOCK_THRESHOLD_MS).toISOString()
    const res = await fetch(
      `${SUPA_URL}/rest/v1/p2p_offers?locked_by_trade_id=not.is.null&locked_at=lt.${cutoff}&select=id,locked_by_trade_id`,
      { headers: await authHeaders() },
    )
    if (!res.ok) return
    const lockedOffers: Array<{ id: string; locked_by_trade_id: string }> = await res.json()
    if (lockedOffers.length === 0) return

    const tradeIds = lockedOffers.map(o => o.locked_by_trade_id)
    const tradesRes = await fetch(`${SUPA_URL}/rest/v1/p2p_trades?id=in.(${tradeIds.join(',')})&select=id`, { headers: await authHeaders() })
    const existingTradeIds = new Set((tradesRes.ok ? await tradesRes.json() : []).map((t: any) => t.id))

    const orphaned = lockedOffers.filter(o => !existingTradeIds.has(o.locked_by_trade_id))
    for (const o of orphaned) {
      await fetch(`${SUPA_URL}/rest/v1/p2p_offers?id=eq.${o.id}`, {
        method: 'PATCH', headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
        body: JSON.stringify({ locked_by_trade_id: null, locked_at: null }),
      }).catch(() => {})
    }
  } catch { /* best-effort cleanup - a failure here just means the next call retries it */ }
}

// Fallback only - used when an offer somehow has no tradeWindowMinutes
// (a row from before that column existed and offerFromRow's own fallback
// didn't run for some reason). Every offer created going forward always
// carries a real value from VALID_TRADE_WINDOW_MINUTES above.
const TRADE_WINDOW_MINUTES = 15

/** "15 min" / "120 min" / "6 hours" - matches the labels TRADE_WINDOW_OPTIONS shows in Create Offer, so a trade's system messages read the same way the seller/buyer picked it. */
function formatTradeWindow(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const hours = minutes / 60
  return `${hours} hour${hours === 1 ? '' : 's'}`
}

/**
 * Undo a trade row this same call just inserted, when a later step failed.
 * p2p_trades has no DELETE policy, so a plain REST DELETE answers 204 but
 * removes nothing - the failed order then stayed behind as a live order while
 * the UI said "could not create". This goes through a narrow SECURITY DEFINER
 * function (p2p_rollback_new_trade) that only removes a just-created, still
 * unpaid order the caller is a party to.
 */
async function rollbackNewTrade(tradeId: string): Promise<void> {
  try { await supabase.rpc('p2p_rollback_new_trade', { p_trade_id: tradeId }) }
  catch (e) { console.error('[createTrade] rollback failed', tradeId, e) }
}

export async function createTrade(p: {
  offer: P2POffer; acceptingUserId: string; acceptingWallet: string; amountUsdc: number
  /** The seller's account the buyer will pay (sell ads: one the ad lists; buy ads: the accepting seller's own). */
  paymentMethodId?: string; paymentMethodName?: string
}): Promise<{ trade: P2PTrade | null; error?: string }> {
  if (p.offer.userId === p.acceptingUserId) {
    return { trade: null, error: "You can't accept your own offer." }
  }

  // PERF FIX: these three independent reads (ban status, admin P2P toggle,
  // and how much of this offer is already consumed) don't depend on each
  // other's results, so they're issued concurrently instead of one after
  // another. The checks below still evaluate the results in the EXACT SAME
  // order as before, so error precedence/messages are unchanged - a banned
  // user still sees the ban message even if P2P also happens to be
  // disabled, exactly as today.
  const [banned, p2pEnabled, consumedMap] = await Promise.all([
    isUserBanned(p.acceptingUserId),
    isP2PEnabled(),
    fetchOfferConsumedAmounts([p.offer.id]),
  ])
  if (banned) {
    return { trade: null, error: 'Your account is restricted from the P2P marketplace.' }
  }
  if (!p2pEnabled) {
    return { trade: null, error: 'P2P trading is currently disabled by an admin.' }
  }
  if (p.amountUsdc < p.offer.minAmount || p.amountUsdc > p.offer.maxAmount) {
    return { trade: null, error: `Amount must be between ${p.offer.minAmount} and ${p.offer.maxAmount} USDC.` }
  }

  // The check above only guards against the offer's ORIGINAL limits - it
  // says nothing about how much of that capacity is already spoken for by
  // trades that already completed. Re-check against what's actually left,
  // or this offer could be oversold: e.g. a $100 sell offer that already
  // sold $90 would otherwise still let someone accept another $100 trade
  // against it, well beyond what's actually escrowed.
  const consumedSoFar = consumedMap.get(p.offer.id) ?? 0
  const remaining = offerRemainingAmount(p.offer, consumedSoFar)
  if (p.amountUsdc > remaining) {
    return { trade: null, error: `Only ${remaining} USDC left available on this offer.` }
  }

  const isOfferCreatorSeller = p.offer.offerType === 'sell'
  const buyerId      = isOfferCreatorSeller ? p.acceptingUserId : p.offer.userId
  const buyerWallet  = isOfferCreatorSeller ? p.acceptingWallet : p.offer.walletAddress
  const sellerId     = isOfferCreatorSeller ? p.offer.userId : p.acceptingUserId
  const sellerWallet = isOfferCreatorSeller ? p.offer.walletAddress : p.acceptingWallet
  const tradeWindowMinutes = p.offer.tradeWindowMinutes || TRADE_WINDOW_MINUTES
  const expiresAt = new Date(Date.now() + tradeWindowMinutes * 60 * 1000).toISOString()
  const amountFiat = Math.round(p.amountUsdc * p.offer.pricePerUsdc * 100) / 100

  // Real id generated up front - see the fix note below for why. The trade
  // row is created FIRST, using this id, so it genuinely exists in
  // p2p_trades by the time the offer's locked_by_trade_id (a real foreign
  // key into that table) ever gets set to it. No placeholder value is used
  // at any point.
  const tradeId = crypto.randomUUID()

  // Sell-offer trades start in 'awaiting_seller_confirmation' rather than
  // the default 'waiting_for_buyer' - see this function's own note below,
  // right before the on-chain registration step, for why. Buy-offer trades
  // keep the normal default: the accepting user IS the seller-for-this-
  // trade and registers it on-chain in this same call, further down.
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trades`, {
    method: 'POST',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
    body: JSON.stringify({
      id: tradeId, offer_id: p.offer.id, offer_type: p.offer.offerType, buyer_id: buyerId, buyer_wallet: buyerWallet.toLowerCase(),
      seller_id: sellerId, seller_wallet: sellerWallet.toLowerCase(), amount_usdc: p.amountUsdc,
      price_per_usdc: p.offer.pricePerUsdc, amount_fiat: amountFiat, currency: p.offer.currency,
      payment_method: p.paymentMethodName ?? p.offer.paymentMethods[0] ?? 'Bank Transfer', expires_at: expiresAt,
      payment_method_id: p.paymentMethodId ?? null,
      status: isOfferCreatorSeller ? 'awaiting_seller_confirmation' : 'waiting_for_buyer',
    }),
  })
  if (!res.ok) {
    // The insert guard (p2p_trades_insert_guard) raises human-readable messages
    // (price unavailable, payment method not on ad, limits...). Surface those
    // instead of hiding every failure behind one generic line.
    let detail = ''
    try { detail = ((await res.json()) as { message?: string })?.message ?? '' } catch { /* non-JSON body */ }
    console.error('[createTrade] p2p_trades insert failed', res.status, detail)
    const known = /^(That payment method|The live price|Amount is outside|You cannot trade|Offer not found)/.test(detail)
    return { trade: null, error: known ? detail : 'Could not start trade - please try again.' }
  }
  const rows = await res.json()
  const trade = rows[0] ? tradeFromRow(rows[0]) : null
  if (!trade) return { trade: null, error: 'Could not start trade - please try again.' }

  // Fix note (superseded 2026-09-20, see accept_p2p_offer_lock's own
  // comment): the conditional PATCH below used to be the entire lock
  // mechanism - correct for "only one trade at a time, period," but it
  // couldn't distinguish "someone else already has this" from "I already
  // have this and want a second one," so a buyer's own repeat trade on an
  // offer they were already trading with looked identical to a race and
  // got rejected. Replaced with an RPC that checks the LOCK OWNER's buyer
  // id, not just presence of a lock, and tracks remaining balance
  // (committed_amount) instead of a single all-or-nothing flag.
  const { data: lockResult, error: lockRpcError } = await supabase.rpc('accept_p2p_offer_lock', {
    p_offer_id: p.offer.id, p_trade_id: trade.id, p_buyer_id: buyerId, p_amount: p.amountUsdc,
  })
  const lockRow = Array.isArray(lockResult) ? lockResult[0] : lockResult
  if (lockRpcError || !lockRow?.ok) {
    // A genuine race this time - some OTHER buyer's real trade already holds
    // the lock, or the offer's remaining balance can't cover this amount.
    // Roll back the trade row this attempt created.
    await rollbackNewTrade(trade.id)
    return { trade: null, error: lockRow?.reason || lockRpcError?.message || 'This offer was just accepted by someone else or is no longer available.' }
  }

  // Buy-offer trades: the accepting user becomes the seller for THIS
  // trade and must deposit escrow now - the trade's own id already exists
  // at this point (needed to key the deposit), so if this fails, the
  // trade row itself gets deleted and the offer unlocked, same "cannot
  // exist without a successful deposit" guarantee sell offers get at
  // offer-creation time instead. Sell-offer trades skip this entirely -
  // that escrow was already deposited when the offer was created.
  if (p.offer.offerType === 'buy') {
    const depositResult = await escrowProvider.depositForTrade(trade.id, p.amountUsdc)
    if (!depositResult.success) {
      await supabase.rpc('release_p2p_offer_lock', { p_offer_id: p.offer.id, p_trade_id: trade.id, p_amount: p.amountUsdc }).then(() => {}, () => {})
      await rollbackNewTrade(trade.id)
      return { trade: null, error: `Escrow deposit failed: ${depositResult.message}` }
    }
    // Accepting a buy offer makes THIS user the seller for this specific
    // trade, and their USDC just got locked into escrow - same underlying
    // event (and same '-' sign) as creating a sell offer locks funds at
    // offer-creation time, just triggered at accept-time instead.
    await saveP2PActivity({
      walletAddress: sellerWallet, userId: sellerId, txHash: depositResult.txHash,
      activityType: 'p2p_sell_order', amount: p.amountUsdc, status: 'completed',
      // Selling into a buy ad: USDC out, rupees to the seller's bank - a cash out.
      metadata: { tradeId: trade.id, offerId: p.offer.id, kind: 'trade_accepted', cashOut: true },
    })
  }

  // Registers the trade's buyer/amount on-chain - see p2pProviders.ts's
  // lockFunds and P2PMeshportEscrowV3.sol's own header for why release()
  // requires this to have happened first.
  //
  // BUG FIX: this used to call lockFunds() unconditionally, right here, on
  // whichever device just called createTrade(). That's correct for BUY
  // offers - the accepting user genuinely IS the seller-for-this-trade,
  // deposited moments ago in this same call, and the contract's
  // `msg.sender == e.seller` check on registerTrade matches. It was WRONG
  // for SELL offers: escrow there was deposited by the ORIGINAL offer
  // creator, days or minutes earlier, from THEIR OWN device - but this
  // code path runs on the ACCEPTING BUYER's device. lockFunds()/
  // registerTradeOnChain() would sign with the buyer's key, deriving the
  // wrong offerKey (offerKeyFor(offerId, buyerAddress) instead of the
  // seller's) and, even if that matched, would be rejected by the
  // contract's own seller-only check. Every single sell-offer trade
  // acceptance failed with "no active escrow for this offer" as a direct
  // result - 100% reproducible, unrelated to which offer or how old it was.
  //
  // Fix: only call lockFunds() here for BUY offers. Sell-offer trades stay
  // in 'awaiting_seller_confirmation' (set at insert above) until the
  // actual seller's own device calls confirmSellTradeOnChain() below,
  // signing registerTrade with the same key that deposited the escrow in
  // the first place - the only signer the contract will ever accept for it.
  if (p.offer.offerType === 'buy') {
    const lockResult = await escrowProvider.lockFunds(trade)
    if (!lockResult.success) {
      await supabase.rpc('release_p2p_offer_lock', { p_offer_id: p.offer.id, p_trade_id: trade.id, p_amount: p.amountUsdc }).then(() => {}, () => {})
      await rollbackNewTrade(trade.id)
      // The deposit above already succeeded and is real money on-chain -
      // best-effort claw it back into the depositor's own wallet rather
      // than leave it stranded in a trade-keyed bucket nothing references
      // anymore. If this ALSO fails, the funds are still safe (still the
      // depositor's own escrow, withdrawable any time via the same call),
      // just not automatically returned this instant.
      await escrowProvider.refund(trade).catch(() => {})
      return { trade: null, error: `Could not register this trade on-chain: ${lockResult.message}` }
    }
    // Chat line, not a gate on the trade: sent in the background.
    void sendTradeMessage(trade.id, 'system', `Trade started - ${currencySymbol(trade.currency)}${trade.amountFiat} for ${trade.amountUsdc} USDC. Payment window: ${formatTradeWindow(tradeWindowMinutes)}.`, true)
    // This is a buy-offer trade: the offer's original creator is the buyer
    // (buyerId), and the user who just accepted it (sellerId) is the seller
    // for this trade - they're the one who acted, so the notification has
    // to go to the OTHER party, the buyer whose offer just got accepted.
    // notifyP2P removed here (2026-09-21): duplicated p2p_notify_trade_event's
    // INSERT case, which already sends this to the same recipient
    // (the offer owner - buyerId here, since this is a buy offer) the
    // moment the trade row above was inserted, reliably and without the
    // wrong-type bug (see this function's own history for that bug).
    return { trade }
  }

  // Instant order (escrow V3): the ad's operator - MeshPort's relayer -
  // registers the trade for this buyer right now; no seller tap. The relay
  // only accepts this buyer's own wallet, and the contract only amounts
  // within the seller's limits. If it fails, nothing is left behind.
  if (p.offer.autoAccept) {
    try {
      const { registerTradeViaOperator } = await import('./p2pEscrowContract')
      // (trade.tx_hash is the RELEASE hash - the registration hash isn't stored there.)
      await registerTradeViaOperator(p.offer.id, p.offer.walletAddress, trade.id, buyerWallet, p.amountUsdc)
      await updateTradeStatusIf(trade.id, ['awaiting_seller_confirmation'], { status: 'waiting_for_buyer' })
    } catch (e: any) {
      await supabase.rpc('release_p2p_offer_lock', { p_offer_id: p.offer.id, p_trade_id: trade.id, p_amount: p.amountUsdc }).then(() => {}, () => {})
      await rollbackNewTrade(trade.id)
      return { trade: null, error: `Could not start the order: ${e?.message ?? 'please try again'}` }
    }
    // Chat lines don't gate the order - send them in the background, in order.
    void (async () => {
      await sendTradeMessage(trade.id, 'system', `Order started - pay ${currencySymbol(trade.currency)}${trade.amountFiat} for ${trade.amountUsdc} USDC within ${formatTradeWindow(tradeWindowMinutes)}. The seller's USDC is locked in escrow.`, true)
      if (p.offer.autoReply) await sendTradeMessage(trade.id, 'system', `Seller: ${p.offer.autoReply}`, true)
    })()
    return { trade: { ...trade, status: 'waiting_for_buyer' } }
  }

  // Sell-offer trade: nothing on-chain has happened yet for this trade
  // specifically (the offer's escrow deposit already covers it - this
  // step only REGISTERS which buyer/amount is allowed to draw from it).
  // The seller needs to see this and sign it themselves.
  void sendTradeMessage(trade.id, 'system', `Trade started - waiting for the seller to confirm on-chain. ${currencySymbol(trade.currency)}${trade.amountFiat} for ${trade.amountUsdc} USDC.`, true)
  // notifyP2P removed here (2026-09-21) - same reasoning as the buy-offer
  // branch above: the trigger's INSERT case already notified sellerId
  // (the offer owner for a sell offer) when the trade row was created.
  return { trade } // trade.status is already 'awaiting_seller_confirmation' from the insert above
}

/**
 * The seller's half of registering a sell-offer trade on-chain - see
 * createTrade()'s own comment above for why this can't happen on the
 * buyer's device. Called from the SELLER's own client, using THEIR OWN
 * device key (the same one that deposited this offer's escrow), once they
 * open a trade sitting in 'awaiting_seller_confirmation'.
 */
export async function confirmSellTradeOnChain(trade: P2PTrade): Promise<{ success: boolean; message: string }> {
  if (trade.offerType !== 'sell') {
    return { success: false, message: 'This trade does not need on-chain confirmation.' }
  }
  if (trade.status !== 'awaiting_seller_confirmation') {
    return { success: false, message: 'This trade has already been confirmed.' }
  }
  const lockResult = await escrowProvider.lockFunds(trade)
  if (!lockResult.success) {
    // Non-fatal - the trade just stays in 'awaiting_seller_confirmation',
    // retryable (e.g. the seller can try again, or the expiry sweep below
    // will eventually cancel it if they never do).
    // The raw viem error is a wall of calldata. The two reverts a seller can
    // actually act on get a plain-language message instead.
    const raw = String(lockResult.message ?? '')
    if (/invalid trade amount/i.test(raw)) {
      return { success: false, message: 'This offer has no USDC left in escrow for this trade amount (the escrow may have been withdrawn or fully reserved). Cancel this trade and create a new offer with a fresh deposit.' }
    }
    if (/no active escrow for this offer/i.test(raw)) {
      return { success: false, message: 'This offer no longer has an active escrow on-chain. Cancel this trade and create a new offer with a fresh deposit.' }
    }
    return { success: false, message: `Could not confirm this trade on-chain: ${raw}` }
  }
  // trade.expiresAt was already set from the offer's own tradeWindowMinutes
  // back in createTrade() - derive the window from it here rather than the
  // fallback constant, so this message matches whatever was actually picked.
  const windowMinutes = Math.round((new Date(trade.expiresAt).getTime() - new Date(trade.createdAt).getTime()) / 60000)
  // The buyer's payment window starts now, when the seller accepts: kept from
  // creation, a late accept left the buyer only the minutes that were left.
  const claimed = await updateTradeStatusIf(trade.id, ['awaiting_seller_confirmation'], {
    status: 'waiting_for_buyer',
    ...(windowMinutes > 0 ? { expires_at: new Date(Date.now() + windowMinutes * 60_000).toISOString() } : {}),
  })
  if (!claimed) {
    // Someone/something else already moved it on (e.g. it expired and got
    // cancelled between the on-chain call succeeding and this write) -
    // the on-chain registration itself already happened and is harmless
    // to leave in place either way.
    return { success: false, message: 'This trade is no longer waiting for confirmation.' }
  }
  void sendTradeMessage(trade.id, 'system', `Trade confirmed on-chain - ${currencySymbol(trade.currency)}${trade.amountFiat} for ${trade.amountUsdc} USDC. Payment window: ${formatTradeWindow(windowMinutes)}.`, true)
  // notifyP2P removed here (2026-09-21) - duplicated p2p_notify_trade_event's
  // seller_confirmed case, which fires on this exact status transition
  // (awaiting_seller_confirmation -> waiting_for_buyer) and notifies
  // trade.buyerId reliably, without the wrong-type bug.
  return { success: true, message: 'Trade confirmed on-chain.' }
}

async function unlockOffer(offerId: string, tradeId: string, amountUsdc: number): Promise<boolean> {
  try {
    const { error } = await supabase.rpc('release_p2p_offer_lock', {
      p_offer_id: offerId, p_trade_id: tradeId, p_amount: amountUsdc,
    })
    // Same reasoning as updateTradeStatus: a swallowed failure here leaves the
    // offer permanently unusable, because locked_by_trade_id blocks every future
    // trade against it and nothing retries.
    if (error) {
      console.error('[p2pService] unlockOffer FAILED', error.message, offerId)
      return false
    }
    return true
  } catch (e: any) {
    console.error('[p2pService] unlockOffer threw', offerId, e?.message)
    return false
  }
}

export async function fetchTrade(tradeId: string): Promise<P2PTrade | null> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trades?id=eq.${tradeId}`, { headers: await authHeaders() })
  if (!res.ok) return null
  const rows = await res.json()
  return rows[0] ? tradeFromRow(rows[0]) : null
}

export interface CounterpartyProfile { userId: string; username?: string; displayName?: string; walletAddress?: string }

/**
 * Batch-resolves display info for the "other side" of each trade in
 * `trades`, keyed by userId - used by the History page's Counterparty
 * column/search. Mirrors attachUserProfiles' single-query batching (one
 * `id=in.(...)` request instead of N), but returns a lookup map instead of
 * mutating the trades themselves, since a trade has two possible
 * counterparties (buyer or seller) depending on which one `myUserId` is.
 */
export function fetchCounterpartyProfiles(trades: P2PTrade[], myUserId: string): Promise<Map<string, CounterpartyProfile>> {
  return fetchUserProfiles(trades.map(t => (t.buyerId === myUserId ? t.sellerId : t.buyerId)))
}

/**
 * Username / display name / wallet for these user ids, in one request.
 * Ids it can't resolve are simply missing - callers fall back to the wallet.
 */
export async function fetchUserProfiles(userIds: string[]): Promise<Map<string, CounterpartyProfile>> {
  const ids = [...new Set(userIds.filter(Boolean))]
  const map = new Map<string, CounterpartyProfile>()
  if (ids.length === 0) return map
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/users?id=in.(${ids.join(',')})&select=id,username,display_name,wallet_address`, { headers: await authHeaders() })
    if (!res.ok) return map
    const rows: any[] = await res.json()
    for (const r of rows) {
      map.set(r.id, { userId: r.id, username: r.username, displayName: r.display_name, walletAddress: r.wallet_address })
    }
  } catch { /* non-fatal - callers fall back to showing the raw wallet address */ }
  return map
}

export async function fetchMyTrades(userId: string): Promise<P2PTrade[]> {
  // App start: the first read comes from the one startup call (lib/homeBootstrap.ts).
  const boot = await bootPart('trades', 'fetchMyTrades', { userId })
  if (boot) return boot.map(tradeFromRow)
  const res = await fetch(
    `${SUPA_URL}/rest/v1/p2p_trades?or=(buyer_id.eq.${encodeURIComponent(userId)},seller_id.eq.${encodeURIComponent(userId)})&order=created_at.desc`,
    { headers: await authHeaders() },
  )
  if (!res.ok) return []
  const rows = await res.json()
  return (rows as any[]).map(tradeFromRow)
}

// ── P2P Activity backfill: idempotency machinery ─────────────────────────────
//
// Deliberately module-level rather than component-level. ActivityPage's effect
// fires on EVERY mount of that page - and twice per mount under
// React.StrictMode (see main.tsx) - so any guard living in component state or a
// ref is reset at exactly the moment it is needed. These two live as long as the
// JS context does; the localStorage latch outlives even that.
const _backfillInFlight = new Map<string, Promise<boolean>>()

// ── The localStorage latch is an OPTIMISATION, not the correctness mechanism ──
//
// Correctness comes from two things that do not depend on this latch at all:
//   1. every row this backfill emits carries a real tx_hash, so saveActivity's
//      on_conflict path plus activity_tx_hash_wallet_address_key make a repeat
//      write a no-op at the DATABASE level - the guard that provably works;
//   2. the fail-closed dedup read below.
// The latch only spares a device the redundant round-trips once the work is
// genuinely finished. It is therefore set ONLY when every write in a run
// succeeded - a run that wrote nothing because a write failed must be allowed to
// try again, otherwise a single 5xx would strand that wallet's history forever.
//
// Bump the version suffix if the emission rules change and a re-run is wanted.
// Keyed per wallet, since one device can hold several.
const backfillDoneKey = (wallet: string) => `meshport_p2p_backfill_v2_${wallet.toLowerCase()}`

function backfillAlreadyDone(wallet: string): boolean {
  try { return localStorage.getItem(backfillDoneKey(wallet)) === '1' } catch { return false }
}
function markBackfillDone(wallet: string): void {
  try { localStorage.setItem(backfillDoneKey(wallet), '1') } catch { /* private mode - in-flight guard still applies */ }
}

/**
 * One-time catch-up: creates Activity-feed entries for P2P events that already
 * happened BEFORE this Activity-logging feature existed, so history that
 * predates the feature is not invisible forever.
 *
 * ── The duplication bug this replaces ──────────────────────────────────────
 * The previous version claimed to be "safe to call on every visit" because it
 * read this wallet's existing p2p_* rows and skipped anything already covered
 * by (type, tradeId/offerId). In production that guard did not hold: one wallet
 * accumulated 72 p2p rows over ~6 Activity visits, including SIX copies each of
 * the same offer's sell_order and refund. Three compounding causes:
 *
 *   1. The dedup read FAILED OPEN - `existingRes.ok ? json : []`. Any non-2xx,
 *      or an RLS policy returning nothing, produced an empty "covered" set,
 *      which reads identically to "this wallet has no P2P history yet" and
 *      re-inserted the entire back catalogue.
 *   2. No mutual exclusion. The function is async with awaits between the read
 *      and the writes, so two overlapping runs (StrictMode's double effect, or
 *      two quick navigations) both snapshot `covered` before either writes.
 *   3. Nothing downstream could catch it. Rows with a NULL tx_hash bypass
 *      saveActivity's on_conflict path, and `activity_tx_hash_wallet_address_key`
 *      is a plain UNIQUE (tx_hash, wallet_address) - Postgres treats NULLs as
 *      distinct, so every hashless row is an unguarded fresh INSERT.
 *
 * The tell is in the data: all 27 rows that DID carry a tx_hash are unique,
 * because for those saveActivity sends on_conflict + ignore-duplicates and the
 * constraint arbitrates. Only the 45 hashless rows duplicated. The database
 * guard worked; the client guard did not.
 *
 * ── The invariant that fixes it ────────────────────────────────────────────
 * This function now emits a row ONLY when the offer/trade tables prove an
 * on-chain transaction happened, and it stamps that hash on the row. Every row
 * it writes therefore carries a tx_hash, which makes the DB constraint - the
 * guard that demonstrably works - the backstop. Duplication stops being a thing
 * this code can do, whether or not the read above it succeeds.
 *
 * That deliberately drops two emissions the old version made:
 *   • trade-level 'trade_accepted' / 'trade_cancelled' rows, which hardcoded
 *     `txHash: undefined`. The seller's trade-level escrow hash is not stored on
 *     the trade row (`t.tx_hash` is the RELEASE hash), so these can never be
 *     proven from the tables and were pure workflow markers rendered as ± USDC.
 *   • offers with no escrow_deposit_tx_hash. In honor-system mode
 *     (VITE_P2P_ESCROW_CONTRACT unset, see HonorSystemFallbackEscrowProvider)
 *     no deposit occurs and no funds are ever locked, so "-N USDC Sell Order
 *     Created" describes money that never moved.
 *
 * escrow_balance is deliberately NOT consulted: that column was added
 * 2026-07-30 with no backfill, so it is NULL for every older offer and cannot
 * serve as historical ground truth. Refund amounts are derived from the offer
 * and trade rows instead.
 */
/** Resolves true when it wrote any row (the caller reloads the list only then). */
export async function backfillP2PActivity(userId: string, walletAddress: string): Promise<boolean> {
  const wallet = (walletAddress || '').toLowerCase()
  if (!userId || !wallet) return false

  // GUARD 1 - a completed backfill never runs again on this device.
  if (backfillAlreadyDone(wallet)) return false

  // GUARD 2 - concurrent callers share one run instead of racing it. Returning
  // the SAME promise means StrictMode's second invocation awaits the first
  // rather than starting a second pass over the same offers.
  const inFlight = _backfillInFlight.get(wallet)
  if (inFlight) return inFlight

  const run = runP2PBackfill(userId, wallet).finally(() => { _backfillInFlight.delete(wallet) })
  _backfillInFlight.set(wallet, run)
  return run
}

async function runP2PBackfill(userId: string, wallet: string): Promise<boolean> {
  let wrote = false
  try {
    const [trades, offers] = await Promise.all([fetchMyTrades(userId), fetchMyOffers(userId)])
    if (trades.length === 0 && offers.length === 0) { markBackfillDone(wallet); return false }

    const existingRes = await fetch(
      `${SUPA_URL}/rest/v1/activity?wallet_address=eq.${encodeURIComponent(wallet)}&activity_type=in.(p2p_sell_order,p2p_refund,p2p_purchase)&select=activity_type,metadata`,
      { headers: await authHeaders() },
    )
    // FAIL CLOSED. An unreadable dedup set is indistinguishable from an empty
    // one, and guessing "empty" is what duplicated the back catalogue six times.
    // Bail without latching, so a genuine transient failure retries next visit.
    if (!existingRes.ok) {
      console.warn('[p2pService] P2P backfill skipped - could not read existing activity:', existingRes.status)
      return wrote
    }
    let existingRows: { activity_type: string; metadata: any }[]
    try {
      existingRows = await existingRes.json()
    } catch {
      console.warn('[p2pService] P2P backfill skipped - existing activity response was unparseable')
      return wrote
    }
    if (!Array.isArray(existingRows)) return wrote

    // A row we cannot key contributes nothing - previously such a row produced
    // the key "<type>:" and could mark an unrelated event as covered.
    const refOf = (m: any): string => m?.tradeId || m?.offerId || ''
    const covered = new Set(
      existingRows
        .filter(r => refOf(r.metadata))
        .map(r => `${r.activity_type}:${refOf(r.metadata)}`),
    )
    // An unkeyable candidate is treated as already-covered, i.e. skipped: better
    // to miss one backfill row than to write one that can never be deduped.
    const already = (type: string, refId: string) => !refId || covered.has(`${type}:${refId}`)

    // How much of a given offer actually sold, from the trade table (the source
    // of truth) rather than the escrow_balance snapshot column.
    const soldAgainstOffer = (offerId: string) => trades
      .filter(t => t.offerId === offerId && (t.status === 'completed' || t.status === 'released'))
      .reduce((sum, t) => sum + (t.amountUsdc || 0), 0)

    // Every write goes through saveP2PActivity - the same choke point the live
    // paths use, so the "no hash, no row" invariant holds identically here. The
    // gates below already require the proving hash, so a false return means a
    // genuine write failure, not a skip; one is enough to withhold the latch.
    let everyWriteSucceeded = true
    const emit = async (params: Parameters<typeof saveActivity>[0]): Promise<void> => {
      const ok = await saveP2PActivity(params)
      if (ok) wrote = true
      if (!ok) {
        everyWriteSucceeded = false
        console.warn('[p2pService] P2P backfill write failed, will retry next visit:', params.activityType)
      }
    }

    for (const o of offers) {
      if (o.offerType !== 'sell') continue

      // Only record a lock we can prove: the deposit hash IS the proof.
      if (o.escrowDepositTxHash && !already('p2p_sell_order', o.id)) {
        await emit({
          walletAddress: o.walletAddress, userId: o.userId, txHash: o.escrowDepositTxHash,
          activityType: 'p2p_sell_order', amount: o.totalAmount, status: 'completed',
          metadata: { offerId: o.id, kind: 'offer_created', backfilled: true },
        })
      }

      // A refund row must describe funds that actually came back. Requires the
      // withdrawal hash, and an amount that is still escrowed after subtracting
      // whatever genuinely sold - never the bare offer ceiling, which overstates
      // any partially-filled offer.
      if (o.status === 'cancelled' && o.escrowWithdrawTxHash && !already('p2p_refund', o.id)) {
        const refunded = Math.max(0, (o.totalAmount || 0) - soldAgainstOffer(o.id))
        if (refunded > 0) {
          await emit({
            walletAddress: o.walletAddress, userId: o.userId, txHash: o.escrowWithdrawTxHash,
            activityType: 'p2p_refund', amount: refunded, status: 'completed',
            metadata: { offerId: o.id, kind: 'offer_cancelled', backfilled: true },
          })
        }
      }
    }

    for (const t of trades) {
      const isBuyer   = t.buyerId === userId
      const completed = t.status === 'completed' || t.status === 'released'
      // t.txHash is the release transaction - the buyer genuinely received USDC,
      // and it is recorded on the trade row, so this one IS provable.
      if (isBuyer && completed && t.txHash && !already('p2p_purchase', t.id)) {
        await emit({
          walletAddress: t.buyerWallet, userId: t.buyerId, txHash: t.txHash,
          activityType: 'p2p_purchase', amount: t.amountUsdc, status: 'completed',
          metadata: { tradeId: t.id, offerId: t.offerId, backfilled: true },
        })
      }
    }

    // Latch ONLY on a fully clean run. A partial run leaves the latch unset so
    // the next visit retries the shortfall; retrying is safe because every row
    // carries a tx_hash and the DB constraint absorbs the repeat.
    if (everyWriteSucceeded) markBackfillDone(wallet)
  } catch (e: any) {
    console.warn('[p2pService] backfillP2PActivity failed:', e?.message)
  }
  return wrote
}

/**
 * Reports whether the write actually landed.
 *
 * BUG THIS FIXES: this used to be `await fetch(...)` with no result check and a
 * `Promise<void>` return. `await fetch` resolves for ANY status, so a 4xx/5xx -
 * RLS rejection, expired token, PostgREST error - was silently discarded. That
 * mattered most for the one call that matters most: releaseTrade's compensating
 * revert. When it failed, the trade stayed claimed as 'released' with no funds
 * sent, the offer stayed locked by locked_by_trade_id, and nothing anywhere
 * noticed. Two production trades ended up in exactly that state.
 *
 * Compare updateTradeStatusIf below, which always checked res.ok - the claim was
 * verified, the release of that claim was not.
 */
async function updateTradeStatus(tradeId: string, fields: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trades?id=eq.${tradeId}`, {
      method: 'PATCH',
      headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
      body: JSON.stringify(fields),
    })
    if (!res.ok) {
      console.error('[p2pService] updateTradeStatus FAILED', res.status, tradeId, Object.keys(fields).join(','))
      return false
    }
    return true
  } catch (e: any) {
    console.error('[p2pService] updateTradeStatus threw', tradeId, e?.message)
    return false
  }
}

/**
 * Same as updateTradeStatus, but only applies if the row's current status
 * is still one of `allowedStatuses` at write time - a conditional PATCH
 * (PostgREST turns the extra query filter into a WHERE clause) so a status
 * change that lands between our last read and this write (e.g. the buyer
 * marks paid a moment after we loaded the trade) can't be silently
 * clobbered. Returns whether the row actually matched and updated.
 */
async function updateTradeStatusIf(tradeId: string, allowedStatuses: TradeStatus[], fields: Record<string, unknown>): Promise<boolean> {
  // SECURITY/CORRECTNESS FIX: this used to have no try/catch at all, and
  // was called from releaseTrade() OUTSIDE that function's own try/catch
  // block too. A thrown fetch error here (confirmed in production as
  // net::ERR_NETWORK_CHANGED - a WiFi/cellular handoff mid-request) became
  // a fully uncaught promise rejection: it skipped every cleanup step in
  // both this function's and the UI's calling code, including
  // setActing(false) and showToastMessage(). The result was a button
  // stuck on "Releasing..." forever with zero visible feedback - the
  // exact symptom behind this whole investigation. Catching it here and
  // returning false (matching updateTradeStatus's existing pattern) lets
  // releaseTrade() report a clean, visible failure instead.
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trades?id=eq.${tradeId}&status=in.(${allowedStatuses.join(',')})`, {
      method: 'PATCH',
      headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
      body: JSON.stringify(fields),
    })
    if (!res.ok) return false
    const rows = await res.json()
    return Array.isArray(rows) && rows.length > 0
  } catch (e: any) {
    console.error('[p2pService] updateTradeStatusIf threw', tradeId, e?.message)
    return false
  }
}

export const CANCEL_BLOCKED_MESSAGE =
  'This trade can no longer be cancelled because the counterparty has already fulfilled their obligation. Please complete the trade or open a dispute.'

// Exact copy the UI shows anywhere a disputed trade blocks an action -
// keep this the single source of truth so every surface (cancel, pay,
// release, the trade-detail lock banner) says the same thing.
export const DISPUTE_LOCKED_MESSAGE =
  'This trade is currently under dispute and is locked until an administrator resolves it.'

// Mirrors P2PMeshportEscrowV3.SELLER_CANCEL_AFTER: once a trade is registered,
// only the BUYER may cancel for the first 30 minutes (their payment window);
// the seller/operator can cancel only after it elapses, and never once the
// buyer has marked paid. Gating the seller's Cancel button on this is what
// stops a seller (incl. auto-accept operators) from pulling the rug while the
// buyer is in the middle of paying.
export const SELLER_CANCEL_AFTER_MS = 30 * 60 * 1000

/**
 * Same idea as updateTradeStatusIf, generalized to any column - used to
 * atomically CLAIM a transition before doing anything irreversible (moving
 * funds, flipping a dispute's resolution) so a second concurrent call
 * (double-click, retried request, a second open tab) sees the row no
 * longer matches its precondition and safely no-ops instead of repeating
 * the side effect. This is the actual fix for the double-release bug:
 * previously releaseTrade()/adminResolveDispute() called escrowProvider
 * FIRST and only updated the row afterwards, so nothing stopped two
 * near-simultaneous calls from both passing their (stale) precondition
 * check and both calling escrowProvider.release().
 */
async function updateTradeIf(tradeId: string, column: string, value: string, fields: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trades?id=eq.${tradeId}&${column}=eq.${encodeURIComponent(value)}`, {
    method: 'PATCH',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
    body: JSON.stringify(fields),
  })
  if (!res.ok) return false
  const rows = await res.json()
  return Array.isArray(rows) && rows.length > 0
}

/**
 * Single source of truth for "can this trade still be cancelled" - the
 * Cancel button's visibility, cancelTrade() itself, and adminCancelTrade()
 * all defer to this instead of each re-deriving the rule independently.
 * The DB trigger added alongside this fix (see
 * supabase/migrations/20260729120000_p2p_trade_cancellation_guard.sql)
 * mirrors the same logic as a hard backstop for any write that doesn't go
 * through this module at all (a direct REST call, another client, etc.).
 *
 * Sell-offer trades: the seller's escrow was deposited back at OFFER
 * creation time, before this trade ever existed - so on its own it doesn't
 * block anyone. The buyer's "I've Paid" tap is what fulfills THEIR
 * obligation; once that lands (status -> payment_sent) neither side can
 * cancel anymore, matching the spec: "Once payment_sent, the seller can no
 * longer cancel."
 *
 * Buy-offer trades: accepting a buy offer deposits the seller's escrow
 * synchronously inside createTrade() (see the `if (p.offer.offerType ===
 * 'buy')` block above) - there is no possible state where a buy-offer
 * trade exists in the database and the seller hasn't already fulfilled
 * that obligation. So per spec ("After the seller has fulfilled their
 * obligation, the buyer can no longer cancel"), the buyer is blocked from
 * the moment the trade exists, not just after payment_sent.
 */
export function canCancelTrade(trade: P2PTrade, actorId: string): { allowed: boolean; reason: string } {
  if (trade.status !== 'waiting_for_buyer' && trade.status !== 'payment_sent' && trade.status !== 'awaiting_seller_confirmation') {
    return { allowed: false, reason: 'This trade is no longer active.' }
  }
  const isBuyer = actorId === trade.buyerId
  const isSeller = actorId === trade.sellerId
  if (!isBuyer && !isSeller) {
    return { allowed: false, reason: 'You are not a party to this trade.' }
  }
  // Disputed trades are locked to both parties, full stop - only an admin
  // can move them from here (see adminResolveDispute / the DB-level
  // p2p_enforce_dispute_lock trigger, which is the real backstop for this).
  if (trade.disputeStatus === 'open') {
    return { allowed: false, reason: DISPUTE_LOCKED_MESSAGE }
  }
  if (trade.adminFrozen) {
    return { allowed: false, reason: 'This trade is under admin review - only support can resolve it now.' }
  }
  // The buyer already fulfilled their own obligation (payment sent) -
  // from here the trade must be released or disputed, never cancelled.
  if (trade.status === 'payment_sent') {
    return { allowed: false, reason: CANCEL_BLOCKED_MESSAGE }
  }
  // Buy-offer trades: seller's obligation (escrow deposit) is already done
  // by the time the trade exists, so the buyer can never cancel it.
  if (isBuyer && trade.offerType === 'buy') {
    return { allowed: false, reason: CANCEL_BLOCKED_MESSAGE }
  }
  // Seller (and auto-accept operators) may only cancel once the buyer's
  // payment window has elapsed - the same SELLER_CANCEL_AFTER gate the
  // contract enforces on-chain. Until then only the buyer may cancel, so a
  // buyer who has sent money (but not yet marked paid) isn't left exposed to
  // the seller cancelling out from under them. The buyer is never gated here.
  if (isSeller && !isBuyer && trade.status === 'waiting_for_buyer') {
    const openedMs = Date.parse(trade.createdAt)
    const readyAt = openedMs + SELLER_CANCEL_AFTER_MS
    if (Number.isFinite(openedMs) && Date.now() < readyAt) {
      const mins = Math.max(1, Math.ceil((readyAt - Date.now()) / 60000))
      return { allowed: false, reason: `The buyer still has ${mins} min to pay. You can cancel after that, or open a dispute if something's wrong - never cancel a trade you've been paid for.` }
    }
  }
  return { allowed: true, reason: '' }
}

export async function cancelTrade(trade: P2PTrade, reason: string, actorId: string): Promise<{ success: boolean; message: string }> {
  const check = canCancelTrade(trade, actorId)
  if (!check.allowed) return { success: false, message: check.reason }

  const updated = await updateTradeStatusIf(trade.id, ['awaiting_seller_confirmation', 'waiting_for_buyer', 'payment_sent'], { status: 'cancelled', cancel_reason: reason })
  if (!updated) {
    // Status moved out from under us (e.g. buyer just marked paid) - the
    // conditional PATCH only fails this way when the row is no longer in
    // a cancellable state.
    return { success: false, message: CANCEL_BLOCKED_MESSAGE }
  }
  await unlockOffer(trade.offerId, trade.id, trade.amountUsdc)

  if (trade.offerType === 'sell') {
    // ROOT-CAUSE FIX: a sell-offer trade that reached 'waiting_for_buyer'
    // was already registered on-chain (registerTrade reserved its amount
    // against the offer) - escrowProvider.refund() is a no-op for these,
    // by design (see its own comment), which used to silently leave that
    // reservation stuck forever with no on-chain path back. See
    // releaseAbandonedSellReservation's own comment: it resolves this
    // completely when the CANCELLING device's own key is the trade's
    // seller (cancelTrade() on P2PMeshportEscrowV3 is seller-only); if
    // not (e.g. the buyer is the one cancelling), the trade is put back
    // where the admin console still looks and flagged via the existing
    // dispute flow instead of being silently orphaned as 'cancelled'.
    const resolved = await releaseAbandonedSellReservation(trade)
    if (!resolved) {
      await updateTradeStatus(trade.id, { status: trade.status, cancel_reason: null })
      await openDispute(trade, trade.sellerId, "This trade was cancelled with its USDC already registered on-chain, and this device could not sign the seller's own on-chain cancellation. Needs Freeze -> Investigate -> Resolve to return it to the seller.").catch(() => {})
      return { success: true, message: 'Trade cancelled - its escrowed USDC needs a quick admin review to be released back to the seller.' }
    }
  } else {
    const refundResult = await escrowProvider.refund(trade).catch(() => null)
    if (refundResult?.success) {
      await saveP2PActivity({
        walletAddress: trade.sellerWallet, userId: trade.sellerId, txHash: refundResult.txHash,
        activityType: 'p2p_refund', amount: trade.amountUsdc, status: 'completed',
        metadata: { tradeId: trade.id, kind: 'trade_cancelled', ...(trade.offerType === 'buy' ? { cashOut: true } : {}) },
      })
    }
  }
  void sendTradeMessage(trade.id, 'system', `Trade cancelled - ${reason}`, true)
  return { success: true, message: 'Trade cancelled.' }
}

/**
 * Lets either party flag a trade for admin review instead of cancelling -
 * the escape hatch the spec requires to stay available for the whole
 * lifetime of an active trade, including once cancellation is no longer
 * possible (e.g. seller claiming payment was never actually received).
 * Freezes the trade so release/pay actions pause until an admin resolves
 * it via adminResolveDispute.
 */
export async function openDispute(trade: P2PTrade, actorId: string, reason: string): Promise<{ success: boolean; message: string }> {
  if (actorId !== trade.buyerId && actorId !== trade.sellerId) {
    return { success: false, message: 'You are not a party to this trade.' }
  }
  if (trade.status !== 'waiting_for_buyer' && trade.status !== 'payment_sent') {
    return { success: false, message: 'This trade is no longer active.' }
  }
  if (trade.disputeStatus === 'open') {
    return { success: false, message: DISPUTE_LOCKED_MESSAGE }
  }
  await updateTradeStatus(trade.id, { dispute_status: 'open', dispute_reason: reason, admin_frozen: true })
  // Best-effort on-chain freeze, in addition to the DB flag above. The DB
  // flag + the p2p_enforce_dispute_lock trigger are what actually gate
  // every UI/API path in THIS app - but the contract's own tradeFrozen
  // check is what stops release() from succeeding if someone calls it
  // directly against the contract, bypassing this app entirely. Genuinely
  // non-fatal if it can't go through right now (no escrow contract
  // configured, this device has no signing key, network hiccup) - the DB
  // lock still holds for every normal path; an admin can freeze on-chain
  // separately from the admin console if this attempt didn't land.
  await freezeTradeOnChainBestEffort(trade.id)
  void sendTradeMessage(trade.id, 'system', `Dispute opened: ${reason}`, true)
  // notifyP2P removed here (2026-09-21) - duplicated p2p_notify_trade_event's
  // dispute_opened case, which fires on this exact dispute_status
  // transition and notifies BOTH parties (this one-sided otherPartyId
  // version was actually less complete).
  return { success: true, message: 'Dispute opened. Our team will review and reach out.' }
}

/**
 * Best-effort wrapper for calling the contract's freezeTrade from a
 * REGULAR buyer/seller's own device (see openDispute, the one remaining
 * caller) - always signs with whatever wallet is active on THIS device
 * (see p2pEscrowContract.ts), never a backend-held key. A normal user has
 * no external-wallet-connect flow, so this is genuinely best-effort: their
 * session key is essentially never a Pauser, so the on-chain call usually
 * reverts and this just logs it - the app-level DB lock (which every
 * UI path actually enforces) is unaffected either way. The ADMIN console's
 * own Freeze/Unfreeze (trade and offer) no longer uses this - see
 * adminFreezeTradeViaWallet below, which signs through a connected wallet
 * instead, since Pauser is a genuinely separate wallet from whoever is
 * logged into the dashboard.
 */
async function freezeTradeOnChainBestEffort(tradeId: string): Promise<void> {
  try {
    const { isEscrowContractDeployed, freezeTradeOnChain } = await import('./p2pEscrowContract')
    if (!isEscrowContractDeployed()) return
    const { useAuthStore } = await import('../store')
    const { signer } = useAuthStore.getState()
    if (!signer) return
    await freezeTradeOnChain(signer, tradeId)
  } catch (e) {
    console.error('[p2pService] on-chain freezeTrade failed (non-fatal, DB lock still applies):', e)
  }
}

async function unfreezeTradeOnChainBestEffort(tradeId: string): Promise<void> {
  try {
    const { isEscrowContractDeployed, unfreezeTradeOnChain } = await import('./p2pEscrowContract')
    if (!isEscrowContractDeployed()) return
    const { useAuthStore } = await import('../store')
    const { signer } = useAuthStore.getState()
    if (!signer) return
    await unfreezeTradeOnChain(signer, tradeId)
  } catch (e) {
    console.error('[p2pService] on-chain unfreezeTrade failed (non-fatal):', e)
  }
}

// Timeout expiry is deliberately scoped to 'waiting_for_buyer' and
// 'awaiting_seller_confirmation' only (see isTradeExpired) - the same
// window canCancelTrade() treats as still-cancellable. It is not a party
// unilaterally cancelling; it's the system resolving a trade where either
// the seller never confirmed it on-chain, or the buyer never fulfilled
// THEIR obligation (payment), within the window - refunding/releasing
// whatever's held back to wherever it came from. It can never fire on a
// payment_sent trade (buyer already fulfilled their side) or a buy-offer
// trade past creation in a way that harms the seller - the seller's
// escrow is what gets returned to them, never taken from them.
/**
 * Releases a SELL-offer trade's on-chain reservation once it's abandoned
 * (buyer never paid, or the seller/system is cancelling it). A trade
 * still in 'awaiting_seller_confirmation' was never registered on-chain -
 * genuine no-op, nothing to release. One that reached 'waiting_for_buyer'
 * WAS registered (registerTrade already ran via confirmSellTradeOnChain)
 * - cancelTrade() on P2PMeshportEscrowV3 is seller-only, so this only
 * succeeds when THIS device's own unlocked key happens to be the trade's
 * seller (the common case: the seller's own client periodically checks
 * their own trades/offers). Returns false when it can't self-serve (e.g.
 * the buyer is the one cancelling, or the seller's device has no key
 * unlocked right now) - callers should fall back to openDispute() so an
 * admin can see and resolve it instead of it silently vanishing.
 */
async function releaseAbandonedSellReservation(trade: P2PTrade): Promise<boolean> {
  if (trade.offerType !== 'sell' || trade.status === 'awaiting_seller_confirmation') return true
  try {
    const { isEscrowContractDeployed, cancelTradeOnChain } = await import('./p2pEscrowContract')
    if (isEscrowContractDeployed()) {
      const { useAuthStore } = await import('../store')
      // A wallet still opening (after a start or resume) is waited for -
      // without it a plain cancel fell through to the dispute queue.
      const signer = await p2pReadySigner()
      const { walletAddress } = useAuthStore.getState()
      // Reviewed background signing (wallet/signingConsent.ts): the expiry
      // sweep runs this with no tap, and both cancels only release the
      // trade's reservation - no USDC leaves anyone's wallet. Only this
      // trade's exact cancel goes ahead with no tap.
      const { backgroundSigning, transactionCall, exactMessage } = await import('@/wallet/signingConsent')
      if (signer && walletAddress && walletAddress.toLowerCase() === trade.sellerWallet.toLowerCase()) {
        const { sellerCancelCall } = await import('./p2pEscrowContract')
        const call = sellerCancelCall(trade.id)
        await backgroundSigning(transactionCall(call.to, call.data), () => cancelTradeOnChain(signer, trade.id))
        return true
      }
      // Escrow V3: the buyer cancels their own unpaid order gas-free (signed,
      // relayed) - no admin review needed.
      const { cancelTradeAsBuyerOnChain, buyerCancelDigest } = await import('./p2pEscrowContract')
      if (signer && walletAddress && walletAddress.toLowerCase() === trade.buyerWallet.toLowerCase()) {
        const digest = await buyerCancelDigest(trade.id)
        await backgroundSigning(exactMessage(digest), () => cancelTradeAsBuyerOnChain(signer, trade.id))
        return true
      }
    }
  } catch (e) {
    console.error('[p2pService] cancelTradeOnChain failed, falling back to dispute flow:', e)
  }
  return false
}

export async function autoCancelExpiredTrades(userId: string): Promise<void> {
  return sweepExpiredTrades(userId)
}
async function sweepExpiredTrades(userId: string): Promise<void> {
  const trades = await fetchMyTrades(userId)
  const expired = trades.filter(t => isTradeExpired(t))
  for (const t of expired) {
    if (t.offerType === 'sell' && t.status === 'waiting_for_buyer') {
      // ROOT-CAUSE FIX: this trade was already registered on-chain
      // (confirmSellTradeOnChain already called registerTrade, which
      // reserves this trade's amount against the offer). Marking it a
      // plain 'expired' row used to be silently wrong twice over: the
      // reservation stayed stuck (escrowProvider.refund() is a no-op for
      // sell-offer trades) AND 'expired' is excluded from
      // adminFetchAllActiveTrades's query entirely, so the trade and its
      // funds would vanish with no queue and no way back.
      //
      // Fixed at the root via cancelTrade() (P2PMeshportEscrowV3.sol) -
      // releaseAbandonedSellReservation() below calls it directly when
      // this device happens to be the seller's own (the common case: the
      // seller's own client runs this sweep on their own trades), which
      // resolves it completely automatically, no admin needed at all. Only
      // when this device can't sign as the seller (e.g. the buyer's own
      // client ran this sweep) does it fall back to the dispute queue.
      // Either way the offer unlocks immediately - only this one
      // abandoned trade's amount is ever affected, never the whole offer.
      const resolved = await releaseAbandonedSellReservation(t)
      await unlockOffer(t.offerId, t.id, t.amountUsdc)
      if (resolved) {
        await updateTradeStatus(t.id, { status: 'expired' })
        await sendTradeMessage(t.id, 'system', 'Trade expired - payment window closed. The escrowed USDC for this trade was released back to your available balance.', true)
        // notifyP2P calls removed here (2026-09-21): were client-side only
        // (gated to whichever device happens to run this sweep - see
        // notifyP2P's own user.id === userId check) and always said
        // "payment window closed" even when this branch's real cause is
        // the seller never confirming, before any payment window started.
        // p2p_notify_trade_event's trade_expired case now sends this
        // reliably to both parties, with the correct reason branched on
        // OLD.status, from the UPDATE above.
        continue
      }
      await openDispute(t, t.sellerId, "Payment window expired before the buyer marked payment sent. This trade's USDC is already registered on-chain and this device could not sign the seller's own on-chain cancellation. Needs Freeze -> Investigate -> Resolve to return it to the seller.")
      continue
    }

    await updateTradeStatus(t.id, { status: 'expired' })
    await unlockOffer(t.offerId, t.id, t.amountUsdc)
    const refundResult = await escrowProvider.refund(t).catch(() => null)
    if (refundResult?.success && t.offerType === 'buy') {
      await saveP2PActivity({
        walletAddress: t.sellerWallet, userId: t.sellerId, txHash: refundResult.txHash,
        activityType: 'p2p_refund', amount: t.amountUsdc, status: 'completed',
        metadata: { tradeId: t.id, kind: 'trade_expired', cashOut: true },
      })
    }
    await sendTradeMessage(t.id, 'system', 'Trade expired - payment window closed.', true)
    // Same removal as above - p2p_notify_trade_event's trade_expired case
    // (triggered by the status update to 'expired' just above) sends the
    // reason-accurate notification to both parties now.
  }
}

// Extra time given to the BUYER past the trade's own selected payment
// window (whatever the offer creator picked - 15 min through 24 hours)
// before the trade is considered truly abandoned. A flat, fixed 15
// minutes regardless of the original window's length - this exists so a
// buyer who's mid-payment right as the countdown hits zero (e.g. a bank
// transfer submitted a second before the deadline) isn't punished by a
// hard cutoff at the exact wall-clock second. Marking payment sent at ANY
// point during this grace window still counts as on-time; only after
// grace elapses with no payment does the trade actually expire.
//
// Deliberately scoped to 'waiting_for_buyer' only - 'awaiting_seller_
// confirmation' is the SELLER's own on-chain confirmation step, not a
// buyer payment step, so no grace applies there.
export const GRACE_PERIOD_MINUTES = 15

export function isTradeExpired(trade: P2PTrade): boolean {
  // 'awaiting_seller_confirmation' shares the same base expiry window - a
  // trade the seller never confirms should expire and release the offer's
  // lock, same as one the buyer never pays. It does not get the buyer's
  // grace period (see GRACE_PERIOD_MINUTES's own comment).
  const graceMs = trade.status === 'waiting_for_buyer' ? GRACE_PERIOD_MINUTES * 60_000 : 0
  return (trade.status === 'waiting_for_buyer' || trade.status === 'awaiting_seller_confirmation')
    && new Date(trade.expiresAt).getTime() + graceMs < Date.now()
}

// ── Stuck-release reconciliation ─────────────────────────────────────────────
//
// A release is a two-part operation: claim the trade ('payment_sent' →
// 'released'), then move funds on-chain. releaseTrade now compensates on every
// failure path it can see, but it cannot compensate for what it never gets to
// run - a closed tab, a killed process, or a lost connection between the claim
// and the revert. That window is small but real, and two production trades fell
// into it: status 'released', released_at NULL, completed_at NULL, tx_hash NULL,
// and the offer left locked by locked_by_trade_id forever.
//
// A completed release always writes released_at and completed_at alongside
// status='completed', so `status='released' AND released_at IS NULL` is an
// unambiguous signature for the stuck state. This pass finds those and repairs
// them using the CONTRACT as the source of truth, never an inference.

// The repair policy itself lives in stuckReleasePolicy.ts - pure, dependency
// free, and shared by name with the scheduled server-side reconciler
// (supabase/functions/p2p-release-reconcile), whose mirror copy is held to this
// one by stuckReleasePolicy.parity.test.ts. Re-exported from the single import at
// the top of this file so existing callers and tests keep importing these from
// p2pService unchanged, without naming the module twice.
export { classifyStuckRelease, STUCK_RELEASE_GRACE_MS, parseActivationCutoff, isEligibleForReconcile }
export type { StuckReleaseVerdict, StuckReleaseProbe, StuckReleaseDecision }

export interface StuckReleaseOutcome {
  tradeId: string
  amountUsdc: number
  verdict: StuckReleaseVerdict
  reason: string
  applied: boolean
}

/** A trade is only considered stuck once this long has passed since the claim. */

/**
 * Finds this user's stuck releases and repairs the ones that can be repaired
 * safely. Follows the same shape as autoCancelExpiredTrades - a per-user sweep,
 * scoped to trades the caller is party to, safe to run on page mount.
 *
 * This is the FALLBACK path. It only runs while a user has the P2P page open, so
 * it cannot be relied on (a seller who never returns leaves a buyer waiting
 * indefinitely) - supabase/functions/p2p-release-reconcile is the reliable one.
 * Both are gated by the same fail-closed activation boundary, so neither can
 * sweep historical trades that predate activation.
 *
 * Never sends a transaction and never moves funds.
 */
export async function reconcileStuckReleases(
  userId: string,
  opts?: { graceMs?: number; cutoffIso?: string; skipTradeIds?: string[] },
): Promise<StuckReleaseOutcome[]> {
  const graceMs = opts?.graceMs ?? STUCK_RELEASE_GRACE_MS
  // Unset => dormant. Deliberately fail-closed: the client sweep must not sweep
  // history just because someone opened the P2P page.
  const cutoffMs = parseActivationCutoff(
    opts?.cutoffIso ?? (import.meta.env.VITE_P2P_RECONCILE_AFTER as string | undefined),
  )
  const skipTradeIds = opts?.skipTradeIds ?? []
  const outcomes: StuckReleaseOutcome[] = []
  if (cutoffMs === null) return outcomes   // nothing configured, nothing to do

  try {
    const trades = await fetchMyTrades(userId)
    const nowMs = Date.now()
    // The stuck signature: claimed as released, but the release never finished.
    const stuck = trades.filter(t =>
      t.status === 'released' && !t.releasedAt && !t.completedAt &&
      isEligibleForReconcile({
        tradeId: t.id, createdAtIso: t.createdAt, cutoffMs, graceMs, nowMs, skipTradeIds,
      }).eligible)
    if (stuck.length === 0) return outcomes

    const { probeTradeReleasedOnChain, probeOfferEscrowRemaining, probeTradeEscrowRemaining } = await import('./p2pEscrowContract')

    for (const t of stuck) {
      // Buy-offer trades escrow into a TRADE-keyed bucket; sell-offer trades
      // draw from the OFFER's pool (which now requires the seller's address
      // to derive the correct on-chain key - see offerKeyFor's own comment
      // on the front-run fix). Probe whichever one actually holds funds.
      const [onChainReleased, escrowRemaining] = await Promise.all([
        probeTradeReleasedOnChain(t.id),
        // Buy-offer trades: the accepting seller deposited, so the bucket is bound to them.
        t.offerType === 'buy' ? probeTradeEscrowRemaining(t.id, t.sellerWallet) : probeOfferEscrowRemaining(t.offerId, t.sellerWallet),
      ])
      const offer = await fetchOfferById(t.offerId).catch(() => null)
      const everDeposited = t.offerType === 'buy'
        ? Boolean(t.txHash)                       // trade-level deposit hash, if it was ever stored
        : Boolean(offer?.escrowDepositTxHash)

      const { verdict, reason } = classifyStuckRelease({
        onChainReleased, escrowRemaining, everDeposited, amountUsdc: t.amountUsdc,
      })

      let applied = false
      if (verdict === 'finalize') {
        const now = new Date().toISOString()
        // tx_hash is deliberately left as-is: we know the release happened but
        // not which transaction did it, and inventing one would be worse than
        // leaving it blank. saveP2PActivity would refuse a hashless row anyway.
        applied = await updateTradeStatus(t.id, { status: 'completed', released_at: now, completed_at: now })
        if (applied) await unlockOffer(t.offerId, t.id, t.amountUsdc)
      } else if (verdict === 'restore') {
        applied = await updateTradeStatus(t.id, { status: 'payment_sent' })
        // The offer stays locked on purpose - the trade is live again.
      } else if (verdict === 'cancel') {
        applied = await updateTradeStatus(t.id, {
          status: 'cancelled',
          cancel_reason: 'Escrow was never funded - release could not be completed',
        })
        if (applied) await unlockOffer(t.offerId, t.id, t.amountUsdc)
      }
      // 'investigate' applies nothing, by design.

      if (verdict !== 'investigate') {
        console.warn('[p2pService] reconcileStuckReleases:', t.id, verdict, applied ? 'applied' : 'FAILED TO APPLY', '-', reason)
      } else {
        console.warn('[p2pService] reconcileStuckReleases:', t.id, 'INVESTIGATE -', reason)
      }
      outcomes.push({ tradeId: t.id, amountUsdc: t.amountUsdc, verdict, reason, applied })
    }
  } catch (e: any) {
    console.warn('[p2pService] reconcileStuckReleases failed:', e?.message)
  }
  return outcomes
}

/**
 * The open wallet, waiting for one that is still opening (after a start
 * or resume) - the readiness check every payment uses; silent (no recovery
 * banner: background sweeps call this). Null when it can't be opened.
 */
async function p2pReadySigner() {
  const { getReadySigner } = await import('./paymentReadiness')
  return getReadySigner(undefined, { silent: true })
}

export async function markPaymentSent(trade: P2PTrade): Promise<{ success: boolean; message: string }> {
  if (trade.disputeStatus === 'open') return { success: false, message: DISPUTE_LOCKED_MESSAGE }
  if (trade.adminFrozen) return { success: false, message: 'This trade has been frozen by an admin.' }
  if (trade.status !== 'waiting_for_buyer') {
    return { success: false, message: 'Payment has already been marked for this trade.' }
  }

  // Buyer protection: record "paid" on-chain first. This fails if the seller
  // never actually locked the USDC for this trade, and once it succeeds the
  // seller can no longer cancel and withdraw.
  {
    const escrowMod = await import('./p2pEscrowContract')
    // The readiness check every other payment uses: waits for a wallet that
    // is still opening (after a start or resume) instead of
    // failing at once, and refuses a signer that isn't this account's.
    const { getReadySigner } = await import('./paymentReadiness')
    const signer = await getReadySigner()
    if (!signer) return { success: false, message: "Your wallet didn't open - nothing was marked. Try again." }
    try { await escrowMod.markTradePaidOnChain(signer, trade.id) }
    catch (e: any) {
      return { success: false, message: /not active|only the trade's buyer/i.test(e?.message || '')
        ? "The seller's USDC isn't locked in escrow for this trade - don't send money. Open a dispute if you already paid."
        : `Couldn't confirm on-chain: ${e?.message || 'please try again'}` }
    }
  }

  const result = await paymentProvider.confirmPayment(trade)
  if (!result.success) return result

  // Claim the transition atomically - only succeeds if the row is still
  // 'waiting_for_buyer' at write time, so a double-tap on "I've Paid" (or
  // any other concurrent call) can only ever mark payment once. The DB
  // trigger added in 20260729140000 additionally blocks this entirely once
  // a dispute is open, regardless of what this JS check saw.
  const claimed = await updateTradeStatusIf(trade.id, ['waiting_for_buyer'], { status: 'payment_sent', payment_sent_at: new Date().toISOString() })
  if (!claimed) {
    return { success: false, message: 'Payment has already been marked for this trade.' }
  }
  void sendTradeMessage(trade.id, 'system', result.message, true)
  // notifyP2P removed here (2026-09-21) - duplicated p2p_notify_trade_event's
  // payment_marked_completed case, which fires on this exact status
  // transition (waiting_for_buyer -> payment_sent) and notifies
  // trade.sellerId reliably.
  return result
}

/**
 * Retries a database write a few times with a short backoff - used ONLY
 * for the two writes in releaseTrade() that happen right after a real
 * on-chain wait (see sendContractTxOnce's waitForTransactionReceipt).
 *
 * Root cause this hardens against: updateTradeStatus() previously got
 * exactly one un-retried attempt for the finalize/revert write, at the
 * single highest-risk moment for it to fail - right after the browser has
 * just spent real seconds waiting on a blockchain confirmation. A brief
 * connectivity blip, a mobile tab losing focus, or a momentarily expired
 * session token at that exact instant left the trade permanently stuck
 * "released" with no tx_hash - indistinguishable from a genuine on-chain
 * failure, but actually just a single failed HTTP request. Confirmed as
 * a repeating pattern across multiple independent trades, not a one-off.
 */
async function withRetry(fn: () => Promise<boolean>, attempts = 3): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await new Promise(r => setTimeout(r, 500 * i)) // 0, 500ms, 1000ms
    if (await fn()) return true
  }
  return false
}

export async function releaseTrade(trade: P2PTrade): Promise<{ success: boolean; message: string }> {
  if (trade.disputeStatus === 'open') return { success: false, message: DISPUTE_LOCKED_MESSAGE }
  if (trade.adminFrozen) return { success: false, message: 'This trade has been frozen by an admin.' }

  // Claim the release BEFORE touching escrow at all. Previously
  // escrowProvider.release() ran first and the status only got updated
  // afterwards - nothing stopped a double-click, a retried network
  // request, or two open tabs on the same trade from each seeing
  // status === 'payment_sent', each calling escrowProvider.release(), and
  // USDC actually moving twice. This conditional PATCH only succeeds for
  // the ONE caller that wins the race (status still 'payment_sent' at
  // write time); every other concurrent caller gets `claimed === false`
  // and returns immediately, before escrowProvider is ever touched again.
  const claimed = await updateTradeStatusIf(trade.id, ['payment_sent'], { status: 'released' })
  if (!claimed) {
    // Could be a genuine double-release attempt, OR a network/fetch error
    // (now caught inside updateTradeStatusIf rather than throwing) - this
    // function's boolean return can't distinguish the two, so the message
    // stays accurate for both rather than confidently asserting one.
    return { success: false, message: 'Could not start the release - the trade may already be released, or there was a network issue. Please refresh and try again.' }
  }

  // Everything from here on is inside the claim window: the trade now says
  // 'released' while no funds have moved yet. Any exit path that leaves it that
  // way permanently is the bug that stranded two production trades, so the whole
  // window is wrapped - a throw must not be able to skip the compensation.
  let result: { success: boolean; txHash?: string; message: string }
  try {
    result = await escrowProvider.release(trade)
  } catch (e: any) {
    // escrowProvider.release is written to catch internally and return
    // {success:false}, but it is not the only thing that can throw here (a
    // dynamic import, a wallet-store read). Previously a throw propagated
    // straight out of this function and the revert below never ran.
    console.error('[p2pService] releaseTrade: escrow release threw', trade.id, e?.message)
    result = { success: false, message: e?.message ?? 'Release failed unexpectedly - please try again.' }
  }

  if (result.success) {
    const now = new Date().toISOString()
    const finalized = await withRetry(() => updateTradeStatus(trade.id, { status: 'completed', released_at: now, completed_at: now, tx_hash: result.txHash ?? null }))
    if (!finalized) {
      // The USDC HAS moved on-chain but the row could not be finalized. Do NOT
      // revert the claim - that would invite a second release of the same funds.
      // Leave it claimed and let reconcileStuckReleases finalize it: the
      // contract's own tradeReleased flag will prove the release happened.
      console.error('[p2pService] releaseTrade: on-chain release SUCCEEDED but finalize failed after retries - reconciler will repair', trade.id, result.txHash)
    }
    // notifyP2P removed here (2026-09-21) - duplicated p2p_notify_trade_event's
    // funds_released case, which fires on this exact status transition
    // (payment_sent -> released/completed) and notifies trade.buyerId
    // reliably.
    // Bookkeeping runs side by side (it used to be four round trips in a row
    // before "released" showed). Only unlock -> retire depend on each other.
    // Not awaited: the trade is already completed, so the seller's
    // "Releasing USDC…" card closes now instead of waiting on these writes
    // (they finish in the background, each idempotent).
    void Promise.allSettled([
      (async () => { await unlockOffer(trade.offerId, trade.id, trade.amountUsdc); await retireOfferIfDepleted(trade.offerId) })(),
      sendTradeMessage(trade.id, 'system', `USDC released${result.txHash ? ` - tx ${result.txHash.slice(0, 10)}...` : ''}. Trade complete.`, true),
      saveP2PActivity({
        walletAddress: trade.buyerWallet, userId: trade.buyerId, txHash: result.txHash,
        activityType: 'p2p_purchase', amount: trade.amountUsdc, status: 'completed',
        metadata: { tradeId: trade.id, offerId: trade.offerId },
      }),
    ])
  } else {
    // The claim succeeded but no funds moved - release the claim so the seller
    // can retry. If even THIS write fails after retries, the trade is stuck;
    // say so plainly rather than reporting a bare failure, and let the
    // reconciler pick it up.
    const reverted = await withRetry(() => updateTradeStatus(trade.id, { status: 'payment_sent' }))
    if (!reverted) {
      console.error('[p2pService] releaseTrade: revert FAILED after retries - trade left claimed, reconciler will repair', trade.id)
      return {
        success: false,
        message: `${result.message} The trade could not be returned to its previous state automatically; it will be repaired shortly.`,
      }
    }
  }
  return result
}

/** Saves a trade chat message; resolves to the saved row (null if it failed). */
export async function sendTradeMessage(tradeId: string, senderId: string, content: string, isSystem = false): Promise<P2PMessage | null> {
  try {
    const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trade_messages`, {
      method: 'POST',
      headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=representation' },
      body: JSON.stringify({ trade_id: tradeId, sender_id: senderId, content, is_system: isSystem }),
    })
    if (!res.ok) return null
    const rows = await res.json().catch(() => null)
    const row = Array.isArray(rows) ? rows[0] : rows
    return row?.id ? messageFromRow(row) : null
  } catch { return null }
}

/**
 * System lines written by the dispute roles used to include the wallet that
 * acted ("Pauser 0x9e9b…069b4 reviewed…"). People only need what happened,
 * not who's key did it - shown without the address (old lines too).
 */
export function cleanSystemText(text: string): string {
  return text
    .replace(/\b(Pauser|Investigator|Admin|Super Admin|Role Manager)\s+0x[0-9a-fA-F]{40}\b\s*/g, '$1 ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export async function fetchTradeMessages(tradeId: string): Promise<P2PMessage[]> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_trade_messages?trade_id=eq.${tradeId}&order=created_at.asc`, { headers: await authHeaders() })
  if (!res.ok) return []
  const rows = await res.json()
  return (rows as any[]).map(messageFromRow)
}

export function subscribeToTradeMessages(tradeId: string, onMessage: (m: P2PMessage) => void): () => void {
  return subscribeWithRetry(supabase, `p2p-trade-${tradeId}`, channel =>
    channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'p2p_trade_messages', filter: `trade_id=eq.${tradeId}` },
      (payload: any) => onMessage(messageFromRow(payload.new))))
}

export function subscribeToTradeUpdates(tradeId: string, onUpdate: (t: P2PTrade) => void): () => void {
  return subscribeWithRetry(supabase, `p2p-trade-status-${tradeId}`, channel =>
    channel.on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'p2p_trades', filter: `id=eq.${tradeId}` },
      (payload: any) => onUpdate(tradeFromRow(payload.new))))
}

export async function submitRating(p: { tradeId: string; raterId: string; ratedId: string; rating: number; comment?: string }): Promise<void> {
  await fetch(`${SUPA_URL}/rest/v1/p2p_ratings`, {
    method: 'POST',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal,resolution=ignore-duplicates' },
    body: JSON.stringify({ trade_id: p.tradeId, rater_id: p.raterId, rated_id: p.ratedId, rating: p.rating, comment: p.comment ?? null }),
  })
}

/**
 * Whether `raterId` has already rated `tradeId` - used to decide whether
 * to (re-)show the rating prompt. Without this, reopening an already-rated
 * completed trade (or the buyer's side of one, see the effect that calls
 * this in P2PPage.tsx) would pop the star sheet again every single time;
 * the DB's own (trade_id, rater_id) unique constraint stops a duplicate
 * row from ever being written, but it doesn't stop the modal from
 * reappearing unless the client checks first.
 */
export async function hasRatedTrade(tradeId: string, raterId: string): Promise<boolean> {
  const res = await fetch(
    `${SUPA_URL}/rest/v1/p2p_ratings?trade_id=eq.${encodeURIComponent(tradeId)}&rater_id=eq.${encodeURIComponent(raterId)}&select=id&limit=1`,
    { headers: await authHeaders() },
  )
  if (!res.ok) return false
  const rows: Array<{ id: string }> = await res.json()
  return rows.length > 0
}

export async function fetchUserRating(userId: string): Promise<{ avg: number; count: number }> {
  const res = await fetch(`${SUPA_URL}/rest/v1/p2p_ratings?rated_id=eq.${encodeURIComponent(userId)}&select=rating`, { headers: await authHeaders() })
  if (!res.ok) return { avg: 0, count: 0 }
  const rows: Array<{ rating: number }> = await res.json()
  if (rows.length === 0) return { avg: 0, count: 0 }
  const avg = rows.reduce((s, r) => s + r.rating, 0) / rows.length
  return { avg: Math.round(avg * 10) / 10, count: rows.length }
}

export async function getUserReputation(userId: string): Promise<UserReputation> {
  const [tradesRes, userRes, offersRes] = await Promise.all([
    fetch(`${SUPA_URL}/rest/v1/p2p_trades?or=(buyer_id.eq.${encodeURIComponent(userId)},seller_id.eq.${encodeURIComponent(userId)})&select=status,seller_id,payment_sent_at,released_at`, { headers: await authHeaders() }),
    fetch(`${SUPA_URL}/rest/v1/users?id=eq.${encodeURIComponent(userId)}&select=created_at`, { headers: await authHeaders() }),
    fetch(`${SUPA_URL}/rest/v1/p2p_offers?user_id=eq.${encodeURIComponent(userId)}&is_verified_merchant=eq.true&select=id&limit=1`, { headers: await authHeaders() }),
  ])
  const trades: any[] = tradesRes.ok ? await tradesRes.json() : []
  const users: any[] = userRes.ok ? await userRes.json() : []
  const merchantOffers: any[] = offersRes.ok ? await offersRes.json() : []

  const totalTrades = trades.length
  const completed = trades.filter(t => t.status === 'completed').length
  const completionRate = totalTrades > 0 ? Math.round((completed / totalTrades) * 100) : 0

  const releaseTimes = trades
    .filter(t => t.seller_id === userId && t.payment_sent_at && t.released_at)
    .map(t => (new Date(t.released_at).getTime() - new Date(t.payment_sent_at).getTime()) / 1000)
  const avgReleaseSeconds = releaseTimes.length > 0 ? Math.round(releaseTimes.reduce((s, v) => s + v, 0) / releaseTimes.length) : null

  const accountAgeDays = users[0]?.created_at
    ? Math.floor((Date.now() - new Date(users[0].created_at).getTime()) / 86400000)
    : 0

  return {
    totalTrades, completionRate, avgReleaseSeconds,
    isVerifiedMerchant: merchantOffers.length > 0,
    accountAgeDays,
  }
}

export function formatReleaseTime(seconds: number | null): string {
  if (seconds === null) return 'No data yet'
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`
  return `${Math.round(seconds / 3600)}h`
}

// notifyP2P (and its call sites) removed entirely on 2026-09-21 - this
// comment used to explain why it was "left in place (harmless)" despite
// being superseded by the server-side p2p_notify_trade_event trigger (see
// supabase/migrations/20260730160000_p2p_notifications_system.sql) +
// lib/p2pNotifications.ts, which deliver these same events for BOTH
// parties, cross-device, including while offline. This function only ever
// fired for the CURRENT browser session, and only when that session's
// logged-in user happened to equal the target userId - never true in real
// two-different-people trading, so every call was already a no-op in
// production. All 10 call sites have now been removed (each replaced with
// a comment pointing at the specific trigger case that already covers it);
// this was the last piece, with nothing left calling it.

export async function adminFetchAllActiveTrades(): Promise<P2PTrade[]> {
  const res = await fetch(
    `${SUPA_URL}/rest/v1/p2p_trades?status=in.(awaiting_seller_confirmation,waiting_for_buyer,payment_sent)&order=created_at.desc&limit=200`,
    { headers: await authHeaders() },
  )
  if (!res.ok) return []
  const rows = await res.json()
  return (rows as any[]).map(tradeFromRow)
}

/** Live updates for the admin Trades panel - mirrors subscribeToAllOffers's own reasoning; no per-user filter, since this view is every active trade regardless of who's on it. */
export function subscribeToAllTrades(onChange: (trade: P2PTrade) => void): () => void {
  return subscribeWithRetry(adminDb, 'p2p-admin-trades', channel =>
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'p2p_trades' },
      (payload: any) => onChange(tradeFromRow(payload.new ?? payload.old))))
}

/**
 * ROOT-CAUSE FIX: this used to sign with whatever wallet is logged into
 * this dashboard's own MeshPort session (useAuthStore) - via
 * freezeTradeOnChainBestEffort/unfreezeTradeOnChainBestEffort, best-effort
 * and silent about failing. That's the correct signer for a regular
 * buyer/seller opening their own dispute (see openDispute, which still
 * uses those helpers) - but for the ADMIN CONSOLE it was always the wrong
 * signer: Pauser is a genuinely separate role/wallet from whoever is
 * logged into this dashboard (see the contract's own file header on
 * separation of duties), so this call silently failed on-chain almost
 * every time, with only the DB flag actually doing anything. Fixed by
 * signing through the browser's injected wallet instead, same pattern as
 * adminFreezeDisputeViaWallet/adminFreezeOfferViaWallet below - and,
 * unlike the best-effort version, this surfaces a real success/failure
 * message instead of swallowing the on-chain result.
 */
export async function adminFreezeTradeViaWallet(tradeId: string, frozen: boolean): Promise<{ success: boolean; message: string }> {
  await updateTradeStatus(tradeId, { admin_frozen: frozen })
  try {
    const { freezeTradeOnChainViaWallet, unfreezeTradeOnChainViaWallet } = await import('./p2pEscrowContract')
    if (frozen) await freezeTradeOnChainViaWallet(tradeId)
    else await unfreezeTradeOnChainViaWallet(tradeId)
    return { success: true, message: frozen ? 'Trade frozen.' : 'Trade unfrozen.' }
  } catch (e: any) {
    // The DB flag above still applies regardless (every UI/API path in
    // this app already gates on it) - but be honest that the on-chain
    // mirror failed, rather than reporting a silent success.
    return { success: false, message: e?.shortMessage || e?.message || 'Trade flag updated, but the on-chain freeze failed - check that your connected wallet holds the Pauser role.' }
  }
}

/**
 * GAP FIX: freezeOffer()/unfreezeOffer() have existed on the contract
 * since P2PMeshportEscrowV3 shipped, but nothing in this app ever called
 * them - P2PAdminPage only exposed trade-level Freeze, never offer-level.
 * A Pauser reviewing a suspicious SELL offer (e.g. before a ban clears)
 * had no way to block new trades against it short of the blunt "pause the
 * entire escrow contract for everyone" button. This is the offer-level
 * equivalent of adminFreezeTradeViaWallet above - same signing pattern
 * (connected browser wallet, not this dashboard's own session key) and
 * same reasoning (Pauser is a genuinely separate wallet). Unlike trade
 * freeze there's no DB column to mirror this onto (p2p_offers has no
 * admin_frozen field) - the on-chain call IS the whole action.
 */
/**
 * ROOT-CAUSE FIX: this used to sign with this dashboard's own MeshPort
 * session key (useAuthStore) - same mismatch as adminFreezeTradeViaWallet
 * above: Pauser is a genuinely separate wallet from whoever is logged
 * into this dashboard, so this reverted on-chain almost every time in
 * practice. Now signs through the browser's injected wallet instead.
 */
export async function adminFreezeOfferViaWallet(offer: P2POffer, frozen: boolean): Promise<{ success: boolean; message: string }> {
  try {
    const { isEscrowContractDeployed, freezeOfferOnChainViaWallet, unfreezeOfferOnChainViaWallet } = await import('./p2pEscrowContract')
    if (!isEscrowContractDeployed()) return { success: false, message: 'No escrow contract configured.' }
    if (frozen) await freezeOfferOnChainViaWallet(offer.id, offer.walletAddress)
    else await unfreezeOfferOnChainViaWallet(offer.id, offer.walletAddress)
    return { success: true, message: frozen ? 'Offer frozen - new deposits and trades against it are blocked.' : 'Offer unfrozen.' }
  } catch (e: any) {
    return { success: false, message: e?.shortMessage || e?.message || 'Could not update this offer’s freeze state - make sure your connected wallet holds the Pauser role.' }
  }
}

/** Read-only - is this offer currently frozen on-chain? Used by the admin console to show accurate Freeze/Unfreeze state instead of guessing from the last click. Returns false for anything not a sell offer (nothing was ever escrowed for a buy offer to freeze). */
export async function adminFetchOfferFrozen(offer: P2POffer): Promise<boolean> {
  if (offer.offerType !== 'sell') return false
  try {
    const { isEscrowContractDeployed, getOfferFrozenOnChain } = await import('./p2pEscrowContract')
    if (!isEscrowContractDeployed()) return false
    return (await getOfferFrozenOnChain(offer.id, offer.walletAddress)) ?? false
  } catch {
    return false
  }
}

/**
 * Admin override for the manual "Cancel Trade" console action. Subject to
 * the same counterparty-fulfilled protection as everyone else UNLESS the
 * trade is already flagged for review (frozen, or has an open dispute) -
 * that's the signal an admin is actively investigating rather than
 * short-circuiting a trade the counterparty already did their part on.
 * To force-cancel a fulfilled trade, freeze it first (Freeze button) or
 * open/await a dispute, then cancel - same two-step pattern as any other
 * admin override in this codebase. Dispute-driven cancellations should
 * normally go through adminResolveDispute instead, which records the
 * resolution properly.
 */
export async function adminCancelTrade(trade: P2PTrade, note: string): Promise<{ success: boolean; message: string }> {
  const counterpartyFulfilled = trade.status === 'payment_sent' || trade.offerType === 'buy'
  if (counterpartyFulfilled && !trade.adminFrozen && trade.disputeStatus !== 'open') {
    return { success: false, message: 'Freeze this trade or open a dispute before cancelling - the counterparty has already fulfilled their obligation.' }
  }
  // Same double-fire guard as everywhere else that touches escrow: claim
  // the cancellation atomically first so two overlapping calls (double
  // click, retried request) can't both pass and both trigger
  // escrowProvider.refund().
  const claimed = await updateTradeStatusIf(trade.id, [trade.status], { status: 'cancelled', cancel_reason: 'Cancelled by admin', admin_note: note })
  if (!claimed) {
    return { success: false, message: 'This trade has already moved past a cancellable state.' }
  }
  await unlockOffer(trade.offerId, trade.id, trade.amountUsdc)
  const refundResult = await escrowProvider.refund(trade).catch(() => null)
  if (refundResult?.success && trade.offerType === 'buy') {
    await saveP2PActivity({
      walletAddress: trade.sellerWallet, userId: trade.sellerId, txHash: refundResult.txHash,
      activityType: 'p2p_refund', amount: trade.amountUsdc, status: 'completed',
      metadata: { tradeId: trade.id, kind: 'admin_cancelled' },
    })
  }
  await sendTradeMessage(trade.id, 'system', 'Trade cancelled by admin.', true)
  return { success: true, message: 'Trade cancelled.' }
}

export async function adminResolveDispute(trade: P2PTrade, resolution: 'resolved_buyer' | 'resolved_seller', note: string): Promise<{ success: boolean; message: string }> {
  // Same double-fire hazard as releaseTrade(): claim the resolution
  // atomically - only succeeds while dispute_status is still 'open' at
  // write time - BEFORE calling escrowProvider. Without this, a
  // double-click on "Favor Buyer (Release)"/"Favor Seller" (or a retried
  // request) could each pass a stale check and each move funds. This claim
  // is also the actual mechanism behind "only an admin may resolve a
  // dispute": once it succeeds, dispute_status is no longer 'open', so the
  // DB-level p2p_enforce_dispute_lock trigger closes the window immediately
  // - there is no gap where a second resolution (by this admin or anyone
  // else) can slip through.
  const claimed = await updateTradeIf(trade.id, 'dispute_status', 'open', { dispute_status: resolution, admin_note: note, admin_frozen: false })
  if (!claimed) {
    return { success: false, message: 'This dispute has already been resolved.' }
  }

  if (resolution === 'resolved_buyer') {
    // Unfreeze on-chain BEFORE releasing - release() itself checks
    // tradeFrozen and would revert otherwise, since dispute-open already
    // froze this trade on-chain (see freezeTradeOnChainBestEffort).
    await unfreezeTradeOnChainBestEffort(trade.id)
    const result = await escrowProvider.release(trade)
    if (result.success) {
      await updateTradeStatus(trade.id, { status: 'completed', released_at: new Date().toISOString(), completed_at: new Date().toISOString(), tx_hash: result.txHash ?? null })
      await unlockOffer(trade.offerId, trade.id, trade.amountUsdc)
      await retireOfferIfDepleted(trade.offerId)
      await saveP2PActivity({
        walletAddress: trade.buyerWallet, userId: trade.buyerId, txHash: result.txHash,
        activityType: 'p2p_purchase', amount: trade.amountUsdc, status: 'completed',
        metadata: { tradeId: trade.id, offerId: trade.offerId, kind: 'dispute_resolved_buyer' },
      })
    } else {
      // Escrow release failed after we already claimed the resolution -
      // reopen the dispute (re-frozen) so an admin can retry, rather than
      // leaving the trade permanently stuck "resolved" with no funds ever
      // actually sent to the buyer.
      await updateTradeStatus(trade.id, { dispute_status: 'open', admin_frozen: true })
      await freezeTradeOnChainBestEffort(trade.id)
      await sendTradeMessage(trade.id, 'system', `Dispute resolution failed - release did not complete: ${result.message}`, true)
      return { success: false, message: result.message }
    }
  } else {
    await unfreezeTradeOnChainBestEffort(trade.id)
    await updateTradeStatus(trade.id, { status: 'cancelled', cancel_reason: 'Dispute resolved in seller\u2019s favor' })
    await unlockOffer(trade.offerId, trade.id, trade.amountUsdc)
    const refundResult = await escrowProvider.refund(trade).catch(() => null)
    if (refundResult?.success && trade.offerType === 'buy') {
      await saveP2PActivity({
        walletAddress: trade.sellerWallet, userId: trade.sellerId, txHash: refundResult.txHash,
        activityType: 'p2p_refund', amount: trade.amountUsdc, status: 'completed',
        metadata: { tradeId: trade.id, kind: 'dispute_resolved_seller' },
      })
    }
  }
  await sendTradeMessage(trade.id, 'system', `Dispute resolved by admin: ${note}`, true)
  return { success: true, message: 'Dispute resolved.' }
}
// ^ SECURITY BUG (found + fixed with the functions below): the release
// branch above calls escrowProvider.release(trade), which signs with
// WHATEVER wallet is logged into the admin dashboard session
// (useAuthStore). On the deployed P2PMeshportEscrowV3 contract,
// release(tradeKey) requires msg.sender == the trade's actual SELLER - the
// dashboard admin essentially never is that seller, so this call reverts
// on-chain with "only the trade's seller can release it" every time a real
// V2 contract is configured. This function is left in place only for the
// no-escrow-contract-configured fallback path (HonorSystemFallbackEscrowProvider,
// which has no on-chain signer restriction) - do NOT wire new UI to this
// function. Use adminInvestigateDisputeViaWallet() + adminExecuteDisputeResolutionViaWallet()
// below instead, which correctly go through the real on-chain
// Pauser -> Investigator -> Admin flow with genuine role separation.

/**
 * Step 0 of the on-chain dispute flow (PAUSER tier) - was previously only
 * ever a passive instruction ("Freeze this trade first, using the toggle
 * in the trade list") pointing at a DIFFERENT control that signs with the
 * dashboard session's own key, not a connected wallet. That meant there
 * was no way to require the Pauser to actually record WHY they're
 * escalating a dispute before investigate()/adminResolve() become
 * reachable. This is the wallet-signed equivalent (mirrors
 * adminInvestigateDisputeViaWallet/adminExecuteDisputeResolutionViaWallet
 * below) - requires a real reason, and records it as a system message so
 * the Investigator and Admin both see WHY this trade was escalated before
 * they act on it, not just that it happened.
 */
export async function adminFreezeDisputeViaWallet(trade: P2PTrade, reason: string): Promise<{ success: boolean; message: string }> {
  if (!reason.trim()) return { success: false, message: 'Enter a reason before freezing and forwarding to the Investigator.' }
  try {
    const { freezeTradeOnChainViaWallet } = await import('./p2pEscrowContract')
    await freezeTradeOnChainViaWallet(trade.id)
    await updateTradeStatus(trade.id, { admin_frozen: true })
    await sendTradeMessage(trade.id, 'system', `Pauser reviewed this dispute and forwarded it to an Investigator. Reason: ${reason.trim()}`, true)
    return { success: true, message: 'Frozen and forwarded to an Investigator - a DIFFERENT wallet must now investigate.' }
  } catch (e: any) {
    return { success: false, message: e?.shortMessage || e?.message || 'Freeze failed - check that your connected wallet holds the Pauser role.' }
  }
}

/**
 * Step 1 of the on-chain dispute flow (INVESTIGATOR tier). Trade must
 * already be Frozen (see adminFreezeDisputeViaWallet above). Signs through
 * the browser's injected wallet - must be a DIFFERENT address from
 * whoever froze this specific trade, or the contract itself rejects it
 * (per-dispute independence, enforced on-chain, not just here). Records a
 * recommendation only; moves no funds.
 */
export async function adminInvestigateDisputeViaWallet(trade: P2PTrade, approveRelease: boolean, reason: string): Promise<{ success: boolean; message: string }> {
  if (!reason.trim()) return { success: false, message: 'Enter a reason before forwarding this to Admin.' }
  try {
    const { investigateTradeOnChainViaWallet } = await import('./p2pEscrowContract')
    await investigateTradeOnChainViaWallet(trade.id, approveRelease)
    await sendTradeMessage(trade.id, 'system', `Investigator reviewed this dispute and forwarded it to an Admin, recommending ${approveRelease ? 'release to buyer' : 'refund to seller'}. Reason: ${reason.trim()}`, true)
    return { success: true, message: `Investigation recorded: recommend ${approveRelease ? 'release to buyer' : 'refund to seller'}. An Admin (a THIRD, different wallet) can now execute this.` }
  } catch (e: any) {
    return { success: false, message: e?.shortMessage || e?.message || 'Investigation failed - check that your connected wallet holds the Investigator role and is different from whoever froze this trade.' }
  }
}

/**
 * Lets whoever is running the admin console speak directly in a trade's
 * chat - e.g. asking either party for proof of payment during a dispute.
 * Sent as a system-style message (senderId 'admin', distinct from the
 * plain 'system' used for audit-log lines like "Dispute opened: ...")
 * so both the admin console and the buyer/seller-facing chat can render
 * it as a clearly-labeled Admin message rather than confusing it with an
 * automated log line or misattributing it to the other party.
 */
export async function sendAdminTradeMessage(tradeId: string, content: string): Promise<void> {
  const trimmed = content.trim()
  if (!trimmed) return
  await sendTradeMessage(tradeId, 'admin', trimmed, true)
}

/**
 * Step 2 (final) of the correct on-chain dispute resolution (Admin tier).
 * Trade must already be Investigated. Signs through the browser's
 * injected wallet - must be a DIFFERENT address from both whoever froze
 * AND whoever investigated this specific trade (enforced on-chain).
 * Moves funds using ONLY the trade's stored buyer/amount/outcome - this
 * function cannot choose a recipient or amount, it only triggers the
 * already-recorded resolution. DB state is synced from the CONFIRMED
 * on-chain result afterward, via syncDisputeResolutionFromChain - never
 * written speculatively before the chain confirms it.
 */
export async function adminExecuteDisputeResolutionViaWallet(trade: P2PTrade, note?: string): Promise<{ success: boolean; message: string }> {
  try {
    const { adminResolveTradeOnChainViaWallet } = await import('./p2pEscrowContract')
    const txHash = await adminResolveTradeOnChainViaWallet(trade.id)
    return await syncDisputeResolutionFromChain(trade, txHash, note)
  } catch (e: any) {
    return { success: false, message: e?.shortMessage || e?.message || 'Resolution failed - check that your connected wallet holds the Admin role and is different from whoever froze/investigated this trade.' }
  }
}

/**
 * Reads the trade's ACTUAL on-chain state and syncs the DB to match - the
 * only place dispute_status/trade status get set to a resolved value as a
 * result of the new on-chain flow. Deliberately re-reads from the chain
 * rather than trusting the caller's belief that the transaction succeeded,
 * so the DB can never claim a resolution the chain doesn't actually show.
 */
export async function syncDisputeResolutionFromChain(trade: P2PTrade, txHash?: string, note?: string): Promise<{ success: boolean; message: string }> {
  const { getTradeOnChain } = await import('./p2pEscrowContract')
  const onChain = await getTradeOnChain(trade.id)
  if (!onChain) return { success: false, message: 'Resolved on-chain, but could not re-read the trade\u2019s state to confirm - check the block explorer and sync manually if needed.' }

  if (onChain.state === 'Released') {
    const claimed = await updateTradeIf(trade.id, 'dispute_status', 'open', {
      dispute_status: 'resolved_buyer', status: 'completed',
      released_at: new Date().toISOString(), completed_at: new Date().toISOString(),
      tx_hash: txHash ?? null, admin_frozen: false,
    })
    if (claimed) {
      await unlockOffer(trade.offerId, trade.id, trade.amountUsdc)
      await retireOfferIfDepleted(trade.offerId)
      await saveP2PActivity({
        walletAddress: trade.buyerWallet, userId: trade.buyerId, txHash,
        activityType: 'p2p_purchase', amount: trade.amountUsdc, status: 'completed',
        metadata: { tradeId: trade.id, offerId: trade.offerId, kind: 'dispute_resolved_buyer' },
      })
      await sendTradeMessage(trade.id, 'system', `Dispute resolved on-chain: released to buyer.${note?.trim() ? ` Admin note: ${note.trim()}` : ''}`, true)
    }
    return { success: true, message: 'Confirmed on-chain: released to buyer.' }
  }

  if (onChain.state === 'Refunded') {
    const claimed = await updateTradeIf(trade.id, 'dispute_status', 'open', {
      dispute_status: 'resolved_seller', status: 'cancelled',
      cancel_reason: 'Dispute resolved in seller\u2019s favor (on-chain)', admin_frozen: false,
    })
    if (claimed) {
      await unlockOffer(trade.offerId, trade.id, trade.amountUsdc)
      if (trade.offerType === 'buy') {
        await saveP2PActivity({
          walletAddress: trade.sellerWallet, userId: trade.sellerId, txHash,
          activityType: 'p2p_refund', amount: trade.amountUsdc, status: 'completed',
          metadata: { tradeId: trade.id, kind: 'dispute_resolved_seller' },
        })
      }
      await sendTradeMessage(trade.id, 'system', `Dispute resolved on-chain: refunded to seller.${note?.trim() ? ` Admin note: ${note.trim()}` : ''}`, true)
    }
    return { success: true, message: 'Confirmed on-chain: refunded to seller.' }
  }

  return { success: false, message: `Trade is not yet resolved on-chain (state: ${onChain.state}) - the resolution transaction may still be pending.` }
}

/**
 * Emergency stop for the whole escrow contract - blocks new deposits,
 * releases, and withdrawals contract-wide until unpaused.
 *
 * ROOT-CAUSE FIX: this used to sign with this dashboard's own MeshPort
 * session key (useAuthStore) - but pause()/unpause() are Pauser-only
 * on-chain (onlyPauser, NOT admin - see pauseEscrowViaWallet's own
 * comment in p2pEscrowContract.ts), and Pauser is a genuinely separate
 * wallet from whoever is logged into this dashboard. That mismatch is
 * exactly what the old "session's wallet isn't a Pauser" banner used to
 * warn about instead of fixing - this signs through the browser's
 * injected wallet instead, same as every other Pauser/Investigator/Admin
 * action in this console.
 */
export async function adminPauseEscrowViaWallet(): Promise<{ success: boolean; message: string }> {
  try {
    const { isEscrowContractDeployed, pauseEscrowViaWallet } = await import('./p2pEscrowContract')
    if (!isEscrowContractDeployed()) return { success: false, message: 'No escrow contract configured.' }
    await pauseEscrowViaWallet()
    return { success: true, message: 'Escrow contract paused - deposits, releases, and withdrawals are blocked until unpaused.' }
  } catch (e: any) {
    return { success: false, message: e?.shortMessage || e?.message || 'Could not pause the escrow contract - make sure your connected wallet holds the Pauser role.' }
  }
}

export async function adminUnpauseEscrowViaWallet(): Promise<{ success: boolean; message: string }> {
  try {
    const { isEscrowContractDeployed, unpauseEscrowViaWallet } = await import('./p2pEscrowContract')
    if (!isEscrowContractDeployed()) return { success: false, message: 'No escrow contract configured.' }
    await unpauseEscrowViaWallet()
    return { success: true, message: 'Escrow contract unpaused.' }
  } catch (e: any) {
    return { success: false, message: e?.shortMessage || e?.message || 'Could not unpause the escrow contract - make sure your connected wallet holds the Pauser role.' }
  }
}

export async function adminFetchEscrowPaused(): Promise<boolean> {
  try {
    const { isEscrowPaused } = await import('./p2pEscrowContract')
    return await isEscrowPaused()
  } catch {
    return false
  }
}

/**
 * The contract's ADMIN wallet - the only one that can run adminResolve()
 * (carry out an investigated dispute). pause()/unpause() and every freeze
 * are PAUSER actions (contracts/P2PMeshportEscrowV3.sol), not admin ones.
 */
export async function adminFetchEscrowAdminAddress(): Promise<string | null> {
  try {
    const { getEscrowAdminAddress } = await import('./p2pEscrowContract')
    return await getEscrowAdminAddress()
  } catch {
    return null
  }
}

/**
 * P2PMeshportEscrow only - whether the given wallet currently has
 * PAUSER-level access (pause/unpause, freeze/unfreeze), separate from
 * full fund-moving ADMIN access. Always false against the old
 * single-admin P2PEscrow contract (no such concept there), which is the
 * correct fallback - P2PAdminPage.tsx falls back to the plain admin-match
 * check in that case.
 */
export async function adminFetchIsPauser(walletAddress: string): Promise<boolean> {
  try {
    const { checkIsPauser } = await import('./p2pEscrowContract')
    return await checkIsPauser(walletAddress)
  } catch {
    return false
  }
}

export async function adminBanUser(userId: string, reason: string, bannedBy: string): Promise<void> {
  await fetch(`${SUPA_URL}/rest/v1/p2p_banned_users`, {
    method: 'POST',
    headers: { ...(await authHeaders()), 'Content-Type': 'application/json', 'Prefer': 'return=minimal' },
    body: JSON.stringify({ user_id: userId, reason, banned_by: bannedBy }),
  })
}

export async function adminUnbanUser(userId: string): Promise<void> {
  await fetch(`${SUPA_URL}/rest/v1/p2p_banned_users?user_id=eq.${encodeURIComponent(userId)}`, {
    method: 'DELETE', headers: await authHeaders(),
  })
}

// ── Saved payment accounts (pay-to details) ─────────────────────────────
// Private: only the owner reads them (RLS). The other party of a live trade
// sees the ONE account chosen for that trade through fetchTradePayTo().
export interface P2PPaymentMethod {
  id: string
  method: string           // 'UPI', 'IMPS', 'Bank Transfer', ...
  holderName: string
  details: Record<string, string> // e.g. { upi_id } or { account, ifsc, bank }
}

/** Display line for an account, e.g. "Ravi Kumar · ravi@okaxis" (masks long account numbers). */
export function paymentMethodSummary(m: Pick<P2PPaymentMethod, 'holderName' | 'details'>, mask = true): string {
  const d = m.details ?? {}
  const acct = d.account ? (mask && d.account.length > 4 ? `••${d.account.slice(-4)}` : d.account) : ''
  return [m.holderName, d.upi_id, d.pix_key, d.payid, d.bank, acct, d.ifsc ? `${d.code_label || 'IFSC'} ${d.ifsc}` : '', d.sort_code ? `Sort code ${d.sort_code}` : '', d.clabe ? `CLABE ${d.clabe}` : '', d.iban, d.email, d.phone].filter(Boolean).join(' · ')
}

const pmFromRow = (r: any): P2PPaymentMethod => ({ id: r.id, method: r.method, holderName: r.holder_name, details: r.details ?? {} })

export async function fetchMyPaymentMethods(userId: string): Promise<P2PPaymentMethod[]> {
  const { data, error } = await supabase.from('p2p_payment_methods').select('id,method,holder_name,details')
    .eq('user_id', userId).is('deleted_at', null).order('created_at', { ascending: true })
  if (error) return []
  return (data ?? []).map(pmFromRow)
}

export async function savePaymentMethod(userId: string, m: { id?: string; method: string; holderName: string; details: Record<string, string> }): Promise<{ method: P2PPaymentMethod | null; error?: string }> {
  const method = m.method.trim(), holderName = m.holderName.trim()
  if (!method || !holderName) return { method: null, error: 'Enter the method and the account holder name.' }
  const details = Object.fromEntries(Object.entries(m.details).map(([k, v]) => [k, String(v ?? '').trim()]).filter(([, v]) => v))
  if (Object.keys(details).length === 0) return { method: null, error: 'Enter the account details buyers pay to.' }
  const row = { user_id: userId, method, holder_name: holderName, details, updated_at: new Date().toISOString() }
  const q = m.id
    ? supabase.from('p2p_payment_methods').update(row).eq('id', m.id).eq('user_id', userId).select('id,method,holder_name,details').single()
    : supabase.from('p2p_payment_methods').insert(row).select('id,method,holder_name,details').single()
  const { data, error } = await q
  if (error || !data) return { method: null, error: 'Could not save this payment method - please try again.' }
  return { method: pmFromRow(data) }
}

/** Soft delete - a live trade that points at it keeps showing it. */
export async function deletePaymentMethod(userId: string, id: string): Promise<boolean> {
  const { error } = await supabase.from('p2p_payment_methods').update({ deleted_at: new Date().toISOString() }).eq('id', id).eq('user_id', userId)
  return !error
}

/** Where the buyer sends fiat for this trade (buyer/seller of the trade only). */
export async function fetchTradePayTo(tradeId: string): Promise<{ method: string; holderName: string; details: Record<string, string> } | null> {
  const { data, error } = await supabase.rpc('p2p_trade_pay_to', { p_trade_id: tradeId })
  const row = Array.isArray(data) ? data[0] : data
  if (error || !row) return null
  return { method: row.method, holderName: row.holder_name, details: row.details ?? {} }
}

// ── Live FX (floating prices) ───────────────────────────────────────────
// p2p_fx_rates is refreshed by the database every 15 minutes; the database
// also prices every new trade from it, so this is display only.
export async function fetchFxRates(currencies: string[]): Promise<Record<string, { rate: number; updatedAt: string }>> {
  const list = [...new Set(currencies.map(c => c.toUpperCase()))]
  if (!list.length) return {}
  const { data } = await supabase.from('p2p_fx_rates').select('currency,usd_rate,updated_at').in('currency', list)
  return Object.fromEntries((data ?? []).map((r: any) => [r.currency, { rate: Number(r.usd_rate), updatedAt: r.updated_at }]))
}

/** The price a new order on this ad gets now - same rule as the database's p2p_offer_live_price. */
export function offerLivePrice(offer: Pick<P2POffer, 'priceType' | 'floatMarginPct' | 'pricePerUsdc' | 'currency'>, rates: Record<string, { rate: number }>): number | null {
  if (offer.priceType !== 'floating') return offer.pricePerUsdc
  const r = rates[offer.currency.toUpperCase()]?.rate
  if (!r || offer.floatMarginPct === undefined) return null
  return Math.round(r * (1 + offer.floatMarginPct / 100) * 100) / 100
}

// ── Merchant stats for the market list ──────────────────────────────────
export interface MerchantStats { orders: number; completionPct: number | null; avgReleaseSeconds: number | null }
export async function fetchMerchantStats(userIds: string[]): Promise<Map<string, MerchantStats>> {
  const ids = [...new Set(userIds)].filter(Boolean)
  const out = new Map<string, MerchantStats>()
  if (!ids.length) return out
  const { data } = await supabase.rpc('p2p_merchant_stats', { p_user_ids: ids })
  for (const r of (data ?? []) as any[]) {
    out.set(r.user_id, {
      orders: Number(r.orders ?? 0),
      completionPct: r.completion_pct != null ? Number(r.completion_pct) : null,
      avgReleaseSeconds: r.avg_release_seconds != null ? Number(r.avg_release_seconds) : null,
    })
  }
  return out
}

/** The accounts a sell ad accepts, for the buyer's picker: id + method name only. */
export async function fetchOfferPaymentOptions(offerId: string): Promise<{ id: string; method: string }[]> {
  const { data, error } = await supabase.rpc('p2p_offer_payment_options', { p_offer_id: offerId })
  if (error) return []
  return ((data ?? []) as any[]).map(r => ({ id: r.id, method: r.method }))
}
