import { DESKTOP_QUERY } from '@/lib/motion'
import { PhotoFill, UserPhoto, usernameOf } from '@/components/ui/PhotoFill'
import { useUserAvatars, displayNameOf } from '@/lib/userAvatars'
import { chainLogoByName } from '@/lib/chainLogos'
import { categoryLabel } from '@/lib/businessCategories'
import { useStaggerIn } from '@/lib/staggerIn'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useState, useEffect, useRef, useCallback, useMemo, useContext } from 'react'
import { AnimatePresence } from 'framer-motion'
import { createPortal } from 'react-dom'
import { useHideOnScroll, collapseStyle } from '@/hooks/useHideOnScroll'
import {useLocation, useNavigate, useSearchParams} from 'react-router-dom'
import { RefreshCw, Loader2, X, Copy } from 'lucide-react'
import { useAuthStore, useUIStore } from '@/store'
import { getUserByUsername, getOrCreateConversation } from '@/lib/supabase'
import { useActivity } from '@/hooks/useActivity'
import { ActivityRecord, ActivityType, recoveredViaLabel, merchantRefundInfo } from '@/lib/ActivityService'
import { needsRecovery, failureReason } from '@/lib/failure'
import { moveBreakdown, moveLabels, formatFee, formatMoveAmount, type MoveBreakdown } from '@/lib/moveFees'
import { backfillP2PActivity } from '@/lib/p2pService'
import { cn, timeAgo, copyToClipboard, trimTrailingZeros } from '@/lib/utils'
import { explorerTxUrl, arcExplorerTxUrl } from '@/lib/chainExplorers'
import { backfillDeliveryHash } from '@/lib/deliveryBackfill'
import { ReceiptPopup } from '@/components/ui/ReceiptPopup'
import { TxDetailPage, type TxDetail, type TxParty } from '@/components/ui/TxDetailPage'
import { SearchField } from '@/components/ui/SearchField'
import { useMerchant, isMerchantClaim } from '@/lib/merchant'
import { receiptNumber } from '@/lib/receiptNumber'
import { getShopInfo, shopTitle, type ShopInfo } from '@/lib/shop'
import { ownAccountName } from '@/lib/ownName'
import { orderTitle, shopReceivedTitle, displayOrderNumber, type OrderKind } from '@/lib/merchantPay'
import { SkeletonCards } from '@/components/ui/Skeleton'
import { ActionIcon, type ActionIconName } from '@/components/ui/ActionIcon'
import { TokenMenu } from '@/components/ui/TokenMenu'
import { HistoryRow, HistoryIcon } from '@/components/ui/HistoryRow'
import { fetchPointHistory, rewardsUserId, rewardTaskOf } from '@/lib/rewards'
import { fetchScratchHistory, fmtUsdcMicro } from '@/lib/scratchCards'
import { pressable } from '@/lib/pressable'
import { PersonHistory, InPersonHistory, type HistoryWith } from './PersonHistory'
import { errorText } from '@/lib/errorText'
import { useBackLayer } from '@/lib/backLayers'
import { appLocale } from '@/lib/appLocale'

type ActivityTab = ActivityType | 'all' | 'p2p' | 'merchant' | 'rewards'

const FILTERS: { id: ActivityTab; label: string }[] = [
  { id: 'all',     label: 'All'       },
  { id: 'send',    label: 'Sent'      },
  { id: 'receive', label: 'Received'  },
  { id: 'swap',    label: 'Swap'      },
  { id: 'bridge',  label: 'Bring & Transfer'},
  { id: 'bulk',    label: 'Bulk'      },
  { id: 'earn',    label: 'Earn'      },
  { id: 'p2p',     label: 'P2P'       },
  { id: 'rewards', label: 'Rewards'   },
  // Approved merchants only (hidden for everyone else in the filter sheet).
  { id: 'merchant', label: 'Business' },
]

// Non-MeshPort-username senders/recipients (system-generated activity) - shown
// as-is, never given the '.arc' suffix real usernames get.
const SYSTEM_LABELS: Record<string, string> = {
  'MeshPort Reward':  'MeshPort Reward',
  'MeshPort Rewards': 'MeshPort Reward', // legacy rows, pre-rename
}

const CHAIN_LABELS: Record<string, string> = {
  Ethereum_Sepolia: 'Ethereum', Base_Sepolia: 'Base', Arbitrum_Sepolia: 'Arbitrum',
  Optimism_Sepolia: 'Optimism', Polygon_Sepolia: 'Polygon', Avalanche_Fuji: 'Avalanche',
  HyperEVM_Testnet: 'HyperEVM', Sei_Testnet: 'Sei', Sonic_Testnet: 'Sonic',
  Unichain_Sepolia: 'Unichain', World_Chain_Sepolia: 'World Chain', Arc_Testnet: 'Arc',
}

// EXPLORERS map removed - this was a fifth independently-maintained copy of
// the same chain→explorer-URL data (see MultichainTransferPage.tsx,
// MultichainPage.tsx, and src/lib/chainExplorers.ts's own header comment for
// the history of how these drifted apart and produced wrong links). Now
// imports explorerTxUrl/arcExplorerTxUrl from that single shared source.

/** "Ethereum Sepolia" → "Ethereum": short enough for a button. */
export const shortChainName = (name: string) => name.replace(/\s+(Sepolia|Testnet|Fuji|Amoy|Devnet)$/i, '').trim() || name

function chainLabel(raw?: string) {
  if (!raw) return ''
  // A chain the server couldn't name (an old record): never "Unknown" on screen.
  if (/^unknown$/i.test(raw)) return 'another network'
  if (CHAIN_LABELS[raw]) return CHAIN_LABELS[raw]
  return raw.replace('_Sepolia','').replace('_Testnet','').replace('_Fuji','').replace(/_/g,' ').trim()
}

// Shared by the mobile card (ActivityRow) and the desktop table
// (ActivityTableRow) - see this file's own header comment on
// activityDisplayFields. Picks a precision tier by magnitude so small
// amounts still show meaningful digits, then trims any trailing zeros that
// tier's toFixed() padded on (e.g. "1.00" -> "1", "0.00000100" ->
// "0.000001") so real numbers are never hidden behind zeros.
//
// BUG FIX: the small-amount precision tiers used to only apply to
// BTC/ETH-like symbols. A USDC/EURC amount like 0.000004 fell into the
// plain "else" branch (toFixed(4)), which rounds 0.000004 to "0.0000" -
// trimmed, that's "0", silently hiding a real, nonzero received amount.
// Chat-pay/dust-size transfers on this testnet can be this small for ANY
// token, so the fine-precision tiers now apply regardless of symbol; only
// the >= 0.01 tier still varies by token (USDC/EURC show 2 decimals there,
// BTC-like tokens show 4).
function formatAmt(value: number | string, symbol?: string) {
  // Metadata amounts can arrive as strings (e.g. a swap's amountOut).
  const n = Number(value)
  if (!n || !Number.isFinite(n)) return '0'
  const abs = Math.abs(n)
  const sym = (symbol || '').toLowerCase()
  const isBtcLike = sym.includes('btc') || sym.includes('eth') || sym.includes('wbtc')
  if (abs < 0.0001) return trimTrailingZeros(n.toFixed(8))
  if (abs < 0.01)   return trimTrailingZeros(n.toFixed(6))
  return trimTrailingZeros(n.toFixed(isBtcLike ? 4 : 2))
}

// Pure derivation shared by the mobile card (ActivityRow) and the desktop
// table (ActivityTableRow) - same record in, same title/subtitle/status/
// amount fields out, so the two render paths can never drift apart.
// Exported so other surfaces showing the same records (currently:
// HomePage's desktop "Recent Activity" panel) can reuse the exact same
// title/subtitle wording - including self-transfer "Self" labeling, the
// chain-aware Bring from/Transfer to text, and the P2P Sell Order
// Cancelled rename - instead of drifting from a second, hand-copied
// implementation. Nothing about this changes the row/table rendering
// itself, only makes the derivation reusable.
// ── Dedup + deterministic sort for the Activity list ────────────────────────
// Lifted out to a pure, exported function for the same reason
// useActivity.ts's mergeOnchainIntoRecords was: testable without mounting a
// component, and the merge/dedup/order semantics get the same scrutiny as
// any other correctness-critical logic here.
export function dedupeAndSortActivityRecords(records: ActivityRecord[]): ActivityRecord[] {
  const seen = new Set<string>()
  const base = records.filter(r => {
    // BUG FIX (2026-09-02): a self-bulk-payout (you're one of your own
    // batch's recipients) writes TWO rows under the SAME activityType
    // ('bulk') and the SAME on-chain hash - a sent-summary row and a
    // received-leg row, distinguished only by metadata.direction (see
    // Activity.bulk()/bulkReceived()'s bulk_/bulkrecv_ prefix comment;
    // the client-facing `txHash` here is the STRIPPED, unprefixed hash -
    // see ActivityService.ts's stripHashPrefix - so both legs collapse to
    // the identical `bulk:0x...` string). Every other type-pair (send vs
    // receive, p2p_purchase vs p2p_refund, etc.) already has a different
    // activityType per leg, so this collision is unique to bulk
    // self-payouts - this was silently dropping one of the two rows from
    // history, intermittently, depending on array order. Including
    // direction in the key (when present) keeps both legs distinct
    // without changing dedup behavior for every other type, which never
    // sets a conflicting direction on two same-typed rows sharing a hash.
    const direction = (r as any).metadata?.direction
    const k = r.txHash ? `${r.activityType}:${r.txHash}:${direction || ''}` : r.id
    if (!k || seen.has(k)) return false
    seen.add(k); return true
  })

  // A recovery's money landing on Arc can also have been logged on its own
  // (a scanner's "claim" or "External deposit" for the same mint). The
  // recovery row already shows it - drop the second one.
  const landed = new Set<string>()
  for (const r of base) {
    const m: any = (r as any).metadata ?? {}
    if (r.activityType !== 'withdraw' || !m.ub_recovery) continue
    for (const h of [r.destinationTxHash, m.completed_tx_hash]) if (h) landed.add(String(h).toLowerCase())
  }
  const afterRecoveryFilter = landed.size === 0 ? base : base.filter(r =>
    !((r.activityType === 'claim' || r.activityType === 'receive') && r.txHash && landed.has(r.txHash.toLowerCase())))

  const swaps = afterRecoveryFilter.filter(r => r.activityType === 'swap')
  const afterSwapFilter = swaps.length === 0 ? afterRecoveryFilter : afterRecoveryFilter.filter(r => {
    if (r.activityType !== 'receive') return true
    const isSwapOutputLeg = swaps.some(s => {
      const meta: any = (s as any).metadata || {}
      const outAmount = meta.amountOut
      const outToken  = meta.tokenOut
      if (outAmount == null || !outToken) return false
      const amountClose = Math.abs((r.amount ?? 0) - outAmount) < 0.01
      const tokenMatches = (r.tokenSymbol || '').toUpperCase() === String(outToken).toUpperCase()
      const timeClose = Math.abs(new Date(r.createdAt).getTime() - new Date(s.createdAt).getTime()) < 5 * 60_000
      return amountClose && tokenMatches && timeClose
    })
    return !isSwapOutputLeg
  })

  // Sort strictly by timestamp, newest first - with a deterministic
  // tiebreaker. `createdAt` alone isn't enough: Postgres stores
  // microsecond precision but JS's `Date` truncates to milliseconds, so
  // two rows genuinely can tie at this resolution (e.g. a bulk payout's
  // sent + received legs, written back-to-back). Array.prototype.sort's
  // comparator returning 0 for a tie relies on sort stability, which is
  // guaranteed by the spec in modern engines but still leaves the ORDER
  // dependent on whatever order the array happened to be in beforehand
  // (pagination arrival order, realtime insert order, dedup filtering
  // order) rather than on anything about the records themselves - so the
  // same two rows could visibly swap position across a refresh even
  // though nothing about the underlying data changed. `id` (a UUID, but
  // still a fixed value per row) as a secondary key makes the final order
  // a pure function of the records themselves, not of how they arrived.
  return [...afterSwapFilter].sort((a, b) => {
    const t = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    if (t !== 0) return t
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
  })
}

const SWAP_FAILED_FALLBACK = "The swap didn't go through - nothing was swapped."

// Failed P2P escrow steps (metadata.kind from lib/p2pProviders.ts).
const P2P_FAILED_TITLES: Record<string, string> = {
  deposit_offer_failed: 'P2P escrow deposit',
  deposit_trade_failed: 'P2P escrow deposit',
  register_trade_failed: 'P2P trade start',
  release_failed: 'P2P release',
  refund_failed: 'P2P refund',
}

// Business → Pay staff sends a batch tagged 'payroll' (lib/batchPay): it reads
// as paying staff, never as a bulk payment.
const isPayroll = (m: any) => m?.kind === 'payroll'
// A salary or advance received from a business (record_salary_payment, 29 Nov)
// reads as Salary / Advance; other payroll received as a staff payment.
const bulkWord = (m: any) => isPayroll(m)
  ? (m?.direction === 'received' ? (m?.salaryKind === 'salary' ? 'Salary' : m?.salaryKind === 'advance' ? 'Advance' : 'Staff payment') : 'Paid staff')
  : 'Bulk Payment'
/** A salary's days ("Present 5 · Half 1 · Off 1") from its slip summary. */
const salaryDays = (sum: any): string => {
  if (!sum || typeof sum !== 'object') return ''
  const n = (k: string) => Number(sum[k]) || 0
  return [['present', 'Present'], ['half', 'Half'], ['leave', 'Leave'], ['off', 'Off'], ['absent', 'Absent']]
    .filter(([k]) => n(k) > 0).map(([k, label]) => `${label} ${n(k)}`).join(' · ')
}
/** "29 Nov – 5 Dec" for a salary period. */
const salaryPeriod = (m: any): string => {
  if (!m?.periodFrom || !m?.periodTo) return ''
  const f = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return f(m.periodFrom) + ' – ' + f(m.periodTo)
}
// Selling USDC into a buyer's rupee ad is a cash out to the bank (Business →
// Cash out, or the same trade from P2P): lib/p2pService tags those rows.
const cashOutTitle = (type: string, m: any) => !m?.cashOut ? null
  : type === 'p2p_sell_order' ? 'Cash out to bank' : type === 'p2p_refund' ? 'Cash out cancelled' : null

/** Earn rows: "Earn deposit" / "Earn withdrawal", and the vault's name. */
export const earnTitle = (md: any) => md?.direction === 'out' ? 'Earn withdrawal' : 'Earn deposit'
// The vault's name without Circle's network suffix ("MockMorphoVault (Arc Testnet)" → "MockMorphoVault").
export const earnVaultName = (md: any) => typeof md?.vault_name === 'string' ? md.vault_name.replace(/\s*\((arc[^)]*)\)\s*$/i, '') : ''

export function deriveActivityRow(record: ActivityRecord) {
  const { activityType: type, status, sourceChain, destinationChain, createdAt, amount, tokenSymbol } = record
  const metadata: any = (record as any).metadata || {}

  const isClaim    = type === 'claim'
  const isTransfer = type === 'bridge'
  const isSend     = type === 'send'
  const isReceive  = type === 'receive'
  const isSwap     = type === 'swap'
  const isBulk     = type === 'bulk'
  const isBulkReceived = isBulk && metadata.direction === 'received'
  const isP2PSellOrder = type === 'p2p_sell_order'
  const isP2PRefund    = type === 'p2p_refund'
  const isP2PPurchase  = type === 'p2p_purchase'
  // Unified Balance money sent back to this wallet (Recover → "Send back to
  // my wallet") - it arrives here, so it reads as '+' like a receive.
  const isUbRefund     = type === 'withdraw' && !!metadata.ub_recovery && metadata.resolution !== 'forward'
  // Earn: into a vault ('-', like a payment) or back out of one ('+').
  const isEarn         = type === 'earn'
  const isEarnOut      = isEarn && metadata.direction === 'out'
  const isP2PCredit    = isP2PRefund || isP2PPurchase || isUbRefund || isEarnOut // all show as '+', same as a receive

  const isPending  = status === 'pending'
  const isSuccess  = status === 'completed'
  const isFailed   = status === 'failed'
  // A Transfer / Bring Funds move whose money already left: not "Failed" -
  // it's finished in Multichain Hub → Recover (lib/failure.ts).
  const isRecovery = needsRecovery(record)
  // Older failed swaps were saved without a reason - say what happened anyway.
  const reason     = isFailed ? (failureReason(record) ?? (isSwap ? SWAP_FAILED_FALLBACK : null)) : null

  const statusColor = isPending || isRecovery ? 'var(--warning-text)' : isFailed ? 'var(--danger-text)' : 'var(--success-text)'
  const statusLabel = isRecovery ? 'Needs recovery' : isPending ? 'Processing…' : isFailed ? 'Failed' : 'Completed'

  const chain = isClaim
    ? chainLabel(sourceChain)
    : isTransfer
    ? chainLabel(destinationChain || sourceChain)
    : (isSend || isReceive || isSwap || isBulk || isEarn || isP2PSellOrder || isP2PRefund || isP2PPurchase)
    ? 'Arc'
    : ''

  // Subtitle line - shows who / what
  const counterparty = (record as any).counterpartyAddress || ''
  const meta = (record as any).metadata || {}
  const counterpartyUsername = meta.toUsername || meta.fromUsername || ''

  const refund = merchantRefundInfo(record)
  const counterpartyLabel = refund ? refund.from
    : counterpartyUsername
    ? (SYSTEM_LABELS[counterpartyUsername] ?? `${counterpartyUsername.replace(/\.arc$/i, '')}.arc`)
    : counterparty
    // Any long address is shortened - a Solana one (base58, no 0x) too;
    // short names stay whole.
    ? (counterparty.length > 16 && !/\s/.test(counterparty)
        ? counterparty.slice(0, 6) + '...' + counterparty.slice(-6)
        : counterparty)
    : ''

  const swapPair = isSwap
    ? `${formatAmt(metadata.amountIn ?? amount, metadata.tokenIn || tokenSymbol)} ${metadata.tokenIn || tokenSymbol || 'USDC'} → ${formatAmt(metadata.amountOut ?? 0, metadata.tokenOut)} ${metadata.tokenOut || '?'}`
    : ''

  // Self-transfer: the counterparty IS this same wallet - a send/receive
  // pair created by paying your own username (see ActivityService.ts's own
  // comment on the send_/recv_ hash-prefix convention this relies on to
  // keep the two legs from colliding on the DB's unique index). Detected
  // purely by address equality, not by username, so it's correct even if
  // toUsername/fromUsername metadata is ever missing. Also covers a bulk
  // payout that includes the payer's own wallet as one recipient - that
  // received-leg row carries the same counterpartyAddress == walletAddress
  // shape (see Activity.bulk()/bulkReceived()'s own bulk_/bulkrecv_ prefix
  // comment for why both legs can now coexist at all).
  const isSelfTransfer = !!(
    counterparty && (record as any).walletAddress &&
    counterparty.toLowerCase() === String((record as any).walletAddress).toLowerCase()
  )

  const bulkSubtitle = isBulkReceived
    ? `from ${isSelfTransfer ? 'Self' : (isPayroll(meta) && meta.fromName ? String(meta.fromName) : counterpartyLabel || 'payer')}`
    : isBulk && isPayroll(meta)
    ? [meta.purpose, meta.recipientCount ? `${meta.recipientCount} ${meta.recipientCount === 1 ? 'person' : 'people'}` : ''].filter(Boolean).join(' · ')
    : isBulk
    ? meta.recipientCount ? `${meta.recipientCount} recipients` : meta.purpose || ''
    : ''

  // P2P subtitle: "Offer #ab12cd34" / "Trade #ab12cd34" - the short id is
  // enough to tell entries apart without needing a full counterparty
  // lookup here (the P2P History page is where the full trade detail -
  // counterparty, status, etc. - actually lives).
  const p2pRefId = meta.tradeId || meta.offerId
  const p2pSubtitle = (isP2PSellOrder || isP2PRefund || isP2PPurchase) && p2pRefId
    ? `${meta.tradeId ? 'Trade' : 'Offer'} #${String(p2pRefId).slice(0, 8)}`
    : ''

  // Merchant order payment received on Arc (tagged server-side with the order).
  // Order payments (bill / request with an order number) are never shown as a
  // plain receive / paid - merchant side "Payment received", customer side
  // "Order payment".
  // A Shop QR payment isn't an order anyone requested: no order number - the
  // business sees "Payment Received", the customer "Paid to" the shop.
  const shopPay = (isReceive || isSend) && activityOrderKind(metadata) === 'shop'
  const merchantOrder = (isReceive || isSend) && metadata.merchantOrder && !shopPay ? String(metadata.merchantOrder) : null
  // Which of the business's stores took it (merchant side).
  const orderStore = isReceive ? storeNameOf(metadata) : ''
  const subtitle = merchantOrder || shopPay ? (isSend && metadata.merchantName ? String(metadata.merchantName) : `${counterpartyLabel}${orderStore ? ` · ${orderStore}` : ''}`)
                 : isSelfTransfer && (isSend || isReceive) ? 'Self'
                 : isSend     ? counterpartyLabel
                 : isReceive  ? counterpartyLabel
                 : isSwap     ? swapPair
                 : isEarn     ? earnVaultName(metadata)
                 : isBulk     ? bulkSubtitle
                 : isClaim && metadata.auto_convert && Array.isArray(metadata.chains) ? `From ${metadata.chains.map((c: string) => c.split('_')[0]).join(', ')}`
                 : isClaim && isMerchantClaim(record as any) ? `From ${chain || 'other chain'}`
                 : isClaim    ? (chain || 'External')
                 : isTransfer ? (isSelfTransfer ? 'Self' : counterpartyLabel)
                 : (isP2PSellOrder || isP2PRefund || isP2PPurchase) ? p2pSubtitle
                 : ''

  const recoveredTitle = recoveredViaLabel(record)
  const title = isClaim && metadata.auto_convert ? (status === 'pending' ? 'Settling to Arc' : 'Settled to Arc')
              : isClaim && isMerchantClaim(record as any) ? (status === 'pending' ? 'Settling to Arc' : 'Settled to Arc')
              : merchantOrder ? paidOrderTitle(metadata, merchantOrder, isReceive, true)
              : shopPay && isReceive ? shopReceivedTitle(typeof metadata.merchantName === 'string' ? metadata.merchantName : '')
              : recoveredTitle ? recoveredTitle
              : refund ? 'Refund from'
              // A rewards claim that didn't go through (lib/rewards.ts).
              : isReceive && isFailed && metadata.receiveKind === 'reward_claim' ? 'Reward claim'
              : isSelfTransfer && isSend    ? 'Paid to'
              : isSelfTransfer && isReceive ? 'Received from'
              : isClaim    ? 'Bring from'
              : isTransfer ? 'Transfer to'
              : isSend     ? 'Paid to'
              : isReceive  ? 'Received from'
              : isSwap     ? 'Swap'
              : isEarn     ? earnTitle(meta)
              : isBulk     ? bulkWord(meta)
              : cashOutTitle(type, meta) && !(typeof meta.kind === 'string' && meta.kind.endsWith('_failed')) ? cashOutTitle(type, meta)!
              // BUG FIX: a top-up (topUpOfferEscrow) writes the same
              // p2p_sell_order activityType as the original offer, so it
              // showed the exact same "P2P Sell Order Created" title -
              // looking like a brand-new offer had been created again,
              // when it was really just added funds. metadata.kind
              // distinguishes the two (see topUpOfferEscrow's own comment).
              // A failed P2P escrow step (lib/p2pProviders.ts noteP2PFailure).
              : (isP2PSellOrder || isP2PRefund) && typeof meta.kind === 'string' && meta.kind.endsWith('_failed')
                ? (P2P_FAILED_TITLES[meta.kind] ?? 'P2P escrow')
              : isP2PSellOrder ? (meta.kind === 'offer_topped_up' ? 'Escrow Top-up' : 'P2P Sell Order Created')
              // P2P Refund covers both a cancelled sell offer and a
              // cancelled/expired buy-offer trade (see the ActivityType
              // comment at the top of this file) - labeled here as "Sell
              // Order Cancelled" per product decision, not a claim that
              // every p2p_refund row is literally a sell-order cancellation.
              : isP2PRefund    ? 'P2P Sell Order Cancelled'
              : isP2PPurchase  ? 'P2P Purchase'
              : 'Transaction'

  // Failed: nothing moved, so the amount is neither + nor - (muted, struck).
  // Money going out is plain text (black in light mode, white in dark) - not red.
  const amountColor = isRecovery ? 'var(--warning-text)' : isFailed ? 'var(--text-muted)' : (isClaim || isReceive || isBulkReceived || isP2PCredit) ? 'var(--success-text)' : 'var(--text-primary)'
  const amountPrefix = isFailed ? '' : (isClaim || isReceive || isBulkReceived || isP2PCredit) ? '+' : '-'

  return {
    metadata, amount, tokenSymbol, createdAt,
    isEarn, isClaim, isTransfer, isSend, isReceive, isSwap, isBulk, isBulkReceived, isP2PSellOrder, isP2PRefund, isP2PPurchase, isP2PCredit,
    isPending, isSuccess, isFailed, isRecovery, reason,
    statusColor, statusLabel, chain, subtitle, title, amountColor, amountPrefix, counterpartyLabel,
  }
}

// Same icons as the action buttons (Pay, Receive, Swap, P2P, Bulk Pay,
// Multichain Hub, Rewards). null: the row keeps a plain arrow.
export function activityRowIcon(record: ActivityRecord): ActionIconName | null {
  const { metadata, isEarn, isClaim, isTransfer, isSend, isReceive, isSwap, isBulk, isBulkReceived,
    isP2PSellOrder, isP2PRefund, isP2PPurchase, isP2PCredit } = deriveActivityRow(record)
  return isEarn ? 'save'
    : (isP2PSellOrder || isP2PRefund || isP2PPurchase) ? 'p2p'
    // Rewards points claimed to USDC (older rows only carry the sender name).
    : isReceive && (metadata.receiveKind === 'reward_claim' || !!SYSTEM_LABELS[metadata.fromUsername]) ? 'rewards'
    : (isClaim || isReceive || isBulkReceived || isP2PCredit) ? 'receive'
    : isSwap     ? 'swap'
    : isBulk     ? 'bulk'
    : isTransfer ? 'hub'
    : isSend     ? 'pay'
    : null
}

// ── Single row - hub style ─────────────────────────────────────────────────────
// Shared with the asset page (Home → Assets → a token), so both show the
// exact same rows - failed / pending / needs-recovery included.
/** Which order a merchant-order activity row is about (metadata set by the
 *  server on receives and by Chat Pay on sends). null: an older row that
 *  doesn't say - shown as "Paid ORD-00042". */
export function activityOrderKind(md: any): OrderKind | null {
  if (md?.merchantOrderKind === 'invoice') return 'bill'
  if (md?.merchantVia === 'shop_qr') return 'shop'
  if (md?.merchantPersonal === true) return 'request'
  if (md?.merchantPersonal === false) return 'merchant_request'
  return null
}

/**
 * Where "Pay again" goes: a Shop QR payment goes back through that shop's page
 * (/paylink/<shop>[?store=], as scanning its QR does), so it is a shop payment
 * again - not a plain payment to the shop's wallet. Anything else: Pay.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** The store's name kept on a payment (never an id). These rows are the
 *  business's own: its label for the store (merchantStoreLabel) first, then
 *  the name customers saw. */
function storeNameOf(md: Record<string, any> | null | undefined): string {
  const v = typeof md?.merchantStoreLabel === 'string' && md.merchantStoreLabel ? md.merchantStoreLabel : md?.merchantStore
  return typeof v === 'string' && !UUID_RE.test(v) ? v : ''
}
/** The shop a payment was made to, as it was named when paid - one short
 *  name for the "Received on …" tag: the store ("Sharma Jeneral Store"),
 *  else the business. The details list the store separately. */
export function shopNameOf(md: Record<string, any> | null | undefined): string {
  return storeNameOf(md) || (typeof md?.merchantName === 'string' ? md.merchantName : '')
}
export function payAgainUrl(cpName: string | null | undefined, counterparty: string | null | undefined, md: Record<string, any> | null | undefined): string {
  if (cpName && md?.merchantVia === 'shop_qr') {
    // The store's id: merchantStoreId (older rows kept the id in merchantStore,
    // which the server now fills with the store's name - only an id is usable).
    const id = [md.merchantStoreId, md.merchantStore].find(v => typeof v === 'string' && UUID_RE.test(v))
    const store = id ? `?store=${encodeURIComponent(id)}` : ''
    return `/paylink/${encodeURIComponent(cpName)}${store}`
  }
  return `/pay?to=${encodeURIComponent(cpName && counterparty ? `${cpName}|${counterparty}` : cpName || counterparty || '')}`
}
/** Payer: "Paid Bill"; receiver: "Bill Received" - no Order ID in titles. */
const paidOrderTitle = (md: any, number: string, received: boolean, short = false) => {
  const kind = activityOrderKind(md)
  if (!kind) return received ? 'Received' : 'Paid'
  return orderTitle(kind, number, received ? { received: true, short } : { paid: true, short })
}

/** Bring / Transfer out: what was sent, what landed, and the fees (once known). */
export function activityMove(record: ActivityRecord): MoveBreakdown | null {
  const md: any = record.metadata || {}
  if (record.activityType === 'bridge') {
    return moveBreakdown('transfer', { amount: record.amount, arrivedAmount: record.arrivedAmount, status: record.status,
      meshportFee: md.meshport_fee != null ? Number(md.meshport_fee) : null,
      feeOnTop: md.fee_on_top != null ? Number(md.fee_on_top) : null })
  }
  if (record.activityType === 'claim') {
    return moveBreakdown('bring', {
      amount: record.amount, arrivedAmount: record.arrivedAmount, status: record.status,
      claimedAmount: md.claimed_amount != null ? Number(md.claimed_amount) : null,
      meshportFee: md.meshport_fee != null ? Number(md.meshport_fee) : null,
    })
  }
  return null
}

/** Name for Circle's part of a move's fee: Gateway for Unified Balance, else Circle (CCTP). */
export const networkFeeLabel = (record: ActivityRecord) =>
  (record.metadata as any)?.route === 'ub' ? 'Gateway fee' : 'Circle fee'

// "Today, 11:34 AM" / "Yesterday, 9:02 PM" / "12 Dec, 11:34 AM" / "12 Dec 2025".
export function rowWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86400000)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (diff === 0) return `Today, ${time}`
  if (diff === 1) return `Yesterday, ${time}`
  if (d.getFullYear() !== now.getFullYear()) return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}, ${time}`
}

const CURRENCY_SIGN: Record<string, string> = { USDC: '$', USD: '$', EURC: '€', CIRBTC: '₿' }

/** "$1.00" style for dollar / euro coins; other tokens keep formatAmt. */
function rowMoney(value: number | string, token: string): { sign: string; text: string } {
  const sign = CURRENCY_SIGN[token.toUpperCase()] ?? ''
  const n = Math.abs(Number(value))
  // Cents for dollars and euros; cirBTC keeps its satoshi decimals ("₿0.00000353").
  if (sign && sign !== '₿' && Number.isFinite(n) && n >= 0.01) {
    return { sign, text: n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }
  }
  return { sign, text: formatAmt(Math.abs(Number(value)) || 0, token) }
}

const initialsOf = (s: string) => {
  const words = s.replace(/\.arc$/i, '').split(/[\s._-]+/).filter(Boolean)
  return ((words[0]?.[0] ?? '') + (words.length > 1 ? words[1][0] : words[0]?.[1] ?? '')).toUpperCase() || '?'
}

// Activity row (14 Dec 2026): who it was with (photo, initials or the
// chain's logo) with a small direction badge; the name in bold and
// "Received · Today, 11:34 AM" under it; the amount with its token below.
/** History rows and day headings, 7% smaller than first made (21 Dec 2026). */
export const ROW_SCALE = 0.93

export function ActivityRow({ record, onSelect, flash, inPanel, isFirst, textScale = 1, timeOnly = false }: {
  record: ActivityRecord; isFirst: boolean; isLast: boolean; onSelect: () => void
  /** The row whose details were just closed - flashes once. */
  flash?: boolean
  /** Inside a card or panel (16px sides). */
  inPanel?: boolean
  /** Text size factor. */
  textScale?: number
  /** Kept for callers: the name is always bold now. */
  boldTitle?: boolean
  /** Under a "Today" / "Yesterday" heading: the row shows just the time. */
  timeOnly?: boolean
}) {
  const {
    metadata, amount, tokenSymbol, createdAt,
    isClaim, isTransfer, isSend, isReceive, isSwap, isBulkReceived, isP2PCredit,
    isPending, isFailed, isRecovery, reason,
    statusColor, statusLabel, chain, subtitle, title, amountColor, amountPrefix,
  } = deriveActivityRow(record)
  const rowIcon = activityRowIcon(record)
  const oneLine: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
  // Everything 7% smaller than it was (21 Dec 2026): sizes go through z().
  const z = (n: number) => Math.round(n * ROW_SCALE * 10) / 10
  const fs = (n: number) => z(n) * textScale

  const incoming = isClaim || isReceive || isBulkReceived || isP2PCredit
  const settled = isClaim && /^Settl/.test(title)
  // A plain payment to / from a person: the person is the headline.
  const plainPay = (isSend && title === 'Paid to') || (isReceive && title === 'Received from')
  const rawUser: string = plainPay ? (metadata.toUsername || metadata.fromUsername || '') : ''
  const isSystem = !!SYSTEM_LABELS[rawUser]
  const user = isSystem ? null : usernameOf(rawUser)
  useUserAvatars([user]) // re-renders once the name and photo are known
  const person = plainPay && subtitle !== 'Self' && !isSystem && !!user

  const name = person ? (displayNameOf(user) || subtitle)
    : plainPay ? subtitle || title
    : isBulkReceived ? subtitle.replace(/^from /, '') || title
    : (isSend || isReceive) && subtitle ? subtitle
    : settled ? title
    : isClaim ? `From ${chain || 'other chain'}`
    : isTransfer ? `To ${chain || 'other chain'}`
    : title
  const kind = plainPay || isBulkReceived ? (incoming ? 'Received' : 'Paid')
    : (isSend || isReceive) && subtitle ? title
    : settled ? subtitle
    : isClaim || isTransfer ? 'Bridge'
    : isSwap ? `${metadata.tokenIn || tokenSymbol || 'USDC'} → ${metadata.tokenOut || '?'}`
    : subtitle
  const notDone = isPending || isFailed || isRecovery

  const chainLogo = (isClaim || isTransfer) && !settled ? chainLogoByName(chain) : null
  const tint = isPending || isRecovery ? 'color-mix(in srgb, var(--warning) 14%, transparent)'
    : isFailed ? 'color-mix(in srgb, var(--danger) 12%, transparent)'
    : incoming ? 'color-mix(in srgb, var(--success) 14%, transparent)'
    : 'color-mix(in srgb, var(--brand) 12%, transparent)'
  const iconColor = incoming ? 'var(--success-text)' : 'var(--brand-text)'
  // Badge on a photo / chain logo: which way the money went (or its state).
  const badgeColor = isPending || isRecovery ? 'var(--warning-text)' : isFailed ? 'var(--danger-text)' : iconColor

  // The amount: "+$1.00" over "USDC"; a swap shows what came in.
  const swapIn = isSwap && !isFailed
  const token = String(swapIn ? (metadata.tokenOut || '?') : (tokenSymbol || 'USDC'))
  const money = rowMoney(swapIn ? (metadata.amountOut ?? 0) : amount, token)
  const prefix = swapIn ? '+' : amountPrefix === '-' ? '−' : amountPrefix
  const color = swapIn ? 'var(--success-text)' : amountColor

  const circle: React.CSSProperties = { width: z(46), height: z(46), borderRadius: '50%', display: 'grid', placeItems: 'center', position: 'relative', overflow: 'hidden', boxSizing: 'border-box' }

  return (
    <div {...pressable(onSelect)} data-activity-id={record.id} className={flash ? 'mp-last-opened' : undefined} style={{
      position: 'relative', display: 'flex', alignItems: 'center', gap: z(14), padding: inPanel ? `${z(14)}px 16px` : `${z(14)}px 4px`, cursor: 'pointer',
    }}>
      {!isFirst && <span aria-hidden style={{ position: 'absolute', top: 0, left: inPanel ? 16 : 4, right: inPanel ? 16 : 4, height: 1, background: 'var(--border)' }} />}

      <div style={{ position: 'relative', width: z(46), height: z(46), flexShrink: 0 }}>
        {person ? (
          <span style={{ ...circle, background: tint, color: iconColor, fontSize: z(16), fontWeight: 700 }}>
            {initialsOf(name)}
            <UserPhoto name={user} />
          </span>
        ) : chainLogo ? (
          <span style={{ ...circle, background: 'var(--surface)', border: '1px solid var(--border)' }}>
            <img src={chainLogo} alt="" width={z(34)} height={z(34)} decoding="async" />
          </span>
        ) : (
          <span style={{ ...circle, background: tint }}>
            {isPending ? <ActionIcon name="clock" size={z(20)} color="var(--warning-text)" />
              : isFailed && !isRecovery ? (
                <svg width={z(18)} height={z(18)} viewBox="0 0 16 16" fill="none" aria-label="Failed">
                  <circle cx="8" cy="8" r="6.2" stroke="var(--danger-text)" strokeWidth="1.4"/>
                  <path d="M6.2 6.2l3.6 3.6M9.8 6.2l-3.6 3.6" stroke="var(--danger-text)" strokeWidth="1.4" strokeLinecap="round"/>
                </svg>
              ) : rowIcon ? <ActionIcon name={rowIcon} size={z(20)} color={iconColor} />
              : (
                <svg width={z(18)} height={z(18)} viewBox="0 0 16 16" fill="none">
                  <path d="M2 8h12M10 5l3 3-3 3" stroke={iconColor} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              )}
          </span>
        )}
        {(person || chainLogo) && (
          <span aria-hidden style={{
            position: 'absolute', right: -3, bottom: -3, width: z(20), height: z(20), borderRadius: '50%', display: 'grid', placeItems: 'center',
            background: `color-mix(in srgb, ${badgeColor} 18%, var(--surface))`, boxShadow: '0 0 0 2px var(--surface)',
          }}>
            {isPending ? <ActionIcon name="clock" size={z(12)} color={badgeColor} />
              : isFailed && !isRecovery ? (
                <svg width={z(10)} height={z(10)} viewBox="0 0 10 10" fill="none"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5" stroke={badgeColor} strokeWidth="1.8" strokeLinecap="round"/></svg>
              ) : (
                <svg width={z(11)} height={z(11)} viewBox="0 0 12 12" fill="none" style={{ transform: incoming ? undefined : 'rotate(180deg)' }}>
                  <path d="M9.5 2.5 3 9M3 4.2V9h4.8" stroke={badgeColor} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              )}
          </span>
        )}
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: fs(16), fontWeight: 650, letterSpacing: '-0.2px', color: 'var(--text-primary)', ...oneLine }}>{name}</div>
        <div style={{ marginTop: z(3), fontSize: fs(13.5), color: 'var(--text-secondary)', ...oneLine }}>
          {notDone && <span style={{ color: statusColor, fontWeight: 600 }}>{statusLabel} · </span>}
          {kind ? `${kind} · ` : ''}{timeOnly ? rowWhen(createdAt).replace(/^(Today|Yesterday), /, '') : rowWhen(createdAt)}
        </div>
        {isRecovery ? (
          <div style={{ fontSize: fs(12), color: 'var(--warning-text)', marginTop: 2, ...oneLine }}>Tap to finish it in Recover</div>
        ) : reason ? (
          <div style={{ fontSize: fs(12), color: 'var(--danger-text)', marginTop: 2, ...oneLine }} title={reason}>{reason}</div>
        ) : null}
      </div>

      {/* Never cut short: the name beside it shortens instead. */}
      <div style={{ textAlign: 'right', flex: '0 1 auto', minWidth: 'min-content' }}>
        <div style={{ fontSize: fs(16), fontWeight: 650, letterSpacing: '-0.2px', color, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
          textDecoration: isFailed && !isRecovery ? 'line-through' : undefined }}>
          {prefix}{money.sign}{money.text}
        </div>
        <div style={{ marginTop: z(3), fontSize: fs(13.5), color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{token}</div>
      </div>
    </div>
  )
}

// A day of history (14 Dec 2026): the day's name, then its rows on one card
// (the same card as Home's Recent activity).
export const HISTORY_CARD: React.CSSProperties = {
  background: 'var(--surface)', borderRadius: 22, border: '1px solid var(--border)', overflow: 'hidden',
  boxShadow: '0 1px 2px rgba(0,0,0,0.04), 0 6px 18px -10px rgba(0,0,0,0.18)', padding: '4px 0',
}
export function HistoryDay({ label, children }: { label: string; children: React.ReactNode }) {
  const z = (n: number) => Math.round(n * ROW_SCALE * 10) / 10
  return (
    <section style={{ marginTop: 18 }}>
      <h3 data-stagger style={{ margin: `0 4px ${z(10)}px`, fontSize: z(15), fontWeight: 700, letterSpacing: '-0.2px', color: 'var(--text-primary)' }}>{label}</h3>
      <div style={HISTORY_CARD}>{children}</div>
    </section>
  )
}

// ── Detail Sheet ───────────────────────────────────────────────────────────────
export function DetailSheet({ record, onClose }: { record: ActivityRecord; onClose: () => void }) {
  const { showToastMessage } = useUIStore()
  const navigate = useNavigate()
  const myUsername = useAuthStore(s => s.user?.username) as string | undefined
  const myAvatar = useAuthStore(s => s.user?.avatar) as string | null | undefined
  const myUserId = useAuthStore(s => s.user?.id)
  const [openingChat, setOpeningChat] = useState(false)
  // History with this payment's person / address (not again inside it).
  const inHistory = useContext(InPersonHistory)
  const [historyWith, setHistoryWith] = useState<HistoryWith | null>(null)
  // Chat with the person on a history record - as the Business page opens a
  // customer's chat: find them by username, then their conversation (made if new).
  const openChatWith = async (username: string) => {
    if (openingChat) return
    setOpeningChat(true)
    try {
      const other = await getUserByUsername(username)
      if (!other || !myUserId) throw new Error('Could not find this person')
      const { id, error } = await getOrCreateConversation(myUserId, other.id)
      if (error || !id) throw new Error('Could not open the chat')
      const { cacheOtherUser } = await import('@/features/chat/ChatPage')
      cacheOtherUser(id, other)
      onClose()
      navigate(`/chat/${id}`)
    } catch (e) {
      showToastMessage(errorText(e, 'Could not open the chat'), 'error')
    } finally { setOpeningChat(false) }
  }
  const isRecovery = needsRecovery(record)
  const failReason = record.status === 'failed' ? (failureReason(record) ?? (record.activityType === 'swap' ? SWAP_FAILED_FALLBACK : null)) : null
  const [rowCopied, setRowCopied] = useState<string | null>(null)
  const { activityType: type, status, sourceChain, destinationChain, createdAt, amount, tokenSymbol, txHash, metadata } = record
  // A EURC / cirBTC bring saved before Circle's Arc delivery hash was recorded: look it up once for the link.
  const [lateDelivery, setLateDelivery] = useState<string | null>(null)
  useEffect(() => {
    void backfillDeliveryHash({
      txHash: record.txHash, sourceChain: record.sourceChain, tokenSymbol: record.tokenSymbol, walletAddress: record.walletAddress,
      destinationTxHash: record.destinationTxHash, completed: record.activityType === 'claim' && record.status === 'completed',
    }).then(h => { if (h) setLateDelivery(h) })
  }, [record.txHash, record.destinationTxHash]) // eslint-disable-line react-hooks/exhaustive-deps -- one look per row
  const destinationTxHash = record.destinationTxHash ?? lateDelivery ?? undefined

  const isClaim    = type === 'claim'
  const isTransfer = type === 'bridge'
  const isReceive  = type === 'receive'
  const isP2PSellOrder = type === 'p2p_sell_order'
  const isP2PRefund    = type === 'p2p_refund'
  const isP2PPurchase  = type === 'p2p_purchase'
  const isUbRefund     = type === 'withdraw' && !!(metadata as any)?.ub_recovery && (metadata as any)?.resolution !== 'forward'
  const isEarn         = type === 'earn'
  const isP2PCredit    = isP2PRefund || isP2PPurchase || isUbRefund || (isEarn && (metadata as any)?.direction === 'out') // '+', same as a receive

  // Recovered claims (see claim-recovery-scan) genuinely don't know the real
  // source-chain burn hash - only the Arc-side mint was ever observed. Both
  // tx_hash and destinationTxHash get set to that same mint hash as a
  // required-field placeholder, which would otherwise render a "Source Tx
  // (Burn on X)" link built from an Arc hash under the SOURCE chain's
  // explorer - a link to a transaction that doesn't exist there at all.
  //
  // BUG FIX: this used to be `!!metadata?.recovered && !metadata?.hasRealSourceHash`
  // with no `isClaim` check at all - but `metadata.recovered` is ALSO set to
  // true on plain 'receive' rows, by both claim-recovery-scan's backstop
  // path and deposit-scan-all's reconcile path (see supabase/functions/
  // deposit-scan-all and claim-recovery-scan - `recovered` there just means
  // "found via the slower backstop scan, not the fast direct one," nothing
  // to do with claims). That meant ANY backstop-caught receive - including
  // things like a Circle testnet faucet claim - had its Explorer link
  // silently hidden, even though its tx_hash is a completely real, valid,
  // linkable Arc transaction hash. Only actual multichain claims are
  // missing a real source hash; receives always have one.
  const isRecoveredClaim = isClaim && !!metadata?.recovered && !metadata?.hasRealSourceHash
  // A Transfer paid from USDC already in the Unified Balance (or a retried
  // send) made no Arc transaction: both hashes hold the delivery.
  const isDeliveryOnly = isTransfer && !!txHash && txHash === destinationTxHash
  const noSourceHash = isRecoveredClaim || isDeliveryOnly
  const isBulkReceived = type === 'bulk' && (record as any).metadata?.direction === 'received'
  const isFailed   = status === 'failed'
  const isSuccess  = status === 'completed'

  // Both Claim and Transfer now show the chain matching the PRIMARY txHash -
  // Claims: sourceChain (the external chain being claimed from, where the
  // burn happens). Transfers: sourceChain is 'Arc_Testnet' (where the burn
  // happens on this side) - previously this used destinationChain instead,
  // which meant the link opened the destination chain's explorer while
  // txHash could still be Arc's burn hash (whenever destinationTxHash
  // wasn't captured), producing a link to a hash that doesn't exist on that
  // chain at all.

  const chain = isClaim
    ? chainLabel(sourceChain)
    : isTransfer ? chainLabel(destinationChain || sourceChain)
    : 'Arc'

  // Self-transfer detection - see deriveActivityRow's identical comment
  // above (ActivityRow/ActivityTableRow's shared derivation) for why this
  // is address-based, not username-based.
  const isSelfTransferDetail = !!(
    (record as any).counterpartyAddress && (record as any).walletAddress &&
    String((record as any).counterpartyAddress).toLowerCase() === String((record as any).walletAddress).toLowerCase()
  )

  const transferCp = String((record as any).counterpartyAddress || '')
  const transferCpName = (metadata as any)?.toUsername ? `${String((metadata as any).toUsername).replace(/\.arc$/i, '')}.arc` : ''
  const transferToLabel = !isTransfer ? ''
    : isSelfTransferDetail ? 'Self'
    : transferCpName || (transferCp ? `${transferCp.slice(0, 6)}…${transferCp.slice(-4)}` : '')
  const recoveredDetail = recoveredViaLabel(record)
  const refundDetail = merchantRefundInfo(record)
  const merchantOrderDetail = (type === 'receive' || type === 'send') && (metadata as any)?.merchantOrder && activityOrderKind(metadata) !== 'shop' ? String((metadata as any).merchantOrder) : null
  const orderWord = merchantOrderDetail ? paidOrderTitle(metadata, merchantOrderDetail, type === 'receive') : ''
  const title = isClaim && (metadata as any)?.merchant ? `Payment received · ${chainLabel(sourceChain) || 'External'}`
              : merchantOrderDetail ? orderWord
              : type === 'receive' && activityOrderKind(metadata) === 'shop' ? shopReceivedTitle(shopNameOf(metadata))
              : recoveredDetail && isClaim ? `${recoveredDetail} · ${chainLabel(sourceChain) || 'External'}`
              : recoveredDetail ? recoveredDetail
              : refundDetail ? `Refund from ${refundDetail.from}`
              : isSelfTransferDetail && type === 'send'    ? 'Paid to Self'
              : isSelfTransferDetail && type === 'receive' ? 'Received from Self'
              : isClaim    ? `Bring from ${chainLabel(sourceChain) || 'External'}`
              // Who it went to: "Self" for your own wallet, else their
              // username or shortened address (the chain is in the details).
              : isTransfer ? (transferToLabel ? `Transfer to ${transferToLabel}` : `Transfer to ${chainLabel(destinationChain) || 'another chain'}`)
              : type === 'send' ? 'Paid to' : type === 'receive' ? 'Received from' : type === 'swap' ? 'Swap' : type === 'bulk' ? bulkWord(metadata)
              : isEarn ? earnTitle(metadata)
              : cashOutTitle(type, metadata) ? cashOutTitle(type, metadata)!
              // See deriveActivityRow's identical comment on why p2p_refund
              // is labeled "Sell Order Cancelled" here - product decision,
              // not a claim every row is literally that.
              : isP2PSellOrder ? (metadata?.kind === 'offer_topped_up' ? 'Escrow Top-up' : 'P2P Sell Order Created') : isP2PRefund ? 'P2P Sell Order Cancelled' : isP2PPurchase ? 'P2P Purchase'
              : 'Transaction'

  // Same as the list row: out = plain text (black / white by theme), failed = muted.
  const amountColor = isFailed ? 'var(--text-muted)' : (isClaim || isReceive || isBulkReceived || isP2PCredit) ? 'var(--success-text)' : 'var(--text-primary)'
  const amountPrefix = isFailed ? '' : (isClaim || isReceive || isBulkReceived || isP2PCredit) ? '+' : '-'

  // Claims: source = the external chain's burn (sourceChain + txHash);
  // destination = Arc's mint (destinationTxHash). Transfers: source = Arc's
  // burn (txHash, Activity.bridge() always records this on the `txHash`
  // field for transfers - see MultichainTransferPage.tsx); destination = the
  // external chain's mint (destinationChain + destinationTxHash).
  //
  // BUG FIX: `showDestLink` used to require `isTransfer` - meaning claims
  // NEVER showed a destination (Arc mint) link at all, even though
  // destinationTxHash was already present in the data the whole time (see
  // the Hub page, which already displayed it correctly). Only a single
  // "View on Explorer" link (source only) ever rendered for claims. Also
  // switched off the local EXPLORERS map (incomplete + several wrong URLs -
  // see chainExplorers.ts's header comment) onto the same shared, verified
  // map every other page now uses.
  const sourceHref = noSourceHash
    ? null
    : isClaim
    ? explorerTxUrl(sourceChain ?? '', txHash)
    : arcExplorerTxUrl(txHash) // transfers (and send/receive/swap/bulk) all burn/settle on Arc
  const destinationHref = isClaim
    ? arcExplorerTxUrl(destinationTxHash)
    : isTransfer
    ? explorerTxUrl(destinationChain ?? '', destinationTxHash)
    : null
  // EURC / cirBTC over Circle CCTPx are sent and delivered, not burned and minted.
  const isCctpx = (isClaim || isTransfer) && !!tokenSymbol && tokenSymbol !== 'USDC'
  const sendWord = isCctpx ? 'Send' : 'Burn'
  const arriveWord = isCctpx ? 'Delivery' : 'Mint'
  const sourceLinkLabel = isClaim
    ? `View ${sendWord} on ${chainLabel(sourceChain) || 'Source'} ↗`
    : isTransfer
    ? `View ${sendWord} on Arc ↗`
    : 'View on Explorer ↗'
  const destinationLinkLabel = isClaim
    ? `View ${arriveWord} on Arc ↗`
    : `View ${arriveWord} on ${chainLabel(destinationChain) || 'Destination'} ↗`

  // Row labels for the plain copyable hash text (distinct from the button
  // labels above) - same source/destination split as the Hub page, so a
  // claim/transfer card here shows both hashes as rows AND both explorer
  // links as buttons, instead of the single generic "Tx Hash" row it used
  // to collapse everything into (which only ever showed the source hash -
  // the destination hash existed in the data but was never surfaced here).
  const sourceHashLabel = isClaim
    ? `Source Tx (${sendWord} on ${chainLabel(sourceChain) || 'Source'})`
    : isTransfer
    ? `Source Tx (Arc ${sendWord})`
    : 'Tx Hash'
  const destinationHashLabel = isClaim
    ? `Destination Tx (Arc ${arriveWord})`
    : `Destination Tx (${chainLabel(destinationChain) || 'Destination'} ${arriveWord})`
  // An amount of this record's coin with its symbol: "$12.5 USDC", "€12.5 EURC", "0.0005 cirBTC".
  const coinAmount = (n: number) => {
    const sym = tokenSymbol || 'USDC'
    return sym === 'USDC' ? `$${formatAmt(n)} USDC` : sym === 'EURC' ? `€${formatAmt(n)} EURC` : `${formatAmt(n, sym)} ${sym}`
  }

  const counterparty = (record as any).counterpartyAddress || ''
  const cpUsername = metadata?.toUsername || metadata?.fromUsername || ''
  const cpLabel = isEarn ? ''
    : isSelfTransferDetail
    ? 'Self'
    : refundDetail ? refundDetail.from
    : cpUsername
    ? (SYSTEM_LABELS[cpUsername] ?? `${cpUsername.replace(/\.arc$/i, '')}.arc`)
    : counterparty
    ? counterparty.slice(0, 6) + '...' + counterparty.slice(-6)
    : ''
  const isSwapType = type === 'swap'

  // A finished Transfer saved without what arrived (14 Dec 2026): read it from
  // Circle's record once and keep it on the row, so the receipt can show
  // "Receiver got" and the fee.
  const [late, setLate] = useState<{ arrived: number; meshportFee: number } | null>(null)
  const myWallet = String((record as any).walletAddress || '')
  const needsArrived = (type === 'bridge' || type === 'claim') && status === 'completed' && record.arrivedAmount == null && !!txHash && !!myWallet
  useEffect(() => {
    if (!needsArrived) return
    let live = true
    import('@/lib/moveArrived').then(m => type === 'bridge'
      ? m.transferReceived({ txHash, wallet: myWallet, token: tokenSymbol, destChain: destinationChain, destTxHash: destinationTxHash, recipient: (record as any).counterpartyAddress })
      // A Bring: what landed on Arc; MeshPort's fee is already on the row.
      : m.bringArrival(sourceChain, txHash, tokenSymbol || 'USDC').then(n => (n == null ? null : { arrived: n, meshportFee: 0 }))).then(a => {
      if (!a || !live) return
      setLate(a)
      void import('@/lib/ActivityService').then(({ setActivityArrived }) => setActivityArrived(txHash!, myWallet, a.arrived, a.meshportFee))
    }).catch(() => {})
    return () => { live = false }
  }, [needsArrived, type, sourceChain, txHash, myWallet, tokenSymbol, destinationChain, destinationTxHash]) // eslint-disable-line react-hooks/exhaustive-deps
  const move = activityMove(late ? { ...record, arrivedAmount: late.arrived, metadata: { ...(record.metadata ?? {}), ...(late.meshportFee > 0 ? { meshport_fee: late.meshportFee } : {}) } } : record)
  const moveLbl = moveLabels(isTransfer ? 'transfer' : 'bring', (record as any).counterpartyAddress, (record as any).walletAddress)
  // A payment to or from a business (order, bill, Shop QR): it has a receipt number.
  const isBusinessPayment = !!((metadata as any)?.merchantPayment || (metadata as any)?.merchantVia === 'shop_qr' || (metadata as any)?.merchantOrderKind)
  // The business on the other side (a shop's name, type and logo on its
  // payment - never its username). Personal accounts: null.
  // A payment you made: the business you paid. A Shop QR payment you got:
  // your own store, so the receipt reads "From <customer> -> To <your store>".
  const [biz, setBiz] = useState<ShopInfo | null>(null)
  const [myShop, setMyShop] = useState<ShopInfo | null>(null)
  const storeIdMd = typeof (metadata as any)?.merchantStoreId === 'string' ? String((metadata as any).merchantStoreId) : null
  const shopReceipt = type === 'receive' && activityOrderKind(metadata) === 'shop'
  useEffect(() => {
    const own = shopReceipt
    const u = String((own ? myUsername : type === 'send' ? cpUsername : '') || '').replace(/\.arc$/i, '')
    if (!u) return
    let live = true
    getShopInfo(u, storeIdMd).then(i => { if (live && i?.verified) (own ? setMyShop : setBiz)(i) }).catch(() => {})
    return () => { live = false }
  }, [cpUsername, myUsername, type, storeIdMd, shopReceipt])
  const rows = [
    { label: 'Type',   value: (isClaim && isMerchantClaim(record as any)) ? `Settlement from ${chain || 'other chain'}` : merchantOrderDetail ? orderWord : activityOrderKind(metadata) === 'shop' && (type === 'receive' || type === 'send') ? 'Payment' : isClaim ? 'Bring to Arc' : isTransfer ? 'Transfer out' : type === 'swap' ? 'Swap' : type === 'bulk' ? bulkWord(metadata) : isEarn ? earnTitle(metadata) : cashOutTitle(type, metadata) ?? type },
    ...(isEarn ? [
      { label: 'Vault', value: earnVaultName(metadata) || 'Earn vault' },
      ...(Number((metadata as any)?.apy) > 0 ? [{ label: 'APY', value: `${(Number((metadata as any).apy) * 100).toFixed(2)}%` }] : []),
    ] : []),
    { label: 'Chain',  value: chain },
    ...(merchantOrderDetail ? [{ label: 'Order ID', value: displayOrderNumber(merchantOrderDetail) }] : []),
    ...(merchantOrderDetail && type === 'send' && (metadata as any)?.merchantName ? [{ label: 'Business', value: String((metadata as any).merchantName) }] : []),
    // The business's store that took the payment (merchant side).
    ...(type === 'receive' && storeNameOf(metadata) ? [{ label: 'Store', value: storeNameOf(metadata) }] : []),
    ...(isBusinessPayment && receiptNumber(txHash) ? [{ label: 'Receipt no.', value: receiptNumber(txHash)! }] : []),
    ...(isClaim && (metadata as any)?.merchant && (record as any).walletAddress
      ? [{ label: 'Paid to', value: `${String((record as any).walletAddress).slice(0, 6)}…${String((record as any).walletAddress).slice(-6)}`, copy: String((record as any).walletAddress) }]
      : []),
    // A salary's purpose is its title and period (shown as For below).
    ...(type === 'bulk' && metadata.purpose && !metadata.salaryKind ? [{ label: 'Purpose', value: metadata.purpose }] : []),
    ...(type === 'bulk' && !isBulkReceived && metadata.recipientCount ? [{ label: isPayroll(metadata) ? 'People' : 'Recipients', value: String(metadata.recipientCount) }] : []),
    ...(isBulkReceived && isPayroll(metadata) && metadata.fromName ? [{ label: 'Business', value: String(metadata.fromName) }] : []),
    ...(isBulkReceived && isPayroll(metadata) && salaryPeriod(metadata) ? [{ label: 'For', value: salaryPeriod(metadata) }] : []),
    ...(isBulkReceived && isPayroll(metadata) && salaryDays(metadata.summary) ? [{ label: 'Days', value: salaryDays(metadata.summary) }] : []),
    ...(isBulkReceived && isPayroll(metadata) && Number(metadata.advanceDeducted) > 0 ? [{ label: 'Advance taken back', value: '−$' + Number(metadata.advanceDeducted).toFixed(2) }] : []),
    ...(isSwapType ? [
      { label: 'From',   value: `${metadata.amountIn || formatAmt(amount)} ${metadata.tokenIn || tokenSymbol || 'USDC'}` },
      { label: 'To',     value: isFailed ? `Not swapped${metadata.tokenOut ? ` (${metadata.tokenOut})` : ''}` : `${metadata.amountOut ? formatAmt(metadata.amountOut) : '?'} ${metadata.tokenOut || '?'}` },
    ] : [
      { label: 'Amount', value: coinAmount(amount) },
    ]),
    ...(cpLabel ? [{ label: (type === 'receive' || isBulkReceived) ? 'From' : 'To', value: cpLabel, copy: counterparty || undefined }] : []),
    ...(move ? [
      { label: moveLbl.sent, value: `${formatMoveAmount(move.sent)} ${tokenSymbol || 'USDC'}` },
      { label: moveLbl.received, value: `${formatMoveAmount(move.received)} ${tokenSymbol || 'USDC'}` },
      // EURC / cirBTC: MeshPort's fee is in the token, and it paid Circle's fee.
      { label: 'Fees paid', value: isCctpx ? coinAmount(move.fees) : formatFee(move.fees) },
      ...(move.meshportFee > 0 ? [
        { label: 'MeshPort fee', value: isCctpx ? coinAmount(move.meshportFee) : formatFee(move.meshportFee) },
        { label: networkFeeLabel(record), value: isCctpx ? 'Paid by MeshPort' : formatFee(move.networkFee) },
      ] : []),
    ] : []),
    { label: 'Status', value: isFailed ? 'Failed' : isSuccess ? 'Completed' : 'Processing…' },
    { label: 'Date',   value: new Date(createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) },
    { label: 'Time',   value: new Date(createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) },
    // A recovery is listed when its money landed; this is when the transfer was first tried.
    ...((metadata as any)?.started_at ? [{ label: 'First tried', value: new Date((metadata as any).started_at).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) }] : []),
    ...(txHash && !noSourceHash ? [{ label: sourceHashLabel, value: txHash.slice(0,6) + '…' + txHash.slice(-6), copy: txHash }] : []),
    ...((isClaim || isTransfer) && destinationTxHash ? [{ label: destinationHashLabel, value: destinationTxHash.slice(0,6) + '…' + destinationTxHash.slice(-6), copy: destinationTxHash }] : []),
  ]

  // Tapping a history card reopens the same receipt a live payment ends on
  // (see ReceiptPopup) - incoming records get the receiver version.
  const isIncoming = isClaim || isReceive || isBulkReceived || isP2PCredit
  // Needs recovery reads as in-progress (amber), not as a failure.
  const receiptStatus = isRecovery ? 'pending' : isFailed ? 'failed' : isSuccess ? 'success' : 'pending'
  // "Payment Received" only for a payment of an order (Shop QR, bill,
  // request); USDC simply sent to the wallet - personal or business - is
  // "Received", as the list, the push and the Business tab read it.
  const forOrder = !!(metadata as any)?.merchantOrder || activityOrderKind(metadata) !== null
  const doneTitle = isClaim ? ((metadata as any)?.merchant ? 'Payment Received' : 'Funds Arrived')
    : isReceive || isBulkReceived ? (forOrder ? 'Payment Received' : 'Received')
    : isSwapType ? 'Swap Successful!'
    : isTransfer ? 'Transfer Complete'
    : type === 'bulk' ? (isPayroll(metadata) ? 'Staff Paid' : 'Bulk Payment Sent')
    : type === 'send' ? 'Paid Successfully'
    : title
  const receiptTitle = isRecovery ? 'Needs recovery'
    : receiptStatus === 'success' ? doneTitle
    : receiptStatus === 'failed' ? (isSwapType ? 'Swap Failed' : isTransfer ? 'Transfer Failed' : isClaim ? 'Claim Failed'
      : type === 'bulk' ? (isPayroll(metadata) ? 'Staff Payment Failed' : 'Bulk Payment Failed') : (isP2PSellOrder || type === 'p2p_refund') ? `${title} Failed`
      : isReceive && (metadata as any)?.receiveKind === 'reward_claim' ? 'Reward Claim Failed' : 'Payment Failed')
    : 'Processing…'
  const amountText = isSwapType
    ? `${metadata.amountIn || formatAmt(amount)} ${metadata.tokenIn || tokenSymbol || 'USDC'} → ${isFailed ? '' : metadata.amountOut ? `${formatAmt(metadata.amountOut)} ` : '? '}${metadata.tokenOut || '?'}`
    : `${amountPrefix}${formatAmt(amount, tokenSymbol)} ${tokenSymbol || 'USDC'}`
  // (A transfer's title already names who it went to, Self included.)
  const receiptSubtitle = cpLabel && (type === 'send' || type === 'receive') && !isSelfTransferDetail
    ? `${title} ${cpLabel}` : title

  const copyRow = (label: string, value: string) => async () => {
    const ok = await copyToClipboard(value)
    setRowCopied(label)
    showToastMessage(ok ? `${label} copied` : `Could not copy ${label.toLowerCase()}`, ok ? 'success' : 'error')
    setTimeout(() => setRowCopied(null), 1500)
  }
  const toReceiptRow = (row: { label: string; value: string; copy?: string }) => ({
    label: row.label,
    value: row.value,
    positive: !isFailed && (row.label === 'From' || row.label === 'To' || (isIncoming && row.label === 'Amount')),
    ...(row.copy ? { onCopy: copyRow(row.label, row.copy), copied: rowCopied === row.label } : {}),
  })
  // The header already shows the amount (a swap's both sides) and, in the
  // subtitle, who it was with; the title says the outcome. So no Amount row,
  // no To/From row repeating the subtitle (the wallet address goes in the
  // details instead), no Status, and no Type that just restates the title.
  const nameInSubtitle = receiptSubtitle !== title || (isTransfer && !!transferToLabel)
  const MAIN_LABELS = new Set(['Order', 'Business', 'Paid to', 'Purpose', 'Recipients', 'You brought', 'You transferred', 'Receiver got', 'You received', 'Fees paid', 'MeshPort fee', 'Circle fee', 'Gateway fee', sourceHashLabel, ...(nameInSubtitle || isSwapType ? [] : ['From', 'To'])])
  const DROP_LABELS = new Set(['Amount', 'Status', 'Date', 'Time',
    ...(isSwapType || nameInSubtitle ? ['From', 'To'] : []),
    ...((isClaim && isMerchantClaim(record as any)) ? [] : ['Type'])])
  const when = new Date(createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  const mainRows = [
    ...(rows as { label: string; value: string; copy?: string }[]).filter(r => MAIN_LABELS.has(r.label)).map(toReceiptRow),
    { label: 'Time', value: when },
  ]
  const detailRowsList = [
    ...(rows as { label: string; value: string; copy?: string }[]).filter(r => !MAIN_LABELS.has(r.label) && !DROP_LABELS.has(r.label)).map(toReceiptRow),
    // Only when the subtitle shows a username - then the address is new information.
    // (and for a transfer to someone else's address, so it can still be copied)
    ...(nameInSubtitle && (cpUsername || (isTransfer && !isSelfTransferDetail)) && counterparty && !isSwapType
      ? [toReceiptRow({ label: 'Wallet', value: `${counterparty.slice(0, 6)}…${counterparty.slice(-6)}`, copy: counterparty })]
      : []),
    ...(refundDetail?.order ? [toReceiptRow({ label: 'Order ID', value: displayOrderNumber(refundDetail.order) })] : []),
    ...(refundDetail?.reason ? [toReceiptRow({ label: 'Reason', value: refundDetail.reason })] : []),
    ...(type === 'bulk' && Array.isArray(metadata.recipients)
      ? metadata.recipients.map((r: any, i: number) => ({
          label: r.label?.startsWith('0x') ? `${r.label.slice(0, 6)}…${r.label.slice(-4)}` : (r.label || `Recipient ${i + 1}`),
          value: `-$${formatAmt(r.amount)}`,
        }))
      : []),
  ]
  const receiptLinks = [
    ...(sourceHref && txHash ? [{ title: sourceLinkLabel.replace(/ ↗$/, ''), explorer: isClaim ? (chainLabel(sourceChain) || 'Explorer') : 'ArcScan', hash: txHash, href: sourceHref }] : []),
    ...(destinationHref && destinationTxHash ? [{ title: destinationLinkLabel.replace(/ ↗$/, ''), explorer: isClaim ? 'ArcScan' : (chainLabel(destinationChain) || 'Explorer'), hash: destinationTxHash, href: destinationHref }] : []),
  ]

  // The phone page's To / From (18 Nov): who the money went to or came
  // from, and you - only for a plain send / receive with another person
  // (not yourself, not a system account like the faucet or rewards).
  const shortAddr = (a: string) => a.length > 16 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
  const personal = (type === 'send' || type === 'receive') && !isSelfTransferDetail && !refundDetail
    && !!(cpUsername || counterparty) && !(cpUsername && SYSTEM_LABELS[cpUsername])
  const cpName = cpUsername ? cpUsername.replace(/\.arc$/i, '') : ''
  const cardStyle = { background: 'var(--surface)', border: '1px solid var(--soft-edge)', boxShadow: 'var(--soft-card)', borderRadius: 16, padding: '12px 14px' } as const
  const sectionLabel = (t: string) => <p className="text-xs font-bold text-text-secondary" style={{ margin: '20px 4px 8px' }}>{t}</p>
  const person = (name: string, sub: string, copy?: string, you?: boolean) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ width: 38, height: 38, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800,
        position: 'relative', overflow: 'hidden',
        color: you ? 'var(--warning-text)' : 'var(--brand-text)', background: you ? 'color-mix(in srgb, var(--warning) 18%, transparent)' : 'color-mix(in srgb, var(--brand) 10%, transparent)' }}>
        {((you && myUsername ? String(myUsername) : name).trim().charAt(0) || '?').toUpperCase()}
        {/* Their profile photo over the initial (yours for "You"). */}
        {you ? <PhotoFill src={myAvatar} /> : <UserPhoto name={cpName || null} />}
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</div>
        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 1, display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</span>
          {copy && (
            <button type="button" onClick={copyRow(you ? 'Your address' : 'Address', copy)} aria-label="Copy address"
              style={{ border: 0, background: 'none', padding: 0, display: 'flex', cursor: 'pointer', color: 'var(--brand-text)', flexShrink: 0 }}>
              <Copy size={13} />
            </button>
          )}
        </div>
      </div>
    </div>
  )
  const them = personal ? (
    <div style={cardStyle}>
      {person(cpName || shortAddr(counterparty), [cpName ? `${cpName}.arc` : '', counterparty ? shortAddr(counterparty) : ''].filter(Boolean).join(' · '), counterparty || undefined)}
      <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
        <button type="button" onClick={() => { onClose(); navigate(payAgainUrl(cpName, counterparty, metadata)) }}
          style={{ padding: '7px 14px', borderRadius: 999, border: '1.5px solid var(--brand)', background: 'transparent', color: 'var(--brand-text)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>
          {type === 'send' ? 'Pay again' : 'Send money'}
        </button>
        {/* Only someone with a MeshPort name has a chat to open. */}
        {cpName && (
          <button type="button" onClick={() => { void openChatWith(cpName) }} disabled={openingChat}
            style={{ padding: '7px 14px', borderRadius: 999, border: '1.5px solid var(--brand)', background: 'transparent', color: 'var(--brand-text)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', opacity: openingChat ? 0.6 : 1 }}>
            {openingChat ? 'Opening…' : 'Chat'}
          </button>
        )}
      </div>
    </div>
  ) : null
  const me = personal ? (
    <div style={cardStyle}>
      {person(ownAccountName(), [myUsername ? `${String(myUsername).replace(/\.arc$/i, '')}.arc` : '', record.walletAddress ? shortAddr(String(record.walletAddress)) : '', `${tokenSymbol || 'USDC'} on ${chain || 'Arc'}`].filter(Boolean).join(' · '), record.walletAddress ? String(record.walletAddress) : undefined, true)}
    </div>
  ) : null
  const pageSections = personal ? (
    <>
      {sectionLabel(type === 'send' ? 'To' : 'From')}{them}
      {sectionLabel(type === 'send' ? 'From' : 'To')}{me}
    </>
  ) : undefined
  const pageTitle = type === 'send' || type === 'receive' ? 'Payment details' : isSwapType ? 'Swap details' : 'Transaction details'

  // The phone page's top and Details for a payment with a person (the
  // approved preview): their initial with a tick, "Paid to shop", the amount,
  // "Completed · 18 Nov 2026, 12:30 AM"; then Type, Network, the fee (only
  // when it's known - a plain send's isn't stored) and the transaction.
  const sym = (tokenSymbol || 'USDC') === 'USDC' ? '$' : tokenSymbol === 'EURC' ? '€' : tokenSymbol === 'cirBTC' ? '₿' : ''
  const created = new Date(createdAt)
  const whenShort = `${created.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${created.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
  const reasonNote = (isRecovery || failReason) ? (
    <span style={{ display: 'block', marginTop: 12, padding: '8px 10px', borderRadius: 10, fontSize: 13, lineHeight: 1.45, textAlign: 'left',
      color: isRecovery ? 'var(--warning-text)' : 'var(--danger-text)',
      background: isRecovery ? 'color-mix(in srgb, var(--warning) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 8%, transparent)' }}>
      {isRecovery
        ? `This move didn't finish on its own${failReason ? ` (${failReason.replace(/[.\s]+$/, '')})` : ''}. Your USDC already left the wallet - open Recover to finish it or bring it back.`
        : failReason}
    </span>
  ) : null
  const pagePerson = personal ? {
    initial: ((cpName || counterparty).trim().charAt(0) || '?').toUpperCase(),
    line: `${type === 'send' ? 'Paid to' : 'Received from'} ${cpName || shortAddr(counterparty)}`,
    amount: `${amountPrefix}${sym}${formatAmt(amount, tokenSymbol)}`,
    unit: tokenSymbol || 'USDC',
    status: receiptStatus === 'success' ? 'success' as const : receiptStatus === 'failed' ? 'failed' as const : 'pending' as const,
    statusText: isRecovery ? 'Needs recovery' : isFailed ? 'Failed' : isSuccess ? 'Completed' : 'Processing',
    when: whenShort,
    note: reasonNote,
  } : undefined
  const typeRow = (rows as { label: string; value: string }[]).find(r => r.label === 'Type')
  const feeRow = (rows as { label: string; value: string }[]).find(r => /fee/i.test(r.label) && r.value)
  const pageRows = personal ? [
    { label: 'Type', value: activityOrderKind(metadata) === 'shop' ? (type === 'receive' ? shopReceivedTitle(shopNameOf(metadata)) : 'Shop payment') : typeRow?.value && typeRow.value !== type ? typeRow.value : type === 'send' ? 'Payment' : 'Received' },
    // The same receipt number the business's receipt shows (lib/receiptNumber).
    ...(isBusinessPayment && receiptNumber(txHash) ? [toReceiptRow({ label: 'Receipt no.', value: receiptNumber(txHash)!, copy: receiptNumber(txHash)! })] : []),
    { label: 'Network', value: chain === 'Arc' || !chain ? 'Arc Testnet' : chain },
    ...(feeRow ? [{ label: 'Fee', value: feeRow.value }] : []),
    ...(txHash ? [toReceiptRow({ label: 'Transaction hash', value: `${txHash.slice(0, 6)}…${txHash.slice(-4)}`, copy: txHash })] : []),
  ] : undefined

  // ── The phone's transaction page (approved preview, 18 Nov 2026) ─────────
  // Payments, swaps, multichain transfers, bridges in, reward claims and bulk
  // payments open TxDetailPage; anything else keeps the receipt page below.
  const symOf = (t?: string) => (t || 'USDC') === 'USDC' ? '$' : t === 'EURC' ? '€' : t === 'cirBTC' ? '₿' : ''
  const amtOf = (n: number, t?: string) => `${symOf(t)}${formatAmt(n, t)}`
  const myHandle = myUsername ? `${String(myUsername).replace(/\.arc$/i, '')}.arc` : undefined
  const myAddr = record.walletAddress ? String(record.walletAddress) : undefined
  const youParty = (label: 'From' | 'To', onChain?: string): TxParty => ({
    label, name: 'You', you: true, handle: myHandle, address: myAddr,
    ...(onChain ? { chain: onChain } : {}),
  })
  const whenFull = `${created.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}, ${created.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
  const statusDetail = { label: 'Status', value: isRecovery ? 'Needs recovery' : isFailed ? 'Failed' : isSuccess ? 'Completed' : 'Processing', tone: isSuccess ? 'ok' as const : isFailed ? 'bad' as const : undefined }
  const networkDetail = { label: 'Network', value: 'Arc Testnet' }
  const arcExplorer = txHash && !noSourceHash ? [{ label: 'Explorer', value: 'View on ArcScan', href: arcExplorerTxUrl(txHash) }] : []
  const anyFee = (rows as { label: string; value: string }[]).find(r => /fee/i.test(r.label) && r.value)
  const moveDetails = (rows as { label: string; value: string }[]).filter(r => move && [moveLbl.sent, moveLbl.received, 'Fees paid', 'MeshPort fee', networkFeeLabel(record)].includes(r.label))
  const recoverAction = isRecovery ? { label: 'Open Recover', onClick: () => { onClose(); navigate('/multichain', { state: { tab: 'recovery' } }) } } : undefined
  const isRewardClaim = isReceive && ((metadata as any)?.receiveKind === 'reward_claim' || !!SYSTEM_LABELS[cpUsername])
  // Paid in a chat: newer rows say so (via 'chat'); older ones carried the
  // stand-in note 'Contact Payment' - never shown as the user's note.
  const viaChat = (metadata as any)?.via === 'chat' || (metadata as any)?.note === 'Contact Payment'
  // System stand-in notes ('Contact Payment', the chain watcher's "External
  // deposit") are labels, never the payer's note - not shown.
  const rawNote = typeof (metadata as any)?.note === 'string' ? String((metadata as any).note).trim() : ''
  const noteText = rawNote && !(metadata as any)?.merchantOrder
    && rawNote !== 'Contact Payment' && !/^External deposit\b/i.test(rawNote) ? rawNote : ''
  let txDetail: TxDetail | null = null
  if (isEarn) {
    // Earn (15 Dec 2026): money into a vault, or back out of one.
    const out = (metadata as any)?.direction === 'out'
    const vaultName = earnVaultName(metadata) || 'Earn vault'
    const apy = Number((metadata as any)?.apy)
    const vaultParty: TxParty = {
      label: out ? 'From' : 'To', name: vaultName, sub: 'Earn vault on Arc', address: counterparty || undefined,
      actions: [{ label: 'Open Earn', onClick: () => { onClose(); navigate('/earn') } }],
    }
    txDetail = {
      title: 'Earn details', status: receiptStatus, amountLabel: out ? 'Amount withdrawn' : 'Amount deposited',
      amount: `${out && !isFailed ? '+' : ''}${amtOf(amount, tokenSymbol)}`, unit: tokenSymbol || 'USDC',
      pill: { icon: 'save', text: out ? 'Withdrawn from Earn' : 'Deposited to Earn' }, reason: reasonNote ?? undefined,
      parties: out ? [vaultParty, youParty('To')] : [youParty('From'), vaultParty],
      steps: out
        ? [<>Withdrawn from <b>{vaultName}</b></>, <>Received by <b>{ownAccountName()}</b></>]
        : [<>Sent from <b>{ownAccountName()}</b></>, <>Deposited to <b>{vaultName}</b></>],
      whenLabel: out ? 'Withdrawn at' : 'Deposited at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'Earn details',
      details: [statusDetail, { label: 'Vault', value: vaultName }, ...(apy > 0 ? [{ label: 'APY at the time', value: `${(apy * 100).toFixed(2)}%` }] : []), networkDetail, ...arcExplorer],
    }
  } else if (isRewardClaim) {
    txDetail = {
      title: 'Payment details', status: receiptStatus, amountLabel: 'Amount received', amount: `+${amtOf(amount, tokenSymbol)}`, unit: tokenSymbol || 'USDC',
      pill: { icon: 'rewards', text: 'Reward claimed' }, reason: reasonNote ?? undefined,
      parties: [
        { label: 'From', name: 'MeshPort Rewards', sub: 'Rewards contract', address: counterparty || undefined,
          actions: [{ label: 'Open Rewards', onClick: () => { onClose(); navigate('/rewards') } }] },
        youParty('To'),
      ],
      steps: ['Claim approved', <>Paid by <b>MeshPort Rewards</b></>, <>Received by <b>{ownAccountName()}</b></>],
      whenLabel: 'Claimed at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'Claim details',
      details: [statusDetail, ...(noteText ? [{ label: 'Paid for', value: noteText.replace(/ claimed$/i, '') }] : []), networkDetail, ...arcExplorer],
    }
  } else if (personal) {
    const shop = activityOrderKind(metadata) === 'shop'
    const theirHandle = cpName ? `${cpName}.arc` : undefined
    const theirLabel = (biz ? shopTitle(biz) : '') || (shop ? shopNameOf(metadata) : '') || theirHandle || shortAddr(counterparty)
    // A business: its store's name, type and logo (with its icon,
    // never its username as the name).
    const bizName = type !== 'send' ? '' : biz ? shopTitle(biz) : (shop ? shopNameOf(metadata) : '')
    const theirName = bizName || (cpName ? cpName.charAt(0).toUpperCase() + cpName.slice(1) : shortAddr(counterparty))
    // The store the money was credited to - by its name, type and logo (never "You").
    const myStoreName = (myShop ? shopTitle(myShop) : '') || shopNameOf(metadata) || myHandle || 'Store'
    const myStoreParty: TxParty = {
      label: 'To', name: myStoreName, handle: myHandle, verified: !!myShop,
      sub: myShop?.category || undefined, photo: myShop?.avatarUrl || undefined,
    }
    const them: TxParty = {
      label: type === 'send' ? 'To' : 'From', name: theirName,
      handle: theirHandle, address: biz || (shop && type === 'send') ? undefined : counterparty || undefined,
      sub: biz?.category || (shop && type === 'send' ? 'Business' : undefined),
      verified: !!biz, photo: biz?.avatarUrl || undefined,
      actions: [
        ...(shop && type === 'receive' ? [] : [{ label: type === 'send' ? 'Pay again' : 'Pay', onClick: () => { onClose(); navigate(type === 'send' ? payAgainUrl(cpName, counterparty, metadata) : payAgainUrl(cpName, counterparty, null)) } }]),
        // Chat: with a person; with a business you paid too (28 Nov) - a QR payment
        // leaves no chat card, so this is where the customer starts one.
        ...(cpName && (type === 'send' || (!biz && !shop)) ? [{ label: 'Chat', onClick: () => { void openChatWith(cpName) }, busy: openingChat }] : []),
        ...(counterparty && !inHistory ? [{ label: cpName && !biz && !shop ? 'History' : 'View history', onClick: () => setHistoryWith({ address: counterparty, name: theirName, handle: theirHandle }) }] : []),
      ],
    }
    txDetail = {
      title: 'Payment details', status: receiptStatus, amountLabel: 'Amount', amount: amtOf(amount, tokenSymbol), received: type === 'receive', unit: tokenSymbol || 'USDC',
      note: noteText || undefined, pill: shop ? { icon: type === 'receive' ? 'receive' : 'qr', text: type === 'receive' ? 'Received' : (biz?.category ? categoryLabel(biz.category) : '') || 'Shop payment' } : merchantOrderDetail ? { icon: 'list', text: orderWord }
        : viaChat ? { icon: 'chat', text: type === 'send' ? 'Paid' : 'Received' }
        : type === 'send' ? { icon: 'pay', text: 'Paid' } : { icon: 'receive', text: 'Received' },
      reason: reasonNote ?? undefined,
      parties: type === 'send' ? [them, youParty('From')] : [them, shopReceipt ? myStoreParty : youParty('To')],
      // Like a transfer's receipt (15 Dec 2026): what left and what landed, with the fee.
      flow: {
        sent: { label: type === 'send' ? 'You paid' : `${theirName.length > 14 ? 'They' : theirName} paid`, value: amtOf(amount, tokenSymbol) },
        got: { label: type === 'send' ? `${theirName.length > 14 ? 'They' : theirName} got` : 'You got', value: amtOf(amount, tokenSymbol) },
        ...(anyFee ? { fee: String(anyFee.value) } : {}),
      },
      steps: ['Payment approved',
        <>Payment made by <b>{type === 'send' ? ownAccountName() : theirLabel}</b></>,
        <>Payment received by <b>{type === 'send' ? theirLabel : shopReceipt ? myStoreName : ownAccountName()}</b></>],
      whenLabel: type === 'send' ? 'Paid at' : 'Received at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'Payment details',
      details: [statusDetail, networkDetail, ...(anyFee ? [{ label: 'Network fee', value: anyFee.value }] : []),
        ...(merchantOrderDetail ? [{ label: 'Order ID', value: displayOrderNumber(merchantOrderDetail) }] : []), ...arcExplorer],
    }
  } else if (isSwapType) {
    const tIn = String(metadata.tokenIn || tokenSymbol || 'USDC'), tOut = String(metadata.tokenOut || '')
    const aIn = String(metadata.amountIn || formatAmt(amount)), aOut = metadata.amountOut ? formatAmt(metadata.amountOut, tOut) : ''
    const got = !isFailed && aOut && tOut
    const rate = got && Number(metadata.amountIn) > 0 ? Number(metadata.amountOut) / Number(metadata.amountIn) : 0
    txDetail = {
      title: 'Swap details', status: receiptStatus, amountLabel: got ? 'You got' : 'You paid',
      amount: got ? `${symOf(tOut)}${aOut}` : `${symOf(tIn)}${aIn}`, unit: got ? tOut : tIn,
      exchange: got ? { paid: `${aIn} ${tIn}`, got: `${aOut} ${tOut}`, ...(typeof metadata.fee === 'string' && metadata.fee ? { fee: String(metadata.fee).replace(/^~/, '') } : {}) } : undefined,
      pill: { icon: 'swap', text: 'Swap' }, reason: reasonNote ?? undefined,
      steps: ['Swap approved', <>Sent <b>{aIn} {tIn}</b></>, got ? <>Received <b>{aOut} {tOut}</b></> : <>Receive <b>{tOut || 'the other coin'}</b></>],
      whenLabel: 'Swapped at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'Swap details',
      details: [statusDetail, ...(rate > 0 ? [{ label: 'Rate', value: `1 ${tIn} = ${rate.toFixed(4).replace(/\.?0+$/, '')} ${tOut}` }] : []), networkDetail, ...arcExplorer],
      promo: 'swap',
    }
  } else if (isTransfer || isClaim) {
    const out = isTransfer
    // A business's settlement: its money on another chain moved to its Arc balance.
    const biz = !out && (!!(metadata as any)?.merchant || isMerchantClaim(record as any))
    const other = chainLabel(out ? destinationChain : sourceChain) || 'the other chain'
    const toName = out ? (isSelfTransferDetail ? ownAccountName() : transferCpName || shortAddr(transferCp)) : ''
    txDetail = {
      title: out ? 'Transfer details' : biz ? 'Settlement details' : 'Bring details', status: receiptStatus,
      amountLabel: out ? 'Amount sent' : biz ? 'Amount settled' : 'Amount received', amount: `${out ? '' : '+'}${amtOf(amount, tokenSymbol)}`, unit: tokenSymbol || 'USDC',
      pill: out ? { icon: 'hub', text: 'Transfer' } : biz ? { icon: 'hub', text: receiptStatus === 'success' ? 'Settled to Arc' : receiptStatus === 'failed' ? 'Settlement' : 'Settling to Arc' } : { icon: 'hub', text: 'Bring to Arc' }, reason: reasonNote ?? undefined,
      // Cross-chain (14 Dec 2026): only the wallet addresses and their chains - no names.
      parties: out
        ? [{ label: 'To', name: toName, address: transferCp || undefined, chain: other, addressOnly: true }, { label: 'From', name: ownAccountName(), address: myAddr, chain: 'Arc', addressOnly: true }]
        : [{ label: 'From', name: ownAccountName(), address: counterparty || myAddr, chain: other, addressOnly: true }, { label: 'To', name: ownAccountName(), address: myAddr, chain: 'Arc', addressOnly: true }],
      flow: move ? {
        sent: { label: moveLbl.sent, value: `${symOf(tokenSymbol)}${formatMoveAmount(move.sent)}` },
        got: { label: moveLbl.received, value: `${symOf(tokenSymbol)}${formatMoveAmount(move.received)}` },
        ...(move.fees > 0 ? { fee: formatFee(move.fees) } : {}),
      } : undefined,
      steps: out
        ? ['Transfer approved', <>{isCctpx ? 'Sent' : 'Burned'} on <b>Arc</b></>, <>Confirmed by <b>Circle</b></>, <>Delivered on <b>{other}</b></>]
        : [biz ? 'Settlement approved' : 'Bridge approved', <>{isCctpx ? 'Sent' : 'Burned'} on <b>{other}</b></>, <>Confirmed by <b>Circle</b></>, <>{isCctpx ? 'Delivered' : 'Minted'} on <b>Arc</b></>],
      whenLabel: out ? 'Sent at' : biz ? 'Settled at' : 'Bridged at', when: whenFull,
      hashes: [
        ...(txHash && !noSourceHash ? [{ label: `Sent on ${out ? 'Arc' : other}`, hash: txHash }] : []),
        ...(destinationTxHash ? [{ label: `Received on ${out ? other : 'Arc'}`, hash: destinationTxHash }] : []),
      ],
      detailsTitle: out ? 'Transfer details' : biz ? 'Settlement details' : 'Bring details',
      details: [statusDetail, ...moveDetails.filter(r => r.label !== moveLbl.sent && r.label !== moveLbl.received),
        // Side by side (15 Dec 2026): short names so both fit on one row.
        ...(sourceHref && txHash ? [{ label: out ? 'Arc explorer' : 'Source explorer', value: out ? 'View on ArcScan' : `View on ${shortChainName(other)}`, href: sourceHref }] : []),
        ...(destinationHref && destinationTxHash ? [{ label: out ? 'Destination explorer' : 'Arc explorer', value: out ? `View on ${shortChainName(other)}` : 'View on ArcScan', href: destinationHref }] : []),
      ],
      action: recoverAction,
      promo: out ? 'multichain' : true,
    }
  } else if (type === 'bulk' && !isBulkReceived) {
    const list = Array.isArray(metadata.recipients) ? metadata.recipients as { label?: string; amount?: number }[] : []
    const n = Number(metadata.recipientCount) || list.length
    txDetail = {
      title: 'Payment details', status: receiptStatus, amountLabel: `Total paid${n ? ` · ${n} ${n === 1 ? 'person' : 'people'}` : ''}`,
      amount: amtOf(amount, tokenSymbol), unit: tokenSymbol || 'USDC',
      pill: { icon: 'bulk', text: isPayroll(metadata) ? 'Staff payment' : 'Bulk payment' }, reason: reasonNote ?? undefined,
      recipients: list.map((r, i) => ({ name: r.label?.startsWith('0x') ? shortAddr(r.label) : (r.label || `Recipient ${i + 1}`), amount: `$${formatAmt(Number(r.amount) || 0)}` })),
      steps: ['Payout approved', <>Paid in <b>one transaction</b></>, <>Received by <b>{n ? `${isSuccess ? n : 0} of ${n}` : 'everyone'}</b></>],
      whenLabel: 'Paid at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'Payment details',
      details: [statusDetail, ...(metadata.purpose ? [{ label: 'Purpose', value: String(metadata.purpose) }] : []), networkDetail, ...arcExplorer],
    }
  }
  if (!txDetail && (isP2PSellOrder || isP2PRefund || isP2PPurchase)) {
    const md = metadata as any
    const kind = String(md?.kind ?? '')
    const ref = String(md?.tradeId || md?.offerId || '')
    const escrow: TxParty = { label: isP2PSellOrder ? 'To' : 'From', name: 'P2P escrow',
      sub: isP2PPurchase ? 'Released by the seller' : isP2PRefund ? 'Returned to the wallet' : 'Held until a buyer pays',
      address: counterparty || undefined,
      actions: [{ label: 'Open P2P', onClick: () => { onClose(); navigate('/p2p') } }] }
    const topUp = kind === 'offer_topped_up'
    txDetail = {
      title: 'P2P details', status: receiptStatus,
      amountLabel: isP2PSellOrder ? (topUp ? 'Added to escrow' : 'Locked in escrow') : isP2PRefund ? 'Returned' : 'USDC bought',
      amount: `${isP2PSellOrder ? '' : '+'}${amtOf(amount, tokenSymbol)}`, unit: tokenSymbol || 'USDC',
      pill: { icon: isP2PRefund ? 'recover' : 'p2p', text: isP2PSellOrder ? (topUp ? 'Escrow top-up' : 'Sell order created')
        : isP2PRefund ? (kind === 'admin_cancelled_offer' ? 'Cancelled by admin' : 'Sell order cancelled') : 'P2P purchase' },
      reason: reasonNote ?? undefined,
      parties: isP2PSellOrder ? [escrow, youParty('From')] : [escrow, youParty('To')],
      // What moved where (15 Dec 2026), as every receipt shows it.
      flow: receiptStatus === 'failed' ? undefined : isP2PSellOrder
        ? { sent: { label: 'You locked', value: amtOf(amount, tokenSymbol) }, got: { label: 'In escrow', value: amtOf(amount, tokenSymbol) } }
        : isP2PRefund
        ? { sent: { label: 'From escrow', value: amtOf(amount, tokenSymbol) }, got: { label: 'You got back', value: amtOf(amount, tokenSymbol) } }
        : { sent: { label: 'Seller released', value: amtOf(amount, tokenSymbol) }, got: { label: 'You got', value: amtOf(amount, tokenSymbol) } },
      steps: isP2PSellOrder
        ? [topUp ? 'Top-up approved' : 'Sell order created', <>USDC locked in <b>escrow</b></>, 'Waiting for buyers']
        : isP2PRefund
        ? ['Sell order cancelled', <>USDC released from <b>escrow</b></>, <>Received by <b>{ownAccountName()}</b></>]
        : [<>Payment sent to the <b>seller</b></>, 'Seller confirmed', <>USDC released to <b>{ownAccountName()}</b></>],
      whenLabel: isP2PSellOrder ? 'Locked at' : isP2PRefund ? 'Returned at' : 'Bought at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'P2P details',
      details: [statusDetail, ...(ref ? [{ label: md?.tradeId ? 'Trade' : 'Order', value: `#${ref.slice(0, 8)}` }] : []), networkDetail, ...arcExplorer],
      promo: 'p2p',
    }
  }
  // A payment to or from yourself (19 Nov 2026): the same card, you on both sides.
  if (!txDetail && (type === 'send' || type === 'receive') && isSelfTransferDetail && !refundDetail) {
    txDetail = {
      title: 'Payment details', status: receiptStatus, amountLabel: type === 'send' ? 'Moved to yourself' : 'Received from yourself',
      amount: amtOf(amount, tokenSymbol), unit: tokenSymbol || 'USDC', note: noteText || undefined,
      pill: { icon: 'wallet', text: 'To yourself' }, reason: reasonNote ?? undefined,
      parties: [youParty('From'), youParty('To')],
      flow: { sent: { label: 'You sent', value: amtOf(amount, tokenSymbol) }, got: { label: 'You got', value: amtOf(amount, tokenSymbol) }, ...(anyFee ? { fee: String(anyFee.value) } : {}) },
      steps: ['Payment approved', <>Sent from <b>{ownAccountName()}</b></>, <>Received by <b>{ownAccountName()}</b></>],
      whenLabel: type === 'send' ? 'Paid at' : 'Received at', when: whenFull,
      hashes: txHash ? [{ label: 'Transaction hash', hash: txHash }] : [],
      detailsTitle: 'Payment details',
      details: [statusDetail, networkDetail, ...(anyFee ? [{ label: 'Network fee', value: anyFee.value }] : []), ...arcExplorer],
    }
  }
  // Anything else (a refund, money from the faucet or another system
  // account, a merchant's receipt, a record with nobody on the other side):
  // the same card, built from this record's own rows (19 Nov 2026) - every
  // history card opens the new design.
  if (!txDetail) {
    const systemName = cpUsername ? SYSTEM_LABELS[cpUsername] : undefined
    const other: TxParty | null = (cpUsername || counterparty) ? {
      label: isIncoming ? 'From' : 'To',
      name: systemName || (cpName ? cpName.charAt(0).toUpperCase() + cpName.slice(1) : shortAddr(counterparty)),
      handle: !systemName && cpName ? `${cpName}.arc` : undefined,
      address: counterparty || undefined,
    } : null
    const rowText = (v: unknown) => (typeof v === 'string' || typeof v === 'number') ? String(v) : ''
    const allRows = [...mainRows, ...detailRowsList].filter(r => r.label !== 'Time' && !(other && (r.label === 'From' || r.label === 'To' || r.label === 'Wallet')))
    txDetail = {
      title: pageTitle, status: receiptStatus, amountLabel: receiptTitle, amount: amountText,
      reason: reasonNote ?? undefined,
      parties: other ? [other, youParty(isIncoming ? 'To' : 'From')] : undefined,
      steps: [],
      whenLabel: isIncoming ? 'Received at' : 'Sent at', when: whenFull,
      hashes: [
        ...(txHash && !noSourceHash ? [{ label: destinationTxHash ? sourceHashLabel : 'Transaction hash', hash: txHash }] : []),
        ...(destinationTxHash && (destinationTxHash !== txHash || isDeliveryOnly) ? [{ label: 'Destination transaction', hash: destinationTxHash }] : []),
      ],
      detailsTitle: 'Details',
      details: [statusDetail,
        ...allRows.filter(r => !/hash|^tx\b/i.test(r.label) || !/^0x/.test(rowText(r.value))).map(r => ({ label: r.label, value: r.value })),
        ...receiptLinks.map(l => ({ label: 'Explorer', value: l.title, href: l.href })),
      ],
      action: recoverAction,
    }
  }
  if (txDetail) return (<>
    <TxDetailPage detail={txDetail} onClose={onClose} />
    {historyWith && <PersonHistory who={historyWith} onClose={() => setHistoryWith(null)} />}
  </>)

  return (
    <ReceiptPopup
      onClose={onClose}
      pageTitle={pageTitle}
      sections={pageSections}
      pagePerson={pagePerson}
      pageRows={pageRows}
      status={receiptStatus}
      title={receiptTitle}
      subtitle={<>
        <span style={{ display: 'block', fontSize: 20, fontWeight: 800, color: amountColor, marginBottom: 4, overflowWrap: 'anywhere' }}>{amountText}</span>
        {receiptSubtitle}
        {/* The full reason - wraps, never overlaps the rows below. */}
        {(isRecovery || failReason) && (
          <span style={{ display: 'block', marginTop: 10, padding: '8px 10px', borderRadius: 10, fontSize: 13, lineHeight: 1.45, textAlign: 'left',
            color: isRecovery ? 'var(--warning-text)' : 'var(--danger-text)',
            background: isRecovery ? 'color-mix(in srgb, var(--warning) 10%, transparent)' : 'color-mix(in srgb, var(--danger) 8%, transparent)' }}>
            {isRecovery
              ? `This move didn't finish on its own${failReason ? ` (${failReason.replace(/[.\s]+$/, '')})` : ''}. Your USDC already left the wallet - open Recover to finish it or bring it back.`
              : failReason}
          </span>
        )}
      </>}
      rows={mainRows}
      detailRows={detailRowsList}
      fullHash={txHash && !noSourceHash ? txHash : undefined}
      links={receiptLinks}
      {...(isRecovery ? { primaryLabel: 'Open Recover', onPrimary: () => { onClose(); navigate('/multichain', { state: { tab: 'recovery' } }) } } : {})}
    />
  )
}

export function groupByDate(records: ActivityRecord[]) {
  const now = new Date()
  const todayMs     = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const yesterdayMs = todayMs - 86400000
  const weekAgoMs   = todayMs - 7 * 86400000
  const groups: Record<string, ActivityRecord[]> = {}
  for (const r of records) {
    const d = new Date(r.createdAt)
    const dayMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const label = dayMs >= todayMs ? 'Today'
                : dayMs >= yesterdayMs ? 'Yesterday'
                : dayMs >= weekAgoMs ? 'This Week'
                : 'Earlier'
    if (!groups[label]) groups[label] = []
    groups[label].push(r)
  }
  return ['Today','Yesterday','This Week','Earlier'].filter(l => groups[l]?.length).map(l => ({ label: l, items: groups[l] }))
}

/** A rewards claim paid out as USDC (newer rows say so; older ones only carry the sender name). */
function isRewardClaim(r: ActivityRecord): boolean {
  const md: any = (r as any).metadata ?? {}
  return r.activityType === 'receive' && (md.receiveKind === 'reward_claim' || !!SYSTEM_LABELS[md.fromUsername])
}

// ── Filter menu ───────────────────────────────────────────────────────────────
// Floats down from the filter icon next to Search, same look as the Pay /
// Swap token picker (TokenMenu). "All" is the default on load/reset.
const FILTER_ICONS: Record<string, ActionIconName> = {
  all: 'clock', send: 'pay', receive: 'receive', swap: 'swap', bridge: 'hub', bulk: 'bulk', p2p: 'p2p', rewards: 'rewards', merchant: 'insights', earn: 'save',
}
function FilterMenu({ anchor, active, onSelect, onClose }: {
  anchor: HTMLElement | null
  active: ActivityTab
  onSelect: (id: ActivityTab) => void
  onClose: () => void
}) {
  const { isMerchant, accountType } = useMerchant()
  // Business accounts (approved merchant or business sign-up) don't earn
  // rewards, so the Rewards filter is hidden for them; Merchant is theirs.
  const isBusiness = isMerchant || accountType === 'business'
  // Portalled over the page at the icon's spot - the search row's collapse
  // wrapper clips anything that overflows it.
  const r = anchor?.getBoundingClientRect()
  if (!r) return null
  return createPortal(
    <div style={{ position: 'fixed', top: r.top, left: r.left, width: r.width, height: r.height, zIndex: 60 }}>
    <TokenMenu width={200} ariaLabel="Filter activity" selected={active} onClose={onClose}
      onSelect={id => onSelect(id as ActivityTab)}
      options={FILTERS.filter(f => (f.id !== 'merchant' || isBusiness) && (f.id !== 'rewards' || !isBusiness)).map(f => ({
        id: f.id, label: f.label,
        icon: (
          <span className="flex items-center justify-center rounded-full flex-shrink-0"
            style={{ width: 30, height: 30, background: f.id === active ? 'rgba(255,255,255,0.2)' : 'color-mix(in srgb, var(--brand) 16%, transparent)' }}>
            <ActionIcon name={FILTER_ICONS[f.id] ?? 'more'} size={17} color={f.id === active ? '#fff' : 'var(--brand-text)'} />
          </span>
        ),
      }))} />
    </div>,
    document.body,
  )
}

// ── Main Page ──────────────────────────────────────────────────────────────────
/** Did this record move `token`? Its own token, or either side of a swap. */
export function recordMovesToken(r: ActivityRecord, token: string): boolean {
  const t = token.toUpperCase()
  if (r.activityType === 'swap') {
    const md: any = r.metadata ?? {}
    return String(md.tokenIn ?? r.tokenSymbol ?? '').toUpperCase() === t || String(md.tokenOut ?? '').toUpperCase() === t
  }
  return (r.tokenSymbol || 'USDC').toUpperCase() === t
}

/** The server query for a tab. A tab preselected from the URL (?filter=…)
 *  is passed to useActivity as its first filter. */
function filterForTab(tab: ActivityTab): ActivityType | undefined {
  // For bridge/p2p tabs: pass a special value; useActivity/fetchActivity will handle it
  if (tab === 'all') return undefined
  if (tab === 'bridge') return 'bridge' as ActivityType  // handled in fetchActivity
  if (tab === 'p2p') return 'p2p' as ActivityType        // handled in fetchActivity
  // 'merchant' isn't an activity_type - fetch everything and narrow client-side (displayed below).
  if (tab === 'merchant') return undefined
  // Receive and Rewards fetch everything too and narrow client-side: a swap's
  // output leg and an Earn withdrawal's USDC are also stored as receives, and
  // they're only recognised (and hidden) when the swap / earn rows are loaded.
  if (tab === 'receive' || tab === 'rewards') return undefined
  return tab as ActivityType
}

export function ActivityPage() {
  const navigateAll = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const walletAddress = useAuthStore(s => s.walletAddress)
  const userId = useAuthStore(s => s.user?.id)
  const [activeTab, setActiveTab] = useState<ActivityTab>(
    searchParams.get('filter') === 'bridge' ? 'bridge'
      : searchParams.get('filter') === 'p2p' ? 'p2p'
      : searchParams.get('filter') === 'swap' ? 'swap'
      : searchParams.get('filter') === 'merchant' ? 'merchant'
      : searchParams.get('filter') === 'rewards' ? 'rewards'
      : 'all'
  )
  // Opened from elsewhere (e.g. Home's asset history) with one transaction
  // to show: open its details straight away.
  const [selected, setSelected] = useState<ActivityRecord | null>(() => (location.state as any)?.openActivity ?? null)
  useEffect(() => {
    // Consume it, so Back/refresh doesn't reopen the same transaction.
    if ((location.state as any)?.openActivity) window.history.replaceState({ ...window.history.state, usr: null }, '')
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // The transaction whose details were just closed: its row flashes and is
  // kept on screen, so you can see which one you were looking at. Cleared
  // while a detail is open, so the same row flashes again next time.
  const [flashId, setFlashId] = useState<string | null>(null)
  const openDetail = useCallback((item: ActivityRecord) => { setFlashId(null); setSelected(item) }, [])
  const closeDetail = () => { setFlashId(selected?.id ?? null); setSelected(null) }
  useEffect(() => {
    if (flashId) listScrollRef.current?.querySelector(`[data-activity-id="${CSS.escape(flashId)}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [flashId])
  const [filterOpen, setFilterOpen] = useState(false)
  // Phone Back closes the filter menu first, like any sheet (29 Nov agent test: it left Activity).
  useBackLayer(filterOpen, () => setFilterOpen(false))
  // Rewards filter: points earned (point_transactions - not money, never in
  // the activity ledger) or rewards claimed as USDC (activity receives).
  const [rewardsTab, setRewardsTab] = useState<'earned' | 'claimed'>(() => (searchParams.get('rewards') === 'claimed' ? 'claimed' : 'earned'))
  // Earned: daily-task points plus scratch cards (points or USDC won) - a
  // scratched card's points row is shown as its card, not twice.
  const [earned, setEarned] = useState<{ id: string; points: number; usdcMicro?: number; reason: string; created_at: string }[] | null>(null)
  useEffect(() => {
    if (activeTab !== 'rewards' || earned) return
    const uid = rewardsUserId(userId, walletAddress)
    if (!uid) { setEarned([]); return }
    Promise.all([
      fetchPointHistory(uid, 200).catch(() => []),
      fetchScratchHistory(200).catch(() => []),
    ]).then(([rows, wins]) => {
      const pts = (rows as any[]).filter(p => p.points > 0 && p.reason !== 'scratch_card')
      const cards = wins.map(w => ({ id: `sc_${w.id}`, points: w.points, usdcMicro: w.kind === 'usdc' ? w.usdcMicro : undefined, reason: 'scratch_card', created_at: w.scratchedAt }))
      setEarned([...pts, ...cards].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)))
    }).catch(() => setEarned([]))
  }, [activeTab, earned, userId, walletAddress])
  const filterBtnRef = useRef<HTMLDivElement>(null)
  const [searchInput, setSearchInput] = useState('')
  // Search box tucks away while scrolling down the list, back on scroll up.
  const listScrollRef = useRef<HTMLDivElement>(null)
  const isDesktop = useMediaQuery(DESKTOP_QUERY)
  const [searchFocused, setSearchFocused] = useState(false)
  const searchHidden = useHideOnScroll(listScrollRef, searchFocused || !!searchInput)
  const bottomRef = useRef<HTMLDivElement>(null)
  const tokenFilter = new URLSearchParams(location.search).get('token')

  const { records, loading, loadingMore, error, hasMore, setFilter, setSearch, loadMore, refresh } = useActivity(walletAddress, filterForTab(activeTab))
  // The list fades in once, when it replaces the loading cards - not on
  // scroll-loading, a refresh or a new row (the class stays, so the
  // animation never restarts).
  // 19 Nov 2026: the rows (and their day labels) arrive one after another
  // as the page opens - from the saved list at once, or when the first load
  // replaces the loading cards. Once per visit (lib/staggerIn).
  const listRef = useRef<HTMLDivElement>(null)
  useStaggerIn(listRef, records.length > 0 && !loading, '[data-stagger], [data-activity-id]')

  // Debounce the search box → useActivity's `search` state, which re-queries
  // Supabase (see fetchActivity's search clause) rather than only filtering
  // whatever page of records happens to already be loaded - so a hash or
  // username from months ago still surfaces even if it isn't in the first
  // loaded page.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 300)
    return () => clearTimeout(t)
  }, [searchInput, setSearch])

  // One-time catch-up for P2P history that happened before this feature
  // existed - see backfillP2PActivity's own doc comment for why this is
  // safe to call every time this page mounts (self-deduplicating).
  useEffect(() => {
    if (!userId || !walletAddress) return
    // Reload only when it added rows - reloading every visit swapped the
    // list a second time (and dropped any pages already scrolled in).
    backfillP2PActivity(userId, walletAddress).then(wrote => { if (wrote) refresh() })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [userId, walletAddress])

  const handleTabChange = useCallback((tab: ActivityTab) => {
    setActiveTab(tab)
    setFilter(filterForTab(tab))
  }, [setFilter])

  useEffect(() => {
    const el = bottomRef.current
    if (!el) return
    const obs = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && hasMore && !loadingMore && !loading && !error && records.length > 0) loadMore()
    }, { threshold: 0.1 })
    obs.observe(el)
    return () => obs.disconnect()
  }, [hasMore, loadingMore, loading, loadMore, error, records.length])

  const showEarned = activeTab === 'rewards' && rewardsTab === 'earned'
  // Filtered, de-duplicated and grouped once per change of the records or
  // filter - not on every render (the search box hiding on scroll re-renders
  // this page mid-scroll).
  const groups = useMemo(() => {
    const earnHashes = new Set(records.filter(r => r.activityType === 'earn' && r.txHash).map(r => r.txHash!.toLowerCase()))
    // De-duplicate before the tab filter: dropping a swap's output leg needs
    // the swap row itself, which the Receive tab would otherwise filter out.
    const displayed = dedupeAndSortActivityRecords(tokenFilter
      ? records.filter(r => recordMovesToken(r, tokenFilter))
      : records
    ).filter(r => {
      if (r.activityType === 'deposit') return false
      // An Earn withdrawal's USDC coming back can also be picked up as a plain
      // receive (same transaction) - the Earn row says it better.
      if ((r.activityType === 'receive' || r.activityType === 'send') && r.txHash && earnHashes.has(r.txHash.toLowerCase())) return false
      const md: any = (r as any).metadata ?? {}
      // A merchant's other-chain → Arc transfer shows here only once it has landed
      // ("Cross-chain payment received"); while it runs it's in the Cross-chain Transfer.
      if (md.auto_convert && r.status !== 'completed') return false
      if (activeTab === 'merchant') return !!(md.merchant || md.auto_convert || md.merchantOrder || md.merchantPayment) && r.activityType !== 'send'
      if (activeTab === 'all')     return true
      if (activeTab === 'send')    return r.activityType === 'send'
      if (activeTab === 'receive') return r.activityType === 'receive'
      if (activeTab === 'swap')    return r.activityType === 'swap'
      if (activeTab === 'bulk')    return r.activityType === 'bulk'
      if (activeTab === 'earn')    return r.activityType === 'earn'
      if (activeTab === 'bridge')  return r.activityType === 'claim' || r.activityType === 'bridge' || r.activityType === 'withdraw'
      if (activeTab === 'p2p')     return r.activityType === 'p2p_sell_order' || r.activityType === 'p2p_refund' || r.activityType === 'p2p_purchase'
      if (activeTab === 'rewards') return isRewardClaim(r)
      return true
    })

    const groups = groupByDate(displayed)
    return groups
  }, [records, tokenFilter, activeTab])
  const listView = useMemo(() => isDesktop ? (<>
    {!showEarned && !loading && (
            <div className="px-4 lg:max-w-[1100px] lg:mx-auto">
              {groups.map(group => (
                <div key={group.label} className="mb-6">
                  <p data-stagger className="text-xs font-bold text-text-secondary mb-2 px-1">{group.label}</p>
                  <table style={{ width: '100%', borderCollapse: 'collapse', background: 'var(--surface)', border: '1px solid var(--soft-edge)', boxShadow: 'var(--soft-card)', borderRadius: 16, overflow: 'hidden' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border)', background: 'color-mix(in srgb, var(--text-primary) 3%, transparent)' }}>
                        {['Type', 'Details', 'Chain', 'Status', 'Time', 'Amount'].map((h, i) => (
                          <th key={h} style={{ textAlign: i === 5 ? 'right' : 'left', padding: '10px 16px', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {group.items.map(item => {
                        const row = deriveActivityRow(item)
                        return (
                          <tr key={item.id} data-activity-id={item.id} onClick={() => openDetail(item)} className={`desktop-table-row${item.id === flashId ? ' mp-last-opened' : ''}`}
                            style={{ cursor: 'pointer', borderTop: '1px solid color-mix(in srgb, var(--text-primary) 5%, transparent)', background: 'var(--dt-hover-bg, transparent)', transition: 'background-color 150ms ease' }}>
                            <td style={{ padding: '12px 16px', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{row.title}</td>
                            <td style={{ padding: '12px 16px', fontSize: 13, color: 'var(--text-secondary)' }}>{row.subtitle || '-'}</td>
                            <td style={{ padding: '12px 16px', fontSize: 13, color: 'var(--text-secondary)' }}>{row.chain || '-'}</td>
                            <td style={{ padding: '12px 16px', fontSize: 13, fontWeight: 600, color: row.statusColor }}>{row.statusLabel}</td>
                            <td style={{ padding: '12px 16px', fontSize: 13, color: 'var(--text-muted)' }}>{timeAgo(row.createdAt)}</td>
                            <td style={{ padding: '12px 16px', fontSize: 13, fontWeight: 700, color: row.isSwap ? 'var(--success-text)' : row.amountColor, textAlign: 'right' }}>
                              {row.isSwap
                                ? `+${formatAmt(row.metadata.amountOut ?? 0, row.metadata.tokenOut)} ${row.metadata.tokenOut || '?'}`
                                : `${row.amountPrefix}${formatAmt(row.amount, row.tokenSymbol)} ${row.tokenSymbol || 'USDC'}`}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
          )}</>
  ) : (
    <div>
            {!showEarned && !loading && groups.map(group => (
              <div key={group.label} className="px-4">
                <HistoryDay label={group.label}>
                  {group.items.map((item, i, arr) => (
                    <ActivityRow key={item.id} record={item} inPanel timeOnly
                      isFirst={i === 0} isLast={i === arr.length - 1}
                      onSelect={() => openDetail(item)} flash={item.id === flashId} />
                  ))}
                </HistoryDay>
              </div>
            ))}
          </div>
  ), [isDesktop, groups, flashId, showEarned, loading, openDetail])

  return (
    <div className="flex flex-col h-full overflow-hidden bg-bg">

      {/* Header and list share one scroll box: the header is sticky glass,
          so the list scrolls under it like Home. */}
      <div ref={listScrollRef} className="flex-1 overflow-y-auto" style={{ paddingBottom: 'var(--nav-space)' }}>
      {/* Header */}
      <div className="mp-glass-header sticky top-0 z-20">
        <div className="header-row px-5 pt-header pb-header justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-xl font-bold text-text-primary">Activity</h1>
            {/* Opened from an asset page's "See all": that token only - tap to clear. */}
            {tokenFilter && (
              <button onClick={() => navigateAll('/activity', { replace: true })}
                className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[12px] font-semibold"
                style={{ background: 'color-mix(in srgb, var(--brand) 16%, transparent)', color: 'var(--brand-text)', border: 'none', cursor: 'pointer' }}>
                {tokenFilter} <X className="w-3 h-3" />
              </button>
            )}
          </div>
          <button onClick={refresh} disabled={loading} aria-label="Refresh"
            className="mp-hit mp-hit-sm w-9 h-9 rounded-2xl flex items-center justify-center active:scale-95 disabled:opacity-40"
            style={{ background: 'var(--surface)', border: '1px solid color-mix(in srgb, var(--text-primary) 6%, transparent)' }}>
            <RefreshCw className={cn('w-4 h-4 text-text-secondary', loading && 'animate-spin')} />
          </button>
        </div>
        <div className="px-4 lg:max-w-[1100px] lg:mx-auto" style={{ ...collapseStyle(searchHidden, 72), paddingBottom: searchHidden ? 0 : 12 }}>
          <SearchField value={searchInput} onChange={setSearchInput} ariaLabel="Search username, wallet, or tx hash"
            // Longest first - the box shows the longest that fits beside the Filter chip.
            placeholder={['Search username, wallet, or tx hash', 'Username, wallet or tx hash', 'Username, wallet, tx hash', 'Name, wallet, tx hash', 'Name, wallet, hash', 'Search']}
            onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
            trailing={(() => {
              // "≡ Filter" chip; with a filter on it turns teal, names it, and its ✕ clears back to All.
              const on = activeTab !== 'all'
              const label = on ? (FILTERS.find(f => f.id === activeTab)?.label ?? 'Filter') : 'Filter'
              return (
                <div ref={filterBtnRef} className="flex-shrink-0 flex items-center rounded-full"
                  style={{ height: 34, background: on ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 7%, transparent)', color: on ? '#fff' : 'var(--text-primary)' }}>
                  <button type="button" onClick={() => setFilterOpen(o => !o)} aria-label={on ? `Filter: ${label}` : 'Filter'} aria-expanded={filterOpen}
                    className="mp-hit-y h-full flex items-center gap-1.5 active:opacity-70"
                    style={{ padding: on ? '0 4px 0 12px' : '0 13px 0 12px', background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
                      <path d="M4 6h16M4 12h11M4 18h6" />
                    </svg>
                    {label}
                  </button>
                  {on && (
                    <button type="button" onClick={() => { setFilterOpen(false); handleTabChange('all') }} aria-label="Clear filter"
                      className="h-full flex items-center active:opacity-70"
                      style={{ padding: '0 11px 0 4px', background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', opacity: 0.85 }}>
                      <X className="w-3.5 h-3.5" strokeWidth={2.6} />
                    </button>
                  )}
                </div>
              )
            })()} />
        </div>
      </div>

      {/* Body */}
        {activeTab === 'rewards' && (
          <div className="px-4 lg:max-w-[1100px] lg:mx-auto" style={{ display: 'flex', gap: 20, borderBottom: '1px solid var(--border)', marginTop: 4 }}>
            {(['earned', 'claimed'] as const).map(t => (
              <button key={t} onClick={() => setRewardsTab(t)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '8px 0 9px', fontSize: 14,
                fontWeight: rewardsTab === t ? 700 : 500, color: rewardsTab === t ? 'var(--text-primary)' : 'var(--text-secondary)',
                borderBottom: `2px solid ${rewardsTab === t ? 'var(--text-primary)' : 'transparent'}`, marginBottom: -1 }}>
                {t === 'earned' ? 'Rewards earned' : 'Claimed USDC'}
              </button>
            ))}
          </div>
        )}
        {showEarned && (
          <div className="px-4 pt-2 lg:max-w-[1100px] lg:mx-auto">
            {earned === null ? <SkeletonCards className="pt-2" /> : earned.length === 0 ? (
              <p className="text-center text-sm text-text-muted py-16">Points and scratch-card rewards you win will show here.</p>
            ) : earned.map(p => {
              const t = rewardTaskOf(p.reason)
              return (
                <HistoryRow key={p.id}
                  icon={<HistoryIcon tone="out" icon={t ? t.action : 'rewards'} />}
                  title={t ? t.done : p.reason === 'scratch_card' ? 'Scratch card won' : 'Points earned'}
                  meta={<><span style={{ color: 'var(--success-text)', fontWeight: 600 }}>{p.usdcMicro != null ? 'In your USDC rewards' : 'Earned'}</span> · {timeAgo(p.created_at)}</>}
                  right={p.usdcMicro != null
                    ? <div style={{ fontSize: 14, fontWeight: 700, color: '#2775CA' }}>+{fmtUsdcMicro(p.usdcMicro)} USDC</div>
                    : <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--brand-text)' }}>+{p.points} pts</div>} />
              )
            })}
          </div>
        )}
        {loading && records.length === 0 && <SkeletonCards className="px-4 pt-4" />}

        {error && !loading && (
          <div className="mx-4 mt-4 p-4 rounded-2xl lg:max-w-[1068px] lg:mx-auto" style={{ background: 'color-mix(in srgb, var(--danger) 10%, transparent)', border: '1px solid color-mix(in srgb, var(--danger) 20%, transparent)' }}>
            <p className="text-sm text-danger">{error}</p>
            <button onClick={refresh} className="mp-hit mt-2 text-xs text-danger underline">Try again</button>
          </div>
        )}

        {!showEarned && !loading && !error && groups.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 gap-2">
            <p className="text-text-secondary font-semibold">No activity yet</p>
            <p className="text-sm text-text-muted text-center px-8">Your transactions will appear here.</p>
          </div>
        )}

        {/* Phone: grouped rows. Desktop: a table, from the same `groups` and
            onSelect. Only the one on screen is rendered (both used to be,
            one hidden by CSS - every row twice on a phone), and it's built
            once per change of the list, so a re-render mid-scroll is cheap. */}
        <div ref={listRef}>{listView}</div>

        <div ref={bottomRef} className="py-2 flex justify-center">
          {loadingMore && <Loader2 className="w-5 h-5 text-text-muted animate-spin" />}
        </div>

        {!showEarned && !loading && records.length > 0 && (
          <p className="text-center text-[12px] text-text-muted pb-2">{records.length} records</p>
        )}
      </div>

      <AnimatePresence>
        {filterOpen && <FilterMenu key="filter" anchor={filterBtnRef.current} active={activeTab} onSelect={handleTabChange} onClose={() => setFilterOpen(false)} />}
      </AnimatePresence>
      <AnimatePresence>
        {selected && <DetailSheet key="detail" record={selected} onClose={closeDetail} />}
      </AnimatePresence>
    </div>
  )
}
