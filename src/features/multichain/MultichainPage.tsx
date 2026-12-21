import { backLayerPop } from '@/lib/backLayers'
import { useStaggerIn } from '@/lib/staggerIn'
import { useState, useEffect, useRef, lazy, Suspense } from 'react'
import { ArrowLeft } from 'lucide-react'
import { HistoryIcon } from '@/components/ui/HistoryRow'
import { CHAIN_LOGO_FILE, chainLogoSrc, chainLogoByName } from '@/lib/chainLogos'
import { enabledTransferDestinations } from '@/lib/transferDestinations'
import { RecoveryPanel } from './MultichainRecoveryPage'
// Transfer and claim forms render inline under the Hub's tabs (no page change).
const TransferSheetBody = lazy(() => import('./MultichainTransferPage').then(m => ({ default: m.MultichainTransferPage })))
const ClaimSheetBody = lazy(() => import('./MultichainClaimPage').then(m => ({ default: m.MultichainClaimPage })))
// Fetch both flows' code as soon as the Hub opens, so switching tabs or
// tapping a chain never shows a loading spinner in between.
const preloadHubFlows = () => { import('./MultichainTransferPage').catch(() => {}); import('./MultichainClaimPage').catch(() => {}) }
// While a flow's code loads: the shape of its card (title, line, balance box,
// button) instead of a spinner.
function InlineSpinner() {
  return (
    <div role="status" aria-busy="true" aria-label="Loading" style={{ margin: '4px 0', padding: 18, borderRadius: 20, background: 'var(--surface)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <Skeleton className="w-11 h-11 rounded-xl flex-shrink-0" />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 7 }}>
          <Skeleton className="h-4 w-1/2 rounded-full" />
          <Skeleton className="h-3 w-3/4 rounded-full" />
        </div>
      </div>
      <Skeleton className="h-14 w-full rounded-2xl" />
      <Skeleton className="h-12 w-full rounded-2xl" />
    </div>
  )
}
import { UB_CLAIM_CHAINS } from '@/lib/ubClaim'
import { canBringOverCctp } from '@/lib/gaslessBridge'
import { useMerchant, useBusinessTab, isMerchantClaim, useAccountKind } from '@/lib/merchant'
import { isChainEnabledForBring, isChainEnabledForSettle, isCoinEnabled } from '@/lib/featureFilters'
import { BRIDGE_TOKENS, prewarmTokenRoutes, type BridgeToken, type CctpxToken } from '@/lib/tokenBridge'
import { TokenBringList, type TokenBringChain } from './TokenBring'
import { BusinessMoney } from '@/features/merchant/BusinessMoney'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuthStore, useWalletStore, useUIStore } from '@/store'
import { formatAmount, timeAgo, copyToClipboard, trimTrailingZeros } from '@/lib/utils'
import { moveBreakdown, moveLabels, formatFee, formatMoveAmount, type MoveBreakdown } from '@/lib/moveFees'
import { subscribeToWalletClaims, type Claim as ServerClaim } from '@/lib/claimService'
import { useSettingsStore } from '@/store/settingsStore'
import { explorerTxUrl, arcExplorerTxUrl, ARC_CHAIN_KEY } from '@/lib/chainExplorers'
import { readExternalBalances, readExternalChainBalance, refreshScope, EXTERNAL_BALANCE_EVENT } from '@/blockchain/BlockchainManager'
import { refreshBalancesAfterTx } from '@/lib/balanceRefresh'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { motion, AnimatePresence } from 'framer-motion'
import { useSharedKeypadLift, KEYPAD_SPRING } from '@/hooks/useKeypadLift'
import { TxDetailPage, type TxDetail, type TxParty } from '@/components/ui/TxDetailPage'
import { ownAccountName } from '@/lib/ownName'
import { ChainScanner } from '@/components/ui/ChainScanner'
import { ChainScanSpinner, useScanningChain } from '@/components/ui/ChainScanSpinner'
import { DesktopHistoryPanel } from '@/components/ui/DesktopHistoryPanel'
import { DesktopTwoColumn } from '@/components/layout/DesktopTwoColumn'
import { HubPage, HubPageBack } from '@/components/multichain/HubPage'
import { TrackedMove, type TrackedMoveInfo } from '@/components/multichain/TrackedMove'
import { fetchCctpProgress } from '@/lib/cctpTracker'
import { backfillDeliveryHash, deliveryLookedUp } from '@/lib/deliveryBackfill'
import { isLeaveGuarded, requestLeave, useLeaveGuardStore } from '@/lib/leaveGuard'
import { Skeleton, SkeletonCards } from '@/components/ui/Skeleton'
import { appLocale } from '@/lib/appLocale'

// Below half a cent a balance shows as "0" - treat it as empty (no "$0 on
// 1 chain", no highlighted "0 USDC" row).
const DUST_USDC = 0.005
const CHAIN_LABELS: Record<string, string> = {
  Ethereum_Sepolia: 'Ethereum', Base_Sepolia: 'Base', Arbitrum_Sepolia: 'Arbitrum',
  Optimism_Sepolia: 'Optimism', Polygon_Sepolia: 'Polygon', Avalanche_Fuji: 'Avalanche',
  HyperEVM_Testnet: 'HyperEVM', Sei_Testnet: 'Sei', Sonic_Testnet: 'Sonic',
  Unichain_Sepolia: 'Unichain', World_Chain_Sepolia: 'World Chain',
  Linea_Sepolia: 'Linea', Ink_Testnet: 'Ink', Monad_Testnet: 'Monad',
  Morph_Testnet: 'Morph', Pharos_Testnet: 'Pharos', Plume_Testnet: 'Plume',
  XDC_Apothem: 'XDC', Codex_Testnet: 'Codex', Edge_Testnet: 'Edge',
  Injective_Testnet: 'Injective', Solana_Devnet: 'Solana',
}

type TabType = 'all' | 'pending' | 'success' | 'failed'
type HubTab = 'transfer' | 'bring' | 'activity' | 'recovery'
type FlowFocus = 'none' | 'processing' | 'result'

// A device-path UB claim waits up to 30 min for the deposit to confirm, then
// gives up; past this it isn't being sent on any more.
const UB_DEVICE_CLAIM_STALE_MS = 40 * 60 * 1000

interface ActivityItem {
  id: string
  type: 'claim' | 'transfer'
  // Marks a UB fund-recovery row specifically (see recoveryItems below) -
  // these are mapped onto the 'claim' type for icon/color/+amount reuse,
  // but are NOT a real row in the `claims` table and need their own title
  // ("this was a refund of a failed transfer", not "money arrived via a
  // claim") and their own tap behavior (no claim-tracking page to deep
  // link into).
  isRecovery?: boolean
  // 7-day withdrawal: when the funds return to the wallet.
  readyAt?: string
  // UB claim still running: server intent id, and whether the funds are
  // parked in Unified Balance waiting for auto-finish / Recover.
  ubIntentId?: string
  ubHeld?: boolean
  // UB claim made by an approved merchant - a customer payment.
  merchant?: boolean
  // Merchant Claim All (or the old auto-convert): one other-chain → Arc transfer covering several chains.
  autoConvert?: boolean
  // Merchant: a payment received on another chain (Hub only - not in the
  // main Activity page until it reaches Arc as "Cross-chain payment received").
  chainReceipt?: 'received' | 'converting' | 'converted'
  /** A chain receipt that is the merchant's own Transfer Funds from Arc. */
  ownReceipt?: boolean
  /** A merchant claim moving their own transferred funds back to Arc. */
  ownClaim?: boolean
  autoConvertChains?: string[]
  // 'ub' | 'cctp' when finished through Recover → "Recovered via UB/CCTP".
  recoveredVia?: string
  // Claim route; 'ub' claims come from the activity table (no claims row).
  // 'cctpx': EURC / cirBTC over Circle CCTPx (activity table too).
  route?: 'ub' | 'cctp' | 'cctpx'
  /** The coin moved: USDC when absent, or EURC / cirBTC. */
  tokenSymbol?: string
  status: 'pending' | 'success' | 'failed'
  amount: number
  // For claims: `amount` shows the real arrived figure once known.
  // claimedAmount/arrivedAmount are kept separately so the detail card can
  // show both explicitly when a real fee made them differ.
  claimedAmount?: number
  arrivedAmount?: number
  /** CCTP bring: MeshPort's fee taken before the burn, when recorded. */
  meshportFee?: number
  /** Unified Balance transfer: Gateway's fee paid on top of the amount. */
  feeOnTop?: number
  chain: string
  chainLabel: string
  timestamp: number
  // For claims: sourceTxHash = burn on the external chain, destinationTxHash
  // = mint on Arc. For transfers: sourceTxHash = departure on Arc,
  // destinationTxHash = arrival on the external chain. Kept as two explicit
  // fields (previously a single ambiguous `txHash` silently dropped whichever
  // side wasn't picked) so both sides of the journey can be shown at once.
  sourceTxHash?: string
  destinationTxHash?: string
  // The wallet address the transfer was actually sent to, on the
  // destination chain. Only populated going forward - Activity.bridge()
  // never recorded this before, so older rows won't have it.
  destinationAddress?: string
  error?: string
  /**
   * Failed after the money left (burned / deposited): finished in Recover,
   * shown as "Needs recovery" - never plain "Failed". A move that failed
   * before anything left the wallet is plain "Failed" with its reason.
   */
  needsRecovery?: boolean
}

/** Merchants: payments received on other chains, as Hub Activity rows (Hub only). */
async function loadChainReceiptItems(): Promise<ActivityItem[]> {
  try {
    const { isMerchantNow, refreshMerchant } = await import('@/lib/merchant')
    // The merchant check may still be loading when the Hub first loads.
    if (!isMerchantNow()) await refreshMerchant().catch(() => {})
    if (!isMerchantNow()) return []
    const { listChainReceipts, isOwnReceipt } = await import('@/lib/merchantPay')
    const { useAuthStore } = await import('@/store')
    const wallet = useAuthStore.getState().walletAddress
    return (await listChainReceipts(50)).map(r => ({
      id: `rcpt_${r.id}`, type: 'claim' as const, merchant: true, chainReceipt: r.status, ownReceipt: isOwnReceipt(r, wallet),
      status: 'success' as const, amount: r.amount, chain: r.chain,
      chainLabel: CHAIN_LABELS[r.chain] ?? r.chain.replace(/_(Sepolia|Testnet|Fuji)$/, '').replace(/_/g, ' '),
      timestamp: new Date(r.createdAt).getTime(), sourceTxHash: r.txHash,
    }))
  } catch { return [] }
}

/**
 * A merchant claim is "own" when the last money that arrived on that chain
 * before it was the merchant's own transfer (not a customer's payment).
 */
function markOwnClaims(items: ActivityItem[]): ActivityItem[] {
  const key = (c: string) => c === 'Polygon_Amoy_Testnet' ? 'Polygon_Sepolia' : c
  const receipts = items.filter(i => i.chainReceipt).sort((a, b) => b.timestamp - a.timestamp)
  return items.map(i => {
    if (!(i.type === 'claim' && i.merchant && !i.chainReceipt && !i.autoConvert)) return i
    const last = receipts.find(r => key(r.chain) === key(i.chain) && r.timestamp <= i.timestamp)
    return last?.ownReceipt ? { ...i, ownClaim: true } : i
  })
}

/** Bring / Transfer: what was sent, what landed and the fees, once the arrived amount is known. */
/** An amount of the item's coin: "$12.5" (USDC), "€12.5" (EURC), "0.0005 cirBTC". */
function itemMoney(item: ActivityItem, n: number): string {
  const sym = item.tokenSymbol || 'USDC'
  if (sym === 'USDC') return `$${formatAmount(n)}`
  if (sym === 'EURC') return `€${formatAmount(n)}`
  return `${trimTrailingZeros(n.toFixed(8)) || '0'} ${sym}`
}
/** The same, always with the coin's name: "$12.5 USDC", "€12.5 EURC", "0.0005 cirBTC". */
function itemMoneyUnit(item: ActivityItem, n: number): string {
  const sym = item.tokenSymbol || 'USDC'
  return sym === 'cirBTC' ? itemMoney(item, n) : `${itemMoney(item, n)} ${sym}`
}

function hubMove(item: ActivityItem): MoveBreakdown | null {
  if (item.isRecovery || item.chainReceipt || item.status !== 'success') return null
  return item.type === 'transfer'
    ? moveBreakdown('transfer', { amount: item.amount, arrivedAmount: item.arrivedAmount, meshportFee: item.meshportFee, feeOnTop: item.feeOnTop })
    : moveBreakdown('bring', { amount: item.amount, arrivedAmount: item.arrivedAmount, claimedAmount: item.claimedAmount, meshportFee: item.meshportFee })
}

/** Status line for a merchant's payment on another chain (Hub only). */
function chainReceiptLabel(item: ActivityItem): string | null {
  if (!item.chainReceipt) return null
  const chain = item.chainLabel || item.chain
  return item.chainReceipt === 'converted' ? 'Moved to Arc' : item.chainReceipt === 'converting' ? 'Moving to Arc' : `On ${chain}`
}

// Hub Activity shows the latest 20; See all opens the main Activity's Multichain tab.
const HUB_RECENT = 20

// Row / detail title for Hub Activity.
/** Who a transfer went to: "Self" (this wallet), else the short address - never just the chain. */
function transferWho(item: ActivityItem, own?: string | null): string | null {
  const to = item.destinationAddress
  if (!to) return null
  if (own && to.toLowerCase() === own.toLowerCase()) return 'Self'
  return to.length > 14 ? `${to.slice(0, 6)}…${to.slice(-4)}` : to
}

function hubItemTitle(item: ActivityItem, own?: string | null): string {
  const chain = item.chainLabel || item.chain
  // A transfer names who it went to (the chain is on the line below / in the receipt).
  const to = transferWho(item, own) ?? chain
  if (item.chainReceipt) return item.ownReceipt ? 'Own payment received' : `Payment received on ${chain}`
  if (item.autoConvert && item.type === 'claim') return item.status === 'pending' ? 'Funds moving to Arc' : 'Cross-chain payment received'
  // A merchant's claim moves other-chain money (already received) to Arc.
  if (item.merchant && item.type === 'claim') return item.ownClaim ? 'Moved to Arc (Own)' : 'Moved to Arc'
  // 7-day Unified Balance withdrawal still running (or a refund row).
  if (item.isRecovery) {
    if (item.status === 'pending') {
      const when = item.readyAt ? new Date(item.readyAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' }) : null
      return when ? `7-day withdrawal · returns ${when}` : '7-day withdrawal in progress'
    }
    return item.status === 'failed' ? `Withdrawal · ${chain}` : `Recovered via UB · ${chain}`
  }
  // "Recovered via …" only once the recovery actually finished.
  if (item.recoveredVia && item.status === 'success') {
    const via = `Recovered via ${item.recoveredVia.toUpperCase()}`
    return item.type === 'claim' ? `${via} · ${chain}` : `Transfer to ${to} · ${via}`
  }
  return item.type === 'claim' ? `Bring from ${chain}` : `Transfer to ${to}`
}

// A running move from Activity, in the shape the shared progress page follows.
function trackedInfo(item: ActivityItem, arrivedMint?: string): TrackedMoveInfo {
  return {
    kind: item.type === 'claim' ? 'bring' : 'transfer',
    route: item.route === 'ub' ? 'ub' : 'cctp',
    chain: item.chain,
    chainLabel: item.chainLabel || item.chain,
    amount: item.claimedAmount ?? item.amount,
    recipient: item.type === 'transfer' ? item.destinationAddress : undefined,
    sourceTxHash: item.sourceTxHash && item.sourceTxHash !== 'held' ? item.sourceTxHash : undefined,
    destinationTxHash: arrivedMint || item.destinationTxHash,
    ubIntentId: item.ubIntentId,
    arrivedAmount: item.arrivedAmount,
    meshportFee: item.meshportFee,
    feeOnTop: item.feeOnTop,
    timestamp: item.timestamp,
  }
}

// A CCTP move's burn: claims burn on the external chain, transfers on Arc.
const cctpBurnChain = (item: ActivityItem) => (item.type === 'claim' ? item.chain : ARC_CHAIN_KEY)
// Pending moves the CCTP tracker can follow (UB claims and merchant rows have their own).
const isTrackableCctp = (item: ActivityItem) =>
  item.status === 'pending' && item.route !== 'ub' && item.route !== 'cctpx' && !item.isRecovery && !item.chainReceipt && !item.autoConvert
  && !!item.sourceTxHash && /^0x[0-9a-fA-F]{64}$/.test(item.sourceTxHash)

// One logo per distinct chain for the scanning animation.
const SCAN_LOGOS = [...new Set(Object.values(CHAIN_LOGO_FILE))].map(f => ({ src: `/logos/chains/${f}.svg`, alt: f }))

// ── Hero card - ticket style. Left: Available To Transfer (on Arc).
// Right: Available To Bring (USDC on other chains, with their logos).
function HubHeroCard({ arcAvailable, claimAvailable, scanning, scanChain = null, balanceHidden, onToggleHidden, chains, bringLabel = 'Available To Bring', transferOnly = false, sendTo = [] }: {
  arcAvailable: number; claimAvailable: number; scanning: boolean; scanChain?: string | null; balanceHidden: boolean; onToggleHidden: () => void; bringLabel?: string
  /** Business accounts: no other-chain money here (that's in Balance) - the right half is where Transfer can send. */
  transferOnly?: boolean
  /** The networks Transfer offers now (business card's "Send to"). */
  sendTo?: ReadonlyArray<{ id: string; name: string; sdk: string }>
  chains: Array<{ id: string; label: string; balance: number }>
}) {
  const amountSize = (n: number) => {
    const digits = Math.trunc(Math.abs(n)).toString().length
    return digits >= 8 ? 15 : digits >= 6 ? 18 : digits >= 5 ? 20 : 22
  }
  const withFunds = chains.filter(c => c.balance >= DUST_USDC)
  const shown = withFunds.slice(0, 4)
  const extra = withFunds.length - shown.length
  const line: React.CSSProperties = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '100%' }
  // Wraps onto a second line on narrow phones rather than being cut off
  // ("AVAILABLE TO T…" at 320–360px).
  const label: React.CSSProperties = { fontSize: 12, fontWeight: 600, lineHeight: 1.3, color: 'rgba(255,255,255,0.85)', overflowWrap: 'normal', wordBreak: 'normal' }
  // Money is never cut off: on narrow phones the figure shrinks to fit its
  // half of the card (≈ 50vw - 40px wide; ~0.6em per character) instead.
  const amount = (n: number): React.CSSProperties => {
    const chars = `$${formatAmount(n)}`.length
    return { fontSize: `min(${amountSize(n)}px, calc((50vw - 40px) / ${(chars * 0.6).toFixed(2)}))`, fontWeight: 800, letterSpacing: '-0.4px', lineHeight: 1.15, color: '#fff', whiteSpace: 'nowrap' }
  }
  const sub: React.CSSProperties = { fontSize: 12, color: 'rgba(255,255,255,0.78)', ...line }
  const logo = (overlap: boolean): React.CSSProperties => ({
    width: 22, height: 22, borderRadius: '50%', background: '#fff', border: '2px solid var(--brand)',
    boxSizing: 'border-box', objectFit: 'cover', marginLeft: overlap ? -7 : 0, flexShrink: 0,
  })
  const bringText = balanceHidden ? '••••' : scanning && claimAvailable === 0 ? '…' : `$${formatAmount(claimAvailable)}`
  const bringSub = scanning && withFunds.length === 0 ? 'Checking chains…'
    : withFunds.length === 0 ? 'No funds on other chains'
    : `${withFunds.length} chain${withFunds.length === 1 ? '' : 's'}`

  return (
    <div style={{ position: 'relative', background: 'var(--brand)', borderRadius: 18, display: 'flex', color: '#fff', overflow: 'hidden' }}>
      {/* Left - Available To Transfer (Arc) */}
      <div style={{ flex: 1, minWidth: 0, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={label}>Available To Transfer</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: 22 }}>
          <img decoding="async" src="/logos/chains/arc.svg" alt="Arc" style={logo(false)} />
          {/* mp-hit: a finger-sized touch area around the 22px eye, same look. */}
          <button onClick={onToggleHidden} aria-label={balanceHidden ? 'Show balances' : 'Hide balances'} className="mp-hit"
            style={{ width: 22, height: 22, borderRadius: '50%', background: 'rgba(255,255,255,0.14)', border: 'none', padding: 0,
              display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}>
            {balanceHidden ? (
              <svg width="12" height="10" viewBox="0 0 22 18" fill="none">
                <path d="M2 2l18 14" stroke="#fff" strokeWidth="1.6" strokeLinecap="round"/>
                <path d="M6.5 5.5A9.7 9.7 0 011 9c2 3.5 5.5 6 10 6a9.5 9.5 0 005.5-1.8" stroke="#fff" strokeWidth="1.6" strokeLinecap="round"/>
                <path d="M9 3.5A10 10 0 0121 9a10.3 10.3 0 01-2.5 3.5" stroke="#fff" strokeWidth="1.6" strokeLinecap="round"/>
                <circle cx="11" cy="9" r="3" stroke="#fff" strokeWidth="1.6"/>
              </svg>
            ) : (
              <svg width="12" height="9" viewBox="0 0 22 16" fill="none">
                <ellipse cx="11" cy="8" rx="10" ry="7" stroke="#fff" strokeWidth="1.6"/>
                <circle cx="11" cy="8" r="3" stroke="#fff" strokeWidth="1.6"/>
              </svg>
            )}
          </button>
        </div>
        <span style={amount(arcAvailable)}>{balanceHidden ? '••••' : `$${formatAmount(arcAvailable)}`}</span>
        <span style={sub}>On Arc</span>
      </div>

      {/* Business (2 Dec 2026): where a transfer can go, so the card isn't half empty. */}
      {transferOnly && sendTo.length > 0 && <>
      <div style={{ width: 0, margin: '14px 0', borderLeft: '2px dashed rgba(255,255,255,0.35)' }} />
      <div style={{ flex: 1, minWidth: 0, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end', textAlign: 'right' }}>
        <span style={label}>Send To</span>
        <div style={{ display: 'flex', alignItems: 'center', height: 22 }}>
          {sendTo.slice(0, 4).map((c, i) => (
            <img decoding="async" key={c.id} src={chainLogoSrc(c.sdk)} alt={c.name} title={c.name}
              onError={e => { (e.currentTarget as HTMLImageElement).src = '/logos/chains/_fallback.svg' }}
              style={logo(i > 0)} />
          ))}
          {sendTo.length > 4 && (
            <span style={{ marginLeft: -7, height: 22, minWidth: 22, padding: '0 5px', boxSizing: 'border-box', borderRadius: 11,
              background: 'rgba(0,0,0,0.25)', border: '2px solid var(--brand)', fontSize: 12, fontWeight: 800,
              display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+{sendTo.length - 4}</span>
          )}
        </div>
        <span style={amount(sendTo.length)}>{sendTo.length}</span>
        <span style={sub}>{sendTo.length === 1 ? 'network' : 'networks'}</span>
      </div>
      <div style={{ position: 'absolute', left: '50%', top: -9, width: 18, height: 18, marginLeft: -9, borderRadius: '50%', background: 'var(--bg)' }} />
      <div style={{ position: 'absolute', left: '50%', bottom: -9, width: 18, height: 18, marginLeft: -9, borderRadius: '50%', background: 'var(--bg)' }} />
      </>}

      {!transferOnly && <>
      {/* Perforation */}
      <div style={{ width: 0, margin: '14px 0', borderLeft: '2px dashed rgba(255,255,255,0.35)' }} />

      {/* Right - Available To Bring (other chains) */}
      <div style={{ flex: 1, minWidth: 0, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'flex-end', textAlign: 'right' }}>
        <span style={label}>{bringLabel}</span>
        <div style={{ display: 'flex', alignItems: 'center', height: 22 }}>
          {shown.map((c, i) => (
            <img decoding="async" key={c.id} src={chainLogoSrc(c.id)} alt={c.label} title={c.label}
              onError={e => { (e.currentTarget as HTMLImageElement).src = '/logos/chains/_fallback.svg' }}
              style={logo(i > 0)} />
          ))}
          {extra > 0 && (
            <span style={{ marginLeft: -7, height: 22, minWidth: 22, padding: '0 5px', boxSizing: 'border-box', borderRadius: 11,
              background: 'rgba(0,0,0,0.25)', border: '2px solid var(--brand)', fontSize: 12, fontWeight: 800,
              display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+{extra}</span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, maxWidth: '100%' }}>
          {scanning && <ChainScanSpinner chain={scanChain} size={22} />}
          <span style={{ ...amount(claimAvailable), minWidth: 0 }}>{bringText}</span>
        </div>
        <span style={sub}>{bringSub}</span>
      </div>

      {/* Ticket notches */}
      <div style={{ position: 'absolute', left: '50%', top: -9, width: 18, height: 18, marginLeft: -9, borderRadius: '50%', background: 'var(--bg)' }} />
      <div style={{ position: 'absolute', left: '50%', bottom: -9, width: 18, height: 18, marginLeft: -9, borderRadius: '50%', background: 'var(--bg)' }} />
      </>}
    </div>
  )
}

/**
 * mode 'hub'    - /multichain. Normal users: Multichain Hub. Approved
 *                 merchants: "Cross-chain Transfer" (Transfer / Activity /
 *                 Recover); their other-chain money lives in the Business tab.
 * mode 'chains' - the business's other-chain money only (Chains + Claim All), shown inside
 *                 Business → Settlements. Same claim logic as before.
 */
export function MultichainPage({ mode = 'hub' }: { mode?: 'hub' | 'chains' } = {}) {
  useEffect(() => { preloadHubFlows() }, [])
  const chainsOnly = mode === 'chains'
  const isDesktop   = useMediaQuery('(min-width: 980px)')
  // Phones narrower than ~400px (SE, small Androids): compact tab labels.
  // Phones (most are 360-430px wide): short tab labels, or "Transfer Funds" was cut off.
  const narrow      = useMediaQuery('(max-width: 479px)')
  // Approved merchants get Manage money (CCTP chains, Claim All) instead of Bring Funds.
  const isMerchant  = useMerchant().isMerchant
  const accountKind = useAccountKind()
  // A business account on /multichain sees cross-chain transfer only: no
  // Bring Funds and no other-chain balance (that is settled in Business).
  const merchantTransfer = useBusinessTab() && !chainsOnly
  const navigate    = useNavigate()
  const walletAddress = useAuthStore(s => s.walletAddress)
  const { balance: arcBalance } = useWalletStore()
  const { showToastMessage } = useUIStore()
  // Admin Panel → Chains toggles - a chain disabled by admin is excluded
  // from balance scanning entirely, so it never contributes to "Available
  // to claim" here. Live subscription: re-enabling a chain picks it back up
  // on the next scan without needing a reload.
  const settingsMap = useSettingsStore((s) => s.settings)
  const settingsLoaded = useSettingsStore((s) => s.loaded)
  const loadSettings = useSettingsStore((s) => s.load)
  // See the identical fix + comment in MultichainClaimPage.tsx - without
  // this, the Hub's own "Available to claim" figure on the Claim Funds card
  // could include disabled chains' balances indefinitely if this page is
  // the first one opened in a session.
  useEffect(() => { loadSettings() }, [loadSettings])
  const [, setChainBalances] = useState<Array<{ id: string; label: string; balance: number }>>([])
  const [totalExternal, setTotalExternal] = useState(0)
  const [scanning, setScanning]           = useState(true)
  // Logo of the chain being checked, shown in the spinner next to Available To Bring.
  const scanChain = useScanningChain(walletAddress, scanning)
  // Every scanned chain (incl. zero balance) for the Bring in list; balances first.
  const [allChainRows, setAllChainRows]   = useState<Array<{ id: string; label: string; balance: number }>>([])
  const [scanNonce, setScanNonce]         = useState(0)
  const [tab, setTab]                     = useState<TabType>('all')
  const location = useLocation()
  // Returning from the claim page (Back) reopens Bring in.
  // Tab comes from router state, or ?tab= (search results, old /multichain-* links).
  const initialQuery = new URLSearchParams(location.search)
  // Set by the inline Transfer / Bring flow: while it's processing (or
  // showing its result) the Hub's title bar stops being pinned so the flow can
  // fill the screen; while processing the page also can't be scrolled.
  const [flowFocus, setFlowFocus] = useState<FlowFocus>('none')
  // Any money-moving step running anywhere (Recover, Claim All, a Bring…).
  const leaveGuardOn = useLeaveGuardStore(s => Object.keys(s.guards).length > 0)
  const [hubTab, setHubTab]               = useState<HubTab>(() => {
    if (chainsOnly) return 'bring'
    const t = (location.state as any)?.tab ?? initialQuery.get('tab') ?? (initialQuery.get('claim') || initialQuery.get('chain') ? 'bring' : null)
    return t === 'bring' || t === 'activity' || t === 'recovery' ? t : 'transfer'
  })
  // Manage money links (Claim All tracking, "open Manage money") reach a merchant's
  // Business → Settlements, keeping ?claim= / ?chain= so tracking still opens.
  useEffect(() => {
    if (merchantTransfer && hubTab === 'bring') navigate('/business' + location.search, { replace: true, state: { btab: 'settlements' } })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [merchantTransfer, hubTab])
  const [showRecovery, setShowRecovery]   = useState(() => initialQuery.get('tab') === 'recovery')
  // Tab requests arriving while already on the Hub (e.g. the inline transfer
  // form's "Open Recover") - location.state changes without a remount.
  useEffect(() => {
    const t = (location.state as any)?.tab
    if (t === 'transfer' || t === 'bring' || t === 'activity' || t === 'recovery') {
      setHubTab(t)
      if (t === 'recovery') setShowRecovery(true)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [location.key])
  // Inline forms under the tabs (Arc Bridge style - no page change, no pop-up).
  const [claimChain, setClaimChain] = useState<string | null>(() => initialQuery.get('chain'))
  // Bring's coin: USDC, or EURC / cirBTC over Circle CCTPx (lib/tokenBridge) -
  // personal accounts only; business Bring and Settle stay USDC.
  const [bringCoin, setBringCoin] = useState<BridgeToken>('USDC')
  // EURC / cirBTC routes looked up as the Hub opens, so the coin chips are ready.
  useEffect(() => { prewarmTokenRoutes() }, [])
  const [tokenBring, setTokenBring] = useState<TokenBringChain | null>(null)
  const lastTokenBring = useRef<TokenBringChain | null>(null)
  if (tokenBring) lastTokenBring.current = tokenBring
  // A claim being followed in Track Progress, shown inline under Bring Funds.
  // ?claim= in the URL (mirrored by the claim form) lets a refresh resume it.
  const [trackClaim, setTrackClaim] = useState<string | null>(() => initialQuery.get('claim') || (location.state as any)?.trackClaimId || null)
  const closeTracking = () => {
    setTrackClaim(null)
    // Strip ?claim= once the history entry below has settled.
    setTimeout(() => {
      const q = new URLSearchParams(window.location.search)
      if (q.has('claim')) { q.delete('claim'); navigate({ search: q.toString() ? `?${q}` : '' }, { replace: true, state: window.history.state?.usr }) }
    }, 60)
  }
  // Device/browser back while a claim form or Track Progress is open inline
  // closes it (back to the Bring Funds list) instead of leaving the Hub.
  // A Unified Balance claim followed from Hub Activity (no `claims` row -
  // TrackedMove follows its server intent).
  const [trackUb, setTrackUb] = useState<ActivityItem | null>(null)
  // A pending CCTP transfer/claim opened from Activity, followed live from Circle (TrackedMove).
  const [trackCctp, setTrackCctp] = useState<ActivityItem | null>(null)
  // Moves the tracker has seen arrive, before the server row catches up.
  const [arrived, setArrived] = useState<Record<string, string | undefined>>({})
  const markArrived = (id: string, mintTxHash?: string) =>
    setArrived(prev => (id in prev ? prev : { ...prev, [id]: mintTxHash }))
  // EURC / cirBTC brings saved before their Arc delivery hash was recorded: Circle's, once looked up.
  const [delivered, setDelivered] = useState<Record<string, string>>({})
  const bringSubOpen = (hubTab === 'bring' && (!!claimChain || !!tokenBring)) || !!(trackClaim || trackUb || trackCctp)
  useEffect(() => {
    if (!bringSubOpen) return
    let poppedByBack = false
    window.history.pushState({ ...(window.history.state ?? {}), mpHubSub: true }, '')
    const close = () => { setClaimChain(null); setTokenBring(null); setTrackUb(null); setTrackCctp(null); closeTracking() }
    const onPop = () => {
      // Back closed a sheet / keypad on top (lib/backLayers): not ours.
      if (backLayerPop()) return
      // A bring is processing in this panel: keep it open (put the entry
      // back), blink and ask; Leave closes it with the on-screen path.
      if (isLeaveGuarded()) {
        window.history.pushState({ ...(window.history.state ?? {}), mpHubSub: true }, '')
        requestLeave(close)
        return
      }
      poppedByBack = true; close()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // Closed with an on-screen button while still on the Hub: drop the
      // extra history entry so the next back press leaves the Hub normally.
      if (!poppedByBack && window.location.pathname === '/multichain') window.history.back()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bringSubOpen])
  // Same hide-balance setting as the Home screen's hero cards.
  const [balanceHidden, setBalanceHidden] = useState(() => {
    try { return localStorage.getItem('meshport_balance_hidden') === '1' } catch { return false }
  })
  const toggleBalanceHidden = () => setBalanceHidden(h => {
    const next = !h
    try { localStorage.setItem('meshport_balance_hidden', next ? '1' : '0') } catch {}
    return next
  })
  const [transferKey, setTransferKey] = useState(0)
  const [dbActivity, setDbActivity]       = useState<ActivityItem[]>([])
  const [loadingActivity, setLoadingActivity] = useState(true)
  const [selectedItem, setSelectedItem]   = useState<ActivityItem | null>(null)
  // A finished Transfer saved without what arrived (14 Dec 2026): read it from
  // Circle's record once and keep it on the row, so its receipt shows
  // "Receiver got" and the fee.
  const [lateArrived, setLateArrived] = useState<Record<string, { arrived: number; meshportFee: number }>>({})
  useEffect(() => {
    const it = selectedItem
    if (!it || it.type !== 'transfer' || it.status !== 'success' || it.arrivedAmount != null || !it.sourceTxHash || !walletAddress) return
    let live = true
    const burn = it.sourceTxHash
    import('@/lib/moveArrived').then(({ transferReceived }) => transferReceived({ txHash: burn, wallet: walletAddress, token: it.tokenSymbol, destChain: it.chain, destTxHash: it.destinationTxHash, recipient: it.destinationAddress })).then(a => {
      if (!a || !live) return
      setLateArrived(m => ({ ...m, [it.id]: a }))
      void import('@/lib/ActivityService').then(({ setActivityArrived }) => setActivityArrived(burn, walletAddress, a.arrived, a.meshportFee))
    }).catch(() => {})
    return () => { live = false }
  }, [selectedItem, walletAddress])
  // The row last opened flashes once (same highlight as the main Activity).
  const [flashId, setFlashId]             = useState<string | null>(null)
  // Server-owned claims (Supabase `claims` table) - this is the ONLY source
  // of truth for claim state. Populated + kept live via Realtime.
  const [serverClaims, setServerClaims]   = useState<ServerClaim[]>([])

  // Subscribe to this wallet's claim rows - updates arrive even if the claim
  // was submitted from a different tab/device, and keep flowing regardless
  // of whether the claim page that started it is still mounted.
  useEffect(() => {
    if (!walletAddress) return
    const unsubscribe = subscribeToWalletClaims(walletAddress, setServerClaims)
    return unsubscribe
  }, [walletAddress])

  // Processing claims are only those in intermediate states
  // Supabase is the single source of truth - no age-based filtering
  const processingClaims = serverClaims.filter(c =>
    ['submitted', 'bridging', 'verifying', 'settling'].includes(c.status)
  )

  // No background bridge jobs - using Supabase claims as single source of truth

  // Scan external wallet balances.
  // Re-runs whenever the server-owned claim list changes (e.g. right after a
  // burn is submitted) - not just once on mount - so "Available to claim"
  // doesn't keep showing funds that are already mid-bridge. The live RPC
  // balance itself already reflects only what's actually left on each chain
  // (burning removes just the claimed amount), so no chain is ever zeroed
  // out wholesale here - that would incorrectly hide any remaining balance
  // on a chain that still has funds left after a partial claim.
  // RPC-USAGE FIX (2026-09-21): this used to ALSO re-run the full scan on
  // every 'visibilitychange' and every 60s - same issue already found and
  // fixed on HomePage.tsx (see that file's own comment for the full
  // writeup, including the real Alchemy 429 incident this pattern caused
  // previously). Removed the visibilitychange trigger entirely; replaced
  // blind polling with a Realtime subscription on claims/activity for this
  // wallet, so a refresh fires reactively exactly when a claim or transfer
  // actually completes - patching ONLY the one chain that changed
  // (readExternalChainBalance) via chainBalancesMapRef, not a full rescan.
  // The periodic interval is kept only as a backstop (60s -> 5min) for the
  // one case Realtime can't see: funds arriving on an external chain
  // completely outside MeshPort's own claim/transfer flow.
  const chainBalancesMapRef = useRef<Record<string, number>>({})
  const processingClaimsKey = processingClaims.map(c => `${c.id}:${c.status}`).join(',')
  useEffect(() => {
    if (!walletAddress) { setScanning(false); return }
    let cancelled = false
    // Re-entrancy guard, mirroring HomePage's `inFlight` exactly. The
    // interval and a reactive Realtime trigger can fire within the same
    // tick; without this, both start their own promise chain and both call
    // setState. The RPC layer was already protected - cache.dedupe() shares
    // one in-flight request per `external:<wallet>:<settings>` key, so this
    // never caused duplicate network traffic - but the duplicated chains
    // and setChainBalances/setTotalExternal churn were real and pointless.
    let inFlight = false
    const applyChainMap = (map: Record<string, number>) => {
      const withBalance = Object.entries(map)
        .filter(([, balance]) => balance >= DUST_USDC)
        .map(([id, balance]) => ({ id, label: CHAIN_LABELS[id] ?? id, balance }))
      setChainBalances(withBalance)
      setTotalExternal(withBalance.reduce((s, c) => s + c.balance, 0))
      setAllChainRows(Object.entries(map)
        .map(([id, balance]) => ({ id, label: id === 'Polygon_Sepolia' ? 'Polygon Amoy' : id.replace(/_/g, ' '), balance }))
        .sort((x, y) => (y.balance >= DUST_USDC ? 1 : 0) - (x.balance >= DUST_USDC ? 1 : 0) || y.balance - x.balance))
    }
    const fullScan = () => {
      if (inFlight) return
      inFlight = true
      readExternalBalances(walletAddress, settingsMap, settingsLoaded).then(({ chains: results }) => {
        if (cancelled) return
        const map: Record<string, number> = {}
        for (const r of results) map[r.chainId] = r.balance
        chainBalancesMapRef.current = map
        applyChainMap(map)
        setScanning(false)
      }).catch(() => { /* readExternalBalances resolves 0 per failed chain; nothing to surface */ })
        .finally(() => { inFlight = false })
    }
    // Targeted single-chain refresh - patches one entry in the known
    // per-chain map and re-derives chainBalances/totalExternal from it,
    // instead of re-scanning every chain.
    const applyOne = (chainId: string, balance: number) => {
      if (cancelled) return
      chainBalancesMapRef.current = { ...chainBalancesMapRef.current, [chainId]: balance }
      applyChainMap(chainBalancesMapRef.current)
    }
    const refreshOneChain = (chainId: string) => {
      readExternalChainBalance(chainId as any, walletAddress).then(b => applyOne(chainId, b)).catch(() => {})
    }
    // A bridge/deposit this app just sent moved funds on an external chain.
    const onExternal = (e: Event) => {
      const d = (e as CustomEvent).detail || {}
      if (d.chainId) applyOne(d.chainId, d.balance)
    }
    window.addEventListener(EXTERNAL_BALANCE_EVENT, onExternal)
    fullScan()
    // Live updates come from EXTERNAL_BALANCE_EVENT (chain events, and the
    // app-wide catch-up in blockchain/externalLiveWatch.ts); this is a backstop.
    const iv = setInterval(fullScan, 5 * 60_000)

    let unsubBalance: (() => void) | null = null
    Promise.all([import('@/lib/supabase'), import('@/lib/chatService')]).then(([{ supabase }, { subscribeWithRetry }]) => {
      if (cancelled) return
      unsubBalance = subscribeWithRetry(supabase, 'multichain-hub-page-balance-' + walletAddress.slice(2, 10).toLowerCase(), c => c
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'claims', filter: `wallet_address=eq.${walletAddress.toLowerCase()}` },
          (payload: any) => {
            if (payload.new?.status === 'completed' && payload.old?.status !== 'completed' && payload.new?.source_chain) {
              // Refresh the source chain's external balance (drop stale aggregate cache too).
              refreshOneChain(payload.new.source_chain)
              refreshScope({ kind: 'external', wallet: walletAddress, chains: [payload.new.source_chain] })
              // Refresh the Arc balance - the mint landed, so the "Available to Transfer"
              // figure should update immediately rather than waiting for the next poll.
              refreshBalancesAfterTx(walletAddress)
            }
          })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'activity', filter: `wallet_address=eq.${walletAddress.toLowerCase()}` },
          (payload: any) => {
            if (payload.new?.activity_type === 'bridge' && payload.new?.status === 'completed' && payload.old?.status !== 'completed' && payload.new?.destination_chain) {
              // Refresh the destination chain's external balance and drop the aggregate.
              refreshOneChain(payload.new.destination_chain)
              refreshScope({ kind: 'external', wallet: walletAddress, chains: [payload.new.destination_chain] })
            }
          }), { onReconnect: () => { fullScan() } })
    })

    return () => { cancelled = true; clearInterval(iv); unsubBalance?.(); window.removeEventListener(EXTERNAL_BALANCE_EVENT, onExternal) }
  }, [walletAddress, processingClaimsKey, settingsMap, settingsLoaded, scanNonce])

  const reloadActivityRef = useRef<(() => void) | null>(null)
  // Load completed activity from DB - shared across all devices via Supabase
  const serverClaimsKey = serverClaims.map(c => `${c.id}:${c.status}`).join(',')
  useEffect(() => {
    if (!walletAddress) { setLoadingActivity(false); return }

    // Only the newest load may apply its result (the 30s refresh and a
    // claims change can overlap; an older response must not win).
    let seq = 0
    let disposed = false
    const loadActivity = () => import('@/lib/ActivityService').then(async ({ fetchActivity }) => {
      const mySeq = ++seq
      const current = () => !disposed && mySeq === seq
      try {
        // Transfers-out still come from the `activity` table - multichain
        // sends don't have a server-tracked state machine of their own.
        // Merchant receipts load alongside (they used to wait for the transfers).
        const receiptsPromise = loadChainReceiptItems()
        const bridges = await fetchActivity(walletAddress, { activityType: 'bridge', limit: 200, includePendingBridge: true })

        // Claims: `serverClaims` (the `claims` table, kept live via
        // subscribeToWalletClaims) is the ONLY source of truth for claim
        // state - build Activity rows straight from it instead of from a
        // separately-written `activity` row. Previously backgroundBridge.ts
        // wrote its own `activity` row on burn AND submitClaim() wrote a
        // `claims` row for that same burn - so every claim rendered as two
        // near-identical cards (one here, one in the old "Processing
        // Claims" section). Sourcing from one table fixes that for good,
        // and since `claims` rows persist indefinitely, this also gives
        // full history (not just in-flight claims) with no extra fetch.
        const claimItems: ActivityItem[] = serverClaims.map(c => {
          const label = CHAIN_LABELS[c.sourceChain]
            ?? c.sourceChain.replace('_Sepolia', '').replace('_Testnet', '').replace('_Fuji', '').replace(/_/g, ' ').trim()
          // Show the real, verified arrived amount once known (parsed
          // directly from the on-chain Transfer log at completion) rather
          // than always showing the originally-claimed figure - a real
          // CCTP/relay fee (confirmed in practice: ~2.5%) means these can
          // genuinely differ, and showing "claimed" as if it were "arrived"
          // was misleading. Falls back to the claimed amount before
          // completion, or if completed via the CCTP-log path which doesn't
          // currently capture the real transfer amount.
          const displayAmount = c.arrivedAmount ?? c.amount
          return {
            id:         c.id,
            type:       'claim',
            status:     c.status === 'completed' ? 'success' : c.status === 'failed' ? 'failed' : 'pending',
            // A claims row only exists once the burn happened - its money moved.
            // A Settle all network is recovered on its settlement, not here.
            needsRecovery: c.status === 'failed' && !c.settlementId,
            amount:     displayAmount,
            claimedAmount: c.amount,
            arrivedAmount: c.arrivedAmount ?? undefined,
            meshportFee: c.meshportFee ?? undefined,
            chain:      c.sourceChain,
            chainLabel: label || 'Chain',
            timestamp:  new Date(c.createdAt).getTime(),
            sourceTxHash:      c.txHash,
            destinationTxHash: c.destinationTxHash ?? undefined,
            error:      c.error ?? undefined,
            route:      'cctp',
            recoveredVia: c.recoveredVia ?? undefined,
            // A merchant's claim from another chain = customer payments to Arc.
            merchant:   isMerchantClaim({ createdAt: c.createdAt, sourceChain: c.sourceChain }),
          }
        })

        // fetchActivity('bridge') intentionally also returns 'claim' rows -
        // see ActivityService.ts's `activity_type=in.(bridge,claim)` - for
        // the global Activity page's "Multichain" tab, which groups both
        // together. But claim items here are already built directly from
        // `serverClaims` above, so including 'claim' rows from this fetch
        // too rendered every claim TWICE: once correctly ("Claim from X",
        // +amount) and once mislabeled by the transfer template ("Transfer
        // to Arc", -amount, since it assumes an outgoing send). Filter them
        // out - only genuine 'bridge' rows belong in this list.
        // Unified Balance claims (direct or recovered) - written to `activity`
        // by lib/ubClaim.ts since UB has no `claims` row.
        const ubClaimItems: ActivityItem[] = bridges
          .filter((item: any) => item.activityType === 'claim' && item.metadata?.route === 'ub' && !item.metadata?.nothing_moved)
          .map((item: any) => ({
            id:         item.id ?? item.txHash,
            type:       'claim',
            route:      'ub',
            recoveredVia: item.metadata?.recovered_via || undefined,
            status:     item.status === 'failed' ? 'failed' : item.status === 'pending' ? 'pending' : 'success',
            needsRecovery: item.status === 'failed',
            error:      item.error || undefined,
            amount:     item.amount ?? 0,
            claimedAmount: item.metadata?.claimed_amount != null ? Number(item.metadata.claimed_amount) : undefined,
            arrivedAmount: item.amount ?? undefined,
            chain:      item.sourceChain || '',
            chainLabel: CHAIN_LABELS[item.sourceChain] ?? String(item.sourceChain || 'Chain').replace(/_(Sepolia|Testnet|Fuji)$/,'').replace(/_/g, ' '),
            timestamp:  new Date(item.createdAt).getTime(),
            // Only a real source-chain deposit hash is shown as the source tx.
            sourceTxHash:      item.metadata?.hasRealSourceHash === false || item.metadata?.recovered_via ? undefined : item.txHash,
            destinationTxHash: item.destinationTxHash ?? undefined,
            ubIntentId: item.metadata?.ub_intent_id || undefined,
            // Held: flagged by the server or the app - or a device-path UB
            // claim (no server intent) still pending well past the device's
            // 30-min wait, so it's no longer being sent: it's safe in the
            // Unified Balance, finish it from Recover (not "Verifying").
            ubHeld:     !!item.metadata?.ub_held
              || (item.metadata?.route === 'ub' && item.status === 'pending' && !item.metadata?.ub_intent_id
                && Date.now() - new Date(item.createdAt).getTime() > UB_DEVICE_CLAIM_STALE_MS),
            merchant:   isMerchantClaim(item),
            autoConvert: !!item.metadata?.auto_convert,
            autoConvertChains: Array.isArray(item.metadata?.chains) ? item.metadata.chains : undefined,
          }))

        const bridgeItems: ActivityItem[] = bridges
          .filter((item: any) => item.activityType === 'bridge')
          .map((item: any) => ({
          id:         item.id ?? item.txHash ?? Math.random().toString(),
          type:       'transfer',
          // Real row status - pending transfers stay trackable, failed ones show as failed.
          status:     item.status === 'failed' ? 'failed' : item.status === 'pending' ? 'pending' : 'success',
          amount:     item.amount ?? 0,
          // What the receiver got after Circle's / Gateway's fee (filled in by transfer-worker).
          arrivedAmount: item.arrivedAmount ?? undefined,
          meshportFee: item.metadata?.meshport_fee != null ? Number(item.metadata.meshport_fee) : undefined,
          feeOnTop: item.metadata?.fee_on_top != null ? Number(item.metadata.fee_on_top) : undefined,
          chain:      item.metadata?.destinationChain || item.destinationChain || item.metadata?.toChain || item.toChain || item.metadata?.sourceChain || item.sourceChain || '',
          chainLabel: (() => {
            const raw = item.metadata?.destinationChain || item.destinationChain || item.metadata?.toChain || item.toChain || item.metadata?.chain || item.chain || item.metadata?.sourceChain || item.sourceChain || ''
            if (!raw) return 'Chain'
            if (CHAIN_LABELS[raw]) return CHAIN_LABELS[raw]
            return raw.replace('_Sepolia','').replace('_Testnet','').replace('_Fuji','').replace(/_/g,' ').replace(/\s+/g,' ').trim() || 'Chain'
          })(),
          timestamp:  new Date(item.createdAt).getTime(),
          sourceTxHash:      item.txHash,
          destinationTxHash: item.destinationTxHash ?? undefined,
          destinationAddress: item.counterpartyAddress ?? undefined,
          recoveredVia: item.metadata?.recovered_via || undefined,
          error:        item.error || undefined,
          needsRecovery: item.status === 'failed' && !item.metadata?.nothing_moved,
          tokenSymbol:  item.tokenSymbol || 'USDC',
          ...(item.tokenSymbol && item.tokenSymbol !== 'USDC' ? { route: 'cctpx' as const } : {}),
        }))

        // EURC / cirBTC brought in over Circle CCTPx (TokenBring → Bring):
        // an activity row only - no claims row, no Unified Balance intent.
        const cctpxClaimItems: ActivityItem[] = bridges
          .filter((item: any) => item.activityType === 'claim' && item.metadata?.route === 'cctpx' && !item.metadata?.nothing_moved)
          .map((item: any) => ({
            id:         item.id ?? item.txHash,
            type:       'claim',
            route:      'cctpx',
            tokenSymbol: item.tokenSymbol || 'EURC',
            status:     item.status === 'failed' ? 'failed' : item.status === 'pending' ? 'pending' : 'success',
            amount:     item.amount ?? 0,
            claimedAmount: item.metadata?.claimed_amount != null ? Number(item.metadata.claimed_amount) : undefined,
            // What landed, once saved (lib/moveArrived); until then the amount sent.
            arrivedAmount: item.status === 'completed' ? (item.arrivedAmount ?? item.amount ?? undefined) : undefined,
            meshportFee: item.metadata?.meshport_fee != null ? Number(item.metadata.meshport_fee) : undefined,
            chain:      item.sourceChain || '',
            chainLabel: CHAIN_LABELS[item.sourceChain] ?? String(item.sourceChain || 'Chain').replace(/_(Sepolia|Testnet|Fuji)$/,'').replace(/_/g, ' '),
            timestamp:  new Date(item.createdAt).getTime(),
            sourceTxHash: item.txHash,
            destinationTxHash: item.destinationTxHash ?? undefined,
            error:      item.error || undefined,
          }))

        // Bring Funds that failed before anything left the source chain
        // (lib/failure.ts) - plain "Failed" with the reason, nothing to recover.
        const failedBringItems: ActivityItem[] = bridges
          .filter((item: any) => item.activityType === 'claim' && item.status === 'failed' && item.metadata?.nothing_moved)
          .map((item: any) => ({
            id:         item.id,
            type:       'claim',
            status:     'failed',
            tokenSymbol: item.tokenSymbol || 'USDC',
            amount:     item.amount ?? 0,
            chain:      item.sourceChain || '',
            chainLabel: CHAIN_LABELS[item.sourceChain] ?? String(item.sourceChain || 'Chain').replace(/_(Sepolia|Testnet|Fuji)$/,'').replace(/_/g, ' '),
            timestamp:  new Date(item.createdAt).getTime(),
            error:      item.error || undefined,
          }))

        // UB fund-recovery rows (activity_type: 'withdraw', see
        // lib/ubFundRecovery.ts) - a byproduct of a failed multichain
        // transfer, so they belong here in the Multichain Hub view, not
        // dropped silently now that fetchActivity('bridge') also returns
        // them (see ActivityService.ts). Mapped onto the SAME shape as a
        // claim rather than a new 'transfer'/'recovery' type: both
        // represent money arriving INTO the Arc wallet from an external
        // process, so every existing branch below that keys off
        // type === 'claim' (the +amount sign, "money arriving" framing,
        // direction of source/destination tx labels) already does the
        // right thing here with zero further changes needed.
        const recoveryItems: ActivityItem[] = bridges
          .filter((item: any) => item.activityType === 'withdraw' && item.metadata?.ub_recovery)
          .map((item: any) => ({
            id:         item.id ?? item.txHash ?? Math.random().toString(),
            type:       'claim',
            isRecovery: true,
            recoveredVia: 'ub',
            readyAt:    item.metadata?.eligible_at || undefined,
            status:     item.status === 'completed' ? 'success' : item.status === 'failed' ? 'failed' : 'pending',
            needsRecovery: item.status === 'failed',
            amount:     item.amount ?? 0,
            chain:      ARC_CHAIN_KEY,
            chainLabel: 'Unified Balance',
            timestamp:  new Date(item.createdAt).getTime(),
            sourceTxHash:      item.metadata?.init_tx_hash || undefined,
            destinationTxHash: item.metadata?.completed_tx_hash || undefined,
          }))

        // A Unified Balance transfer whose destination mint never happened
        // (lib/ubFundRecovery.ts recordUbStuckTransfer): the money left the
        // wallet and waits in Recover for the user to send it on or refund
        // it - a "Needs recovery" transfer that opens Recover.
        const stuckItems: ActivityItem[] = bridges
          .filter((item: any) => item.activityType === 'withdraw' && item.metadata?.ub_stuck_transfer && item.status === 'pending')
          .map((item: any) => {
            const dest = item.metadata?.destination_chain || item.destinationChain || ''
            return {
              id:         item.id ?? item.txHash,
              type:       'transfer',
              route:      'ub',
              status:     'failed',
              needsRecovery: true,
              amount:     item.amount ?? 0,
              chain:      dest,
              chainLabel: item.metadata?.destination_label || CHAIN_LABELS[dest] || String(dest || 'Chain').replace(/_(Sepolia|Testnet|Fuji)$/, '').replace(/_/g, ' '),
              timestamp:  new Date(item.createdAt).getTime(),
              sourceTxHash: item.metadata?.deposit_tx || undefined,
              destinationAddress: item.metadata?.destination_address || item.counterpartyAddress || undefined,
              error:      'Waiting in Recover - send it on or return it to your wallet',
            }
          })

        const receiptItems = await receiptsPromise
        if (!current()) return
        setDbActivity(markOwnClaims([...claimItems, ...ubClaimItems, ...cctpxClaimItems, ...bridgeItems, ...failedBringItems, ...recoveryItems, ...stuckItems, ...receiptItems]).sort((a, b) => b.timestamp - a.timestamp))
      } catch {
        // Even if the rest fails, a merchant still sees payments on other chains.
        const receipts = await loadChainReceiptItems()
        if (current()) setDbActivity(receipts)
      }
      finally { if (current()) setLoadingActivity(false) }
    })

    // Load immediately
    loadActivity()

    // Also refresh Arc balance from chain directly - works on any device
    const refreshBalance = async () => {
      try {
        const { readUSDCBalanceOrThrow } = await import('@/lib/arcService')
        const bal = await readUSDCBalanceOrThrow(walletAddress) // throws offline: keep the last balance
        useWalletStore.getState().setBalance?.(bal)
      } catch {}
    }
    refreshBalance()

    // Refresh every 30s - picks up claims from other devices automatically
    const interval = setInterval(() => {
      loadActivity()
      refreshBalance()
    }, 30_000)

    // A transfer's row changed (e.g. Processing → Completed once it lands):
    // reload at once instead of waiting for the next 30s refresh, so the
    // list never says "Processing" after the transfer has finished.
    let soon: ReturnType<typeof setTimeout> | undefined
    const reloadSoon = () => { clearTimeout(soon); soon = setTimeout(loadActivity, 400) }
    reloadActivityRef.current = reloadSoon
    let unsubActivity: (() => void) | null = null
    Promise.all([import('@/lib/supabase'), import('@/lib/chatService')]).then(([{ supabase }, { subscribeWithRetry }]) => {
      if (disposed) return
      unsubActivity = subscribeWithRetry(supabase, 'multichain-hub-activity-' + walletAddress.slice(2, 10).toLowerCase(), c => c
        .on('postgres_changes', { event: '*', schema: 'public', table: 'activity', filter: `wallet_address=eq.${walletAddress.toLowerCase()}` }, reloadSoon),
        { onReconnect: reloadSoon })
    })

    return () => { disposed = true; clearInterval(interval); clearTimeout(soon); unsubActivity?.(); reloadActivityRef.current = null }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [walletAddress, serverClaimsKey])

  // Opening the Activity tab always shows the latest.
  useEffect(() => { if (hubTab === 'activity') reloadActivityRef.current?.() }, [hubTab])

  // Use dbActivity as the single source of truth for activity
  // Arrival seen on-chain wins over a row that still says "pending".
  // Business accounts: cross-chain transfers (and their recoveries) only -
  // customer payments and settlements live in the Business tab.
  const allItems: ActivityItem[] = dbActivity
    .filter(i => !merchantTransfer || i.type === 'transfer' || i.isRecovery)
    .map(i => (i.status === 'pending' && i.id in arrived
      ? { ...i, status: 'success' as const, destinationTxHash: i.destinationTxHash || arrived[i.id] }
      : i))
    .map(i => (!i.destinationTxHash && delivered[i.id] ? { ...i, destinationTxHash: delivered[i.id] } : i))
    .sort((a, b) => b.timestamp - a.timestamp)

  // Finished EURC / cirBTC brings with no Arc delivery hash: ask Circle (a few at a time, newest first).
  useEffect(() => {
    if (!walletAddress) return
    const rows = dbActivity.filter(i => i.type === 'claim' && i.route === 'cctpx' && i.status === 'success' && !i.destinationTxHash
      && !(i.id in delivered) && !deliveryLookedUp(i.sourceTxHash)).slice(0, 5)
    for (const i of rows) {
      void backfillDeliveryHash({ txHash: i.sourceTxHash, sourceChain: i.chain, tokenSymbol: i.tokenSymbol, walletAddress, completed: true })
        .then(h => { if (h) setDelivered(prev => ({ ...prev, [i.id]: h })) })
    }
  }, [dbActivity, walletAddress]) // eslint-disable-line react-hooks/exhaustive-deps -- `delivered` only gates repeats

  // Follow pending CCTP moves in the background while the Hub is open, so
  // the list flips to Completed on its own (no need to open each one).
  const trackableKey = dbActivity.filter(isTrackableCctp).map(i => i.id).join(',')
  useEffect(() => {
    const pending = dbActivity.filter(isTrackableCctp)
    if (!pending.length) return
    let stop = false
    const check = async () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
      for (const it of pending) {
        if (stop) return
        const p = await fetchCctpProgress(cctpBurnChain(it), it.sourceTxHash!, it.destinationTxHash)
        if (!stop && p?.stage === 'done') markArrived(it.id, p.mintTxHash)
      }
    }
    void check()
    const iv = setInterval(check, 15_000)
    return () => { stop = true; clearInterval(iv) }
  }, [trackableKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = tab === 'all'
    ? [...allItems].sort((a, b) => {
        // Pending always first
        if (a.status === 'pending' && b.status !== 'pending') return -1
        if (b.status === 'pending' && a.status !== 'pending') return 1
        return b.timestamp - a.timestamp
      })
    : allItems.filter(i => i.status === tab)
  const pendingCount = allItems.filter(i => i.status === 'pending').length
  // The history rows arrive one after another as the Hub opens (19 Nov 2026).
  const hubRevealRef = useRef<HTMLDivElement>(null)
  useStaggerIn(hubRevealRef, !(loadingActivity && filtered.length === 0) && filtered.length > 0)
  // Recover's dot / count: only moves whose money already left and still
  // needs finishing - a failure where nothing moved has nothing to recover.
  const failedCount  = allItems.filter(i => i.status === 'failed' && i.needsRecovery).length

  const cardS = { background: 'var(--surface)', borderRadius: 16, border: '1px solid var(--soft-edge)', boxShadow: 'var(--soft-card)' }
  const isUbChain = (id: string) => UB_CLAIM_CHAINS.has(id === 'Polygon_Sepolia' ? 'Polygon_Amoy_Testnet' : id)
  // Only chains Bring Funds can actually move: the gasless router (CCTP) or
  // Unified Balance. Merchants: CCTP chains only - MeshPort's relayer pays
  // the gas, same as anyone's CCTP claim.
  // Admin Panel → Chains → Bring for this kind of account: the chain on and
  // at least one route it supports on (merchants: CCTP only).
  const bringRows = allChainRows.filter(c => isChainEnabledForBring(settingsMap, c.id, accountKind,
    { ub: !isMerchant && isUbChain(c.id), cctp: canBringOverCctp(c.id) }))
  // Claim All is a settlement: Admin Panel → Chains → Business → Settle.
  const settleRows = allChainRows.filter(c => canBringOverCctp(c.id) && isChainEnabledForSettle(settingsMap, c.id))

  // Desktop has no Activity tab (the list is always on the right), so a
  // link that opens the Hub on Activity lands on Transfer Funds instead.
  useEffect(() => {
    if (isDesktop && hubTab === 'activity') setHubTab('transfer')
  }, [isDesktop, hubTab])

  // Hub Activity list (status chips + rows). Mobile: the Activity tab.
  // Desktop: always visible in the right column, like Swap/Pay history.
  const renderActivity = (inPanel: boolean) => (
        <div style={inPanel ? { padding: 12 } : undefined}>

          {/* Tabs */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
            {(['all', 'pending', 'success', 'failed'] as TabType[]).map(t => (
              <button key={t} onClick={() => setTab(t)} style={{
                padding: '6px 14px', borderRadius: 20,
                fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer',
                position: 'relative',
                background: tab === t
                  ? t === 'pending' ? 'color-mix(in srgb, var(--warning) 20%, transparent)'
                    : t === 'success' ? 'color-mix(in srgb, var(--success) 15%, transparent)'
                    : t === 'failed' ? 'color-mix(in srgb, var(--danger) 15%, transparent)'
                    : 'color-mix(in srgb, var(--brand) 20%, transparent)'
                  : 'color-mix(in srgb, var(--text-primary) 5%, transparent)',
                color: tab === t
                  ? t === 'pending' ? 'var(--warning)'
                    : t === 'success' ? 'var(--success)'
                    : t === 'failed' ? 'var(--danger)'
                    : 'var(--brand)'
                  : 'var(--text-secondary)',
              }}>
                {t.charAt(0).toUpperCase() + t.slice(1)}
                {t === 'pending' && pendingCount > 0 && (
                  <span style={{
                    position: 'absolute', top: -4, right: -4,
                    background: 'var(--warning)', color: '#000',
                    borderRadius: '50%', width: 16, height: 16,
                    fontSize: 12, fontWeight: 700,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>{pendingCount}</span>
                )}
              </button>
            ))}
            {!inPanel && allItems.length > 0 && (
              <button onClick={() => navigate('/activity?filter=bridge')}
                style={{ marginLeft: 'auto', alignSelf: 'center', background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600, color: 'var(--brand-text)', padding: 0 }}>
                See all
              </button>
            )}
          </div>

          {/* Activity list - a clean list like the main Activity: no card
              or divider lines, rows sit on the page. */}
          <div ref={hubRevealRef}>
            {loadingActivity && filtered.length === 0 ? (
              <SkeletonCards count={3} className="pt-1" />
            ) : filtered.length === 0 ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 14 }}>
                {tab === 'all' ? 'No multichain activity yet' : `No ${tab} transactions`}
              </div>
            ) : filtered.slice(0, HUB_RECENT).map(item => {
              const isClaim    = item.type === 'claim'
              const isPending  = item.status === 'pending'
              const isSuccess  = item.status === 'success'
              const isFailed   = item.status === 'failed'
              // Money already left: finish it in Recover (amber), not "Failed".
              const isRecovery = isFailed && !!item.needsRecovery
              const receiptLabel = chainReceiptLabel(item)
              const statusColor = receiptLabel ? (item.chainReceipt === 'converted' ? 'var(--success-text)' : 'var(--brand)')
                : isPending || isRecovery ? 'var(--warning-text)' : isSuccess ? 'var(--success-text)' : 'var(--danger-text)'
              const merchantClaim = isClaim && item.merchant && !item.chainReceipt && !item.autoConvert
              const statusLabel = receiptLabel ?? (isPending ? 'Processing...' : isSuccess
                ? (merchantClaim ? `From ${item.chainLabel || item.chain}` : 'Completed')
                : isRecovery ? 'Needs recovery' : 'Failed')
              const oneLine: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
              const openRecover = () => { setClaimChain(null); setTrackUb(null); setTrackCctp(null); setHubTab('recovery'); setShowRecovery(true); window.scrollTo?.({ top: 0, behavior: 'smooth' }) }

              return (
                <div key={item.id} className={item.id === flashId ? 'mp-last-opened' : undefined}
                  onClick={() => {
                    // Opening a detail flashes the row when it closes; the
                    // trackers leave this list, so it flashes on the way back.
                    setFlashId(null)
                    const opensDetail = !isRecovery && !isTrackableCctp(item) && !isPending
                    if (!opensDetail) setTimeout(() => setFlashId(item.id), 0)
                    if (isRecovery) {
                      openRecover()
                    } else if (isTrackableCctp(item)) {
                      // Live Circle tracking for a pending CCTP transfer or claim
                      // (a pending transfer used to just open the empty Transfer form).
                      setClaimChain(null)
                      setTrackUb(null)
                      setTrackCctp(item)
                      if (isDesktop) setHubTab(item.type === 'claim' ? 'bring' : 'transfer')
                      window.scrollTo?.({ top: 0, behavior: 'smooth' })
                    } else if (item.route === 'cctpx') {
                      // EURC / cirBTC: no tracker of their own - the receipt
                      // shows it as Processing… until it lands on Arc.
                      setSelectedItem(item)
                    } else if (isPending && item.route === 'ub') {
                      // UB claims have no `claims` row - TrackedMove follows
                      // their server intent on the same progress page.
                      setClaimChain(null)
                      setTrackUb(item)
                      if (isDesktop) setHubTab('bring')
                      window.scrollTo?.({ top: 0, behavior: 'smooth' })
                    } else if (isPending && item.type === 'claim' && !item.isRecovery) {
                      // Deep-link straight into Track Progress for THIS claim -
                      // previously this always sent every pending tap to the
                      // generic Claim Funds landing page with no reference to
                      // which claim was tapped, so there was no way to reach
                      // this specific claim's live status from here.
                      //
                      // The claim id is passed BOTH as router state and as a
                      // `?claim=` query param. Router state alone doesn't
                      // reliably survive a hard refresh in every environment
                      // this app runs in - the query param does, since it's
                      // part of the URL itself, which is what lets a refresh
                      // on the tracking screen resume correctly instead of
                      // falling back to the scan/select ("assets") screen.
                      // Opens Track Progress inline under Bring Funds (no page change).
                      setClaimChain(null)
                      setTrackClaim(item.id)
                      if (isDesktop) setHubTab('bring')
                      window.scrollTo?.({ top: 0, behavior: 'smooth' })
                    } else if (isPending && !item.isRecovery) {
                      setHubTab('transfer')
                    } else {
                      setSelectedItem(item)
                    }
                  }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 12, padding: inPanel ? '11px 16px' : '11px 4px',
                    cursor: 'pointer',
                  }}>
                  {/* Same icon as Activity: a spinning ring while it's processing. */}
                  <HistoryIcon tone={isRecovery ? 'attention' : isFailed ? 'failed' : isPending ? 'pending' : isClaim ? 'in' : 'out'}
                    icon={isClaim ? 'receive' : 'hub'}
                    logo={item.chain && !/^unknown$/i.test(item.chain) ? chainLogoSrc(item.chain) : chainLogoByName(item.chainLabel || '')} />

                  {/* Details */}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', ...oneLine }}>
                      {hubItemTitle(item, walletAddress)}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2, ...oneLine }}>
                      <span style={{ fontSize: 12, color: statusColor, fontWeight: 600, flexShrink: 0 }}>{statusLabel}</span>
                      {item.type !== 'claim' && !item.isRecovery && transferWho(item, walletAddress) && (item.chainLabel || item.chain) && (
                        <span style={{ fontSize: 12, color: 'var(--text-secondary)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>· {item.chainLabel || item.chain}</span>
                      )}
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)', flexShrink: 0 }}>· {timeAgo(new Date(item.timestamp).toISOString())}</span>
                    </div>
                    {/* Why: one line, ellipsis - never runs into the amount column. */}
                    {isFailed && !isRecovery && item.error && (
                      <div style={{ fontSize: 12, color: 'var(--danger-text)', marginTop: 2, ...oneLine }} title={item.error}>
                        {item.error}
                      </div>
                    )}
                  </div>

                  {/* Amount */}
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700,
                      color: isRecovery ? 'var(--warning-text)' : isFailed ? 'var(--text-muted)' : item.ownReceipt || item.ownClaim ? 'var(--text-secondary)' : isClaim ? 'var(--success-text)' : 'var(--text-primary)' }}>
                      {/* Own transfer arriving on another chain: the same money as the
                          "Transfer to …" row (already −), so no sign - not new income. */}
                      {isFailed || item.ownReceipt || item.ownClaim
                        ? itemMoney(item, item.amount)
                        : isClaim
                          ? `+${itemMoney(item, item.amount)}`
                          : `-${itemMoney(item, item.amount)}`
                      }
                    </div>
                    {isPending && (
                      <div style={{ fontSize: 12, color: 'var(--warning-text)', marginTop: 2 }}>Tap to view →</div>
                    )}
                    {isRecovery && (
                      <button type="button" onClick={e => { e.stopPropagation(); openRecover() }}
                        style={{ marginTop: 4, padding: '3px 10px', borderRadius: 999, border: 'none', cursor: 'pointer',
                          background: 'var(--brand)', color: '#fff', fontSize: 12, fontWeight: 700 }}>Recover →</button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
  )

  const hubKeypadLift = useSharedKeypadLift()
  const flowFocused = flowFocus !== 'none'
  // The Bring page keeps showing its chain while it slides away.
  const lastClaimChain = useRef(claimChain)
  if (claimChain) lastClaimChain.current = claimChain
  const sheetClaimChain = claimChain ?? lastClaimChain.current
  const bringCoins = isMerchant || accountKind !== 'personal' ? [] : BRIDGE_TOKENS.filter(t => t.id === 'USDC' || isCoinEnabled(settingsMap, t.id))
  const bringToken: BridgeToken = bringCoins.some(t => t.id === bringCoin) ? bringCoin : 'USDC'
  const sheetTokenBring = tokenBring ?? lastTokenBring.current
  const page = (
    <div data-flow-scroller className={isDesktop ? undefined : 'lg:max-w-[900px]'} style={{ flex: 1, overflowY: flowFocus === 'processing' ? 'hidden' : 'auto', overscrollBehavior: flowFocus === 'processing' ? 'none' : undefined, background: 'var(--bg)', paddingBottom: isDesktop ? 90 : 'calc(var(--safe-bottom) + 24px)' }}>
      {/* Header */}
      {!chainsOnly && <div data-scroll-header className="mp-glass-header" style={{ position: flowFocused ? 'relative' : 'sticky', top: 0, zIndex: 20,
        paddingTop: 'calc(var(--safe-top) + var(--header-gap, 22px))', paddingBottom: 18,
        paddingLeft: 20, paddingRight: 20, minHeight: 44, boxSizing: 'border-box',
        display: 'flex', alignItems: 'center', gap: 12 }}>
        {!isDesktop && (
          <button onClick={() => ((window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate('/'))} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <div style={{ flex: 1 }}>
          <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '-0.2px', margin: 0 }}>{merchantTransfer || isMerchant ? 'Cross-chain Transfer' : 'Multichain Hub'}</h1>
        </div>
        <button onClick={() => {
          const { walletAddress } = useAuthStore.getState()
          if (walletAddress) {
            copyToClipboard(walletAddress).then(ok => {
              showToastMessage(ok ? 'Address copied - paste it on the faucet page' : 'Could not copy address', ok ? 'success' : 'error')
            })
          }
          window.open('https://faucet.circle.com/', '_blank', 'noopener,noreferrer')
        }}
          style={{
            display: 'flex', alignItems: 'center', gap: 5,
            background: 'none', border: 'none', cursor: 'pointer', padding: 0,
            fontSize: 15, color: 'var(--brand-text)', fontWeight: 500,
          }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
            <path d="M12 3s6 6.5 6 10.5a6 6 0 01-12 0C6 9.5 12 3 12 3z" stroke="var(--brand-text)" strokeWidth="1.8" strokeLinejoin="round"/>
          </svg>
          Faucet
        </button>
      </div>}

      <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 12 }}>

        {/* Hero - ticket card: Available To Transfer (left) | Available To Bring (right) */}
        {/* Glides up together with the Transfer / Bring form when the amount
            keypad opens, so the whole screen moves as one (useKeypadLift). */}
        <motion.div animate={{ y: -hubKeypadLift }} initial={false} transition={KEYPAD_SPRING}
          style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <HubHeroCard arcAvailable={arcBalance} scanning={scanning} scanChain={scanChain}
          claimAvailable={isMerchant ? bringRows.reduce((sum, c) => sum + (c.balance >= DUST_USDC ? c.balance : 0), 0) : totalExternal}
          balanceHidden={balanceHidden} onToggleHidden={toggleBalanceHidden} chains={bringRows} transferOnly={merchantTransfer}
          sendTo={merchantTransfer ? enabledTransferDestinations(settingsMap, accountKind) : undefined} />

        {/* Tab strip (none in Manage money view) */}
        {!chainsOnly && <div role="tablist" style={{ display: 'flex', gap: 4, padding: 4, borderRadius: 16,
          background: 'var(--surface)', border: '1px solid var(--border)' }}>
          {([
            // Short labels on narrow phones so all four tabs stay on one line.
            { id: 'transfer', label: narrow ? 'Transfer' : 'Transfer Funds' },
            ...(merchantTransfer ? [] : [{ id: 'bring', label: narrow ? 'Bring' : 'Bring Funds' }]),
            ...(isDesktop ? [] : [{ id: 'activity', label: 'Activity', dot: pendingCount > 0 ? 'var(--warning)' : null }]),
            { id: 'recovery', label: 'Recover',  dot: failedCount > 0 ? 'var(--danger)' : null },
          ] as Array<{ id: HubTab; label: string; dot?: string | null }>).map(t => {
            const active = hubTab === t.id
            return (
              <button key={t.id} role="tab" aria-selected={active} onClick={() => { setHubTab(t.id); setClaimChain(null); setTrackUb(null); setTrackCctp(null); if (trackClaim) closeTracking() }} style={{
                flex: 1, minWidth: 0, position: 'relative', padding: '10px 4px', borderRadius: 12, border: 'none', cursor: 'pointer',
                fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                background: active ? 'var(--brand)' : 'transparent',
                color: active ? '#fff' : 'var(--text-secondary)',
                transition: 'background 0.15s, color 0.15s',
              }}>
                {t.label}
                {t.dot && <span style={{ position: 'absolute', top: 7, right: 8, width: 7, height: 7, borderRadius: 4, background: t.dot }} />}
              </button>
            )
          })}
        </div>}
        </motion.div>

        {/* A running move tapped in Activity opens the same progress page the
            flow itself shows, as a page of its own: on a phone it slides in
            full screen over the Hub (Back returns to Activity), on desktop
            it opens in the right-hand panel. Always rendered (HubPage owns
            its AnimatePresence), so closing animates too - the page leaving
            keeps showing what it showed. */}
        <HubPage open={!!trackCctp}>
          {trackCctp && <div style={{ padding: '0 12px 12px', minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
            <TrackedMove key={trackCctp.id} info={trackedInfo(trackCctp, arrived[trackCctp.id])} backIcon={isDesktop ? 'close' : 'back'}
              onClose={() => { setTrackCctp(null); if (!isDesktop) setHubTab('activity') }}
              onViewHub={() => { setTrackCctp(null); setHubTab('activity') }}
              onArrived={mint => markArrived(trackCctp.id, mint)} />
          </div>}
        </HubPage>

        {hubTab === 'transfer' && (!trackCctp || isDesktop) && (
          <div style={{ margin: '0 -12px', minHeight: flowFocused ? '100dvh' : undefined }}>
            <Suspense fallback={<InlineSpinner />}>
              <TransferSheetBody key={transferKey} embedded onClose={() => setTransferKey(k => k + 1)} onFocusChange={setFlowFocus} />
            </Suspense>
          </div>
        )}

        <HubPage open={!trackCctp && !!trackUb}>
          {trackUb && <div style={{ padding: '0 12px 12px', minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
            <TrackedMove key={trackUb.id} info={trackedInfo(trackUb)} backIcon={isDesktop ? 'close' : 'back'}
              onClose={() => { setTrackUb(null); if (!isDesktop) setHubTab('activity') }}
              onViewHub={() => { setTrackUb(null); setHubTab('activity') }} />
          </div>}
        </HubPage>

        <HubPage open={!trackCctp && !trackUb && !!trackClaim}>
          {trackClaim && <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <Suspense fallback={<InlineSpinner />}>
              <ClaimSheetBody key={`track-${trackClaim}`} embedded trackClaimId={trackClaim} onClose={closeTracking} merchantMode={isMerchant} />
            </Suspense>
          </div>}
        </HubPage>

        {/* The chosen chain's Bring flow opens as its own page over the chain
            list (phone: slides in full-screen; desktop: a panel on the right)
            - form, processing, Track Progress and success all happen inside it. */}
        {(
          <HubPage open={hubTab === 'bring' && !trackCctp && !trackUb && !trackClaim && !!claimChain}
            header={!flowFocused && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 20px 4px' }}>
                <HubPageBack onClick={() => setClaimChain(null)} />
                <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>{isMerchant ? 'Other chains' : 'Bring Funds'}</span>
              </div>
            )}>
            {sheetClaimChain && (
              // minHeight 0: capped to the page (like the tracking page's), so the
              // success receipt's Done stays pinned on screen instead of the
              // whole receipt growing past the bottom edge.
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <Suspense fallback={<InlineSpinner />}>
                  <ClaimSheetBody key={sheetClaimChain} embedded pushScreens initialChain={sheetClaimChain}
                    initialBalance={bringRows.find(c => c.id === sheetClaimChain)?.balance}
                    onClose={() => { setClaimChain(null); closeTracking() }} merchantMode={isMerchant} onFocusChange={setFlowFocus} />
                </Suspense>
              </div>
            )}
          </HubPage>
        )}

        {/* EURC / cirBTC: its own page over the chain list, like a USDC chain's. */}
        <HubPage open={hubTab === 'bring' && bringToken !== 'USDC' && !!tokenBring}
          header={!flowFocused && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 20px 4px' }}>
              <HubPageBack onClick={() => setTokenBring(null)} />
              <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>Bring Funds</span>
            </div>
          )}>
          {/* The same Bring screens as USDC, for the token. */}
          {sheetTokenBring && bringToken !== 'USDC' && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <Suspense fallback={<InlineSpinner />}>
                <ClaimSheetBody key={`${bringToken}-${sheetTokenBring.chainId}`} embedded pushScreens
                  initialChain={sheetTokenBring.chainId} initialBalance={sheetTokenBring.balance}
                  token={bringToken as CctpxToken} tokenAddress={sheetTokenBring.tokenAddress}
                  onClose={() => { setTokenBring(null); closeTracking() }} onFocusChange={setFlowFocus} />
              </Suspense>
            </div>
          )}
        </HubPage>

        {hubTab === 'bring' && (() => {
          const chainCard = (
          // Merchants: shown inside Manage money's "Chains" tab (already a card).
          <div style={isMerchant ? undefined : { ...cardS, borderRadius: 20, padding: isDesktop ? 20 : 18 }}>
            {/* Title + Refresh */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ width: 44, height: 44, borderRadius: 14, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'color-mix(in srgb, var(--brand) 16%, transparent)', border: '1px solid color-mix(in srgb, var(--brand) 30%, transparent)' }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--brand-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v12M6 11l6 6 6-6M5 20h14"/></svg>
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.3px' }}>{isMerchant ? 'Collect from chains' : 'Bring Funds to Arc'}</div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>{isMerchant ? 'Tap a chain to move it to Arc, or settle all in Business › Balance' : bringToken === 'USDC' ? 'Move USDC from any chain to Arc' : `Move ${bringToken} from supported chains to Arc`}</div>
              </div>
              <button onClick={() => { setScanning(true); setScanNonce(n => n + 1) }} disabled={scanning} aria-label="Refresh"
                style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '8px 10px', borderRadius: 12, cursor: scanning ? 'default' : 'pointer',
                  background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-secondary)', fontSize: 13, fontWeight: 600 }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                  style={{ animation: scanning ? 'spin 0.8s linear infinite' : undefined }}>
                  <path d="M21 12a9 9 0 1 1-2.64-6.36M21 4v5h-5"/>
                </svg>
                <span className="hidden min-[375px]:inline">Refresh</span>
              </button>
            </div>

            {/* The coin to bring - Swap's token pills, one per coin. */}
            {bringCoins.length > 1 && (
              <div role="radiogroup" aria-label="Coin to bring" style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
                {bringCoins.map(t => {
                  const on = t.id === bringToken
                  return (
                    <button key={t.id} role="radio" aria-checked={on} onClick={() => { setBringCoin(t.id); setTokenBring(null) }}
                      className="flex items-center gap-2 rounded-full active:opacity-70 transition-opacity"
                      style={{ height: 36, padding: '0 12px 0 5px', cursor: 'pointer',
                        background: on ? 'color-mix(in srgb, var(--brand) 16%, transparent)' : 'color-mix(in srgb, var(--text-primary) 7%, transparent)',
                        border: on ? '1px solid color-mix(in srgb, var(--brand) 45%, transparent)' : '1px solid transparent' }}>
                      <img decoding="async" src={t.logo} alt="" width={26} height={26} style={{ borderRadius: '50%' }} />
                      <span className="text-[14px] font-bold text-text-primary">{t.label}</span>
                    </button>
                  )
                })}
              </div>
            )}

            {/* Chain list - every chain, balance on the right; empty ones dimmed */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 16 }}>
              {bringToken !== 'USDC' ? <TokenBringList token={bringToken as CctpxToken} onPick={setTokenBring} /> : <>
              {/* Visible scan: the full scanner while nothing is listed yet,
                  a slim strip above the list while it refreshes. */}
              {scanning && bringRows.length > 0 && (
                <ChainScanner compact logos={SCAN_LOGOS} title="Refreshing…" subtitle="Checking every chain" />
              )}
              {scanning && bringRows.length === 0 ? (
                <ChainScanner logos={SCAN_LOGOS} subtitle={isMerchant ? 'Looking for payments on your other chains' : 'Finding USDC you can bring to Arc'} />
              ) : bringRows.length === 0 ? (
                <div style={{ padding: 18, textAlign: 'center', fontSize: 13, color: 'var(--text-secondary)' }}>
                  No chains to show. Get test USDC from the faucet.
                </div>
              ) : bringRows.map(c => {
                const has = c.balance >= DUST_USDC
                const ub = !isMerchant && isUbChain(c.id)
                const cctp = canBringOverCctp(c.id)
                return (
                  <button key={c.id} disabled={!has}
                    onClick={() => setClaimChain(c.id)}
                    style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', borderRadius: 16, textAlign: 'left',
                      cursor: has ? 'pointer' : 'default', opacity: has ? 1 : 0.55,
                      background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)',
                      border: has ? '1px solid color-mix(in srgb, var(--brand) 35%, transparent)' : '1px solid var(--border)' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 'min(15px, 4.1vw)', fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1.25, overflowWrap: 'normal' }}>{c.label}</div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                        {ub && (
                          <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 6,
                            color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 14%, transparent)' }}>UB</span>
                        )}
                        {cctp && (
                          <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 6,
                            color: 'var(--success-text)', background: 'color-mix(in srgb, var(--success) 14%, transparent)' }}>CCTP</span>
                        )}
                      </div>
                    </div>
                    {/* The name keeps at least ~40% of the row; a long amount shrinks
                        (and its USDC wraps under it) instead of squeezing the name. */}
                    <span style={{ fontSize: 'min(16px, 4.2vw)', fontWeight: 800, color: has ? 'var(--text-primary)' : 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums', flexShrink: 1, minWidth: 0, maxWidth: '58%', textAlign: 'right' }}>
                      {/* The number never breaks; "USDC" drops under it when needed. */}
                      <span style={{ whiteSpace: 'nowrap' }}>{has ? formatAmount(c.balance) : '0'}</span> <span style={{ whiteSpace: 'nowrap' }}>USDC</span>
                    </span>
                  </button>
                )
              })}
              </>}
            </div>

          </div>
          )
          // Merchants: payment requests, customers and arriving payments on
          // top; the chain list (collect from chains) below it.
          return isMerchant
            ? <BusinessMoney boxStyle={{ ...cardS, borderRadius: 20, padding: isDesktop ? 20 : 18 }}
                // Same real on-chain balance as the "On Other Chains" card above.
                chainsBalance={scanning ? undefined : bringRows.reduce((sum, c) => sum + (c.balance >= DUST_USDC ? c.balance : 0), 0)}
                fundedChainCount={bringRows.filter(c => c.balance >= DUST_USDC).length}
                claimChains={scanning ? undefined : settleRows.filter(c => c.balance >= DUST_USDC).map(c => ({ chainId: c.id, label: c.label, balance: c.balance }))}
                // After Claim All: rescan so the chain list shows what moved.
                onClaimed={() => { setScanning(true); setScanNonce(n => n + 1) }}>{chainCard}</BusinessMoney>
            : chainCard
        })()}

        {hubTab === 'recovery' && (
          <div style={{ ...cardS, borderRadius: 20, padding: 20 }}>
            <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>Recover stuck funds</div>
            <p style={{ fontSize: 14, lineHeight: 1.5, color: 'var(--text-secondary)', margin: '6px 0 16px' }}>
              {showRecovery
                ? 'Anything that didn’t finish is listed below - choose how to finish each one.'
                : failedCount > 0
                ? `${failedCount} move${failedCount === 1 ? '' : 's'} didn't finish. Burned USDC can still be minted - check each one and finish it.`
                : "If a transfer or claim doesn't arrive, you can finish it here."}
            </p>
            {!showRecovery && (
              <button onClick={() => setShowRecovery(true)} style={{ width: '100%', padding: '14px 0', borderRadius: 14,
                cursor: 'pointer', fontSize: 15, fontWeight: 700,
                background: failedCount > 0 ? 'var(--brand)' : 'transparent',
                color: failedCount > 0 ? '#fff' : 'var(--brand)',
                border: failedCount > 0 ? 'none' : '1px solid var(--brand)' }}>
                Check stuck funds
              </button>
            )}
          </div>
        )}

        {/* Recovery results render right here, below the card - no page change */}
        {hubTab === 'recovery' && showRecovery && <RecoveryPanel />}

        {hubTab === 'activity' && !isDesktop && renderActivity(false)}
      </div>

      {/* ── Receipt popup (ReceiptPopup animates out inside AnimatePresence) ── */}
      <AnimatePresence>
      {selectedItem && (() => {
        // Tapping a Hub history card reopens the same receipt a live
        // transfer/claim ends on (see ReceiptPopup). Incoming claims and
        // merchant payments get the receiver version.
        const it = selectedItem
        const isClaimItem = it.type === 'claim'
        const externalExplorerUrl = (hash: string | undefined) => it.chain ? explorerTxUrl(it.chain, hash) : null
        // Recovered claims only know the Arc-side mint, and a transfer paid
        // from the Unified Balance alone only its delivery: both hashes hold
        // that one value, so there is no source transaction to link.
        const isRecoveredClaim = !!it.sourceTxHash && it.sourceTxHash === it.destinationTxHash
        const sourceHref      = isRecoveredClaim ? null : isClaimItem ? externalExplorerUrl(it.sourceTxHash) : arcExplorerTxUrl(it.sourceTxHash)
        const destinationHref = isClaimItem ? arcExplorerTxUrl(it.destinationTxHash) : externalExplorerUrl(it.destinationTxHash)
        const chainName = it.chainLabel || it.chain || '-'
        const shortChain = chainName.replace(/\s+(Sepolia|Testnet|Fuji|Amoy|Devnet)$/i, '').replace(/_/g, ' ').trim() || chainName
        const move = hubMove(lateArrived[it.id] ? { ...it, arrivedAmount: lateArrived[it.id].arrived, meshportFee: lateArrived[it.id].meshportFee || it.meshportFee } : it)
        const moveLbl = moveLabels(isClaimItem ? 'bring' : 'transfer', it.destinationAddress, walletAddress)
        const netFeeLabel = it.route === 'ub' ? 'Gateway fee' : 'Circle fee'
        const status = it.status === 'success' ? 'success' : it.status === 'failed' ? 'failed' : 'pending'

        // Transfers and brings open the same Payment details card as the main
        // Activity (18 Nov 2026): a page on a phone, the centred popup on a
        // computer. 19 Nov 2026: a business's settlements, payments received
        // on another chain and refunds use the same card (their own words).
        {
          const out = !isClaimItem && !it.isRecovery
          const kind: 'refund' | 'chainPay' | 'settle' | 'move' = it.isRecovery ? 'refund' : it.chainReceipt ? 'chainPay' : it.merchant ? 'settle' : 'move'
          const sym = it.tokenSymbol || 'USDC'
          const isCctpx = it.route === 'cctpx'
          const me = useAuthStore.getState()
          const myHandle = me.user?.username ? `${String(me.user.username).replace(/\.arc$/i, '')}.arc` : undefined
          const you = (label: 'From' | 'To'): TxParty => ({ label, name: 'You', you: true, handle: myHandle, address: walletAddress || undefined, chain: 'Arc' })
          const sentTo = it.destinationAddress
          const toSelf = !!sentTo && !!walletAddress && sentTo.toLowerCase() === walletAddress.toLowerCase()
          const when = new Date(it.timestamp)
          const whenFull = `${when.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}, ${when.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
          const money = (n: number) => itemMoneyUnit(it, n)
          // Four places, so 0.9987 never reads as a rounded-up $1.00.
          const flowMoney = (n: number) => sym === 'cirBTC' ? itemMoney(it, n) : `${sym === 'EURC' ? '€' : '$'}${formatMoveAmount(n)}`
          const detail: TxDetail = {
            title: kind === 'refund' ? 'Refund details' : kind === 'chainPay' ? 'Payment details' : kind === 'settle' ? 'Settlement details' : out ? 'Transfer details' : 'Bring details', status,
            amountLabel: kind === 'refund' ? 'Amount refunded' : kind === 'settle' ? 'Amount settled' : out ? 'Amount sent' : 'Amount received',
            amount: `${out || status === 'failed' ? '' : '+'}${itemMoney(it, it.amount)}`, unit: sym === 'cirBTC' ? undefined : sym,
            pill: kind === 'refund' ? { icon: 'recover', text: 'Refunded to Arc' }
              : kind === 'chainPay' ? { icon: 'receive', text: it.ownReceipt ? 'Own payment' : `Received on ${chainName}` }
              : kind === 'settle' ? { icon: 'hub', text: status === 'success' ? 'Settled to Arc' : status === 'failed' ? 'Settlement' : 'Settling to Arc' }
              : out ? { icon: 'hub', text: 'Transfer' } : { icon: 'hub', text: 'Bring to Arc' },
            reason: it.error && status === 'failed' ? it.error : undefined,
            parties: kind === 'chainPay'
              ? [{ label: 'From', name: 'Customer', chain: chainName }, { ...you('To'), chain: chainName }]
              // Cross-chain (14 Dec 2026): only the wallet addresses and their chains - no names.
              : out
              ? [{ label: 'To', name: toSelf ? ownAccountName() : sentTo ? `${sentTo.slice(0, 6)}…${sentTo.slice(-4)}` : chainName, address: sentTo || undefined, chain: chainName, addressOnly: true }, { ...you('From'), addressOnly: true }]
              : [{ label: 'From', name: ownAccountName(), address: walletAddress || undefined, chain: chainName, addressOnly: true }, { ...you('To'), addressOnly: true }],
            flow: move && (kind === 'move' || kind === 'settle') ? {
              sent: { label: moveLbl.sent, value: flowMoney(move.sent) },
              got: { label: moveLbl.received, value: flowMoney(move.received) },
              ...(move.fees > 0 ? { fee: sym === 'USDC' ? formatFee(move.fees) : flowMoney(move.fees) } : {}),
            } : undefined,
            steps: kind === 'chainPay'
              ? [<>Paid on <b>{chainName}</b></>, <>Received by <b>{ownAccountName()}</b></>, it.chainReceipt === 'converted' ? <>Moved to <b>Arc</b></> : it.chainReceipt === 'converting' ? 'Moving to Arc' : <>Kept on <b>{chainName}</b> until you settle</>]
              : kind === 'refund' ? ['Move did not finish', <>Recovered by <b>{it.recoveredVia ? it.recoveredVia.toUpperCase() : 'MeshPort'}</b></>, <>Refunded on <b>Arc</b></>]
              : kind === 'settle' ? ['Settlement approved', <>Sent on <b>{chainName}</b></>, <>Confirmed by <b>Circle</b></>, <>Delivered on <b>Arc</b></>]
              : out
              ? ['Transfer approved', <>{isCctpx ? 'Sent' : 'Burned'} on <b>Arc</b></>, <>Confirmed by <b>Circle</b></>, <>Delivered on <b>{chainName}</b></>]
              : ['Bridge approved', <>{isCctpx ? 'Sent' : 'Burned'} on <b>{chainName}</b></>, <>Confirmed by <b>Circle</b></>, <>{isCctpx ? 'Delivered' : 'Minted'} on <b>Arc</b></>],
            whenLabel: kind === 'refund' ? 'Refunded at' : kind === 'chainPay' ? 'Received at' : kind === 'settle' ? 'Settled at' : out ? 'Sent at' : 'Bridged at', when: whenFull,
            hashes: [
              ...(it.sourceTxHash && !isRecoveredClaim ? [{ label: `Sent on ${out ? 'Arc' : chainName}`, hash: it.sourceTxHash }] : []),
              ...(it.destinationTxHash ? [{ label: `Received on ${out ? chainName : 'Arc'}`, hash: it.destinationTxHash }] : []),
            ],
            detailsTitle: kind === 'refund' ? 'Refund details' : kind === 'chainPay' ? 'Payment details' : kind === 'settle' ? 'Settlement details' : out ? 'Transfer details' : 'Bring details',
            details: [
              { label: 'Status', value: chainReceiptLabel(it) ?? (status === 'success' ? 'Completed' : status === 'failed' ? 'Failed' : 'Processing'), tone: status === 'success' ? 'ok' : status === 'failed' ? 'bad' : undefined },
              ...(move ? [
                ...(kind === 'move' || kind === 'settle' ? [] : [
                  { label: moveLbl.sent, value: money(move.sent) },
                  { label: moveLbl.received, value: money(move.received) },
                ]),
                ...(move.meshportFee > 0 ? [{ label: 'MeshPort fee', value: money(move.meshportFee) }] : []),
                ...(move.fees > 0 ? [{ label: isCctpx ? 'Fees paid' : netFeeLabel, value: money(isCctpx ? move.fees : move.networkFee) }] : []),
              ] : []),
              ...(it.route ? [{ label: 'Route', value: it.route === 'ub' ? 'Unified Balance' : isCctpx ? 'Circle CCTPx' : 'CCTP' }] : []),
              ...(it.recoveredVia ? [{ label: 'Recovered', value: `Via ${it.recoveredVia.toUpperCase()}` }] : []),
              ...(sourceHref && it.sourceTxHash ? [{ label: out ? 'Arc explorer' : 'Source explorer', value: out ? 'View on ArcScan' : `View on ${shortChain}`, href: sourceHref }] : []),
              ...(destinationHref && it.destinationTxHash ? [{ label: out ? 'Destination explorer' : 'Arc explorer', value: out ? `View on ${shortChain}` : 'View on ArcScan', href: destinationHref }] : []),
            ],
            promo: out ? 'multichain' : true,
          }
          return <TxDetailPage key="hub-detail" detail={detail} onClose={() => { setFlashId(it.id); setSelectedItem(null) }} />
        }

      })()}
      </AnimatePresence>
    </div>
  )

  if (!isDesktop || chainsOnly) return page

  // ── Desktop: Hub (left) + Multichain Activity (right), each scrolling on
  // its own - the shared 65/35 layout (DesktopTwoColumn), as Swap and Pay.
  // While a move is processing (Transfer / Bring in the right-hand panel,
  // Recover, Claim All…), the Hub column's own controls don't respond: tabs,
  // Faucet, chain rows, hero toggles. Only the running flow's panel (its
  // fixed right-hand page, data-hub-page, or a data-leave-guard area) stays
  // live. Scrolling still works; the sidebar is held by the leave guard.
  const hubBusy = flowFocus === 'processing' || leaveGuardOn
  const inLiveFlow = (t: EventTarget | null) =>
    t instanceof Element && !!t.closest('[data-hub-page], [data-leave-guard]')
  const holdWhileBusy = (e: React.SyntheticEvent) => {
    if (!hubBusy || inLiveFlow(e.target)) return
    if (e.type === 'keydown') {
      const k = (e as React.KeyboardEvent).key
      if (k !== 'Enter' && k !== ' ') return
    }
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div style={{ flex: 1, height: '100%', minHeight: 0, background: 'var(--bg)' }}>
      <DesktopTwoColumn
        main={
          <div className={hubBusy ? 'mp-hub-busy' : undefined} aria-busy={hubBusy || undefined}
            onClickCapture={holdWhileBusy} onPointerDownCapture={holdWhileBusy} onKeyDownCapture={holdWhileBusy}
            style={{ height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' }}>{page}</div>
        }
        side={
          <DesktopHistoryPanel title={isMerchant ? 'Cross-chain Activity' : 'Multichain Activity'} onViewAll={() => navigate('/activity?filter=bridge')}>
            {renderActivity(true)}
          </DesktopHistoryPanel>
        } />
    </div>
  )
}
