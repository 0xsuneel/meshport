import { backLayerPop } from '@/lib/backLayers'
import { prepareSigner, getReadySigner } from '@/lib/paymentReadiness'
import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react'
import { prewarmCamera } from '@/lib/scannerPrewarm'
import { PanelScanner } from '@/features/scanner/PanelScanner'
import { ubFeeBreakdown, ubSpendAmount, ubQuoteFees, ubSpendForShown, ubDepositFor } from '@/lib/transferFees'
import { EASE_OUT, PUSH_OPEN_MS, PUSH_EASE_CSS, DESKTOP_FADE_KEYFRAMES, DESKTOP_FADE_MS } from '@/lib/motion'
import { pushLook } from '@/lib/pushLook'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { PinSheet } from '@/components/ui/PinSheet'
import { AmountKeypad, sanitizeAmountInput } from '@/components/ui/AmountKeypad'
import { HubPage, HubPageBack, HUB_PANEL_BOX } from '@/components/multichain/HubPage'
import { useKeypadLift, KEYPAD_SPRING } from '@/hooks/useKeypadLift'
import { TravelingCheckmark } from '@/components/ui/TravelingCheckmark'
import { SuccessFlash } from '@/components/ui/SuccessFlash'
import { SuccessReceipt, ReceiptAmount } from '@/components/ui/SuccessReceipt'
import { shareTxDetail, receiptWhen } from '@/components/ui/TxDetailPage'
import { FlashAuthIcon } from '@/components/ui/FlashAuthIcon'
import {
  ArrowLeft, QrCode, CheckCircle, XCircle, AlertCircle, Clock,
} from 'lucide-react'
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion'
import { MOBILE_TAB_FADE_TRANSITION } from '@/lib/motion'
import { useWalletStore, useAuthStore, useUIStore } from '@/store'
import { formatAmount, copyToClipboard, trimTrailingZeros } from '@/lib/utils'
import { saveResumableOperation, getResumableOperation, clearResumableOperation } from '@/lib/resumableOperation'
import { useSettingsStore } from '@/store/settingsStore'
import { transferRoutes, isCoinEnabled } from '@/lib/featureFilters'
import { useAccountKind } from '@/lib/merchant'
import { explorerTxUrl, arcExplorerTxUrl } from '@/lib/chainExplorers'
import { ARC_RPCS, ARC_NETWORK } from '@/lib/arc'
import { isSolanaAddress } from '@/lib/solana'
import { useSolanaWallet } from '@/wallet/useSolanaWallet'
import { quoteAccount } from '@/wallet/account'
import { timeQuote } from '@/lib/quoteTiming'
import { circleForwarderMintsTo, noteForwarderMintFailed } from '@/lib/chainRpcs'
import { gatewaySelfMintsTo, forwarderMintRetry, gatewaySpecAlreadyMinted, getUnifiedBalances, UB_MIN_SWEEP, ubSpend, waitForUbCredit, ubBalanceShort } from '@/lib/ubClaim'
import { relayedProviderFor, realTxHash } from '@/lib/relayedProvider'
import { logTestEvent, newRunId, type TestService } from '@/lib/multichainTestLog'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { AmountField, quickAmounts, percentAmounts } from '@/components/ui/AmountField'
import { TokenMenu } from '@/components/ui/TokenMenu'
import { ChainChips } from '@/components/ui/ChainChips'
import { prewarmTokenRoutes, type CctpxToken, KIT_CCTPX_CHAINS, BRIDGE_TOKENS, bridgeTokenDecimals, bridgeTokenInfo, useTokenRouteChains, type BridgeToken } from '@/lib/tokenBridge'
import { ARC_TOKENS } from '@/blockchain/chains'
import { revealFlow } from '@/lib/revealFlow'
import { startMoveTimer, finishWhenSettled, type MoveTimer } from '@/lib/moveTimings'
import { tryMoveLock, MOVE_BUSY_MESSAGE } from '@/lib/moveLock'
import { arcKitProvider } from '@/lib/arcRelaySend'
import { peekTokenSnapshot } from '@/lib/tokenSnapshot'
import { refreshBalancesAfterTx } from '@/lib/balanceRefresh'
import { useLeaveGuard } from '@/lib/leaveGuard'
import { moveSteps, indexFromStepStates } from '@/lib/moveSteps'
import { MoveProgress } from '@/components/multichain/MoveProgress'
import { TrackedMove, type TrackedMoveInfo } from '@/components/multichain/TrackedMove'
import { useArrived } from '@/hooks/useArrived'
import { refreshScope, notifyExternalBalanceChanged } from '@/blockchain/BlockchainManager'
import { whenIdle } from '@/lib/idle'
import { ScratchGift } from '@/components/rewards/ScratchGift'

// Derive Arc chain key from env so a mainnet build targets Arc mainnet.
// All 'Arc_Testnet' literals in this file are replaced with this constant -
// same pattern ubClaim.ts, swapService.ts, and ubFundRecovery.ts use.
const ARC_CHAIN_KEY = (import.meta.env.VITE_NETWORK_ENV as string | undefined) === 'mainnet'
  ? 'Arc'
  : 'Arc_Testnet'

/** Speed tag on a route button. Out of Arc both routes are Fast: Arc is final
 *  in under a second, so neither waits for source finality. */
function SpeedTag({ fast, on }: { fast: boolean; on: boolean }) {
  return (
    <span style={{ fontSize: 12, fontWeight: 700, lineHeight: '14px', padding: '0 6px', borderRadius: 999, flexShrink: 0,
      color: on ? '#fff' : fast ? 'var(--success-text)' : 'var(--warning-text)',
      background: on ? 'rgba(255,255,255,0.2)' : `color-mix(in srgb, ${fast ? 'var(--success)' : 'var(--warning)'} 14%, transparent)` }}>
      {fast ? 'Fast' : 'Slow'}
    </span>
  )
}

// ── Module-level caches - survive re-renders, reset only on full page reload ──
// Caching the three heavy SDK packages eliminates the 500ms–1s dynamic-import
// penalty from the signing hot-path on every bridge attempt.
interface SdkModules {
  AppKit: any
  KitError: any
  JsonRpcProvider: any
  FallbackProvider: any
}
let _sdkModules: SdkModules | null = null
let _sdkLoading = false
const _sdkCallbacks: Array<() => void> = []

/** Load (or return cached) SDK modules. Safe to call from multiple places. */
async function loadSdkModules(): Promise<SdkModules> {
  if (_sdkModules) return _sdkModules
  if (_sdkLoading) {
    // Already in-flight - wait for it to finish
    return new Promise(res => _sdkCallbacks.push(() => res(_sdkModules!)))
  }
  _sdkLoading = true
  // adapter-ethers-v6 is loaded (unused here) so createWalletAdapter finds it cached.
  const [{ AppKit, KitError }, , { JsonRpcProvider, FallbackProvider }] = await Promise.all([
    import('@circle-fin/app-kit'),
    import('@circle-fin/adapter-ethers-v6'),
    import('ethers'),
  ])
  _sdkModules = { AppKit, KitError, JsonRpcProvider, FallbackProvider }
  _sdkLoading = false
  _sdkCallbacks.splice(0).forEach(cb => cb())   // wake up any waiters
  return _sdkModules
}

// JsonRpcProvider cache - one provider instance per RPC URL per session.
// Avoids repeated eth_chainId auto-detect on each approve/burn call.
const _providerCache = new Map<string, any>()

// ── Resolve a possibly-relative RPC URL to an absolute one ──────────────────
// ARC_RPCS is deliberately relative ('/api/arc-rpc' - a same-origin proxy,
// see arc.ts) so the real upstream RPC URL/key never ships in client JS.
// fetch() and viem's http() transport both resolve a relative URL against
// the page origin automatically, which is why arcTransport()/arcRpcJson()
// in arc.ts work fine with it as-is.
//
// ethers' JsonRpcProvider does NOT do that: its fetch layer derives the
// protocol via `req.url.split(':')[0]`, and for a relative path like
// '/api/arc-rpc' (no colon) that whole string becomes the "protocol",
// which fails ethers' http/https check with
// `unsupported protocol /api/arc-rpc (...code=UNSUPPORTED_OPERATION)`.
//
// THIS was the actual, original cause of the bridge failures - a plain
// JsonRpcProvider throws it directly; wrapped in FallbackProvider (the
// prior code path) it got caught internally, marked the provider
// permanently dead, and resurfaced later as ethers' generic "no runners?!"
// once every provider was exhausted, which is what made it look like an
// intermittent connectivity issue rather than every single Arc call via
// ethers failing outright. Resolving to an absolute URL up front fixes it
// at the source instead of just tolerating the downstream symptom.
function toAbsoluteRpcUrl(url: string): string {
  if (/^[a-z]+:\/\//i.test(url)) return url // already absolute
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin + (url.startsWith('/') ? url : '/' + url)
  }
  return url
}

// Arc has no single reliable RPC endpoint, so when the Circle SDK doesn't
// hand us a specific rpcEndpoint for it, fail over across ARC_RPCS instead
// of pinning to one hardcoded URL.
//
// BUG FIX: this used to ALWAYS wrap ARC_RPCS in an ethers FallbackProvider,
// even though ARC_RPCS today only has one entry ('/api/arc-rpc'). Ethers'
// FallbackProvider marks a config with `_lastFatalError` the first time its
// initial getBlockNumber() sync throws (a single rate limit / cold start /
// transient network blip on that one proxied endpoint) and NEVER clears
// that flag. With only one config, that single bad response permanently
// exhausts every "runner" FallbackProvider has to try, and every future
// call - including reads deep inside kit.bridge()/estimateBridge() -
// throws ethers' own internal `"no runners?!"` error for the rest of the
// session. Because this provider is cached at module scope (see
// _providerCache below), the poisoning survives across retries: clicking
// "Try Again" reuses the same dead instance and fails identically, and only
// a full page reload actually recovers.
//
// A FallbackProvider only earns its name when there's more than one
// endpoint to fail over BETWEEN. With a single URL there's nothing to fall
// back to, so skip FallbackProvider entirely in that case and hand back a
// plain JsonRpcProvider instead - its failures are per-call and
// recoverable, not permanent. If ARC_RPCS ever grows to multiple entries,
// this automatically goes back to using FallbackProvider across them.
// One Circle App Kit for this page's estimates and transfers. A new kit per
// call re-downloaded Circle's CCTPx token list (testnet and mainnet) each
// time - seconds before an EURC / cirBTC approve; one kit keeps it in the
// kit's own cache. Listeners are added per transfer and removed after it.
let _sharedKit: any = null
function sharedKit(AppKit: any) {
  _sharedKit ??= new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
  return _sharedKit
}

const _ARC_FALLBACK_KEY = '__arc_fallback__'

// The Gateway quote before a Unified Balance deposit: past this, nothing has moved - fail cleanly.
const UB_PRE_DEPOSIT_QUOTE_MS = 25_000
// The pre-deposit quote is reused for the spend when it's this fresh.
const UB_QUOTE_REUSE_MS = 30_000

function getArcFallbackProvider(JsonRpcProvider: any) {
  if (!_providerCache.has(_ARC_FALLBACK_KEY)) {
    // pollingInterval 200: ethers' 4000ms default made each SDK receipt wait
    // (approve, burn, UB deposit) cost ~4s on Arc's sub-second chain.
    // Reads go through arcRpcJson (timeout, retry, Circle's Arc node as a
    // second route; it fails over across ARC_RPCS itself) - ethers' own
    // request waits up to 300 s, and a lost one froze the kit before it ever
    // asked the wallet to sign (field 1 Nov 05:43, a Base transfer). Sends go
    // out the way Pay's do (lib/arcRelaySend): the server broadcasts to every
    // node and waits for the receipt.
    _providerCache.set(_ARC_FALLBACK_KEY, arcKitProvider(new JsonRpcProvider(toAbsoluteRpcUrl(ARC_RPCS[0]), ARC_NETWORK, { staticNetwork: true, pollingInterval: 200 })))
  }
  return _providerCache.get(_ARC_FALLBACK_KEY)
}



// e.g. ARC_RPCS grows to multiple entries in the future and a
// FallbackProvider gets fatally poisoned again - evict it so the next call
// builds a fresh instance instead of retrying against the same dead one.
// Cheap to call defensively; a no-op if nothing's cached.
function resetArcFallbackProvider() {
  _providerCache.delete(_ARC_FALLBACK_KEY)
}

type MCStep = 'form' | 'review' | 'confirm' | 'broadcasting' | 'success' | 'failed'
type BridgeStepStatus = 'pending' | 'active' | 'done' | 'error'

interface BridgeStepState {
  name: string
  label: string
  status: BridgeStepStatus
  message: string
  txHash?: string
  startedAt?: number
  completedAt?: number
  // true when a real SDK step event (or the final bridge result) confirmed
  // this step. See handleEvent.
  verified?: boolean
}

interface FeeEstimate {
  /** Bridge / Gateway protocol fee ('provider'). */
  bridgeFee: number
  /** Custom fee ('kit') - normally 0 (the app sets no custom fee); its own row when not. */
  kitFee: number
  networkFee: number
  forwarderFee: number
  /** Every fee on the Review screen added up (= You Send − Receiver Gets on Unified Balance). */
  totalFee: number
  /** What the wallet needs on top of the amount (the balance check). */
  onTop: number
  /** Unified Balance only: the Gateway fee + burn gas added to the deposit (see handleConfirm). */
  spendOverhead: number
  /** Unified Balance only: Arc gas for the deposit transaction. */
  arcGas?: number
  receiverGets: number
  /** The live fee couldn't be fetched - these are rough stand-in numbers, retried shortly. */
  approx?: boolean
  loading: boolean
  error: string
}

// Circle Gateway's estimateSpend() only prices the SPEND leg (unified
// balance -> destination) - it has no visibility into the DEPOSIT leg that
// has to happen first (Arc USDC -> the Gateway Wallet contract), which is
// itself a normal Arc transaction and therefore needs Arc gas. Arc's
// native gas token is USDC, so that deposit's gas has to come out of the
// exact same balance being sent - reserving nothing for it let someone type
// their full balance, have the deposit succeed, and then have nothing left
// for the spend. The reserve is Arc's live gas price for that deposit
// (estimateUbDepositGas), read on Review into ubDepositGasRef - it used to be
// a flat 0.05 USDC, ~10x the real gas.

// Plain-language message for a failed transfer; the raw error is kept for
// "Technical details". Arc's public RPCs sometimes all time out or rate-limit
// at once - /api/arc-rpc then answers 502 "Arc RPC upstream unavailable" -
// and ethers wraps that in a long dump nobody can read on a phone.
function friendlyTransferError(msg: string): string {
  if (/no runners/i.test(msg)) return 'Connection to Arc dropped. Please try again.'
  if (/upstream unavailable|server response 50[234]|SERVER_ERROR|ECONNRESET|timeout|429|rate.?limit/i.test(msg)) {
    return "Arc's network is busy or not responding right now. Please try again in a minute."
  }
  return msg
}

// Gateway attestations expire 10 minutes after issuance if unused (per
// Circle's "Unified Balance Kit: Production Safeguards and Recovery
// Patterns for spend()"). The resumable-retry path below fires
// synchronously right after a spend() failure, so in practice this rarely
// matters today - but it's the correct guard if a delayed/manual "resume"
// ever gets added later. Deliberately time-based rather than checking
// `trace.expirationBlock`: that field isn't documented as belonging to a
// specific chain (source vs destination), and guessing wrong would be worse
// than not checking at all. Buffered to 8 of the 10 minutes so a slow
// network round-trip on the retry call itself doesn't get raced against the
// real expiry.
const GATEWAY_ATTESTATION_EXPIRY_SAFETY_MS = 8 * 60 * 1000

// ── Defensive guard: top-level `amount` must equal the sum of `allocations` ──
// Circle's kit validates this itself and throws a clear error when it
// doesn't match (see "Select source blockchains" in the App Kit docs), but
// that validation error surfaces from deep inside the SDK call, mixed in
// with every other possible spend/estimate failure - indistinguishable from
// a genuine on-chain issue without reading the message text. Both UB call
// sites here build `amount` and `allocations` from the same local variable,
// so today they can never actually diverge - this is intentionally
// redundant with the SDK's own check, there purely so that if a future edit
// ever computes them separately and lets them drift, it fails loudly and
// immediately at the call site (with the two actual numbers in the message)
// instead of surfacing as an opaque SDK rejection.
function assertAllocationsMatchAmount(amount: string, allocations: Array<{ amount: string }>, context: string) {
  const target = parseFloat(amount)
  const sum = allocations.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0)
  // Compare in integer micro-USDC (6dp) to sidestep float rounding noise.
  if (Math.round(target * 1e6) !== Math.round(sum * 1e6)) {
    throw new Error(`[${context}] amount/allocations mismatch: amount=${amount}, allocations sum=${sum.toFixed(6)}`)
  }
}

interface SuccessInfo {
  sentAmount: number
  receiverGets: number
  /** receiverGets was read from the delivery, not quoted. */
  confirmed?: boolean
  totalFees: number
  completionTime: number // seconds
  // Best hash to surface as "the" transaction on the success card - the real
  // destination mint hash when we have one, otherwise the Arc-side burn/deposit
  // hash. Not safe to pair with the DESTINATION chain's explorer (it may be an
  // Arc hash); use `mintTxHash` for that.
  txHash: string
  // The genuine destination-chain mint/spend tx hash, ONLY when one actually
  // exists. Empty for every forwarder transfer: per Arc's docs, when Circle's
  // Forwarding Service submits the mint there is no locally-signed hash and the
  // mint step's `data` is undefined. The "View on {chain} Explorer" link is
  // gated on this so it never points at a tx that isn't on that chain.
  mintTxHash?: string
  burnTxHash?: string  // source-chain (Arc burn/deposit) tx hash - for the "View on Arc Explorer" link
}

// ── Official chain logos - URL-based, from the provided CHAIN_LOGOS map ──────
// Falls back to a colored circle with ticker text if the image fails to load.
// ── Official chain logos - local files under public/logos/chains/, sourced
// from @web3icons/core (MIT licensed) and downloaded ahead of time, plus a
// few supplied directly for chains web3icons didn't cover.
// Falls back to a colored circle with ticker text if the image fails to load.
const CHAIN_LOGOS: Record<string, string> = {
  arc         : '/logos/chains/arc.svg',   // Arc Testnet - source of every transfer out
  eth         : '/logos/chains/ethereum.svg',
  base        : '/logos/chains/base.svg',
  arb         : '/logos/chains/arbitrum.svg',
  pol         : '/logos/chains/polygon.svg',
  op          : '/logos/chains/optimism.svg',
  avax        : '/logos/chains/avalanche.svg',
  hyperevm    : '/logos/chains/hyperevm.svg',
  sei         : '/logos/chains/sei.svg',
  sonic       : '/logos/chains/sonic.svg',
  unichain    : '/logos/chains/unichain.svg',
  world       : '/logos/chains/world.svg',
  linea       : '/logos/chains/linea.svg',
  ink         : '/logos/chains/ink.svg',
  monad       : '/logos/chains/monad.svg',
  morph       : '/logos/chains/morph.svg',
  pharos      : '/logos/chains/pharos.svg',
  plume       : '/logos/chains/plume.svg',
  xdc         : '/logos/chains/xdc.svg',
  codex       : '/logos/chains/codex.svg',
  edge        : '/logos/chains/edge.svg',
  injective   : '/logos/chains/injective.svg',
  sol         : '/logos/chains/solana.svg',
}

// Fallback bg colors per chain for when logo fails to load
const CHAIN_FALLBACK: Record<string, { bg: string; text: string; label: string }> = {
  eth:       { bg: '#343434', text: '#fff',    label: 'ETH'  },
  base:      { bg: '#0052FF', text: '#fff',    label: 'BASE' },
  arb:       { bg: '#213147', text: '#28A0F0', label: 'ARB'  },
  pol:       { bg: '#7B3FE4', text: '#fff',    label: 'POL'  },
  op:        { bg: '#FF0420', text: '#fff',    label: 'OP'   },
  avax:      { bg: '#E84142', text: '#fff',    label: 'AVAX' },
  hyperevm:  { bg: '#020B22', text: '#fbbf24', label: 'HYPE' },
  sei:       { bg: '#9d2235', text: '#fff',    label: 'SEI'  },
  sonic:     { bg: 'var(--surface)', text: '#FC5501', label: 'SON'  },
  unichain:  { bg: '#FF007A', text: '#fff',    label: 'UNI'  },
  world:     { bg: '#191919', text: '#fff',    label: 'WLD'  },
  linea:     { bg: '#000000', text: '#fff',    label: 'LIN'  },
  ink:       { bg: '#1a1a2e', text: 'var(--text-secondary)', label: 'INK'  },
  monad:     { bg: '#200052', text: '#fff',    label: 'MON'  },
  morph:     { bg: '#020B22', text: 'var(--text-secondary)', label: 'MRPH' },
  pharos:    { bg: '#020B22', text: 'var(--text-secondary)', label: 'PHR'  },
  plume:     { bg: '#020B22', text: 'var(--text-secondary)', label: 'PLME' },
  xdc:       { bg: '#1a3a5c', text: '#fff',    label: 'XDC'  },
  codex:     { bg: '#5B5FDE22', text: '#5B5FDE', label: 'CDX'  },
  edge:      { bg: '#FFB80022', text: '#FFB800', label: 'EDGE' },
  injective: { bg: '#00d4ff22', text: '#00d4ff', label: 'INJ' },
  sol:       { bg: '#9945FF22', text: '#9945FF', label: 'SOL' },
}

// Chain logo img component - official URL with fallback
function ChainLogoImg({ id, size = 32 }: { id: string; size?: number }) {
  const [ok, setOk] = React.useState(true)
  const url = CHAIN_LOGOS[id]
  const fb  = CHAIN_FALLBACK[id] ?? { bg: '#1c1c1c', text: '#fff', label: id.slice(0,4).toUpperCase() }
  if (!url || !ok) {
    return (
      <div style={{
        width: size, height: size, borderRadius: size * 0.3125,
        background: fb.bg, display: 'flex', alignItems: 'center',
        justifyContent: 'center', flexShrink: 0, overflow: 'hidden',
      }}>
        <span style={{ fontSize: size * 0.28, fontWeight: 800, color: fb.text, lineHeight: 1 }}>
          {fb.label}
        </span>
      </div>
    )
  }
  return (
    <img decoding="async"
      src={url}
      alt={id}
      width={size}
      height={size}
      style={{ width: size, height: size, borderRadius: size * 0.3125,
               objectFit: 'cover', display: 'block', flexShrink: 0 }}
      onError={() => setOk(false)}
    />
  )
}

export const ALL_CHAINS = [
  { id: 'eth',       name: 'Ethereum',    testnet: 'Ethereum Sepolia',    sdk: 'Ethereum_Sepolia', gasToken: 'ETH',  minGas: 0.001, time: '<30s',  bg: 'rgba(98,126,234,0.15)', ub: true,  popular: true,  layer: 'L1' },
  { id: 'base',      name: 'Base',        testnet: 'Base Sepolia',        sdk: 'Base_Sepolia', gasToken: 'ETH',  minGas: 0.0001, time: '<10s', bg: 'rgba(0,82,255,0.15)',   ub: true,  popular: true,  layer: 'L2' },
  { id: 'arb',       name: 'Arbitrum',    testnet: 'Arbitrum Sepolia',    sdk: 'Arbitrum_Sepolia', gasToken: 'ETH',  minGas: 0.0001, time: '<10s', bg: 'rgba(27,74,221,0.15)',  ub: true,  popular: true,  layer: 'L2' },
  { id: 'pol',       name: 'Polygon',     testnet: 'Polygon PoS Amoy',    sdk: 'Polygon_Amoy_Testnet', gasToken: 'POL',  minGas: 0.01,  time: '<10s',  bg: 'rgba(130,71,229,0.15)', ub: true,  popular: true,  layer: 'L2' },
  { id: 'op',        name: 'Optimism',    testnet: 'OP Sepolia',          sdk: 'Optimism_Sepolia', gasToken: 'ETH',  minGas: 0.0001, time: '<10s', bg: 'rgba(255,4,32,0.12)',   ub: true,  popular: true,  layer: 'L2' },
  // Not EVM: recipient is a Solana address. Both routes mint there through
  // Circle's forwarder. Unified Balance needs the recipient's USDC account to
  // exist first, so MeshPort opens it (lib/solanaBridge.ts); on CCTP the
  // forwarder creates it.
  { id: 'sol',       name: 'Solana',      testnet: 'Solana Devnet',       sdk: 'Solana_Devnet', gasToken: 'SOL',  minGas: 0,     time: '<30s',  bg: 'rgba(153,69,255,0.15)', ub: true,  popular: true,  layer: 'L1' },
  { id: 'avax',      name: 'Avalanche',   testnet: 'Avalanche Fuji',      sdk: 'Avalanche_Fuji', gasToken: 'AVAX', minGas: 0.01,  time: '<15s',  bg: 'rgba(232,65,66,0.12)',  ub: true,  popular: true,  layer: 'L1' },
  { id: 'hyperevm',  name: 'HyperEVM',    testnet: 'HyperEVM Testnet',    sdk: 'HyperEVM_Testnet', gasToken: 'HYPE', minGas: 0.01,  time: '<10s',  bg: 'rgba(250,204,21,0.12)', ub: true,  popular: false, layer: 'L2' },
  { id: 'sei',       name: 'Sei',         testnet: 'Sei Testnet',         sdk: 'Sei_Testnet', gasToken: 'SEI',  minGas: 0.1,   time: '<10s',  bg: 'rgba(157,34,53,0.15)',  ub: true,  popular: false, layer: 'L1' },
  { id: 'sonic',     name: 'Sonic',       testnet: 'Sonic Testnet',       sdk: 'Sonic_Testnet', gasToken: 'S',    minGas: 0.01,  time: '<8s',   bg: 'rgba(139,92,246,0.12)', ub: true,  popular: false, layer: 'L1' },
  { id: 'unichain',  name: 'Unichain',    testnet: 'Unichain Sepolia',    sdk: 'Unichain_Sepolia', gasToken: 'ETH',  minGas: 0.0001, time: '<8s',  bg: 'rgba(255,0,122,0.12)',  ub: true,  popular: false, layer: 'L2' },
  { id: 'world',     name: 'World Chain', testnet: 'World Chain Sepolia', sdk: 'World_Chain_Sepolia', gasToken: 'ETH',  minGas: 0.0001, time: '<10s', bg: 'rgba(16,185,129,0.12)', ub: true,  popular: false, layer: 'L2' },
  { id: 'linea',     name: 'Linea',       testnet: 'Linea Sepolia',       sdk: 'Linea_Sepolia', gasToken: 'ETH',  minGas: 0.0001, time: '<15s', bg: 'rgba(18,18,18,0.5)', ub: false, popular: false, layer: 'L2' },
  { id: 'ink',       name: 'Ink',         testnet: 'Ink Testnet',         sdk: 'Ink_Testnet', gasToken: 'ETH',  minGas: 0.0001, time: '<15s', bg: 'rgba(100,116,139,0.12)', ub: false, popular: false, layer: 'L2' },
  { id: 'monad',     name: 'Monad',       testnet: 'Monad Testnet',       sdk: 'Monad_Testnet', gasToken: 'MON',  minGas: 0.01,  time: '<12s',  bg: 'rgba(32,0,82,0.4)', ub: false, popular: false, layer: 'L1' },
  { id: 'morph',     name: 'Morph',       testnet: 'Morph Testnet',       sdk: 'Morph_Testnet', gasToken: 'ETH',  minGas: 0.0001, time: '<15s', bg: 'rgba(100,116,139,0.12)', ub: false, popular: false, layer: 'L2' },
  { id: 'pharos',    name: 'Pharos',      testnet: 'Pharos Atlantic',     sdk: 'Pharos_Testnet', gasToken: 'PTT',  minGas: 0.01,  time: '<15s',  bg: 'rgba(100,116,139,0.12)', ub: false, popular: false, layer: 'L1' },
  { id: 'plume',     name: 'Plume',       testnet: 'Plume Testnet',       sdk: 'Plume_Testnet', gasToken: 'PLUME',minGas: 0.01,  time: '<15s',  bg: 'rgba(100,116,139,0.12)', ub: false, popular: false, layer: 'L1' },
  { id: 'xdc',       name: 'XDC',         testnet: 'XDC Apothem',         sdk: 'XDC_Apothem', gasToken: 'XDC',  minGas: 1,     time: '<15s',  bg: 'rgba(26,58,92,0.4)', ub: false, popular: false, layer: 'L1' },
  { id: 'codex',     name: 'Codex',       testnet: 'Codex Testnet',       sdk: 'Codex_Testnet', gasToken: 'CDX',  minGas: 0.01,  time: '<15s',  bg: 'rgba(100,116,139,0.12)', ub: false, popular: false, layer: 'L2' },
  { id: 'edge',      name: 'EDGE',        testnet: 'EDGE Testnet',        sdk: 'Edge_Testnet', gasToken: 'EDGE', minGas: 0.01,  time: '<15s',  bg: 'rgba(100,116,139,0.12)', ub: false, popular: false, layer: 'L1' },
  { id: 'injective', name: 'Injective',   testnet: 'Injective Testnet',   sdk: 'Injective_Testnet', gasToken: 'INJ',  minGas: 0.01,  time: '<15s',  bg: 'rgba(0,212,255,0.08)',  ub: false, popular: false, layer: 'L1' },
] as const

type ChainId = typeof ALL_CHAINS[number]['id']

// Approve/Burn happen ON Arc (source of the transfer), but Mint happens on
// the DESTINATION chain - a real bug existed here where every step's
// explorer link pointed at Arc's own explorer regardless of which chain the
// transaction actually happened on. ARC_EXPLORER/explorerTxUrl/
// arcExplorerTxUrl now come from src/lib/chainExplorers.ts - this used to be
// a local copy that drifted out of sync with three other copies elsewhere
// in the app (and with the SDK's own values); see that file for details.

// Circle's Crosschain Forwarding Service (useForwarder:true) automates the
// destination-chain mint + pays destination gas, but it only covers an
// explicit allow-list of chains - it is NOT available for every CCTP-enabled
// destination. Routing every chain through useForwarder:true regardless of
// this list is what silently broke Plume (and would equally break Pharos,
// XDC, Codex, Edge, Injective, Morph): estimateBridge doesn't throw for an
// unsupported route (see fetchFeeEstimate/handleSend below), it just returns
// a null/error fee entry that we were papering over - so the estimate looked
// fine right up until kit.bridge() had no forwarder available to submit the
// mint, and the transfer stalled after the burn.
// FORWARDER_SUPPORTED_SDK_CHAINS and chainSupportsForwarder now live in
// src/lib/chainRpcs.ts (imported above) so the Claim direction
// (src/lib/backgroundBridge.ts) can share the exact same list instead of
// having no way to check it at all.

const SPEEDS = [
  { id: 'fast',     label: 'Fast',     time: '<30s',   desc: 'Get there in < 30 seconds'      },
  { id: 'standard', label: 'Standard', time: '~2 min', desc: 'Usually arrives in ~2 minutes'  },
  { id: 'economy',  label: 'Economy',  time: '~10 min', desc: 'Usually arrives in ~10 minutes' },
] as const
type SpeedId = typeof SPEEDS[number]['id']

function isEVMAddress(v: string) { return /^0x[0-9a-fA-F]{40}$/.test(v) }
/** Looks like base58 but isn't a 32-byte key - usually a mistyped or lowercased address. */
function looksLikeBrokenSolanaAddress(v: string) { return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) && !isSolanaAddress(v) }
/** The address fits the chain: a Solana address for Solana, an EVM one for every other chain. */
function addressFitsChain(v: string, sdk: string) { return sdk === 'Solana_Devnet' ? isSolanaAddress(v) : isEVMAddress(v) }

const STEP_DEFS = [
  { key: 'approve',     label: 'Approve',       pendingMsg: 'Waiting for approval…',           activeMsg: 'Approving USDC on Arc…' },
  { key: 'burn',        label: 'Burn',          pendingMsg: 'Waiting for burn…',                activeMsg: 'Burning USDC on Arc…' },
  { key: 'attestation', label: 'Attestation',   pendingMsg: 'Waiting for Circle to attest…',   activeMsg: 'Waiting for Circle attestation…' },
  { key: 'mint',        label: 'Mint',          pendingMsg: 'Waiting for mint…',                activeMsg: 'Minting on destination…' },
]

// EURC / cirBTC (Circle CCTPx): the same four steps, in its own words -
// approve the token, send it from Arc, Circle attests, Circle's forwarder
// delivers it on the destination.
function makeTokenSteps(token: string, destName: string): BridgeStepState[] {
  const labels: Record<string, [string, string]> = {
    approve:     [`Approve ${token}`, `Waiting to approve ${token}…`],
    burn:        ['Send from Arc', `Waiting to send ${token}…`],
    attestation: ['Attestation', 'Waiting for Circle to attest…'],
    mint:        [`Deliver on ${destName}`, `Waiting for delivery…`],
  }
  return STEP_DEFS.map(d => ({ name: d.key, label: labels[d.key][0], status: 'pending' as BridgeStepStatus, message: labels[d.key][1] }))
}

function makeDefaultSteps(destName: string): BridgeStepState[] {
  return STEP_DEFS.map((d, i) => ({
    name: d.key,
    label: i === 3 ? `Mint on ${destName}` : d.label,
    status: 'pending' as BridgeStepStatus,
    message: d.pendingMsg,
  }))
}

// Circle Gateway (unified balance) path - used instead of the 4-step CCTP
// flow above for chains with ub===true (see CHAINS below). Gateway is a
// deposit-once/spend-anywhere model: USDC already sitting in the unified
// balance is available on every ub-supported chain in <500ms (per Circle's
// own docs), so a transfer from Arc is really "move Arc USDC into the
// unified balance" (~0.5s, Arc's own confirmation time) then "spend it out
// to the destination" (<500ms) - two fast, deterministic steps, not the
// CCTP burn/attest/mint cycle with its unpredictable 20-90s attestation
// wait. That's why this only needs 2 steps instead of 4, and why the
// step-advancement TIMER the CCTP path relies on (to paper over that CCTP
// wait) isn't used here - both legs resolve directly, so steps just flip
// active/done as each call actually completes.
const UB_STEP_DEFS = [
  { key: 'deposit',  label: 'Deposit to Unified Balance', pendingMsg: 'Waiting for deposit…',     activeMsg: 'Moving USDC to Unified Balance…' },
  { key: 'sign',     label: 'Sign Transfer',              pendingMsg: 'Waiting to sign…',         activeMsg: 'Signing the transfer…' },
  { key: 'ubAttest', label: 'Circle Attestation',         pendingMsg: 'Waiting for attestation…', activeMsg: 'Circle Gateway is attesting the transfer…' },
  { key: 'spend',    label: 'Mint on Destination',        pendingMsg: 'Waiting for mint…',        activeMsg: 'Minting on destination…' },
]
const UB_SPEND_IDX = UB_STEP_DEFS.findIndex(d => d.key === 'spend')

function makeUBSteps(destName: string): BridgeStepState[] {
  return UB_STEP_DEFS.map(d => ({
    name: d.key,
    label: d.key === 'spend' ? `Mint on ${destName}` : d.label,
    status: 'pending' as BridgeStepStatus,
    message: d.key === 'spend' ? `Waiting for mint on ${destName}…` : d.pendingMsg,
  }))
}

export function MultichainTransferPage({ embedded = false, onClose, onFocusChange }: { embedded?: boolean; onClose?: () => void; onFocusChange?: (f: 'none' | 'processing' | 'result') => void } = {}) {
  // Only ever rendered inside the Hub (MultichainPage), so the page always
  // uses its phone layout; on desktop its screens open in the Hub's
  // right-hand panel (isDesktopMq).
  const isDesktopMq = useMediaQuery('(min-width: 980px)')
  const reduceMotion = useReducedMotion()
  // The amount box and the passcode follow the real screen size even when
  // embedded in the Hub: on desktop they type with the keyboard (Swap-style
  // box) and authorise in a centred popup, never the phone keypad sheets.
  const desktopInput = isDesktopMq
  // In the Hub on a phone the form opens as a full page that slides in from
  // the right: recipient, amount, chain, route, then Review.
  // Desktop too: the same screens, the page opens as a panel on the right.
  const sheetMode = embedded
  const [formSheet, setFormSheet] = useState<0 | 1>(0)

  // Embedded in the Multichain Hub's bottom sheet: anything that would go
  // "back to the Hub" closes the sheet instead of changing page.
  const routerNavigate = useNavigate()
  const navigate = useCallback((to: any, opts?: any) => {
    if (embedded && typeof to === 'string' && to.startsWith('/multichain') && !to.startsWith('/multichain-')) {
      onClose?.()
      // A tab switch inside the Hub (e.g. → Recover) is passed on as router state.
      if (opts?.state?.tab) routerNavigate('/multichain', { state: opts.state, replace: true })
      return
    }
    return routerNavigate(to, opts)
  }, [embedded, onClose, routerNavigate]) as ReturnType<typeof useNavigate>
  const [searchParams] = useSearchParams()

  // Desktop: the QR scanner open over the Transfer panel (PanelScanner).
  const [scanAnchor, setScanAnchor] = useState<HTMLElement | null>(null)

  // Pre-fill address if returning from scanner
  useEffect(() => {
    const scanned = searchParams.get('scannedAddress')
    if (scanned) { handleAddressChange(scanned); if (sheetMode) setFormSheet(1) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [])
  const { balance } = useWalletStore()
  const storedPasscode = useAuthStore(s => s.passcode)
  const signer = useAuthStore(s => s.signer)
  const senderAddress = useAuthStore(s => s.walletAddress)
  // This account's own Solana address ("Use my address" when Solana is picked).
  const mySolanaAddress = useSolanaWallet().address
  const { showToastMessage } = useUIStore()

  const [step, setStepState] = useState<MCStep>('form')
  // The step, also readable after the screen closes (the move keeps running;
  // finishWhenSettled reads its outcome from here).
  const stepRef = useRef<MCStep>('form')
  const setStep = useCallback((v: React.SetStateAction<MCStep>) => {
    const next = typeof v === 'function' ? v(stepRef.current) : v
    stepRef.current = next
    setStepState(next)
  }, [])

  // ─── Resume an in-flight transfer after a refresh ───────────────────────
  // The burn is irreversible the moment it confirms (funds have already
  // left Arc) - a refresh right after that must never look like nothing
  // happened, or someone could reasonably retry and double-send. The marker
  // saved at the burn reopens the same progress page (TrackedMove), followed
  // live through Circle by the burn hash until it lands, then its receipt.
  const [resumed, setResumed] = useState<TrackedMoveInfo | null>(() => {
    const marker = getResumableOperation('multichain_transfer')
    if (!marker || !/^0x[0-9a-fA-F]{64}$/.test(marker.txHash)) return null
    const ctx = marker.context as Record<string, any>
    const dest = String(ctx.destinationChain ?? '')
    const known = ALL_CHAINS.find(c => c.sdk === dest || c.id === dest)
    return {
      kind: 'transfer', route: 'cctp', chain: known?.sdk ?? dest, chainLabel: known?.name ?? (dest || 'destination'),
      amount: Number(ctx.amount ?? 0), recipient: ctx.destinationAddress as string | undefined,
      sourceTxHash: marker.txHash, timestamp: marker.startedAt,
    }
  })
  const closeResumed = () => { clearResumableOperation('multichain_transfer'); setResumed(null) }
  const showResumed = !!resumed && step === 'form'
  // Wake the RPC proxy as soon as the confirm step opens (cold-start off the critical path).
  useEffect(() => {
    if (step === 'confirm') { prepareSigner(); import('@/lib/arcService').then(m => m.warmArcRpc()).catch(() => {}) }
  }, [step])
  // Inside the Hub the flow sits below the Hub's title bar, balance card and
  // tabs. While the transfer processes (and on its result) the Hub unpins its
  // title bar and this view is scrolled to the very top of the screen; the Hub
  // locks scrolling while processing and frees it again for the result.
  const flowRootRef = useRef<HTMLDivElement>(null)
  const focus = step === 'broadcasting' || showResumed ? 'processing' : (step === 'success' || step === 'failed') ? 'result' : 'none'
  useEffect(() => {
    if (!embedded) return
    onFocusChange?.(focus)
    if (focus !== 'none') revealFlow(flowRootRef.current)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedded, focus])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => onFocusChange?.('none'), [])
  // Embedded in the Hub: the device/browser back button steps back inside
  // the form (confirm → review → form) instead of leaving the Hub.
  stepRef.current = step // (declared with setStep above)
  const inBackableStep = embedded && (step === 'review' || step === 'confirm')
  // Set when the cleanup below steps history back itself, so the form-sheet
  // back handler further down doesn't mistake that for a back press.
  const skipSheetPop = useRef(false)
  useEffect(() => {
    if (!inBackableStep) return
    let poppedByBack = false
    window.history.pushState({ ...(window.history.state ?? {}), mpTransferStep: true }, '')
    const onPop = () => {
      // Back closed a sheet / keypad on top (lib/backLayers): not ours.
      if (backLayerPop()) return
      if (stepRef.current === 'confirm') {
        setStep('review'); setPassEntry(''); setPassError('')
        window.history.pushState({ ...(window.history.state ?? {}), mpTransferStep: true }, '')
      } else {
        poppedByBack = true
        resetUBTransientState(); setStep('form')
      }
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // Left review/confirm with an on-screen button while still on the Hub:
      // drop the extra entry so the next back press behaves normally.
      if (!poppedByBack && window.location.pathname === '/multichain') { skipSheetPop.current = true; window.history.back() }
    }
   
  }, [inBackableStep, setStep])
  // Hub on a phone: processing and its result open as a full page that
  // slides in from the right over Review - the app's page push (timing,
  // curve and edge shadow), on the browser's own animation engine like
  // ScreenPush / PushLayer. Desktop: it opens in the right-hand panel with
  // the desktop page fade, no slide.
  const procPage = sheetMode && (step === 'broadcasting' || step === 'success' || step === 'failed' || showResumed)
  const procPageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = procPageRef.current
    if (!procPage || !el || reduceMotion) return
    const anim = isDesktopMq
      ? el.animate(DESKTOP_FADE_KEYFRAMES, { duration: DESKTOP_FADE_MS, easing: PUSH_EASE_CSS })
      : el.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], { duration: PUSH_OPEN_MS, easing: PUSH_EASE_CSS })
    return () => anim.cancel()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [procPage])
  // Same for the Hub's form page: back closes it. (While Review is open its
  // own handler above takes the press.)
  const sheetBackable = sheetMode && formSheet > 0 && (step === 'form' || step === 'review' || step === 'confirm')
  useEffect(() => {
    if (!sheetBackable) return
    skipSheetPop.current = false
    let poppedByBack = false
    window.history.pushState({ ...(window.history.state ?? {}), mpTransferSheet: true }, '')
    const onPop = () => {
      // Back closed a sheet / keypad on top (lib/backLayers): not ours.
      if (backLayerPop()) return
      if (skipSheetPop.current) { skipSheetPop.current = false; return }
      if (stepRef.current !== 'form') return
      poppedByBack = true
      setFormSheet(0)
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (!poppedByBack && window.location.pathname === '/multichain') window.history.back()
    }
  }, [sheetBackable])


  // ── Success screen - same full-screen flash → hero-card takeover
  // MultichainClaimPage uses for a completed claim, reused here so a
  // completed transfer feels identical: whole screen flashes brand color
  // with a big checkmark + "Transfer Successful", holds briefly, then that
  // panel shrinks away while the traveling checkmark bridges into the
  // detailed hero card that fades in underneath.
  const [successPhase, setSuccessPhase] = useState<'flash' | 'collapsed'>('flash')
  const [hashCopied, setHashCopied] = useState(false)
  // Whether THIS transfer's passcode came from a biometric check vs typed
  // manually - drives which icon (checkmark vs fingerprint/Face ID) shows
  // on the flash->hero success animation. Set from PinKeypad's onComplete
  // second argument, same as MultichainClaimPage/PaySendPage.
  const [paidViaBiometric, setPaidViaBiometric] = useState(false)
  useEffect(() => {
    if (step !== 'success') { setSuccessPhase('flash'); return }
    const t = setTimeout(() => setSuccessPhase('collapsed'), 1500)
    return () => clearTimeout(t)
  }, [step])

  // Gates FlashAuthIcon's own bio->check swap - flips true only once the
  // white circle below has actually finished its spring entrance
  // (onAnimationComplete), not on a guessed timer. Reset alongside
  // successPhase so a second transfer in the same session gets a fresh
  // flash instead of starting pre-armed.
  const [flashCircleReady, setFlashCircleReady] = useState(false)
  useEffect(() => { if (successPhase === 'flash') setFlashCircleReady(false) }, [successPhase])

  // Wall-clock duration of the transfer, measured start-to-finish, purely
  // for the success screen's "Completed in X Seconds" pill.
  const [transferElapsedSeconds, setTransferElapsedSeconds] = useState('0.00')
  useEffect(() => {
    if (step === 'success' && bridgeStartRef.current) {
      setTransferElapsedSeconds((((Date.now() - bridgeStartRef.current)) / 1000).toFixed(2))
    }
  }, [step])

  // Traveling checkmark: flash position -> hero card's own checkmark spot
  // (same manual getBoundingClientRect + transform technique
  // MultichainClaimPage/PaySendPage use, via the shared TravelingCheckmark
  // component).
  const flashCheckRef = useRef<HTMLDivElement>(null)
  const heroCheckRef = useRef<HTMLDivElement>(null)
  // The receipt mounts a frame after successPhase flips (screens swap in
  // AnimatePresence "wait" mode), so the travel below waits for this.
  const [heroCheckEl, setHeroCheckEl] = useState<HTMLDivElement | null>(null)
  const heroCheckCallback = useCallback((el: HTMLDivElement | null) => { heroCheckRef.current = el; setHeroCheckEl(el) }, [])
  const lastFlashRectRef = useRef<DOMRect | null>(null)
  const [travelRect, setTravelRect] = useState<{ from: DOMRect; to: DOMRect } | null>(null)
  const [travelDone, setTravelDone] = useState(false)
  // Desktop: the flash overlay (portaled to `document.body`, as
  // PageTransition's motion.div leaves a stray transform that would capture
  // a fixed overlay) is pinned to the Hub's right-hand panel's rect instead
  // of the full viewport.
  const [flashColumnRect, setFlashColumnRect] = useState<DOMRect | null>(null)

  useLayoutEffect(() => {
    if (successPhase === 'flash' && flashCheckRef.current) {
      lastFlashRectRef.current = flashCheckRef.current.getBoundingClientRect()
    }
  })

  // Separate, dependency-gated effect - NOT folded into the unconditional
  // one above. That one has no dep array on purpose (it needs to keep
  // re-measuring flashCheckRef every render while flash is up), but
  // getBoundingClientRect() always returns a brand-new DOMRect object, so
  // calling setFlashColumnRect from an effect with no deps meant: render →
  // effect runs → setState with a "new" (referentially different, even if
  // numerically identical) rect → React sees a state change → re-render →
  // effect runs again → setState again → infinite loop (React error #185,
  // "Maximum update depth exceeded"). Gating on [successPhase, isDesktopMq]
  // makes it fire once per entry into the flash phase instead.
  const onSuccessStep = step === 'success'
  useLayoutEffect(() => {
    if (successPhase !== 'flash' || !isDesktopMq) return
    // In the Hub on desktop: cover just the Hub's own screen (its
    // scroll area beside the sidebar), not the whole window.
    const target = (flowRootRef.current?.closest('[data-hub-page], [data-flow-scroller]') as HTMLElement | null) ?? flowRootRef.current
    if (target) setFlashColumnRect(target.getBoundingClientRect())
  // Re-measured on reaching success: before that the flow isn't the
  // right-hand panel yet, so it would measure the Hub column instead.
  }, [successPhase, isDesktopMq, onSuccessStep])

  // Measured in a layout effect (before paint) so the traveling checkmark is
  // already on screen in the receipt's very first frame - no frame where
  // the receipt shows an empty header circle.
  useLayoutEffect(() => {
    if (successPhase !== 'collapsed') { setTravelDone(false); setTravelRect(null); return }
    if (!heroCheckEl) return // receipt not mounted yet
    const from = lastFlashRectRef.current
    const to = heroCheckEl.getBoundingClientRect()
    if (!from) { setTravelDone(true); return }
    setTravelRect({ from, to })
    const t = setTimeout(() => setTravelDone(true), 520)
    return () => clearTimeout(t)
  }, [successPhase, heroCheckEl])

  const copyTransferHash = async (hash: string) => {
    if (!hash) return
    const ok = await copyToClipboard(hash)
    setHashCopied(true)
    showToastMessage(ok ? 'Transaction hash copied' : 'Could not copy hash', ok ? 'success' : 'error')
    setTimeout(() => setHashCopied(false), 1500)
  }

  const [address, setAddress] = useState('')
  const [addrHint, setAddrHint] = useState<{ type: 'ok' | 'warn' | 'error' | ''; text: string }>({ type: '', text: 'Enter wallet address on destination chain' })
  const [amount, setAmount] = useState('')
  const [showAmountPad, setShowAmountPad] = useState(false)
  // Mobile keypad: glide the page up so the amount box sits just above the
  // keypad sheet, then glide back to where it was when the sheet closes.
  // A temporary spacer at the bottom gives the page room to scroll that far.
  const amountBoxRef = useRef<HTMLDivElement>(null)
  // The form glides up with the keypad so the amount stays in view.
  // Phone keypad open → focus mode: the other fields fold away so the amount
  // sits right under the header, above the keys, on any screen height.
  const amountFocus = showAmountPad && !desktopInput
  const keypadLift = useKeypadLift(showAmountPad, amountBoxRef, !amountFocus)
  // Keypad closed with an amount: bring "How should it travel?" fully into
  // view. On a short screen it sat half under the Review button, the route
  // choices hidden until scrolled to (17 Nov). After the folded fields have
  // come back (0.28 s); 'nearest' only scrolls when it isn't already in view.
  const routeRef = useRef<HTMLDivElement>(null)
  const wasAmountFocus = useRef(false)
  useEffect(() => {
    const closed = wasAmountFocus.current && !amountFocus
    wasAmountFocus.current = amountFocus
    if (!closed || !(numAmountRef.current > 0)) return
    const t = setTimeout(() => routeRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 320)
    return () => clearTimeout(t)
  }, [amountFocus])
  // Leaving the Transfer Funds page (back to the Hub) closes its keypad -
  // it was left open on the Hub screen.
  useEffect(() => { if (sheetMode && formSheet === 0) setShowAmountPad(false) }, [sheetMode, formSheet])
  // The transfer SDK is big: load it while the form is being filled in (when
  // the phone is idle), so Review doesn't parse it on its way in.
  useEffect(() => {
    if (formSheet !== 1) return
    // Idle: on iPhone (no requestIdleCallback) after a moment with no touch.
    return whenIdle(() => { void loadSdkModules() }, { timeout: 3000 })
  }, [formSheet])
  const [selectedChain, setSelectedChain] = useState<ChainId>('eth')
  // What is sent: USDC (CCTP / Unified Balance, as before) or EURC / cirBTC
  // through Circle's CCTPx (lib/tokenBridge) - only to the chains Circle's
  // registry has the token on, with Arc; its fee is paid in USDC on Arc.
  const [bridgeToken, setBridgeToken] = useState<BridgeToken>('USDC')
  const [tokenPickerOpen, setTokenPickerOpen] = useState(false)
  const isTokenRoute = bridgeToken !== 'USDC'
  const tokenSym = bridgeToken
  /** An amount of the coin as shown: cirBTC to 8 decimals, the rest like USDC. */
  const fmtTokAmount = (n: number) => bridgeToken === 'cirBTC' ? trimTrailingZeros(n.toFixed(8)) : formatAmount(n)
  const tokenRoutes = useTokenRouteChains(bridgeToken)
  // The token's balance on Arc (USDC uses the wallet store's `balance`).
  const [tokenBalance, setTokenBalance] = useState<number | null>(null)
  // The quote Review showed: passed back to bridge() so the fee paid is the fee shown.
  const tokenQuoteRef = useRef<unknown>(null)
  // Editing the address, amount or chain while the inline review is showing
  // hides it again - the fees shown must always match what's in the fields.
  useEffect(() => {
    setStep(prev => (prev === 'review' ? 'form' : prev))
  }, [address, amount, selectedChain, setStep])
  // Transfers start on Arc, and Arc finalizes in under a second (deterministic
  // finality - docs.arc.io/arc/concepts/deterministic-finality): Circle signs a
  // Standard transfer out of Arc as soon as the block is made, so Fast buys no
  // time and only adds Circle's fast-transfer fee (docs.arc.io/app-kit/
  // concepts/bridge-fees: Standard skips it). Field 1 Nov: Circle executed an
  // Arc burn at standard finality (2000) and signed it 4.6 s later. No
  // user-facing speed selector.
  const selectedSpeed = 'standard' as SpeedId
  // Recipient field grows to fit the address (one or two lines).
  const recipientRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = recipientRef.current
    if (!el) return
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px` }
    fit()
    // Re-fit when the field's width changes (not on our own height change).
    let w = el.clientWidth
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit() } })
    ro.observe(el)
    return () => ro.disconnect()
  }, [address, formSheet, step])
  // The destination chip row shows every chain's logo; fetch and decode them
  // while the form is open so the chips appear complete instead of popping in.
  useEffect(() => {
    for (const url of new Set(Object.values(CHAIN_LOGOS))) {
      const img = new Image()
      img.src = url
      img.decode?.().catch(() => { /* a missing logo falls back to its label */ })
    }
  }, [])
  const [passEntry, setPassEntry] = useState('')
  const [passError, setPassError] = useState('')
  const [loading, setLoading] = useState(false)
  // See handleConfirm's own comment: guards the ENTIRE transfer attempt
  // against a duplicate submission, unlike `loading` which gets cleared
  // right after passcode verification, long before deposit()/spend() run.
  const isConfirmingRef = useRef(false)
  const [, setTxHash] = useState('')
  const [txError, setTxErrorState] = useState('')
  const txErrorRef = useRef('')
  const setTxError = useCallback((v: string) => { txErrorRef.current = v; setTxErrorState(v) }, [])
  // The raw error behind a plain-language txError (shown under "Technical details").
  const [txErrorDetail, setTxErrorDetail] = useState('')
  // True once initiateUBRecovery has successfully started the 7-day
  // trustless recovery for a failed UB transfer - drives the "your funds
  // are safe" messaging on the failed screen instead of (or alongside) the
  // existing "Retry anyway" flow. See the outer catch block below and
  // lib/ubFundRecovery.ts.
  const [ubRecoveryInitiated, setUbRecoveryInitiated] = useState(false)
  // "Finish transfer" on the failed screen (CCTP burn done, mint missing).
  const [finishingMint, setFinishingMint] = useState(false)
  const [finishMintError, setFinishMintError] = useState('')
  const ubDepositTxRef = useRef<string | null>(null)
  // Leftover dust in this wallet's Arc Unified Balance (earlier sends'
  // headroom, unused maxFee) - stands in for the next send's headroom, so it
  // is used instead of keeping more back. Read on Review, before the deposit.
  const ubArcDustRef = useRef(0)
  // The whole Arc Unified Balance at the last quote, and whether sending from
  // it (no deposit) failed this session - then transfers deposit as usual.
  const ubArcHeldRef = useRef(0)
  const ubHeldUnusableRef = useRef(false)
  // Arc gas kept back for the Unified Balance deposit (see estimateUbDepositGas).
  const ubDepositGasRef = useRef(0.05)
  const [bridgeSteps, setBridgeSteps] = useState<BridgeStepState[]>(makeDefaultSteps('Destination'))
  // Step timings for this transfer (lib/moveTimings → Supabase move_timings).
  const moveTimerRef = useRef<MoveTimer | null>(null)
  useEffect(() => {
    const t = moveTimerRef.current
    if (!t || t.finished) return
    for (const s of bridgeSteps) if (s.status === 'done') t.mark(s.name)
  }, [bridgeSteps])
  useEffect(() => {
    const t = moveTimerRef.current
    if (!t || t.finished) return
    if (step === 'success') t.finish({ ok: true, txHash: burnTxHashRef.current || undefined })
    else if (txError) t.finish({ ok: false, error: txError, txHash: burnTxHashRef.current || undefined })
  }, [step, txError])
  // Closed mid-transfer: the transfer carries on, so save how it really ends.
  useEffect(() => () => {
    finishWhenSettled(moveTimerRef.current, () => {
      if (stepRef.current === 'success') return { ok: true, txHash: burnTxHashRef.current || undefined }
      if (txErrorRef.current) return { ok: false, error: `screen closed; ${txErrorRef.current}`, txHash: burnTxHashRef.current || undefined }
      if (!isConfirmingRef.current) return { ok: false, error: 'screen closed before the end', closed: true }
      return null
    }, { closedError: 'screen closed before the end' })
  }, [])
  const [feeEstimate, setFeeEstimate] = useState<FeeEstimate>({ bridgeFee: 0, kitFee: 0, networkFee: 0, forwarderFee: 0, totalFee: 0, onTop: 0, spendOverhead: 0, receiverGets: 0, loading: false, error: '' })
  // Which (address, amount, chain, speed) combination `feeEstimate` above
  // was actually fetched for - lets canContinue tell a fresh fee apart from
  // a stale one left over from a previous amount/chain, instead of trusting
  // whatever number happens to be sitting in state.
  const [feeEstimateKey, setFeeEstimateKey] = useState('')
  // Mirrors feeEstimate.totalFee so the silent background poll (see the
  // review-step effect) can compare "did the live fee just change" without
  // reading from a stale closure.
  const lastTotalFeeRef = useRef(0)
  // The last live Gateway quote (Review screen): reused before the deposit
  // while it's fresh, instead of asking Circle again (that call alone took
  // ~20 s once - move_timings 2026-10-31).
  // EURC / cirBTC: Circle's signed quote from Review, reused at Confirm while fresh (lib/fastCctpx).
  const directTokenQuoteRef = useRef<import('@/lib/fastCctpx').CctpxQuote | null>(null)
  const lastUbQuoteRef = useRef<{ key: string; at: number; est: FeeEstimate } | null>(null)
  const [successInfo, setSuccessInfo] = useState<SuccessInfo | null>(null)
  const [gasWarning, setGasWarning] = useState('')
  const [, setTicker] = useState(0)
  // Set when the fee is re-checked immediately before signing (see
  // handleConfirm) and turns out to have moved since the person last saw
  // it on Review - surfaced as a banner there instead of silently signing
  // against the old number.
  const [feeChangedNotice, setFeeChangedNotice] = useState('')

  const bridgeStartRef = useRef<number>(0)
  const tickerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  // Ref holds the mint txHash synchronously - avoids stale-closure bug when
  // reading `txHash` state immediately after the bridge.mint event fires.
  const finalTxHashRef = useRef('')
  // Set the moment the CCTP burn is known to have landed on Arc - either from
  // the `bridge.burn` SDK event or from the resolved result's burn step. Once
  // this is set, the USDC has irreversibly left the wallet and Circle's
  // attestation + forwarder mint WILL still complete on their own, even if
  // kit.bridge() then throws (timeout, RPC blip, a later step erroring). The
  // failed screen reads this to show "still on the way", not "nothing moved",
  // regardless of whether the auto-advance timer had marked the burn step
  // done yet when the failure surfaced.
  const burnTxHashRef = useRef('')
  // Set the moment a UB deposit succeeds - `targetDepositAmount` itself is
  // block-scoped inside the UB branch below and unreachable from the outer
  // catch, but the fund-recovery initiation (see initiateUBRecovery in the
  // catch block) needs exactly this: how much actually made it into Unified
  // Balance, regardless of what happens to the spend leg afterward.
  const ubDepositedAmountRef = useRef<string | null>(null)
  // True once a UB deposit has landed in this component's lifetime and has
  // NOT yet been resolved (full transfer completed, or recovery started, or
  // the user backed out to start a new transfer). handleConfirm's normal
  // reset deliberately leaves this alone, so a "Retry" after a post-deposit
  // failure re-enters the UB branch, sees this set, and RESUMES from the
  // spend leg instead of depositing a second time on top of funds that were
  // never lost - the double-deposit "Try Again" trap.
  const ubDepositCompletedRef = useRef(false)
  // Guards initiateUBRecovery so a deposit that fails its spend more than
  // once (first attempt + a manual retry) can't kick off two parallel 7-day
  // recoveries for the same Unified Balance funds.
  const ubRecoveryStartedRef = useRef(false)
  // The Recover card this attempt wrote (its key, and the write itself), so a
  // resume that then succeeds can take it away again.
  const ubStuckRecordRef = useRef<{ key: string; written: Promise<boolean> } | null>(null)

  // Clear all UB deposit/recovery bookkeeping. Called only at genuine
  // "this is a brand-new transfer" boundaries (navigating back to the form,
  // or a transfer that fully completed) - NOT on a retry, which needs the
  // prior deposit remembered so it can resume.
  const resetUBTransientState = () => {
    ubDepositedAmountRef.current = null
    ubDepositCompletedRef.current = false
    ubRecoveryStartedRef.current = false
    ubStuckRecordRef.current = null
  }

  // ── Wavy-tank processing visual ──────────────────────────────────────────────
  // The old version only recomputed level/percent on React re-renders, which
  // only happen once a second (the `ticker` interval) - so the water level,
  // the "42%" text, and the progress bar all visibly jumped once a second
  // instead of moving continuously. Now a single requestAnimationFrame loop
  // recomputes progress every frame (~60fps) straight from bridgeSteps'
  // real timestamps and writes directly to the DOM (path `d`, text content,
  // bar width) - bypassing React state entirely for these three elements so
  // there's nothing to wait on and nothing to jump.
  const tankFromPathRef = useRef<SVGPathElement | null>(null)
  const tankToPathRef = useRef<SVGPathElement | null>(null)
  const tankPercentRef = useRef<HTMLSpanElement | null>(null)
  const tankBarRef = useRef<HTMLDivElement | null>(null)
  const tankRafRef = useRef<number | null>(null)
  // Kept in sync with the latest bridgeSteps every render so the rAF loop
  // (which only (re)starts when `step` changes) always reads live step
  // statuses/timestamps instead of a stale snapshot from when broadcasting began.
  const bridgeStepsLiveRef = useRef(bridgeSteps)
  useEffect(() => { bridgeStepsLiveRef.current = bridgeSteps }, [bridgeSteps])

  const wavePath = (levelPct: number, phase: number) => {
    const h = 100, w = 64
    const y = h - (Math.max(0, Math.min(100, levelPct)) / 100) * h
    let d = `M0 ${h} L0 ${y.toFixed(1)} `
    const amp = 2.5, freq = 0.15
    for (let x = 0; x <= w; x += 4) {
      const yy = y + Math.sin(x * freq + phase) * amp
      d += `L${x} ${yy.toFixed(1)} `
    }
    d += `L${w} ${h} Z`
    return d
  }

  useEffect(() => {
    if (step !== 'broadcasting') {
      if (tankRafRef.current) cancelAnimationFrame(tankRafRef.current)
      tankRafRef.current = null
      return
    }
    // Destination doesn't change mid-flight once broadcasting has started,
    // so it's safe to compute the per-chain step thresholds once here
    // rather than every frame - same numbers the step-advancement timer
    // (startStepTimer) itself runs on, so this visual and the moment a
    // step actually flips to "done" stay in agreement.
    const thresholds = getStepThresholds(chain)
    const stepStartMs: Record<string, number> = { approve: 0, burn: thresholds.approve, attestation: thresholds.burn, mint: thresholds.attestation }
    const ubExpectedSec = parseInt(chain.time.replace(/\D/g, ''), 10) || 15

    const computeLivePercent = () => {
      const steps = bridgeStepsLiveRef.current
      const total = steps.length || 1
      const doneCount = steps.filter(s => s.status === 'done').length
      const active = steps.find(s => s.status === 'active')
      const activeIdx = steps.findIndex(s => s.status === 'active')
      let pct = (doneCount / total) * 100
      if (active?.startedAt) {
        const elapsedSec = (Date.now() - active.startedAt) / 1000
        const expectedSec = chain.ub
          ? (activeIdx === 0 ? 1 : activeIdx === UB_SPEND_IDX ? ubExpectedSec : 5)
          : (() => {
              const key = STEP_KEYS[activeIdx]
              const durationMs = (thresholds[key] ?? thresholds.mint) - (stepStartMs[key] ?? 0)
              return Math.max(1, durationMs / 1000)
            })()
        const withinSlice = Math.min(0.9, elapsedSec / expectedSec)
        pct += withinSlice * (100 / total)
      }
      return Math.min(100, pct)
    }

    const tick = (ts: number) => {
      const phase = ts / 1000 * 1.6
      const errored = bridgeStepsLiveRef.current.some(s => s.status === 'error')
      const pct = computeLivePercent()
      const toLevel = pct
      const fromLevel = errored ? (100 - pct) : Math.max(0, 100 - pct)
      if (tankFromPathRef.current) tankFromPathRef.current.setAttribute('d', wavePath(fromLevel, phase))
      if (tankToPathRef.current) tankToPathRef.current.setAttribute('d', wavePath(toLevel, phase))
      if (tankPercentRef.current) tankPercentRef.current.textContent = `${Math.round(pct)}%`
      if (tankBarRef.current) tankBarRef.current.style.width = `${pct}%`
      tankRafRef.current = requestAnimationFrame(tick)
    }
    tankRafRef.current = requestAnimationFrame(tick)
    return () => { if (tankRafRef.current) cancelAnimationFrame(tankRafRef.current) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [step])

  // ── Pre-warm SDK imports as soon as confirm screen appears ───────────────────
  // By the time the user clicks "Confirm & Pay" the three heavy packages are
  // already parsed and cached - eliminates the 500ms–1s import delay from signing.
  useEffect(() => {
    if (step === 'confirm') loadSdkModules()
  }, [step])

  const numAmount = parseFloat(amount) || 0
  const numAmountRef = useRef(numAmount); numAmountRef.current = numAmount
  const settingsMap = useSettingsStore((s) => s.settings)
  const settingsLoaded = useSettingsStore((s) => s.loaded)
  const loadSettings = useSettingsStore((s) => s.load)
  // See the identical fix + comment in MultichainClaimPage.tsx - this page
  // only ever read settingsMap/settingsLoaded reactively too, without ever
  // calling load() itself, so isChainEnabledForTransfer's fail-open default
  // (every chain enabled until its row arrives) could stay permanent rather
  // than momentary if Transfer was the first page opened in the session.
  useEffect(() => { loadSettings() }, [loadSettings])
  // Admin Panel → Chains, for this kind of account (personal / business):
  // which chains Transfer offers and, for each, which routes. A chain with no
  // route switched on isn't offered at all. `ub` on each chain here is its
  // first route (Unified Balance when on) - what the list shows times for;
  // the route actually used is `chain` below (the picker).
  const accountKind = useAccountKind()
  const routesOf = (id: string) => transferRoutes(settingsMap, id, accountKind)
  const ENABLED_CHAINS = ALL_CHAINS
    .filter(c => routesOf(c.id).length > 0)
    .map(c => ({ ...c, ub: !routesOf(c.id).includes('cctp') }))
  const baseChain = ENABLED_CHAINS.find(c => c.id === selectedChain)
    ?? (() => {
      // The selected chain was just switched off while open: same shape.
      const c = ALL_CHAINS.find(c => c.id === selectedChain)!
      return { ...c, ub: !routesOf(c.id).includes('cctp') }
    })()

  // If the admin disables the currently-selected chain, fall back to the
  // first chain that's still enabled.
  useEffect(() => {
    if (!settingsLoaded) return
    if (ENABLED_CHAINS.length === 0) return
    if (!ENABLED_CHAINS.find(c => c.id === selectedChain)) setSelectedChain(ENABLED_CHAINS[0].id)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [settingsLoaded, settingsMap])

  // ── Route picker (UB vs CCTP v2) - shown below the amount box ──────────────
  // Both routes on for this chain: the user picks. One route: it's used, no
  // picker. (A chain with none isn't in ENABLED_CHAINS; if it was selected
  // when switched off, CCTP keeps the screen consistent until it moves on.)
  const routesForChain = routesOf(baseChain.id)
  const availableMechanisms: Array<'ub' | 'cctp'> = routesForChain.length ? routesForChain : ['cctp']
  const [selectedRoute, setSelectedRoute] = useState<'ub' | 'cctp' | null>(null)
  const [, setShowRouteOptions] = useState(false)

  // Reset the user's manual pick whenever the destination chain changes (a
  // route chosen for one chain shouldn't silently carry over to another),
  // and whenever the admin flips a toggle out from under an already-picked
  // route (e.g. user picked CCTP, admin then turns CCTP off).
  const mechanismsKey = availableMechanisms.join(',')
  useEffect(() => {
    setShowRouteOptions(false)
    setSelectedRoute(prev => (prev && availableMechanisms.includes(prev) ? prev : null))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [selectedChain, mechanismsKey])

  // Final mechanism actually used for this transfer: the user's pick when
  // both routes are available, otherwise whichever single route the admin
  // left enabled. Defaults to CCTP (27 Nov audit): out of Arc, CCTP's
  // standard transfer is free and attests in ~0.5 s (Arc has deterministic
  // finality), while Unified Balance adds Gateway's 0.005% fee, Arc gas for
  // the burn intent and usually the forwarding fee - same speed, never cheaper.
  const effectiveUb = isTokenRoute ? false // EURC / cirBTC: CCTPx only
    : availableMechanisms.length > 1
    ? selectedRoute === 'ub'
    : availableMechanisms[0] === 'ub'
  // The destination chips: every enabled chain for USDC; for EURC / cirBTC
  // only the enabled chains Circle supports that token on (with Arc).
  const OFFERED_CHAINS = isTokenRoute
    ? ENABLED_CHAINS.filter(c => tokenRoutes.chains?.includes(c.sdk) && KIT_CCTPX_CHAINS.has(c.sdk))
    : ENABLED_CHAINS
  const offeredKey = OFFERED_CHAINS.map(c => c.id).join(',')
  useEffect(() => {
    if (!isTokenRoute || !OFFERED_CHAINS.length) return
    if (!OFFERED_CHAINS.some(c => c.id === selectedChain)) setSelectedChain(OFFERED_CHAINS[0].id as ChainId)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [isTokenRoute, offeredKey])
  useEffect(() => {
    // The Hub's scan already read Arc's EURC / cirBTC (lib/tokenSnapshot):
    // show that at once, then the live figure.
    const scanned = isTokenRoute ? peekTokenSnapshot(senderAddress)?.arc[bridgeToken as CctpxToken] : null
    setTokenBalance(typeof scanned === 'number' ? scanned : null)
    if (!isTokenRoute || !senderAddress) return
    let cancelled = false
    import('@/lib/arcService')
      .then(m => (bridgeToken === 'EURC' ? m.getEURCBalance(senderAddress) : m.getCirBtcBalance(senderAddress)))
      .then(b => { if (!cancelled) setTokenBalance(b) })
      .catch(() => { if (!cancelled) setTokenBalance(prev => prev ?? 0) })
    return () => { cancelled = true }
  }, [bridgeToken, isTokenRoute, senderAddress])
  // EURC / cirBTC routes looked up while the form opens, not when the chip is tapped.
  useEffect(() => { prewarmTokenRoutes() }, [])

  const chain = { ...baseChain, ub: effectiveUb }

  // The success screen shows what reached the receiver, read once it has:
  // Circle's record of the burn (amount - fee taken), else the delivery
  // transaction itself. EURC / cirBTC need no look: the fee is paid on top.
  const arrivalKey = step === 'success' && !isTokenRoute && successInfo && (successInfo.mintTxHash || successInfo.burnTxHash)
    ? `${successInfo.burnTxHash}:${successInfo.mintTxHash}` : null
  const arrival = useArrived(arrivalKey, async () => {
    const { transferReceived } = await import('@/lib/moveArrived')
    return transferReceived({
      // Unified Balance has no CCTP burn: only the delivery to read.
      txHash: chain.ub ? undefined : successInfo?.burnTxHash, wallet: senderAddress ?? undefined, token: 'USDC',
      destChain: chain.sdk, destTxHash: successInfo?.mintTxHash, recipient: address,
    })
  })
  useEffect(() => {
    if (!arrival || !successInfo) return
    const got = arrival.arrived
    setSuccessInfo(s => s && !s.confirmed
      // The fee actually taken replaces the quoted one.
      ? { ...s, receiverGets: got, totalFees: Number(Math.max(0, s.totalFees + s.receiverGets - got).toFixed(6)), confirmed: true }
      : s)
    if (!chain.ub && successInfo.burnTxHash && senderAddress) {
      void import('@/lib/ActivityService')
        .then(({ setActivityArrived }) => setActivityArrived(successInfo.burnTxHash, senderAddress, got, arrival.meshportFee))
        .catch(() => {})
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival read
  }, [arrival])

  // The relayer's server, woken while the person reviews and confirms: the
  // mint request at the end then lands on a warm instance with the
  // destination chain already set up (once a minute per chain at most).
  const warmedAt = useRef<Record<string, number>>({})
  useEffect(() => {
    if (step !== 'review' && step !== 'confirm') return
    const key = chain.sdk
    if (Date.now() - (warmedAt.current[key] ?? 0) < 60_000) return
    warmedAt.current[key] = Date.now()
    void fetch(`/api/bridge-relay?action=warm&chain=${encodeURIComponent(key)}`).catch(() => {})
  }, [step, chain.sdk])

  // Safe to leave once the burn is on Arc and Circle's forwarder mints: from
  // there Circle and transfer-worker finish it without this screen. A Unified
  // Balance transfer, or one MeshPort's relayer mints, is driven from here to
  // the end - so the leave guard holds until it finishes.
  const transferSafe = step === 'broadcasting' && !chain.ub && circleForwarderMintsTo(chain.sdk)
    && bridgeSteps.some(s => s.name === 'burn' && s.status === 'done')
    && !bridgeSteps.some(s => s.status === 'error')
  useLeaveGuard(step === 'broadcasting' && !transferSafe, 'Transfer')

  // ── Ticker for elapsed time display ──────────────────────────────────────────
  const startTicker = () => {
    if (tickerRef.current) clearInterval(tickerRef.current)
    tickerRef.current = setInterval(() => setTicker(t => t + 1), 1000)
  }
  const stopTicker = () => {
    if (tickerRef.current) { clearInterval(tickerRef.current); tickerRef.current = null }
  }

  // ── Typical step timings ─────────────────────────────────────────────────────
  // Used only to pace the progress bar between real step events. The
  // checklist itself advances solely on the SDK's step events (handleEvent).
  const stepTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  // Cumulative ms thresholds - when reached, advance to the NEXT step.
  //
  // Previously this was one flat set of numbers (2.5s/5.5s/18s/24s) applied
  // identically to every destination chain - Ethereum (~12s block time) and
  // Base (~2s block time) both got the same "mint confirmed" timing, which
  // is wrong for the same reason a flat "~5s" arrival estimate would be
  // wrong (see estLabel's own comment on this below). Only the approve/burn
  // legs are legitimately chain-independent, because both happen on the
  // *source* chain, which is always Arc Testnet here regardless of
  // destination. Attestation is Circle's Iris API under FAST mode - also
  // chain-independent (Circle's documented ~8-20s window, not
  // destination-specific). Mint is the one leg that actually happens on the
  // destination chain, so it's the one leg that should use that chain's own
  // finality time - the same `chain.time` field already driving the UB
  // estimate and the ring's expectedSec math below, instead of a fixed
  // guess that's only ever correct by coincidence.
  const ARC_APPROVE_MS = 2500   // Arc Testnet tx confirmation (source-chain, chain-independent)
  const ARC_BURN_MS    = 3000   // Arc Testnet tx confirmation (source-chain, chain-independent)
  const IRIS_ATTESTATION_MS = 12500 // Circle Iris API, FAST mode (~8-20s documented window, chain-independent)

  const parseChainTimeMs = (time: string): number => {
    const digits = parseInt(time.replace(/\D/g, ''), 10)
    return (digits || 15) * 1000
  }

  const getStepThresholds = (destChain: typeof chain): Record<string, number> => {
    const mintMs = parseChainTimeMs(destChain.time) // destination-chain finality - the only leg that actually varies
    const approve = ARC_APPROVE_MS
    const burn = approve + ARC_BURN_MS
    const attestation = burn + IRIS_ATTESTATION_MS
    const mint = attestation + mintMs
    return { approve, burn, attestation, mint }
  }
  const STEP_DONE_MESSAGE: Record<string, string> = {
    approve:     'Approval confirmed',
    burn:        'Burn confirmed',
    attestation: 'Attestation received',
    mint:        'Mint confirmed',
  }
  const STEP_KEYS = ['approve', 'burn', 'attestation', 'mint']

  const stopStepTimer = () => {
    if (stepTimerRef.current) { clearInterval(stepTimerRef.current); stepTimerRef.current = null }
  }

  // ── Address validation ────────────────────────────────────────────────────────
  const handleAddressChange = (val: string) => {
    setAddress(val)
    setGasWarning('')
    if (!val) { setAddrHint({ type: '', text: 'Enter wallet address on destination chain' }); return }
    if (/\.arc/i.test(val)) { setAddrHint({ type: 'error', text: '.arc usernames are not supported here - enter a wallet address' }); return }
    // A Solana address can only receive on Solana (and an EVM one never on
    // Solana): switch the chain to match what was pasted.
    if (isEVMAddress(val)) {
      if (chain.sdk === 'Solana_Devnet') { const evm = ENABLED_CHAINS.find(c => c.sdk !== 'Solana_Devnet'); if (evm) setSelectedChain(evm.id) }
      setAddrHint({ type: 'ok', text: chain.sdk === 'Solana_Devnet' ? 'EVM address - pick the chain to receive on' : `EVM address - will receive on ${chain.name}` }); return
    }
    if (isSolanaAddress(val)) {
      if (chain.sdk !== 'Solana_Devnet') {
        if (!ENABLED_CHAINS.some(c => c.sdk === 'Solana_Devnet')) { setAddrHint({ type: 'error', text: 'Solana is not available right now' }); return }
        setSelectedChain('sol')
      }
      setAddrHint({ type: 'ok', text: '◎ Solana address - will receive on Solana' }); return
    }
    if (looksLikeBrokenSolanaAddress(val)) {
      setAddrHint({ type: 'error', text: 'Not a valid Solana address - they are case-sensitive, paste it exactly' }); return
    }
    if (val.startsWith('0x') && val.length < 42) { setAddrHint({ type: 'warn', text: `Address: ${val.length}/42 characters` }); return }
    if (val.length > 10) { setAddrHint({ type: 'error', text: 'Invalid address format' }); return }
    setAddrHint({ type: '', text: 'Keep typing…' })
  }

  // Smallest transfer: at $1 the usual fees (Circle's forwarding fee ~0.05 +
  // gas) still leave the recipient ~95% on most chains.
  const MIN_AMOUNT = 1
  // Conservative static reserve used anywhere we need a "roughly how much
  // fee will this cost" number WITHOUT calling the SDK - the Max button and
  // the AmountKeypad's max-amount math use this instead of the live fee
  // estimate. The live estimate (the actual forwarder service fee) is only
  // ever fetched once the user reaches Review - see the review-step effect
  // below.
  const feeReserveEstimate = Math.max(0.15, balance * 0.002)

  // Basic form validity. Deliberately does NOT depend on any fee estimate -
  // fees are no longer fetched while the user is on the amount-entry form at
  // all, so Continue only needs to know the typed amount/address are sane.
  // The amount comes out of the token's own balance; EURC / cirBTC can go
  // only to a chain offered for it (OFFERED_CHAINS) and only to EVM.
  const sendBalance = isTokenRoute ? (tokenBalance ?? 0) : balance
  const formValid = isTokenRoute
    ? addressFitsChain(address, chain.sdk) && chain.sdk !== 'Solana_Devnet' && OFFERED_CHAINS.some(c => c.id === chain.id)
      && numAmount > 0 && numAmount <= sendBalance
    : addressFitsChain(address, chain.sdk) && numAmount >= MIN_AMOUNT && numAmount <= balance
  const canContinue = formValid
  // Confirm only against a usable quote. Unified Balance deposits first and
  // can only send against a live quote - a stand-in (approx) one, or none,
  // used to let the deposit go through and then strand the USDC in Unified
  // Balance when the send could never be priced.
  const quoteUsable = !feeEstimate.error && feeEstimate.receiverGets > 0 && !(chain.ub && feeEstimate.approx)

  // If a silent background refresh (see the Review polling effect below)
  // finds the forwarder fee moved meaningfully since the last time it was
  // shown, surface a brief notice - the numbers on Review update themselves
  // regardless, this is just letting the person know why the total moved.
  // Auto-clears after a few seconds rather than blocking anything.
  const notifyIfFeeChanged = (fresh: FeeEstimate, silent: boolean) => {
    if (!silent) return
    const prevTotal = lastTotalFeeRef.current
    if (prevTotal <= 0) return
    const delta = Math.abs(fresh.totalFee - prevTotal)
    if (delta > Math.max(0.0002, prevTotal * 0.02)) {
      setFeeChangedNotice(`Fees updated (${trimTrailingZeros(prevTotal.toFixed(4))} → ${trimTrailingZeros(fresh.totalFee.toFixed(4))} USDC)`)
      setTimeout(() => setFeeChangedNotice(''), 6000)
    }
  }

  // ── Fetch live fee estimate from SDK ─────────────────────────────────────────
  // Only ever called once the user reaches the Review step (see the effect
  // below) - never while typing an amount, never after the passcode is
  // entered. Returns the freshly-fetched estimate (or null if it couldn't be
  // fetched at all).
  // `silent` skips the loading spinner - used for the periodic background
  // refresh while Review is open, so numbers update in place instead of
  // flashing "Fetching fees…" every poll.
  // The transfer a fee estimate is for (stored in feeEstimateKey when fetched).
  const feeRequestKey = `${address}|${numAmount}|${selectedChain}|${selectedSpeed}|${bridgeToken}`
  const fetchFeeEstimate = (silent = false): Promise<FeeEstimate | null> =>
    timeQuote(`transfer ${isTokenRoute ? bridgeToken : chain.ub ? 'ub' : 'cctp'} ${chain.sdk}`, () => fetchFeeEstimateInner(silent))
  const fetchFeeEstimateInner = async (silent = false): Promise<FeeEstimate | null> => {
    if (!numAmount || !address || !senderAddress) return null
    const requestKey = feeRequestKey
    // USDC over CCTP (the direct path, lib/fastCctp): Circle's fee table and
    // two Arc reads in parallel - no wallet, no SDK. The SDK below only if
    // those can't be read.
    if (!isTokenRoute && !chain.ub && (import.meta.env.VITE_FAST_CCTP as string | undefined) !== 'off') {
      if (!silent) setFeeEstimate(f => ({ ...f, loading: true, error: '' }))
      const { fastCctpFees, transferMintPlan } = await import('@/lib/fastCctp')
      const plan = await transferMintPlan(chain.sdk)
      const f = await fastCctpFees({ destination: chain.sdk, amount: numAmount, fast: selectedSpeed === 'fast', forward: plan.forward, owner: senderAddress, destMintGas: plan.destMintGas })
      if (f) {
        const { bridgeFee, forwarderFee, networkFee } = f
        const totalFee = bridgeFee + forwarderFee + networkFee
        // Circle's fees come out of the amount at mint; Arc gas is paid on top.
        const fresh: FeeEstimate = { bridgeFee, kitFee: 0, networkFee, forwarderFee, totalFee, onTop: networkFee, spendOverhead: 0,
          receiverGets: Math.max(0, numAmount - bridgeFee - forwarderFee), loading: false, error: '' }
        notifyIfFeeChanged(fresh, silent)
        setFeeEstimate(fresh)
        setFeeEstimateKey(requestKey)
        lastTotalFeeRef.current = totalFee
        return fresh
      }
    }
    // EURC / cirBTC (the direct path, lib/fastCctpx): Circle's signed quote and
    // two Arc reads in parallel - no wallet, no SDK. The quote is kept for
    // Confirm. The SDK below only if those can't be read.
    if (isTokenRoute && (import.meta.env.VITE_FAST_CCTP as string | undefined) !== 'off') {
      if (!silent) setFeeEstimate(f => ({ ...f, loading: true, error: '' }))
      const f = await import('@/lib/fastCctpx').then(m => m.fastCctpxFees({
        token: bridgeToken as CctpxToken, tokenAddress: ARC_TOKENS[bridgeToken as CctpxToken].contract as `0x${string}`,
        destination: chain.sdk, recipient: address, owner: senderAddress,
        amount: BigInt(Math.round(numAmount * 10 ** bridgeTokenDecimals(bridgeToken))),
      })).catch(() => null)
      if (f) {
        directTokenQuoteRef.current = f.quote
        tokenQuoteRef.current = null
        const totalFee = f.circleFee + f.networkFee
        // Circle's fee and Arc gas are paid in USDC on top; the recipient gets the whole amount of the token.
        const fresh: FeeEstimate = { bridgeFee: f.circleFee, kitFee: 0, networkFee: f.networkFee, forwarderFee: 0, totalFee, onTop: totalFee, spendOverhead: 0, receiverGets: numAmount, loading: false, error: '' }
        notifyIfFeeChanged(fresh, silent)
        setFeeEstimate(fresh)
        setFeeEstimateKey(requestKey)
        lastTotalFeeRef.current = totalFee
        return fresh
      }
    }
    // A quote signs nothing: the open signer if there is one, otherwise the
    // address alone (quoteAccount). Waiting for the signer held the fee until
    // the wallet had opened (6-11 s after start in the field, up to 45 s).
    const activeKey = useAuthStore.getState().signer ?? quoteAccount(senderAddress)
    if (!silent) setFeeEstimate(f => ({ ...f, loading: true, error: '' }))
    try {
      const { AppKit, JsonRpcProvider } = await loadSdkModules()
      const { createWalletAdapter } = await import('@/wallet')

      const kit = sharedKit(AppKit)
      const adapter = await createWalletAdapter({
        account: activeKey,
        getProvider: ({ chain: sdkChain }: any) => {
          const rpcUrl: string | undefined = sdkChain?.rpcEndpoints?.[0]
          // The SDK always hands us a single default endpoint for Arc
          // (rpc.testnet.arc.io) - trusting it directly meant we never
          // failed over across ARC_RPCS when that one endpoint was rate
          // limited. Force the fallback list for Arc regardless of what the
          // SDK provides; only use its endpoint for non-Arc chains.
          const isArc = sdkChain?.name?.toLowerCase?.().includes('arc') || /arc[.-]/i.test(rpcUrl ?? '')
          if (isArc) return getArcFallbackProvider(JsonRpcProvider)
          // Destination chains: mints the wallet would submit itself go
          // through MeshPort's relayer, so it needs no gas there.
          return relayedProviderFor(sdkChain)
        },
      })

      // ── EURC / cirBTC (CCTPx) ───────────────────────────────────────────
      // Circle's fee comes as a signed quote, paid in Arc's native currency
      // (USDC) on top of the amount, with Arc gas; the recipient gets the
      // whole amount of the token. The quote is kept for bridge().
      if (isTokenRoute) {
        const est: any = await kit.estimateBridge({
          from: { adapter, chain: ARC_CHAIN_KEY },
          to: { chain: chain.sdk as any, recipientAddress: address, useForwarder: true },
          amount: numAmount.toFixed(bridgeTokenDecimals(bridgeToken)),
          token: bridgeToken,
        } as any)
        const feeRows: any[] = est?.fees ?? []
        if (feeRows.some(f => f.amount === null || f.error)) throw new Error('Circle fee unavailable for this route')
        const sum = (type: string) => feeRows.filter(f => f.type === type).reduce((t, f) => t + (parseFloat(f.amount) || 0), 0)
        const bridgeFee = sum('provider')
        const forwarderFee = sum('forwarder')
        const kitFee = sum('kit')
        let networkFee = 0
        for (const g of est?.gasFees ?? []) if (g?.token === 'USDC') networkFee += parseFloat(g?.fees?.fee ?? g?.amount) || 0
        const totalFee = bridgeFee + forwarderFee + kitFee + networkFee
        tokenQuoteRef.current = est?.quote ?? null
        const fresh: FeeEstimate = { bridgeFee, kitFee, networkFee, forwarderFee, totalFee, onTop: totalFee, spendOverhead: 0, receiverGets: numAmount, loading: false, error: '' }
        notifyIfFeeChanged(fresh, silent)
        setFeeEstimate(fresh)
        setFeeEstimateKey(requestKey)
        lastTotalFeeRef.current = totalFee
        return fresh
      }

      // ── Gateway (unified balance) path ──────────────────────────────────
      // This used to fall through to kit.estimateBridge() below regardless
      // of chain.ub - meaning every UB transfer still paid CCTP's slower
      // estimate-call latency on the Review screen before the (correctly
      // fast) UB execution ever started. That's the actual reason UB felt
      // as slow as CCTP end-to-end even though the execution step itself
      // was already fast - the estimate step never got branched.
      if (chain.ub) {
        // Cap the amount we ask the SDK to estimate so there's still room
        // left in `balance` for Arc's own deposit gas (Arc gas = USDC) -
        // estimating on the full numAmount let this diverge from what
        // handleConfirm can actually deposit once the gas reserve is
        // carved out.
        // Three independent reads at once (they ran one after another): Arc's
        // deposit gas, the Arc Unified Balance dust, and Circle's quote - for
        // the whole amount, which the receiver gets (the fees are on top).
        const gasP: Promise<number> = ubDepositCompletedRef.current
          ? Promise.resolve(ubDepositGasRef.current)
          : import('@/lib/arcService').then(m => m.estimateUbDepositGas()).catch(() => ubDepositGasRef.current)
        // Dust only (under UB_MIN_SWEEP): a larger Arc balance is an earlier
        // send's deposit waiting to be finished, not headroom.
        const dustP: Promise<number | null> = senderAddress && !ubDepositCompletedRef.current
          ? getUnifiedBalances(kit, senderAddress)
            .then(rows => rows.filter(r => r.chain === ARC_CHAIN_KEY).reduce((t, r) => t + r.confirmed, 0))
            .catch(() => 0)
          : Promise.resolve(null)
        // `from` takes an allocations object, not a bare adapter array -
        // `[{ adapter }]` silently satisfied the `any`-typed call but isn't
        // the shape the SDK actually expects (see "Select source
        // blockchains" in the App Kit docs).
        // Priced for the route the send really takes (handleConfirm): where
        // MeshPort's relayer mints (gatewaySelfMintsTo - Ethereum Sepolia…)
        // there's no forwarding fee. Quoting those with the forwarder added
        // Circle's forwarding fee + Ethereum mint gas (~1.5 USDC) that is
        // never charged - a $1 transfer to Ethereum could never pass. Falls
        // back to the forwarder quote (always the higher) if this one fails.
        const ubQuote = (amount: number, to: any) => {
          assertAllocationsMatchAmount(amount.toFixed(6), [{ amount: amount.toFixed(6) }], 'estimateSpend')
          return kit.unifiedBalance.estimateSpend({
            amount: amount.toFixed(6),
            from: {
              adapter,
              allocations: [{ amount: amount.toFixed(6), chain: ARC_CHAIN_KEY }],
            },
            to,
            token: 'USDC',
          })
        }
        const forwarderTo = { chain: chain.sdk as any, recipientAddress: address, useForwarder: true }
        const quoteFor = (amount: number): Promise<any> => gatewaySelfMintsTo(chain.sdk)
          ? ubQuote(amount, { chain: chain.sdk as any, recipientAddress: address, adapter, useForwarder: false }).catch(() => ubQuote(amount, forwarderTo))
          : ubQuote(amount, forwarderTo)
        const [est, arcUb, gas] = await Promise.all([quoteFor(numAmount), dustP, gasP])
        ubDepositGasRef.current = gas
        if (arcUb !== null) {
          ubArcDustRef.current = arcUb > 0 && arcUb < UB_MIN_SWEEP ? arcUb : 0
          ubArcHeldRef.current = arcUb
        }
        // Circle's maxFee ('provider' + 'gasFee') is all the spend takes from
        // the Unified Balance; the forwarding fee is a part of it, not extra
        // (lib/transferFees). Dust already in the Arc Unified Balance stands
        // in for the send's headroom.
        const quoted = ubQuoteFees(est)
        const { providerFee, kitFee } = quoted
        const { spendOverhead, networkFee, forwarderFee, totalFee, deposit, receiverGets } =
          ubFeeBreakdown(numAmount, quoted, ubArcDustRef.current)

        const fresh: FeeEstimate = {
          bridgeFee:    providerFee,
          kitFee,
          networkFee,
          forwarderFee,
          totalFee,
          // Paid from the wallet beyond the amount: the Gateway fees (part of
          // the deposit) and Arc's own gas for the deposit transaction.
          onTop:        deposit - numAmount + ubDepositGasRef.current,
          arcGas:       ubDepositGasRef.current,
          spendOverhead,
          receiverGets,
          loading: false,
          error: '',
        }
        notifyIfFeeChanged(fresh, silent)
        setFeeEstimate(fresh)
        setFeeEstimateKey(requestKey)
        lastTotalFeeRef.current = totalFee
        lastUbQuoteRef.current = { key: requestKey, at: Date.now(), est: fresh }
        return fresh
      }

      // Only route through Circle's forwarder for chains it actually covers -
      // otherwise we submit the destination mint ourselves via `adapter`
      // (same private key, reused across chains) after funding it with a
      // little native gas via /api/relay-gas. See FORWARDER_SUPPORTED_SDK_CHAINS.
      // Not for chains where Circle's forwarder mint keeps failing
      // (FORWARDER_MINT_FAILING_SDK_CHAINS) - MeshPort's relayer mints there.
      const useForwarder = circleForwarderMintsTo(chain.sdk)
      const estimate = await kit.estimateBridge({
        from: { adapter, chain: ARC_CHAIN_KEY },
        to: useForwarder
          ? { chain: chain.sdk as any, recipientAddress: address, useForwarder: true }
          : { chain: chain.sdk as any, recipientAddress: address, adapter, useForwarder: false },
        amount: numAmount.toFixed(6),
        token: 'USDC',
        config: { transferSpeed: selectedSpeed === 'fast' ? 'FAST' : 'SLOW', batchTransactions: false },
      })

      // Parse fees from EstimateResult
      // estimate.fees[].type is 'kit' | 'provider' | 'forwarder' per the
      // installed @circle-fin/provider-cctp-v2 SDK (gas fees live separately
      // in estimate.gasFees, NOT as a 'gasFee' entry in this array - that
      // branch never matched anything). 'kit' only appears when
      // config.customFee is set, which this app never does, so it's normally
      // 0 - included here for correctness/future-proofing, not because it
      // explained any observed discrepancy.
      let bridgeFee = 0, kitFee = 0, networkFee = 0, forwarderFee = 0
      if (estimate?.fees) {
        for (const f of estimate.fees) {
          const amt = parseFloat(f.amount) || 0
          if (f.type === 'provider') bridgeFee += amt
          else if (f.type === 'kit') kitFee += amt
          else if (f.type === 'forwarder') forwarderFee += amt
        }
      }
      // gasFees[] entries carry the amount in fees.fee (this read f.amount,
      // never set, so Arc's own gas always showed as a made-up "~$0.01").
      // Only gas paid in USDC is the wallet's: Arc's approve + burn. A
      // destination mint's gas (native token) is paid by Circle's forwarder
      // (inside its fee) or MeshPort's relayer.
      if (estimate?.gasFees) {
        for (const f of estimate.gasFees) {
          if (f?.token !== 'USDC') continue
          networkFee += parseFloat(f?.fees?.fee ?? f?.amount) || 0
        }
      }

      const totalFee = bridgeFee + kitFee + networkFee + forwarderFee
      // CCTP takes its protocol + forwarding fee from the burned amount when
      // it mints (and refunds what's left of maxFee); Arc gas and a custom
      // fee are paid from the wallet on top of the amount.
      // Solana: Circle's forwarder mints there (MeshPort's relayer can't), and
      // its fee came out of the amount - the receiver got less than typed
      // (21 Dec). Like every other chain now, the fees are paid on top: the
      // burn is the amount plus Circle's fee (handleConfirm), the receiver
      // gets the amount typed.
      const feesOnTop = chain.sdk === 'Solana_Devnet'
      const receiverGets = feesOnTop ? numAmount : Math.max(0, numAmount - bridgeFee - forwarderFee)
      const onTop = networkFee + kitFee + (feesOnTop ? bridgeFee + forwarderFee : 0)

      const fresh: FeeEstimate = { bridgeFee, kitFee, networkFee, forwarderFee, totalFee, onTop, spendOverhead: 0, receiverGets, loading: false, error: '' }
      notifyIfFeeChanged(fresh, silent)
      setFeeEstimate(fresh)
      setFeeEstimateKey(requestKey)
      lastTotalFeeRef.current = totalFee
      return fresh
    } catch (e: any) {
      // Same "no runners?!" defense as handleConfirm's catch below - this
      // estimate call runs on Review, BEFORE the user ever hits Confirm, so
      // if a poisoned Arc provider caused this failure, evict it now rather
      // than silently falling back to static fees here and letting the
      // real bridge attempt inherit the same wedged instance later.
      if (/no runners/i.test(e?.message || '')) resetArcFallbackProvider()
      // EURC / cirBTC: no stand-in - Review says the fee couldn't be loaded
      // and Confirm stays off (quoteUsable) until a live quote arrives.
      if (isTokenRoute) {
        tokenQuoteRef.current = null
        const failed: FeeEstimate = { bridgeFee: 0, kitFee: 0, networkFee: 0, forwarderFee: 0, totalFee: 0, onTop: 0, spendOverhead: 0, receiverGets: 0, loading: false,
          error: "Couldn't get Circle's fee for this transfer - try again in a moment" }
        setFeeEstimate(failed)
        setFeeEstimateKey(requestKey)
        return failed
      }
      // The live fee couldn't be fetched: rough stand-in numbers so Review
      // isn't empty, marked approx - Review says so and retries in a few
      // seconds, and a Unified Balance send never spends against them (it
      // waits for a live estimate, see handleConfirm). Typical Fast-transfer
      // fees; the forwarding fee only when Circle's forwarder mints (always
      // on Unified Balance), and Arc gas (paid in USDC) the same on every
      // route - the destination chain's gas is the forwarder's.
      const bridgeFee = 0.0013
      const forwarderFee = (chain.ub || circleForwarderMintsTo(chain.sdk)) ? 0.002 : 0
      const networkFee = 0.01
      const totalFee = bridgeFee + networkFee + forwarderFee
      const fresh: FeeEstimate = {
        bridgeFee, kitFee: 0, networkFee, forwarderFee, totalFee,
        onTop: chain.ub ? totalFee + ubDepositGasRef.current : totalFee, spendOverhead: bridgeFee + networkFee,
        ...(chain.ub ? { arcGas: ubDepositGasRef.current } : {}),
        receiverGets: chain.ub ? numAmount : Math.max(0, numAmount - totalFee),
        approx: true, loading: false, error: '',
      }
      notifyIfFeeChanged(fresh, silent)
      setFeeEstimate(fresh)
      setFeeEstimateKey(requestKey)
      lastTotalFeeRef.current = totalFee
      return fresh
    }
  }

  // ── Check source-chain gas balance ───────────────────────────────────────────
  // Arc Testnet uses USDC as gas - balance check is already covered by the USDC balance check.
  // For destination chain, useForwarder=true means Circle pays destination gas.
  // We just ensure: balance >= amount + estimated fees.
  // On the form step no live fee has been fetched yet (by design - see
  // below), so this falls back to the same static reserve the Max button
  // uses. Once on Review/Confirm, feeEstimate.totalFee is the real,
  // SDK-fetched forwarder service fee and is used instead.
  const validateGasBalance = () => {
    const feeForCheck = (step === 'form') ? feeReserveEstimate : feeEstimate.onTop
    if (isTokenRoute) {
      // EURC / cirBTC: the token covers the amount; USDC covers Circle's fee + Arc gas.
      if (numAmount > sendBalance) { setGasWarning(`Insufficient ${tokenSym} balance.`); return false }
      if (balance < feeForCheck) {
        setGasWarning(`Not enough USDC for the fee. You need about ${trimTrailingZeros(feeForCheck.toFixed(4))} USDC (Circle's fee + network gas) but have ${trimTrailingZeros(balance.toFixed(4))} USDC.`)
        return false
      }
      setGasWarning('')
      return true
    }
    const required = numAmount + feeForCheck
    if (balance < required) {
      setGasWarning(`Insufficient USDC balance. You need approximately ${trimTrailingZeros(required.toFixed(4))} USDC (amount + fees) but have ${trimTrailingZeros(balance.toFixed(4))} USDC.`)
      return false
    }
    setGasWarning('')
    return true
  }

  // ── Surface a rough balance warning on the form step ─────────────────────
  // Uses only the static reserve estimate - no SDK call, no live fee fetch.
  // The exact forwarder service fee is calculated once on Review instead.
  useEffect(() => {
    if (step !== 'form') return
    if (!formValid) { setGasWarning(''); return }
    validateGasBalance()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, formValid, numAmount, balance])

  // ── Fetch (and keep fresh) the live fee estimate while on Review ─────────
  // This is the ONLY place the forwarder service fee gets calculated. It
  // fires once on arrival at Review, then keeps polling quietly in the
  // background for as long as Review stays open, so a change in the
  // forwarder's live rate shows up automatically here - never after the
  // passcode sheet opens, and never re-fetched once the user has entered
  // their PIN (see handleConfirm).
  // One-screen layout: the fee and "You'll receive" are calculated live on
  // the form as soon as chain, address and amount are valid (debounced while
  // typing), then refreshed quietly every 20s. Frozen once the passcode opens.
  // Fees are calculated on the Review page: once on arrival, then refreshed
  // quietly every 20s while it stays open. A change shows a small notice
  // there (feeChangedNotice) and the numbers update in place.
  useEffect(() => {
    if (step !== 'review') return
    // Fees already on screen for this exact transfer (Back, then Continue
    // again): keep them and refresh quietly - no placeholder flash.
    const fresh = feeEstimateKey === feeRequestKey && !feeEstimate.approx && !feeEstimate.error
    // Starts once Review has slid in: the fee work (key restore, SDK, RPC)
    // on its first frames made the page stutter on its way in.
    const start = setTimeout(() => {
      fetchFeeEstimate(fresh).then(r => { if (!r) setFeeEstimate(f => ({ ...f, loading: false })) })
    }, PUSH_OPEN_MS + 40)
    const interval = setInterval(() => {
      fetchFeeEstimate(true)
    }, 20000)
    return () => { clearTimeout(start); clearInterval(interval) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, address, amount, selectedChain, selectedSpeed])

  // Stand-in fees on Review (the live fee couldn't be fetched): try again
  // after a few seconds rather than waiting for the 20s refresh.
  useEffect(() => {
    if (step !== 'review' || !feeEstimate.approx || feeEstimate.loading) return
    const t = setTimeout(() => { void fetchFeeEstimate(true) }, 4000)
    return () => clearTimeout(t)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, feeEstimate])

  // ── Navigate to review ────────────────────────────────────────────────────
  // No fee has been fetched yet at this point - Continue only checks
  // formValid. Landing on 'review' triggers the fee-fetch effect above,
  // which is where the forwarder service fee actually gets calculated.
  const handleContinue = () => {
    setFeeChangedNotice(''); setPassEntry(''); setPassError('')
    // Placeholders from Review's very first frame: the fee fetch starts in an
    // effect after Review renders (and may first restore the key), so without
    // this the page opened on stale / zero numbers, then bars, then the fees.
    if (feeEstimateKey !== feeRequestKey) setFeeEstimate(f => ({ ...f, loading: true, error: '', approx: false }))
    setStep('review')
  }

  // ── Main bridge execution ────────────────────────────────────────────────────
  const handleConfirm = async () => {
    // Re-entrancy lock for the FULL transfer, not just the passcode check.
    // `loading` alone isn't enough here - it gets reset to false the instant
    // passcode verification resolves (a few lines down), which is well
    // before deposit()/spend() even start. If onComplete fires a second
    // time in that multi-second window (e.g. a duplicate PinKeypad
    // auto-fire, a double biometric event), the `if (!loading)` guard at
    // the call site sees loading===false again and lets a second
    // handleConfirm() through. Both runs build byte-identical, deterministic
    // spendParams (same amount/address/allocations/chain) - the first
    // spend() succeeds, and Circle Gateway's replay protection (the burn
    // intent's transfer-spec hash can only ever be submitted once - see
    // developers.circle.com/gateway/concepts/technical-guide) then rejects
    // the second, identical submission with "Transfer spec has already
    // been used". That FATAL, non-resumable rejection is what was landing
    // real, already-successful transfers on "Transfer Status Unclear".
    // isConfirmingRef stays true for the whole attempt and is only released
    // in the outer finally below, closing that window entirely.
    // Business not approved yet: no transfers (the guard on this route
    // already shows why - this is the backstop).
    if (isConfirmingRef.current) return
    isConfirmingRef.current = true
    // ...and one move per wallet across tabs (lib/moveLock).
    const releaseMoveLock = await tryMoveLock(senderAddress)
    if (!releaseMoveLock) { isConfirmingRef.current = false; setPassError(MOVE_BUSY_MESSAGE); setPassEntry(''); return }
    moveTimerRef.current = startMoveTimer('transfer', { route: isTokenRoute ? 'cctpx' : chain.ub ? 'ub' : 'cctp', chain: chain.sdk || chain.name, token: tokenSym })
    // Listeners this transfer adds to the shared kit (removed in the finally below).
    const kitListeners: Array<[string, (payload: any) => void]> = []
    const ubListeners: Array<[any, string, (payload: any) => void]> = []
    // Which step this transfer is on, reported to client_errors when one takes
    // over 20 s / 60 s (field 31 Oct: a Unified Balance send to Base sat 95 s
    // before its deposit with nothing logged to say where).
    let stage = 'start'
    let stageAt = Date.now()
    const setStage = (name: string) => { stage = name; stageAt = Date.now() }
    const stageReported = new Set<string>()
    const stageWatch = setInterval(() => {
      if (stage === 'start') return // only the named steps (the CCTP path's own steps are timed in move_timings)
      const secs = (Date.now() - stageAt) / 1000
      // 8 s too: a 19 s step (31 Oct 18:02, UB deposit) stayed under 20 s and went unnamed.
      for (const limit of [8, 20, 60]) {
        const key = `${stage}@${limit}`
        if (secs < limit || stageReported.has(key)) continue
        stageReported.add(key)
        void import('@/lib/errorReport').then(r => r.reportClientError('rejection', new Error(
          `[transfer stage] ${chain.ub ? 'ub' : 'cctp'} ${chain.sdk}: still on "${stage}" after ${limit} s`,
        ))).catch(() => {})
      }
    }, 2_000)

    // Show loading indicator immediately - user gets instant visual feedback
    setLoading(true)
    const testRunId = newRunId(`send-${chain.id}`)
    const testService: TestService = chain.ub ? 'ub' : 'cctp'
    logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'handleConfirm started', data: { amount: numAmount, address } })

    try {

    // Start opening the wallet now, alongside verifyPasscode; openWallet is
    // single-flight, so step 4 just awaits this same attempt.
    const hadEarly = !signer && !!storedPasscode && !!senderAddress && !!passEntry
    if (hadEarly) prepareSigner(passEntry)

    // ── 1. Passcode verification (only blocking work that MUST happen first) ──
    if (storedPasscode) {
      const { verifyPasscode } = await import('@/lib/security')
      const ok = await verifyPasscode(passEntry, storedPasscode)
      if (!ok) { setLoading(false); setPassError('Incorrect passcode. Try again.'); setPassEntry(''); moveTimerRef.current = null; return }
    }
    moveTimerRef.current?.mark('passcode')
    setLoading(false)

    // Fees are never (re-)calculated at this point. The forwarder service
    // fee was already fetched - and kept fresh via polling - while the user
    // was on Review (see the review-step effect above); whatever is in
    // `feeEstimate` right now is what they saw and confirmed against. We
    // sign and broadcast against that number rather than firing another SDK
    // call from the passcode screen.
    // Resuming a Unified Balance send: the deposit already left the wallet.
    if (!(chain.ub && ubDepositCompletedRef.current) && !validateGasBalance()) {
      // validateGasBalance() only sets `gasWarning`, which is rendered on
      // the 'form' step - but by the time someone's entered their passcode
      // here on 'confirm', they're nowhere near that step. The function
      // would just silently `return`, leaving the passcode dots filled in
      // and nothing visibly happening - exactly the "why isn't this doing
      // anything" symptom. Surface the same message through `passError`,
      // which this screen already renders, and clear the passcode so they
      // can back out and adjust the amount.
      setPassError(isTokenRoute
        ? (numAmount > sendBalance ? `Not enough ${tokenSym}: you have ${trimTrailingZeros(sendBalance.toFixed(bridgeTokenDecimals(bridgeToken)))} ${tokenSym}.`
          : `Not enough USDC for the fee: need ${trimTrailingZeros(feeEstimate.onTop.toFixed(4))} USDC, have ${trimTrailingZeros(balance.toFixed(4))} USDC.`)
        : `Insufficient balance for amount + fees. Need ${trimTrailingZeros((numAmount + feeEstimate.onTop).toFixed(4))} USDC, have ${trimTrailingZeros(balance.toFixed(4))} USDC.`)
      setPassEntry('')
      return
    }

    // ── 2. Transition to broadcasting screen IMMEDIATELY ─────────────────────
    // All remaining work (key restore, SDK init, signing) happens AFTER the
    // user is already on the broadcasting screen seeing step 1 active.
    const freshSteps = isTokenRoute ? makeTokenSteps(tokenSym, chain.name) : chain.ub ? makeUBSteps(chain.name) : makeDefaultSteps(chain.name)
    setBridgeSteps(freshSteps)
    setTxHash(''); setTxError(''); setTxErrorDetail('')
    setSuccessInfo(null)
    finalTxHashRef.current = ''
    burnTxHashRef.current = ''
    // NOTE: ubDepositedAmountRef / ubDepositCompletedRef are deliberately NOT
    // cleared here. If this handleConfirm is a retry after a UB transfer that
    // deposited then failed its spend, the UB branch below needs to see the
    // prior deposit so it resumes from spend instead of depositing again.
    // They're cleared by resetUBTransientState() at real new-transfer
    // boundaries (form nav, full success) instead.
    if (!chain.ub) ubDepositedAmountRef.current = null
    setUbRecoveryInitiated(ubRecoveryStartedRef.current)
    bridgeStartRef.current = Date.now()
    setStep('broadcasting')
    startTicker()
    setBridgeSteps(prev => prev.map((s, i) => i === 0
      ? { ...s, status: 'active', message: 'Preparing transaction…', startedAt: Date.now() }
      : s))

    // ── 3. Steps follow the SDK's real step events only ─────────────────────
    // The CCTP provider dispatches bridge.approve / bridge.burn /
    // bridge.fetchAttestation / bridge.mint as each step actually finishes
    // (see handleEvent below). No time-based guessing: a step is never shown
    // done before its transaction/attestation really is.

    try {
      // ── 4. Open the wallet (happens during the broadcasting view) ──
      // The readiness check (lib/paymentReadiness): joins the open started
      // with the passcode above, and refuses a signer that isn't this account's.
      const restoreStarted = Date.now()
      const activeSigner = await getReadySigner(storedPasscode ? passEntry : undefined)
      if (activeSigner) moveTimerRef.current?.mark('wallet_open')
      if (!activeSigner) {
        // Logged with what's needed to tell why (client_errors): which kind of
        // wallet, how long opening it took, and whether it was ready.
        // Everything that decides it: the wallet's kind, whether a signer
        // existed when the passcode was entered, the readiness phase, the
        // lock and the connection.
        const s = useAuthStore.getState()
        const phase = await import('@/lib/walletReadiness').then(m => m.useWalletReadiness.getState().phase).catch(() => 'n/a')
        import('@/lib/errorReport').then(r => r.reportClientError('rejection', new Error(
          `[transfer no signer] source=${s.walletSource} signerAtStart=${!!signer} signerNow=${!!s.signer} locked=${s.isLocked} phase=${phase} restoreMs=${Date.now() - restoreStarted} hadEarly=${hadEarly} passcode=${!!storedPasscode} online=${typeof navigator === 'undefined' || navigator.onLine} chain=${chain.sdk}`,
        ))).catch(() => {})
        // Nothing was sent; what to do depends on the kind of wallet (same text as Pay).
        const { walletUnavailableMessage } = await import('@/lib/restoreWallet')
        throw new Error(walletUnavailableMessage())
      }

      // ── 5. Load SDK modules (cached if pre-warmed) ────────────────────────
      const { AppKit, KitError, JsonRpcProvider } = await loadSdkModules()
      const { createWalletAdapter } = await import('@/wallet')

      const kit = sharedKit(AppKit)
      // This transfer's listeners on the shared kit, removed when it settles.
      const listen = (action: string, handler: (payload: any) => void) => {
        kit.on(action as any, handler)
        kitListeners.push([action, handler])
      }
      // Each signature Circle's kit asks for is timed (move_timings: sign_typed1 =
      // the deposit permit, sign_tx1 = the deposit transaction, …).
      const { withSignMarks } = await import('@/lib/signMarks')
      const adapter = await createWalletAdapter({
        account: withSignMarks(activeSigner, step => moveTimerRef.current?.mark(step)),
        getProvider: ({ chain: sdkChain }: any) => {
          const rpcUrl: string | undefined = sdkChain?.rpcEndpoints?.[0]
            || sdkChain?.rpcUrls?.default?.http?.[0]
          // Same fix as the estimate-side getProvider above: the SDK's own
          // default endpoint for Arc is trusted blindly here otherwise,
          // which skips ARC_RPCS failover entirely and was the direct cause
          // of "RPC endpoint error on Arc Testnet" bridge failures - every
          // retry hit the same rate-limited rpc.testnet.arc.io with no
          // failover to /api/arc-rpc or any other fallback.
          const isArc = sdkChain?.name?.toLowerCase?.().includes('arc') || /arc[.-]/i.test(rpcUrl ?? '')
          if (isArc) return getArcFallbackProvider(JsonRpcProvider)
          // Destination chains: mints the wallet would submit itself go
          // through MeshPort's relayer, so it needs no gas there.
          return relayedProviderFor(sdkChain)
        },
      })

      // ── Gateway (unified balance) path ────────────────────────────────────
      // Chains with ub===true (see CHAINS below, kept in sync with Circle's
      // Gateway docs - developers.circle.com/gateway/references/
      // supported-blockchains) skip the whole CCTP flow below entirely:
      // deposit Arc USDC into the unified balance, then spend it straight to
      // the destination. Both legs resolve directly (no attestation wait to
      // paper over), so this returns as soon as the 2 steps above are done
      // rather than falling through into the 4-step CCTP block.
      // Same defensive extraction the CCTP path below already needs for
      // this SDK family - see its own getHash() comment: "Arc SDK: txHash
      // is at step.txHash OR step.data.txHash OR step.values.txHash", i.e.
      // the top-level field the type definitions promise isn't always
      // reliably populated at runtime. Applying the same fallback chain
      // here rather than trusting depositResult.txHash / spendResult.txHash
      // directly - if it wasn't the cause of transfers missing from
      // Activity, it's a no-op; if it was, this is the fix.
      // realTxHash: a mint submitted through MeshPort's relayer reports a
      // hash only the relayer's transaction has on-chain.
      const getUBHash = (r: any): string => realTxHash(
        r?.txHash || r?.data?.txHash || r?.values?.txHash
          || r?.steps?.find((s: any) => s.name === 'mint')?.txHash
          || r?.steps?.find((s: any) => s.state === 'success' && s.txHash)?.txHash
          || '')

      // ── EURC / cirBTC through Circle CCTPx ───────────────────────────────
      // One kit.bridge(): approve the token, send it from Arc (Circle's fee
      // is paid with it, in USDC), Circle attests, and Circle's forwarder
      // delivers it on the destination - nothing to sign there. The quote
      // Review showed goes back in, so the fee charged is the fee shown.
      if (isTokenRoute) {
        const decimals = bridgeTokenDecimals(bridgeToken)
        const ORDER = ['approve', 'burn', 'attestation', 'mint']
        const markStep = (key: string, state: string, hash?: string) => setBridgeSteps(prev => prev.map(s => {
          const i = ORDER.indexOf(s.name), k = ORDER.indexOf(key)
          if (s.name === key) {
            if (state === 'error') return { ...s, status: 'error', message: 'Step failed', txHash: hash || s.txHash }
            if (state === 'pending') return { ...s, status: 'active', txHash: hash || s.txHash, startedAt: s.startedAt || Date.now() }
            return { ...s, status: 'done', verified: true, message: 'Done', txHash: hash || s.txHash, completedAt: s.completedAt || Date.now() }
          }
          if (state !== 'success') return s
          if (i >= 0 && i < k && s.status !== 'done') return { ...s, status: 'done', verified: true, completedAt: s.completedAt || Date.now() }
          if (i === k + 1 && s.status === 'pending') return { ...s, status: 'active', message: 'Processing…', startedAt: Date.now() }
          return s
        }))
        // CCTPx's steps → the screen's: transfer is the send from Arc, forward the delivery.
        const STEP_OF: Record<string, string> = { approve: 'approve', transfer: 'burn', fetchAttestation: 'attestation', forward: 'mint' }
        for (const [ev, key] of Object.entries(STEP_OF)) {
          listen(`bridge.${ev}`, (payload: any) => {
            const hash = realTxHash(payload?.values?.txHash || payload?.txHash || payload?.data?.txHash || '')
            if (key === 'burn' && hash) burnTxHashRef.current = hash
            markStep(key, payload?.values?.state || 'success', hash || undefined)
          })
        }
        const { canFastCctp } = await import('@/lib/fastCctp')
        const directToken = (import.meta.env.VITE_FAST_CCTP as string | undefined) !== 'off' && canFastCctp(chain.sdk)
        const result: any = await Promise.race([
          directToken
            // Circle's CCTPx contracts called directly, each step sent the way
            // Pay sends (lib/fastCctpx) - same steps, kit-shaped result.
            ? import('@/lib/fastCctpx').then(({ fastCctpxTransfer }) => fastCctpxTransfer({
                account: activeSigner,
                token: bridgeToken as CctpxToken,
                tokenAddress: ARC_TOKENS[bridgeToken as CctpxToken].contract as `0x${string}`,
                destination: chain.sdk,
                recipient: address,
                amount: BigInt(Math.round(numAmount * 10 ** decimals)),
                quote: directTokenQuoteRef.current,
                onStep: (step, payload) => {
                  const hash = payload.values.txHash
                  if (step === 'burn' && hash) {
                    burnTxHashRef.current = hash
                    // It has left Arc: in Activity (pending) and resumable at once, like
                    // USDC - not only once Circle has delivered. The row is finished
                    // (same tx hash, no duplicate) when the transfer completes.
                    const { walletAddress: wa, user: u } = useAuthStore.getState()
                    if (wa) {
                      saveResumableOperation('multichain_transfer', hash, {
                        amount: numAmount, destinationChain: chain.sdk || chain.name || selectedChain,
                        destinationAddress: address, walletAddress: wa,
                      })
                      import('@/lib/ActivityService').then(({ Activity }) => Activity.bridge({
                        walletAddress: wa, userId: u?.id, txHash: hash, amount: numAmount, sourceChain: ARC_CHAIN_KEY,
                        destinationChain: chain.sdk || chain.name || selectedChain, destinationAddress: address,
                        status: 'pending', tokenSymbol: tokenSym,
                      })).catch(() => {})
                    }
                  }
                  markStep(step, payload.values.state, hash)
                },
                onSendSent: h => { burnTxHashRef.current = h },
              }))
            : kit.bridge({
                from: { adapter, chain: ARC_CHAIN_KEY },
                to: { chain: chain.sdk as any, recipientAddress: address, useForwarder: true },
                amount: numAmount.toFixed(decimals),
                token: bridgeToken,
                ...(tokenQuoteRef.current ? { quote: tokenQuoteRef.current } : {}),
              } as any),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error(
            `This transfer is taking longer than expected. If it left Arc, your ${tokenSym} will still arrive - check ${chain.name} before trying again.`,
          )), 12 * 60_000)),
        ])
        logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: `kit.bridge(${tokenSym}) → state: ${result?.state}`, data: { state: result?.state, steps: result?.steps } })
        const stepHash = (name: string) => realTxHash(result?.steps?.find((x: any) => x.name === name)?.txHash || '')
        const sendHash = stepHash('transfer') || burnTxHashRef.current
        if (sendHash) burnTxHashRef.current = sendHash
        if (result?.state === 'error') {
          const failed = result?.steps?.find((x: any) => x.state === 'error')
          throw new Error(failed?.errorMessage || failed?.error?.message || `The ${tokenSym} transfer didn't complete.`)
        }
        const deliverHash = stepHash('forward')
        setBridgeSteps(prev => prev.map(x => ({ ...x, status: 'done' as BridgeStepStatus, verified: true, message: 'Done', completedAt: x.completedAt || Date.now() })))
        const finalHash = deliverHash || sendHash
        if (finalHash) setTxHash(finalHash)
        setSuccessInfo({
          sentAmount: numAmount, receiverGets: numAmount, totalFees: feeEstimate.totalFee,
          completionTime: Math.round((Date.now() - bridgeStartRef.current) / 1000),
          txHash: finalHash, mintTxHash: deliverHash, burnTxHash: sendHash,
        })
        if (sendHash) {
          const { walletAddress: bwa, user: bu } = useAuthStore.getState()
          const row = {
            walletAddress: bwa ?? '', txHash: sendHash, destinationTxHash: deliverHash || undefined,
            amount: numAmount, sourceChain: ARC_CHAIN_KEY, destinationChain: chain.sdk || chain.name || selectedChain,
            destinationAddress: address,
          }
          import('@/lib/ActivityService').then(async ({ Activity }) => {
            // The direct path wrote the row (pending) when it left Arc: insert it if it
            // isn't there (a no-op if it is), then finish that same row.
            await Activity.bridge({ ...row, userId: bu?.id, status: 'pending', tokenSymbol: tokenSym })
            if (deliverHash) await Activity.markBridgeCompleted(row)
          }).catch((e: any) => console.error('[MultichainSend] token Activity.bridge failed:', e?.message))
        }
        try {
          refreshBalancesAfterTx(senderAddress, { spent: 0 })
          import('@/lib/arcService').then(m => (bridgeToken === 'EURC' ? m.getEURCBalance(senderAddress) : m.getCirBtcBalance(senderAddress))).then(setTokenBalance).catch(() => {})
        } catch {}
        stopTicker()
        setStep('success')
        clearResumableOperation('multichain_transfer')
        return
      }

      if (chain.ub) {
        // Resume path: a prior attempt already deposited into Unified Balance
        // and then failed its spend. Do NOT deposit again - reuse what's
        // already there and go straight to the spend leg. This is what makes
        // "Retry" safe after a post-deposit failure instead of stacking a
        // second deposit on funds that were never lost.
        const resumingFromPriorDeposit = ubDepositCompletedRef.current && !!ubDepositedAmountRef.current
        // What Review's "Receiver Gets" showed for exactly this transfer: the
        // spend below sends that much when the deposit still covers it.
        const shownReceiverGets = feeEstimateKey === feeRequestKey && !feeEstimate.approx && !feeEstimate.error && !feeEstimate.loading
          ? feeEstimate.receiverGets : 0
        let targetDepositAmount: number
        let depositHash = ''
        // What Gateway counted on Arc before this attempt's deposit (null: no
        // fresh deposit, or it couldn't be read). The credit wait below waits
        // for baseline + deposit, not just for "enough", which money already
        // held there met at once.
        let arcBeforeDeposit: number | null = null

        // Already enough in the Unified Balance on Arc: send from it - no
        // deposit (two signatures and ~9 s less). Never the part an unfinished
        // transfer is holding (Recover's cards): only what's free beyond them.
        // If that spend fails, nothing moved (no deposit was made, so no Recover
        // card either) and this session deposits as usual from then on.
        let fromHeld = false
        // What it takes from the balance: the amount and Review's fees on top.
        const heldNeed = feeEstimateKey === feeRequestKey && !feeEstimate.approx && feeEstimate.spendOverhead > 0
          ? ubDepositFor(numAmount + feeEstimate.kitFee, feeEstimate.spendOverhead, ubArcDustRef.current) : null
        if (heldNeed !== null && !resumingFromPriorDeposit && !ubHeldUnusableRef.current && senderAddress && ubArcHeldRef.current >= heldNeed) {
          const stuck = await import('@/lib/ubFundRecovery').then(m => m.listUbStuckTransfers(senderAddress)).catch(() => null)
          if (stuck) fromHeld = ubArcHeldRef.current - stuck.reduce((t, r) => t + (Number(r.amount) || 0), 0) >= heldNeed
        }

        if (fromHeld) {
          ubHeldUnusableRef.current = true // cleared once this spend succeeds
          // Already in Unified Balance, so nothing is deposited.
          targetDepositAmount = heldNeed!
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'UB - sending from the existing Unified Balance, no deposit', data: { targetDepositAmount, held: ubArcHeldRef.current } })
          moveTimerRef.current?.mark('from_held')
          setBridgeSteps(prev => prev.map(s => {
            if (s.name === 'deposit') return { ...s, status: 'done', verified: true, message: 'Already in Unified Balance', completedAt: Date.now() }
            if (s.name === 'sign')    return { ...s, status: 'active', message: UB_STEP_DEFS[1].activeMsg, startedAt: Date.now() }
            return s
          }))
        } else if (resumingFromPriorDeposit) {
          targetDepositAmount = parseFloat(ubDepositedAmountRef.current!)
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'UB resume - reusing prior deposit, skipping deposit step', data: { targetDepositAmount } })
          setBridgeSteps(prev => prev.map(s => {
            if (s.name === 'deposit') return { ...s, status: 'done', verified: true, message: 'Already in Unified Balance', completedAt: Date.now() }
            if (s.name === 'sign')    return { ...s, status: 'active', message: UB_STEP_DEFS[1].activeMsg, startedAt: Date.now() }
            return s
          }))
        } else {
          setBridgeSteps(prev => prev.map(s => s.name === 'deposit'
            ? { ...s, status: 'active', message: UB_STEP_DEFS[0].activeMsg }
            : s))
          // Read alongside the quote below (no added wait); capped at 3 s.
          const arcBeforeP: Promise<number | null> = senderAddress
            ? Promise.race([
                getUnifiedBalances(kit, senderAddress).then(rows => rows.find(r => r.chain === ARC_CHAIN_KEY)?.confirmed ?? 0),
                new Promise<null>(resolve => setTimeout(() => resolve(null), 3_000)),
              ]).catch(() => null)
            : Promise.resolve(null)

          // The send leg must be priceable BEFORE anything moves: a deposit
          // whose spend can't be quoted (e.g. a recipient Circle rejects)
          // would sit in Unified Balance until recovered by hand.
          // A live quote for exactly this send from the last 2 min (Review
          // refreshes it every 20 s) already proves that; the spend is
          // re-quoted after the deposit anyway.
          const recent = lastUbQuoteRef.current
          setStage('pre-deposit quote')
          // Circle's Gateway quote, capped: nothing has moved yet, so a quote
          // that hangs fails cleanly instead of holding the screen.
          const preDeposit = recent && recent.key === feeRequestKey && Date.now() - recent.at < 120_000
            ? recent.est
            : await Promise.race([
                fetchFeeEstimate(true),
                new Promise<null>(resolve => setTimeout(() => resolve(null), UB_PRE_DEPOSIT_QUOTE_MS)),
              ])
          if (!preDeposit || preDeposit.approx || preDeposit.receiverGets <= 0) {
            throw new Error(`Couldn't get a live fee for ${chain.name} right now - nothing was moved. Try again in a moment.`)
          }

          // The amount plus Gateway's fees, so the receiver gets the amount.
          // Never capped to the balance: that would send less than typed.
          targetDepositAmount = ubDepositFor(numAmount + preDeposit.kitFee, preDeposit.spendOverhead, ubArcDustRef.current)
          if (targetDepositAmount + ubDepositGasRef.current > balance + 1e-9) {
            throw new Error(
              `Insufficient USDC balance: this transfer needs ${trimTrailingZeros((targetDepositAmount + ubDepositGasRef.current).toFixed(4))} USDC ` +
              `(amount + fees) and you have ${trimTrailingZeros(balance.toFixed(4))} USDC. Nothing was moved.`
            )
          }

          arcBeforeDeposit = await arcBeforeP
          // In move_timings: how much of the deposit step was Circle's quote.
          moveTimerRef.current?.mark('ub_quote')
          setStage('deposit')
          let depositResult: any
          try {
            depositResult = await kit.unifiedBalance.deposit({
              from: { adapter, chain: ARC_CHAIN_KEY as any },
              amount: targetDepositAmount.toFixed(6),
              token: 'USDC',
              // Gasless EIP-2612 signature - same rationale as arc.ts's default
              // allowanceStrategy: avoids a separate on-chain approve tx before
              // the deposit can happen, which would add a full extra round trip
              // on top of what's supposed to be a sub-second step.
              allowanceStrategy: 'permit',
            })
          } catch (e) {
            // Sent, but its confirmation wasn't seen (App Kit 1.23): it may
            // still execute, so never deposit again - wait for this one.
            const { depositOutcomeUnknownTx, waitForDepositOutcome } = await import('@/lib/ubDepositOutcome')
            const pendingTx = depositOutcomeUnknownTx(e)
            if (!pendingTx) throw e
            const outcome = await waitForDepositOutcome(ARC_CHAIN_KEY, pendingTx)
            if (outcome === 'reverted') throw new Error('The deposit failed on-chain - nothing was moved. Try again.')
            if (outcome === 'unknown') throw new Error(`Your deposit was sent but isn't confirmed yet (${pendingTx.slice(0, 10)}…). Don't send it again - check your balance in a minute.`)
            depositResult = { txHash: pendingTx }
          }
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'unifiedBalance.deposit result', data: depositResult })
          depositHash = getUBHash(depositResult)
          ubDepositTxRef.current = depositHash || null
          ubDepositedAmountRef.current = targetDepositAmount.toFixed(6)
          ubDepositCompletedRef.current = true

          setBridgeSteps(prev => prev.map(s => {
            if (s.name === 'deposit') return { ...s, status: 'done', verified: true, message: 'Moved to Unified Balance', txHash: depositHash, completedAt: Date.now() }
            if (s.name === 'sign')    return { ...s, status: 'active', message: UB_STEP_DEFS[1].activeMsg, startedAt: Date.now() }
            return s
          }))
        }

        // Fetch a guaranteed-fresh estimate rather than trusting
        // feeEstimate from React state - that state was computed against
        // numAmount on Review, but the deposit above may have used a
        // gas-adjusted (smaller) amount, so the net spend figure needs to
        // be recomputed against what was actually just deposited. Retry a
        // couple of times with backoff before giving up: the deposit has
        // already landed, so a transient estimate hiccup here must NOT
        // immediately dump the user on the failed screen - a plain retry of
        // just this call usually clears it.
        setStage('spend quote')
        // The quote taken just before the deposit (same transfer, same amount)
        // is reused when it's under 30 s old - asking Circle again added ~1 s
        // between deposit and spend. A fee that moved since is handled at the
        // spend itself (ubSpend asks Gateway again on its maxFee refusal).
        const lastQuote = lastUbQuoteRef.current
        const quoteFresh = !resumingFromPriorDeposit && !!lastQuote && lastQuote.key === feeRequestKey
          && Date.now() - lastQuote.at < UB_QUOTE_REUSE_MS && !lastQuote.est.approx && lastQuote.est.receiverGets > 0
        let freshEstimate = quoteFresh ? lastQuote!.est : await fetchFeeEstimate(true)
        // A stand-in estimate (approx) is never spent against - wait for a live one.
        const notLive = (e: FeeEstimate | null) => !e || e.receiverGets <= 0 || !!e.approx
        for (let attempt = 0; notLive(freshEstimate) && attempt < 3; attempt++) {
          await new Promise(r => setTimeout(r, 1500 * (attempt + 1)))
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: `UB spend estimate retry ${attempt + 1}`, data: {} })
          freshEstimate = await fetchFeeEstimate(true)
        }
        if (!freshEstimate || notLive(freshEstimate)) {
          throw new Error(
            `Your USDC is safely in your Unified Balance, but the fee estimate for the ` +
            `send step keeps failing. Your funds are NOT lost - tap Retry to resume the ` +
            `send (it will not deposit again), or check your Unified Balance.`
          )
        }

        // The spend is the amount itself. Gateway takes its fees from the
        // Unified Balance IN ADDITION to it (the deposit includes them), so
        // the deposit less those fees is the most that can be sent - that's
        // the "insufficient total maxFee across intents to cover forwarding
        // fee"-style failure this margin exists to avoid.
        //
        // FIX: this margin used to be a single flat 0.0005 USDC for EVERY
        // chain - calibrated from one observed shortfall (0.000005 USDC)
        // that was almost certainly seen on Ethereum Sepolia, the most-used
        // route. A flat margin doesn't scale with how large the actual
        // fee is on a given destination. Confirmed in production: an
        // Avalanche Fuji transfer failed with exactly this error - AVAX's
        // live-fee drift between estimate and execution exceeded what a
        // flat 0.0005 covers, even though the same code path works fine on
        // Ethereum. Scaling the margin to a percentage of the fee just
        // estimated makes it track each chain's actual fee size instead of
        // assuming every chain drifts by the same absolute amount Ethereum
        // happened to. Floored at the old flat value (so already-working,
        // cheap/stable routes keep exactly the same protection they had),
        // capped so a single very-high-fee chain can't eat an unreasonable
        // chunk of the transfer.
        // Solana (Unified Balance): the spend needs the recipient's USDC account
        // to exist and the SDK doesn't create it (Arc docs: unified-balance /
        // estimate-spend-fees) - MeshPort opens it first.
        if (chain.sdk === 'Solana_Devnet') {
          const { ensureSolanaUsdcAccount } = await import('@/lib/solanaBridge')
          await ensureSolanaUsdcAccount(address)
        }
        const spendFeeEstimate = freshEstimate.spendOverhead
        // Gateway mints exactly the spend, so this is what the receiver gets:
        // the typed amount, unless Gateway's fee rose past the headroom since
        // Review (re-quoted at Confirm) - then the lower amount the deposit covers.
        const spendAmount = ubSpendForShown(ubSpendAmount(targetDepositAmount, spendFeeEstimate, ubArcDustRef.current), shownReceiverGets)
        // Where MeshPort's relayer delivers (gatewaySelfMintsTo), Circle's kit
        // still signs a gatewayMint transaction through the destination adapter
        // - a signature the relayed provider throws away (it sends only the
        // call's target and data, from the relayer: lib/relayedProvider). The burn intent's destinationCaller is zero (anyone may
        // mint - provider-gateway-v1 createBurnIntentFromAlloc) and Circle's
        // attestation fixes recipient and amount, so the destination adapter
        // is a throwaway key made in memory for this transfer: no funds, never
        // stored, discarded with the screen.
        const mintAdapter = gatewaySelfMintsTo(chain.sdk)
          ? await (async () => {
              const { privateKeyToAccount, generatePrivateKey } = await import('@/lib/viemLazy')
              const throwaway = Object.assign(privateKeyToAccount(generatePrivateKey()), { meshportWallet: true as const })
              return createWalletAdapter({ account: throwaway as any, getProvider: ({ chain: sdkChain }: any) => relayedProviderFor(sdkChain) })
            })()
          : null
        const spendParams = {
          amount: spendAmount.toFixed(6),
          from: {
            adapter,
            allocations: [{ amount: spendAmount.toFixed(6), chain: ARC_CHAIN_KEY }],
          },
          // gatewaySelfMintsTo (Sei, Ethereum Sepolia, or any chain whose
          // forwarder mint failed recently): the mint is submitted through
          // MeshPort's relayer instead (relayedProviderFor). Recipient is
          // unchanged.
          to: (gatewaySelfMintsTo(chain.sdk)
            ? { chain: chain.sdk as any, recipientAddress: address, adapter: mintAdapter, useForwarder: false }
            : { chain: chain.sdk as any, recipientAddress: address, useForwarder: true }) as any,
          token: 'USDC',
        }
        // Covers both the first spend() attempt and the resumable retry
        // below, since the retry only adds `config.retry` on top of these
        // same spendParams - amount/allocations never change between them.
        assertAllocationsMatchAmount(spendParams.amount, spendParams.from.allocations, 'unifiedBalance.spend')
        // The value signed for the receiver - Gateway mints exactly this.
        let signedValue = spendAmount

        // spend() can fail after the burn-side of the forwarder transfer has
        // already gone out (e.g. "Forwarder transfer failed: ON_CHAIN_FAILURE"
        // while waiting on the mint). Circle's own recovery pattern for this
        // is NOT a separate "retrySpend" call (no such method exists on the
        // SDK) - it's re-calling spend() with the same params plus
        // config.retry, seeded from the attestation/signature Circle attaches
        // to a KitError when error.recoverability === 'RESUMABLE'. Handling
        // that here, right where spend() is called, means a resumable
        // failure resumes the SAME in-flight transfer instead of falling
        // through to the outer catch below, which would land on the
        // 'failed' screen and - since deposit already succeeded - make
        // "Try Again" restart from handleConfirm and submit a SECOND
        // deposit on top of Unified Balance funds that were never lost in
        // the first place.
        // UB FIX: this used to only be checked from the FIRST spend() call's
        // catch block (see the `else` branch below). The maxFee top-up retry
        // a few lines down calls spend() a second time and can fail with the
        // exact same RESUMABLE/ON_CHAIN_FAILURE signature - the burn already
        // went out on that attempt, Gateway hands back an attestation +
        // signature, and Circle's own recovery pattern is to resume with
        // them rather than give up. Before this fix, only the first
        // attempt's failure ever got a chance to resume; a resumable failure
        // on the top-up retry fell straight through to the outer catch,
        // landing on "Transfer Status Unclear" with "Retry anyway (may
        // double-send)" as the only way forward, even though resuming was
        // possible. Factored out so both call sites can attempt it.
        const tryResumeSpend = async (err: any, attemptStartedAt: number): Promise<any | null> => {
          const isKitError = KitError && err instanceof KitError
          // forwarderMintRetry also accepts a forwarder mint failure that
          // isn't flagged RESUMABLE (or isn't a KitError instance from this
          // bundle) as long as Circle attached the attestation + signature -
          // the strict check alone skipped real "ON_CHAIN_FAILURE" cases.
          const seed = forwarderMintRetry(err)
          // The forwarder failed this mint: later transfers here skip it for a while.
          if (seed) noteForwarderMintFailed(chain.sdk)
          const trace = seed ?? err?.cause?.trace
          if (!seed) {
            // UB FIX: this used to return null here with zero visibility -
            // every non-resumed failure looked identical in the logs to a
            // deliberately-non-resumable one, whether the SDK genuinely
            // reported non-RESUMABLE or the detection just missed a real
            // attestation/signature (wrong shape, different SDK version,
            // error wrapped/re-thrown before reaching here, etc). Logging
            // the actual reason turns "was this really unrecoverable?" from
            // a guess into something checkable in TestLogPanel.
            logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'unifiedBalance.spend resume NOT attempted', data: {
              isKitError,
              recoverability: err?.recoverability,
              hasTrace: !!err?.cause?.trace,
              hasAttestation: !!trace?.attestation,
              hasSignature: !!trace?.signature,
              message: err?.message,
            } })
            return null
          }

          const elapsedMs = Date.now() - attemptStartedAt
          if (elapsedMs > GATEWAY_ATTESTATION_EXPIRY_SAFETY_MS) {
            logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'unifiedBalance.spend resume SKIPPED - attestation likely expired', data: { elapsedMs } })
            err.message = `Deposit succeeded but the spend attempt failed and took too long to retry safely ` +
              `(the Gateway attestation may have expired). Check your Unified Balance before retrying - ` +
              `original error: ${err?.message || 'unknown error'}`
            throw err
          }

          setBridgeSteps(prev => prev.map(s => {
            if (s.name === 'sign' || s.name === 'ubAttest') return { ...s, status: 'done', verified: true, message: 'Done', completedAt: s.completedAt || Date.now() }
            if (s.name === 'spend') return { ...s, status: 'active', message: 'Resuming transfer…', startedAt: s.startedAt || Date.now() }
            return s
          }))
          try {
            // Arc's docs (unified-balance/select-source-blockchains) state
            // that resuming only the mint step "uses a separate retrySpend
            // flow and parameters, not a partial spend call". Prefer that
            // dedicated method when the installed SDK exposes it, and fall
            // back to re-calling spend() with config.retry (the pattern this
            // code has always used) when it doesn't - the retry seed
            // (attestation + signature off the KitError trace) is the same
            // either way.
            const ub: any = kit.unifiedBalance
            // The forwarder's mint is what failed, so resuming must NOT go
            // back through the forwarder (with config.retry the SDK has no
            // transferId and rejects a forwarder destination outright) -
            // mint it on the destination through MeshPort's relayer
            // (relayedProviderFor). Same recipient, same attestation.
            const resumeParams = {
              ...spendParams,
              to: { chain: chain.sdk as any, recipientAddress: address, adapter, useForwarder: false } as any,
            }
            let result: any
            if (typeof ub?.retrySpend === 'function') {
              result = await ub.retrySpend({
                ...resumeParams,
                retry: { attestation: trace.attestation, signature: trace.signature },
              })
              logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'unifiedBalance.retrySpend - SUCCESS', data: result })
            } else {
              result = await ub.spend({
                ...resumeParams,
                config: { retry: { attestation: trace.attestation, signature: trace.signature } },
              })
              logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'unifiedBalance.spend resumed - SUCCESS', data: result })
            }
            return result
          } catch (resumeErr: any) {
            // Circle's GatewayMinter refuses a transfer spec that was already
            // minted - this exact attested transfer (recipient and amount
            // fixed by Circle's signature) is on the destination already: the
            // first mint landed and only its confirmation was missed.
            if (gatewaySpecAlreadyMinted(resumeErr)) {
              logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'unifiedBalance.spend - already minted (first mint landed)', data: { message: resumeErr?.message } })
              return { state: 'success', steps: [] }
            }
            logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'unifiedBalance.spend resume FAILED', data: { message: resumeErr?.message } })
            resumeErr.message = `Resume after ON_CHAIN_FAILURE also failed: ${resumeErr?.message || 'unknown error'}`
            throw resumeErr
          }
        }

        // Live step progress from Gateway's own spend events:
        // signBurnIntents → Sign Transfer done, fetchAttestation → Circle
        // Attestation done, mint → Mint on <dest> done with its tx hash.
        const ubStepDone = (name: string, next: string | null, txHash?: string) => {
          setBridgeSteps(prev => prev.map(s => {
            if (s.name === name) {
              return s.status === 'done'
                ? (txHash ? { ...s, txHash } : s)
                : { ...s, status: 'done', verified: true, message: 'Done', ...(txHash ? { txHash } : {}), completedAt: Date.now() }
            }
            if (next && s.name === next && s.status === 'pending') {
              const def = UB_STEP_DEFS.find(d => d.key === next)
              return { ...s, status: 'active', message: next === 'spend' ? `Minting on ${chain.name}…` : (def?.activeMsg ?? s.message), startedAt: Date.now() }
            }
            return s
          }))
        }
        try {
          // Gateway step events are emitted on the Unified Balance namespace.
          // AppKit.on() only forwards names prefixed 'unifiedBalance.', so a
          // bare 'gateway.spend.step.*' on the AppKit itself never fired.
          const ub = (kit as any).unifiedBalance
          const target: any = ub?.on ? ub : kit
          // Kept so the finally block removes them: left in place, every later
          // transfer's old handlers fired first and showed the old chain's step.
          const on = typeof target?.on === 'function'
            ? (name: string, handler: (p: any) => void) => { target.on(name, handler); ubListeners.push([target, name, handler]) }
            : null
          if (on) {
            on('gateway.spend.step.buildBurnIntents', () => {
              setBridgeSteps(prev => prev.map(s => s.name === 'sign' && s.status === 'pending' ? { ...s, status: 'active', message: UB_STEP_DEFS[1].activeMsg, startedAt: Date.now() } : s))
            })
            on('gateway.spend.step.signBurnIntents', (p: any) => { if (p?.data?.state !== 'error') ubStepDone('sign', 'ubAttest') })
            on('gateway.spend.step.fetchAttestation', (p: any) => {
              if (p?.data?.state === 'error') return
              // A resumed spend skips straight to mint - close out earlier steps too.
              ubStepDone('sign', 'ubAttest'); ubStepDone('ubAttest', 'spend')
            })
            on('gateway.spend.step.mint', (p: any) => {
              if (p?.data?.state !== 'success') return
              ubStepDone('sign', null); ubStepDone('ubAttest', null)
              ubStepDone('spend', null, p?.data?.txHash || undefined)
            })
          }
        } catch { /* progress events are best effort */ }

        // Gateway counts a deposit a moment after Arc confirms it: spending
        // before that is refused ("Insufficient USDC balance", field 1 Nov
        // 14:53). Wait until it shows (at once when already counted).
        if (!fromHeld && senderAddress) {
          setStage('ub credit')
          const credited = arcBeforeDeposit !== null
            ? await waitForUbCredit(kit, senderAddress, targetDepositAmount, 20_000, 700, arcBeforeDeposit)
            : await waitForUbCredit(kit, senderAddress, Number(spendParams.amount))
          moveTimerRef.current?.mark(credited ? 'ub_credited' : 'ub_credit_timeout')
        }

        let spendResult: any
        setStage('spend')
        const spendAttemptStartedAt = Date.now()
        try {
          // Asked again if Gateway's forwarding fee moved since the estimate (lib/ubClaim ubSpend).
          spendResult = await ubSpend(kit, spendParams)
        } catch (spendErr: any) {
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'unifiedBalance.spend failed', data: { message: spendErr?.message } })

          // Gateway 400: "Insufficient total maxFee across intents to cover
          // forwarding fee. Required additional: 0.000051" - a pre-execution
          // validation rejection (no burn has happened yet, unlike the
          // RESUMABLE/ON_CHAIN_FAILURE case below), seen so far on
          // lower-volume forwarder destinations (Sei) where estimateSpend()'s
          // preflight forwarding-fee quote apparently runs lower than what
          // Gateway's own maxFee validation wants at execution time. Rather
          // than guess at a new fee-model formula for this, use the exact
          // number Gateway already hands back: top up `amount` by that much
          // (plus a small buffer, in case a second live quote at retry time
          // asks for slightly more than the first) and retry once. Bounded
          // by `headroom` - the gap the spend margin (ubSpendMargin) already reserved
          // between spendAmount+spendFeeEstimate and targetDepositAmount -
          // so this can never spend more than what's actually sitting in
          // the Unified Balance.
          const maxFeeShortfallMatch = /insufficient total maxfee.*forwarding fee.*required additional:\s*([\d.]+)/i.exec(spendErr?.message || '')
          if (maxFeeShortfallMatch) {
            const shortfall = parseFloat(maxFeeShortfallMatch[1]) || 0
            const TOPUP_BUFFER = 0.00002
            const topUp = shortfall + TOPUP_BUFFER
            const headroom = targetDepositAmount - spendAmount - spendFeeEstimate
            if (shortfall > 0 && topUp <= headroom) {
              const bumpedAmount = (spendAmount + topUp).toFixed(6)
              const bumpedParams = {
                ...spendParams,
                amount: bumpedAmount,
                from: { adapter, allocations: [{ amount: bumpedAmount, chain: ARC_CHAIN_KEY }] },
              }
              assertAllocationsMatchAmount(bumpedParams.amount, bumpedParams.from.allocations, 'unifiedBalance.spend (maxFee top-up retry)')
              logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'unifiedBalance.spend maxFee top-up retry', data: { shortfall, topUp, bumpedAmount } })
              const topUpAttemptStartedAt = Date.now()
              signedValue = Number(bumpedAmount)
              try {
                spendResult = await kit.unifiedBalance.spend(bumpedParams)
                logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'unifiedBalance.spend maxFee top-up - SUCCESS', data: spendResult })
              } catch (topUpErr: any) {
                logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'unifiedBalance.spend maxFee top-up FAILED', data: { message: topUpErr?.message } })
                // UB FIX: the top-up retry can itself fail with the burn
                // already gone out (RESUMABLE/ON_CHAIN_FAILURE) - try to
                // resume it the same way the first attempt's failure does
                // below, instead of unconditionally surfacing "Transfer
                // Status Unclear" for a failure that was actually resumable.
                const resumed = await tryResumeSpend(topUpErr, topUpAttemptStartedAt)
                if (resumed) {
                  spendResult = resumed
                } else {
                  topUpErr.message = `Retried with the fee shortfall Gateway reported, but it still failed: ${topUpErr?.message || 'unknown error'}`
                  throw topUpErr
                }
              }
            } else {
              // Either Gateway's own error text didn't parse to a usable
              // number, or the shortfall exceeds the margin we set aside -
              // topping up further would eat into the balance-only fee
              // reserve itself, which isn't safe to do blindly. Surface the
              // original error rather than attempt a top-up we can't afford.
              throw spendErr
            }
          } else if (ubBalanceShort(spendErr) && senderAddress) {
            // Refused before anything moved: Gateway hadn't counted the
            // deposit yet. Wait for it, then the same spend once more.
            logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'unifiedBalance.spend: balance not counted yet - waiting, then once more', data: { message: spendErr?.message } })
            moveTimerRef.current?.mark('ub_short_retry')
            const counted = arcBeforeDeposit !== null
              ? await waitForUbCredit(kit, senderAddress, targetDepositAmount, 30_000, 700, arcBeforeDeposit)
              : await waitForUbCredit(kit, senderAddress, Number(spendParams.amount), 30_000)
            if (!counted) throw spendErr
            spendResult = await ubSpend(kit, spendParams)
          } else {
            // Uses the same tryResumeSpend helper the maxFee top-up retry's
            // catch block now uses above - was inlined here separately
            // before, which is exactly why the top-up path never got the
            // same recovery chance in the first place.
            const resumed = await tryResumeSpend(spendErr, spendAttemptStartedAt)
            if (resumed) {
              spendResult = resumed
            } else {
              throw spendErr
            }
          }
        }

        logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'unifiedBalance.spend result - SUCCESS', data: spendResult })
        if (fromHeld) ubHeldUnusableRef.current = false
        const spendHash = getUBHash(spendResult)

        setBridgeSteps(prev => prev.map(s => {
          if (s.name === 'spend') return { ...s, status: 'done', verified: true, message: 'Arrived at destination', txHash: spendHash || s.txHash, completedAt: s.completedAt || Date.now() }
          if (s.status !== 'done') return { ...s, status: 'done', verified: true, message: 'Done', completedAt: s.completedAt || Date.now() }
          return s
        }))

        finalTxHashRef.current = spendHash
        if (spendHash) setTxHash(spendHash)

        const completionSec = Math.round((Date.now() - bridgeStartRef.current) / 1000)
        // A custom (kit) fee would come out of the value; MeshPort sets none.
        const receiverGot = Number(Math.max(0, signedValue - freshEstimate.kitFee).toFixed(6))
        // Paid on top of the amount (what left the wallet or balance beyond it).
        const feeOnTop = Number(Math.max(0, targetDepositAmount - numAmount).toFixed(6))
        setSuccessInfo({
          sentAmount:     numAmount,
          receiverGets:   receiverGot,
          totalFees:      Number(Math.max(0, targetDepositAmount - receiverGot).toFixed(6)),
          completionTime: completionSec,
          // spendHash is the delivery on the destination; the deposit hash (an
          // Arc tx) stands in when the SDK reports none.
          txHash:         spendHash || depositHash,
          mintTxHash:     spendHash || '',
          burnTxHash:     depositHash,
        })

        // Record in activity - same Activity.bridge() call the CCTP path
        // uses below, so a Gateway transfer shows up in history identically
        // to a CCTP one regardless of which rail actually moved the funds.
        // Gated on depositHash (not spendHash) - the deposit always exists
        // by this point since it already resolved above; the spend hash
        // going into the row's own fields is best-effort (undefined isn't
        // a crash), but recording is not skipped just because it's empty.
        try {
          const { walletAddress: bwa } = useAuthStore.getState()
          if (depositHash || spendHash) {
            import('@/lib/ActivityService').then(async ({ Activity, setActivityArrived }) => {
              const rowTx = depositHash || spendHash
              await Activity.bridge({
                walletAddress:      bwa ?? '',
                txHash:             rowTx,
                // No deposit (sent from the balance, or a retry): both hold the delivery.
                destinationTxHash:  spendHash || undefined,
                amount:             numAmount,
                feeOnTop,
                arrivedAmount:      receiverGot,
                sourceChain:        ARC_CHAIN_KEY,
                destinationChain:   chain.sdk || chain.name || selectedChain,
                destinationAddress: address,
              })
              // A row written first by someone else is kept as it is: fill in what arrived.
              await setActivityArrived(rowTx, bwa ?? '', receiverGot)
            }).catch((e: any) => console.error('[MultichainSend] Activity.bridge failed:', e?.message))
          }
        } catch {}

        try {
          // Drops at once by the amount sent, then the chain's figure (retried while stale).
          // Sent from money already in the Unified Balance, or resuming after
          // an earlier deposit: nothing left the wallet in this attempt.
          refreshBalancesAfterTx(senderAddress, { spent: (fromHeld || resumingFromPriorDeposit) ? 0 : targetDepositAmount })
          // Destination chain just received USDC — update the Hub's external balance instantly.
          const destChainId = chain.sdk || chain.name || selectedChain
          refreshScope({ kind: 'external', wallet: senderAddress, chains: [destChainId] })
          notifyExternalBalanceChanged(destChainId, senderAddress)
        } catch {}

        logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'SUCCESS', data: { spendHash } })
        stopTicker()
        // A resume delivered a deposit that a Recover card was written for:
        // take the card away (after its write, if that's still going).
        const stuckRecord = ubStuckRecordRef.current
        if (stuckRecord && senderAddress) {
          ubStuckRecordRef.current = null
          setUbRecoveryInitiated(false)
          void stuckRecord.written.then(async ok => {
            if (!ok || !stuckRecord.key) return
            const { closeUbStuckOnResume } = await import('@/lib/ubFundRecovery')
            await closeUbStuckOnResume(senderAddress, stuckRecord.key, spendHash || undefined)
          }).catch(() => {})
        }
        // Transfer fully landed - the deposited funds now have a completed
        // forward path, so clear the "resume from prior deposit" bookkeeping.
        resetUBTransientState()
        setStep('success')
        clearResumableOperation('multichain_transfer')
        return
      }

      // Update step 0 message to indicate signing has started
      setBridgeSteps(prev => prev.map((s, i) => i === 0 && s.status === 'active'
        ? { ...s, message: STEP_DEFS[0].activeMsg }
        : s))

      // ── 6. Register SDK event listeners ───────────────────────────────────
      // The CCTP v2 provider dispatches one event per finished step, with
      // values = the step ({ name, state: 'success'|'error'|'pending', txHash }).
      // These are the ONLY thing that advances the checklist.

      // Shared handler factory
      const handleEvent = (doneKey: string) => (payload: any) => {
        const hash: string =
          payload?.values?.txHash || payload?.txHash || payload?.data?.txHash || ''

        if (doneKey === 'mint' && hash) finalTxHashRef.current = hash
        // Burn confirmed - funds have irreversibly left Arc. Record it
        // synchronously so the outer catch / failed screen can tell a
        // still-settling transfer apart from one where nothing moved.
        if (doneKey === 'burn' && hash) burnTxHashRef.current = hash

        // Write the activity row THE MOMENT the burn confirms, instead of
        // waiting for the entire bridge (through attestation + mint) to
        // finish before anything shows up in Activity/history at all.
        // This is the same signal that already drives the UI's own step
        // indicator (handleEvent is trusted for that already), just also
        // persisted now instead of only ever mutating local component
        // state. Written as 'pending' - the final block below (after
        // kit.bridge() fully resolves) finalizes this exact row via
        // markBridgeCompleted(), a PATCH, not a second insert, so this
        // can never create a duplicate row.
        if (doneKey === 'burn' && hash) {
          try {
            const { walletAddress: burnWa } = useAuthStore.getState()
            if (burnWa) {
              // Persist enough to resume this screen if the page gets
              // refreshed while still waiting on attestation/mint below -
              // the burn is irreversible at this point (funds have already
              // left Arc), so a refresh must never drop back to the empty
              // form as if nothing happened. Cleared once this reaches a
              // terminal state ('success' or 'failed') further down.
              saveResumableOperation('multichain_transfer', hash, {
                amount: numAmount, destinationChain: chain.sdk || chain.name || selectedChain,
                destinationAddress: address, walletAddress: burnWa,
              })
              import('@/lib/ActivityService').then(({ Activity }) => {
                Activity.bridge({
                  walletAddress:      burnWa,
                  txHash:             hash,
                  amount:             numAmount,
                  sourceChain:        ARC_CHAIN_KEY,
                  destinationChain:   chain.sdk || chain.name || selectedChain,
                  destinationAddress: address,
                  status:             'pending',
                }).catch((e: any) => console.error('[MultichainSend] early Activity.bridge (pending) failed:', e?.message))
              }).catch(() => {})
            }
          } catch {}
        }

        const state: string = payload?.values?.state || 'success'
        const doneIdx = STEP_KEYS.indexOf(doneKey)
        const nextKey = STEP_KEYS[doneIdx + 1]
        setBridgeSteps(prev => prev.map(s => {
          const idx = STEP_KEYS.indexOf(s.name)
          if (s.name === doneKey) {
            if (state === 'error') return { ...s, status: 'error', message: 'Step failed', txHash: hash || s.txHash }
            // Submitted but not yet confirmed - stays in progress, shows its hash.
            if (state === 'pending') return { ...s, status: 'active', txHash: hash || s.txHash, startedAt: s.startedAt || Date.now() }
            return { ...s, status: 'done', verified: true, message: STEP_DONE_MESSAGE[doneKey], txHash: hash || s.txHash, completedAt: s.completedAt || Date.now() }
          }
          if (state !== 'success') return s
          // A later step finishing means every earlier one has too (e.g. the
          // batched approve+burn path, or no approve needed).
          if (idx >= 0 && idx < doneIdx && s.status !== 'done') {
            return { ...s, status: 'done', verified: true, message: STEP_DONE_MESSAGE[s.name] || s.message, completedAt: s.completedAt || Date.now() }
          }
          if (nextKey && s.name === nextKey && s.status === 'pending') {
            const def = STEP_DEFS.find(d => d.key === nextKey)
            return { ...s, status: 'active', message: def?.activeMsg || 'Processing…', startedAt: Date.now() }
          }
          return s
        }))
      }

      listen('bridge.approve',          handleEvent('approve'))
      listen('bridge.burn',             handleEvent('burn'))
      listen('bridge.fetchAttestation', handleEvent('attestation'))
      listen('bridge.attestation',      handleEvent('attestation'))
      listen('bridge.mint',             handleEvent('mint'))
      // Wildcard: was previously a no-op, silently discarding every payload.
      // That meant there was no way to tell, even from the console, which
      // steps had a REAL SDK event fire vs which were only ever advanced by
      // the client-side timer above - exactly the ambiguity a user hit when
      // "Burn confirmed" showed no txHash. Log it for real now.
      //
      // Deliberately does NOT log the raw `payload` object. Checked this
      // SDK's own shipped type definitions (@circle-fin/app-kit) and found
      // every documented event/bus payload shaped around tx status
      // (txHash/txId) - no evidence of credential data ever appearing here.
      // Logging only these specific known-safe fields (not the whole
      // object) means a future SDK version can't silently start including
      // something sensitive in a payload this code blindly forwards to the
      // console - the extraction stays correct by construction, not by
      // continuing to trust an `any`-typed third-party object every release.
      listen('*', (payload: any) => {
        const eventName = payload?.type || payload?.event || payload?.name || '(unknown)'
        const hash = payload?.values?.txHash || payload?.txHash || payload?.data?.txHash || undefined
        console.log('[Bridge event]', eventName, hash ? { txHash: hash } : '(no hash)')
        logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'sdk-event', label: String(eventName), data: hash ? { txHash: hash } : undefined })
      })

      // ── 7. Run the bridge with timeout ────────────────────────────────────
      // 12 minutes, not 3. A CCTP transfer is burn -> Circle attestation ->
      // forwarder mint; per Arc's docs the attestation alone "typically takes
      // approximately 60 seconds but varies based on the source blockchain's
      // finality" and the forwarder waits under `maxFee` for destination gas
      // to come into range rather than erroring. 3 minutes routinely expired
      // on transfers that then completed fine - and this app's own
      // server-side settlement budget for the same wait is 40 minutes. The
      // timeout is a backstop against a genuinely wedged call, not a
      // per-step SLA. When it does fire after the burn already landed
      // (burnTxHashRef set), the outer catch routes to the "still settling"
      // screen, not "failed" - the burn is irreversible and the mint will
      // still complete on its own.
      const BRIDGE_TIMEOUT_MS = 12 * 60 * 1000
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(
          'Bridge is taking longer than expected. Your burn on Arc may have already ' +
          'gone through - check your destination balance before retrying to avoid a double spend.'
        )), BRIDGE_TIMEOUT_MS)
      )

      const transferSpeed = selectedSpeed === 'fast' ? 'FAST' : 'SLOW'

      // maxFee is a CAP the source-chain burn signs into the message - the
      // relayer must stay under it to submit the mint. With
      // useForwarder:true, that cap has to cover BOTH the CCTP protocol fee
      // AND the Forwarding Service's own cut (deducted at mint time), and
      // per Circle's docs both are dynamic and must be fetched immediately
      // before the transfer.
      //
      // CORRECTION (supersedes an earlier version of this comment/fix that
      // blamed a missing 'kit' fee type): tracing into the exact installed
      // @circle-fin/provider-cctp-v2@1.8.3 (what bridge-kit@1.10.2 actually
      // resolves to) shows result.fees[] only ever contains a 'kit' entry
      // when `config.customFee` is set - this app never sets it, so that
      // fix was harmless but not the real cause.
      //
      // The actual gap: when Circle's live fee-rate lookup
      // (fetchUsdcFastBurnFee / fetchForwardingFee, keyed by source+dest
      // CCTP domain) rejects for a route - which newer/lower-volume
      // forwarder destinations are more exposed to than long-established
      // ones - the SDK does NOT throw. `estimate()` still resolves, but
      // pushes `{ type: 'provider', amount: null, error }` with NO
      // forwarder entry at all. `parseFloat(null) || 0` silently turns that
      // into a $0 contribution, `feeTotal > 0` is false, and we fall back to
      // the static value anyway - so a failed lookup and a
      // successful-but-zero lookup were indistinguishable, and neither told
      // us whether the static fallback is actually enough for this route.
      //
      // Fix: (1) detect a null/error fee entry explicitly and retry the
      // estimate once - these lookups are more prone to transient failures
      // than outright unsupported-route errors; (2) if it still can't be
      // verified, use a fallback that scales with amount (mirroring the
      // SDK's own bps-based provider fee formula: ~14bps + 10% buffer) with
      // a higher floor, since maxFee is only a ceiling - signing a higher
      // cap costs nothing extra if the relayer's real fee is lower, it only
      // avoids under-provisioning.
      // BUG FIX: this floor used to be a flat 0.15 USDC / 20bps regardless
      // of destination chain. maxFee is a hard CAP signed into the burn
      // message - the relayer legally cannot submit the mint above it. On
      // an L1 destination (Ethereum is the only one in this app's chain
      // list) mint gas is routinely 10-50x an L2's, so that flat floor can
      // easily sit below what the relayer actually needs to spend, and
      // there is no way to raise a cap after it's signed short of a manual
      // retryBridge. When that happens the relayer doesn't error out - it
      // just waits for gas to fall back under the cap, which is very
      // plausibly what turned a normally-~5s mint into a multi-minute
      // stall on Ethereum Sepolia. Give L1 destinations real headroom.
      const isL1Destination = chain.layer === 'L1'
      let maxFee = String(Math.max(isL1Destination ? 1.0 : 0.15, numAmount * (isL1Destination ? 0.01 : 0.002)).toFixed(6))

      // Chains outside Circle's forwarder allow-list have no forwarder to
      // submit the destination mint, so `adapter` submits it - through
      // MeshPort's relayer (relayedProviderFor), so the wallet needs no gas.
      // Not for chains where Circle's forwarder mint keeps failing
      // (FORWARDER_MINT_FAILING_SDK_CHAINS) - MeshPort's relayer mints there.
      // Direct path (lib/fastCctp): who mints comes from the relayer's plan
      // (MeshPort's relayer when cheaper than Circle's forwarder).
      const { canFastCctp: canFast0, transferMintPlan } = await import('@/lib/fastCctp')
      const mintPlan = (import.meta.env.VITE_FAST_CCTP as string | undefined) !== 'off' && canFast0(chain.sdk)
        ? await transferMintPlan(chain.sdk) : null
      const useForwarder = mintPlan ? mintPlan.forward : circleForwarderMintsTo(chain.sdk)

      const destTarget = useForwarder
        ? { chain: chain.sdk as any, recipientAddress: address, useForwarder: true }
        : { chain: chain.sdk as any, recipientAddress: address, adapter, useForwarder: false }

      const runEstimate = () => kit.estimateBridge({
        from: { adapter, chain: ARC_CHAIN_KEY },
        to: destTarget,
        amount: numAmount.toFixed(6),
        token: 'USDC',
        config: { transferSpeed, batchTransactions: false },
      })
      // Direct path (lib/fastCctp): EVM destinations get Circle's fee table
      // straight from Iris - one request instead of the SDK's estimate.
      const fastCctpOn = (import.meta.env.VITE_FAST_CCTP as string | undefined) !== 'off'
      const { canFastCctp, fastCctpMaxFee } = await import('@/lib/fastCctp')
      const useFastCctp = fastCctpOn && canFastCctp(chain.sdk)
      const irisMaxFee = useFastCctp
        ? await fastCctpMaxFee({ destination: chain.sdk, amount: numAmount, fast: transferSpeed === 'FAST', forward: useForwarder, l1: isL1Destination }).catch(() => null)
        : null
      if (irisMaxFee) maxFee = irisMaxFee
      const estimatePromise: Promise<any> = irisMaxFee ? Promise.resolve(null) : (async () => {
        try {
          return await runEstimate()
        } catch (estErr) {
          console.error('[Bridge] estimateBridge failed once, retrying:', estErr)
          try {
            return await runEstimate()
          } catch (estErr2) {
            console.error('[Bridge] estimateBridge failed twice, falling back to scaled maxFee:', estErr2)
            return null
          }
        }
      })()

      const estimate = await estimatePromise
      // Solana: never burn on a guessed fee. Bridge Kit 1.16 / CCTP provider
      // 1.14.3 added the recipient's token-account cost (~0.16 USDC) to the
      // forwarder fee - a maxFee below it leaves the transfer stalled after
      // the burn, and MeshPort's relayer can only finish EVM mints. Circle's
      // live estimate (provider + forwarder, padded below) or nothing moves.
      const liveSolanaFee = !!estimate && !(estimate?.fees ?? []).some((f: any) => f.amount === null || f.error)
      if (chain.sdk === 'Solana_Devnet' && !irisMaxFee && !liveSolanaFee) {
        throw new Error("Couldn't get Circle's fee for Solana right now - nothing was sent. Try again in a moment.")
      }
      if (estimate) {
        const feeEntries: any[] = estimate?.fees ?? []
        const hadFailedLookup = feeEntries.some((f: any) => f.amount === null || f.error)
        const feeTotal = feeEntries
          .filter((f: any) => (f.type === 'provider' || f.type === 'forwarder' || f.type === 'kit') && f.amount !== null)
          .reduce((sum: number, f: any) => sum + (parseFloat(f.amount) || 0), 0)
        if (hadFailedLookup) {
          console.warn('[Bridge] fee estimate returned a null/error entry for this route - using the scaled fallback maxFee instead of the partial result:', feeEntries)
        } else if (feeTotal > 0) {
          // Pad the live number rather than signing it bare: feeTotal
          // reflects fee/gas conditions AT ESTIMATE TIME, not whenever the
          // relayer actually gets around to executing the mint - which on
          // a slow/congested route can be minutes later. maxFee is only
          // ever a ceiling, so padding it costs nothing if the relayer's
          // real fee comes in lower; it only prevents a cap that was
          // accurate a minute ago from being too tight by execution time.
          // L1 destinations get more headroom since Ethereum gas is both
          // higher and more volatile than the L2s here.
          const buffer = isL1Destination ? 1.5 : 1.15
          maxFee = (feeTotal * buffer).toFixed(6)
        }
      }

      // ── Safety clamp: maxFee MUST stay below the burn amount ────────────────
      // CCTPv2's depositForBurn rejects maxFee >= amount at the contract level
      // ("Max fee must be less than amount" - and Arc's docs note the burn
      // amount must exceed the CCTPv2 max fee, ~1.4 USDC, for Arc-sourced
      // transfers). The scaled fallback above (numAmount*0.01 for L1, or a
      // 1.5x pad on a live estimate) can land at or past the amount on a
      // small transfer to a high-fee L1 destination - which surfaces as an
      // opaque "Simulation failed: Transaction reverted" with no burn ever
      // reaching the chain, indistinguishable from a gas/balance problem.
      // Clamp to at most 90% of the amount (real margin, not barely under),
      // same ratio src/lib/backgroundBridge.ts already applies on the claim
      // direction. If even that can't leave a sane gap, the amount is just
      // too small for this route - fail early with an actionable message
      // instead of the SDK's opaque revert.
      const MAX_FEE_SAFETY_RATIO = 0.9
      const MIN_VIABLE_MARGIN = 0.05 // USDC
      const clampedMaxFee = Math.min(parseFloat(maxFee), numAmount * MAX_FEE_SAFETY_RATIO)
      if (numAmount - clampedMaxFee < MIN_VIABLE_MARGIN) {
        logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'amount too small for route fee - aborting before bridge()', data: { amount: numAmount, estimatedMaxFee: maxFee } })
        throw new Error(
          `This amount ($${trimTrailingZeros(numAmount.toFixed(2))}) is too small for ${chain.name}'s current transfer fee ` +
          `(~$${trimTrailingZeros(parseFloat(maxFee).toFixed(2))}). Try sending a larger amount to this chain.`
        )
      }
      if (clampedMaxFee < parseFloat(maxFee)) {
        console.warn(`[Bridge] clamped maxFee from ${maxFee} to ${clampedMaxFee.toFixed(6)} (must stay below amount ${numAmount})`)
        logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'maxFee clamped below amount', data: { from: maxFee, to: clampedMaxFee.toFixed(6), amount: numAmount } })
      }
      maxFee = clampedMaxFee.toFixed(6)

      // Solana (CCTP, Circle's forwarder): the forwarder creates the
      // recipient's USDC account itself - its fee covers it (Arc docs:
      // App Kit / use-forwarding-service, "Solana destinations"), and the
      // live maxFee above includes that cost. MeshPort no longer opens it
      // first here (it paid the rent twice). The Unified Balance route still
      // does: its spend requires the account to exist and the SDK doesn't
      // create it (Arc docs: unified-balance / estimate-spend-fees).

      // Solana: the amount plus Circle's live fee (provider + forwarder) is
      // burned, so the receiver gets the amount typed - Review showed these
      // fees on top. maxFee (padded) still caps what Circle may take.
      const solanaFee = chain.sdk === 'Solana_Devnet' && estimate
        ? (estimate.fees ?? []).filter((f: any) => (f.type === 'provider' || f.type === 'forwarder') && f.amount != null)
            .reduce((t: number, f: any) => t + (parseFloat(f.amount) || 0), 0)
        : 0
      const burnAmount = Number((numAmount + solanaFee).toFixed(6))
      if (solanaFee > 0 && balance < burnAmount) {
        throw new Error(`Not enough USDC: sending $${trimTrailingZeros(numAmount.toFixed(2))} to Solana needs ${trimTrailingZeros(burnAmount.toFixed(4))} USDC with Circle's fee. Nothing was sent.`)
      }

      let result = await Promise.race([
        useFastCctp
          // Circle's CCTP contracts called directly, each step sent the way
          // Pay sends (lib/fastCctp) - same steps, same events, kit-shaped result.
          ? import('@/lib/fastCctp').then(({ fastCctpTransfer }) => fastCctpTransfer({
              account: activeSigner,
              destination: chain.sdk,
              recipient: address,
              amount: numAmount.toFixed(6),
              maxFee,
              speed: transferSpeed,
              useForwarder,
              destMintGas: mintPlan?.destMintGas,
              onStep: (step, payload) => handleEvent(step)(payload),
              onBurnSent: h => { burnTxHashRef.current = h },
            })) as Promise<any>
          : kit.bridge({
              from: { adapter, chain: ARC_CHAIN_KEY },
              to: destTarget,
              amount: burnAmount.toFixed(6),
              token: 'USDC',
              config: { transferSpeed, maxFee, batchTransactions: false },
            }),
        timeoutPromise,
      ])
      logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: `kit.bridge() → state: ${result.state}`, data: { state: result.state, steps: (result as any).steps } })

      // Capture the burn hash off the resolved result the instant we have it -
      // BEFORE any retry or throw below. The `bridge.burn` event usually sets
      // burnTxHashRef already, but it's a best-effort SDK event; the resolved
      // result's own burn step is authoritative. Once this is set, the USDC
      // has left Arc and the transfer will settle on its own no matter what
      // the rest of this function does.
      {
        const rBurn = (result as any)?.steps?.find((s: any) => s.name === 'burn' && (s.state === 'success' || s.status === 'done' || s.status === 'success'))
        const rBurnHash = rBurn?.txHash || rBurn?.data?.txHash || rBurn?.values?.txHash || ''
        if (rBurnHash) burnTxHashRef.current = rBurnHash
      }

      if (result.state === 'error') {
        // Don't give up immediately - if the burn already succeeded and only
        // a later step (e.g. the forwarder's mint submission) failed, this is
        // an "actionable" failure per Circle's Bridge Kit recovery docs:
        // resuming continues from the failed step using the attestation
        // already signed, instead of re-doing the whole burn (and instead of
        // punting the user to a manual "retry anyway / may double-send" flow).
        //
        // Gate the retry on isRetryableError() - a definitively non-retryable
        // failure (e.g. the maxFee-vs-amount contract validation) fails the
        // exact same way a second time, so skip the redundant round trip.
        // Same pattern src/lib/backgroundBridge.ts already uses on the claim
        // direction. If the helper isn't available in the installed SDK,
        // fall back to always attempting (the prior behavior).
        const failedStep = result.steps.find((s: any) => s.state === 'error')
        const errForCheck = (failedStep as any)?.errorMessage || (failedStep as any)?.error || (result as any)?.error
        let shouldRetry = true
        try {
          const { isRetryableError } = await import('@circle-fin/app-kit')
          if (typeof isRetryableError === 'function' && errForCheck) shouldRetry = isRetryableError(errForCheck)
        } catch { /* helper unavailable - attempt anyway, same as before */ }

        if (shouldRetry) {
          try {
            const retried: any = await kit.retryBridge(result, { from: adapter, to: adapter })
            logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: `kit.retryBridge() → state: ${retried?.state}`, data: { state: retried?.state, steps: retried?.steps } })
            if (retried) result = retried
          } catch (retryErr) {
            console.error('[Bridge] retryBridge failed:', retryErr)
          }
        } else {
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'note', label: 'skipping retryBridge - error confirmed non-retryable', data: { error: String(errForCheck).slice(0, 200) } })
        }
      }

      // Burned but Circle's forwarder didn't deliver the mint (e.g. its mint
      // ran out of gas on the destination) - finish it now through MeshPort's
      // relayer instead of showing an error. Uses Circle's own attestation, so
      // the recipient and amount can't change and it can't double-send.
      if (result.state === 'error' && burnTxHashRef.current) {
        try {
          setBridgeSteps(prev => prev.map(s => s.name === 'mint' ? { ...s, status: 'active', message: `Finishing on ${chain.name}…` } : s))
          const { finishCctpMintViaRelayer } = await import('@/lib/cctpRecovery')
          const done = await finishCctpMintViaRelayer({ sourceChain: ARC_CHAIN_KEY, destinationChain: chain.sdk, burnTxHash: burnTxHashRef.current })
          if (done?.mintTxHash) {
            logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'mint finished via MeshPort relayer', data: done })
            finalTxHashRef.current = done.mintTxHash
            result = {
              ...result, state: 'success',
              steps: result.steps.map((s: any) => s.name === 'mint'
                ? { ...s, state: 'success', txHash: done.mintTxHash }
                : s.state === 'error' ? { ...s, state: 'success' } : s),
            } as any
          }
        } catch (finishErr: any) {
          console.error('[Bridge] relayer finish failed:', finishErr)
          logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'relayer finish FAILED', data: { message: finishErr?.message } })
        }
      }

      // ── 8. Stop timer - actual results take over ─────────────────────────
      stopStepTimer()

      if (result.state === 'error') {
        const failed = result.steps.find((s: any) => s.state === 'error')
        const raw = (failed as any)?.errorMessage || (failed as any)?.error?.message || 'Bridge failed'
        // If the burn already landed, the funds are gone from Arc and the
        // mint may still complete on its own - say so, so the failed screen
        // shows the "status unclear / may have arrived" variant and steers
        // away from a blind retry that could double-send.
        throw new Error(burnTxHashRef.current
          ? `${raw} - but the burn on Arc already went through, so the transfer may still complete on its own. Check your destination balance before retrying.`
          : raw)
      }

      // ── 9. Extract real txHashes from the SDK result ──────────────────────
      const mintStep    = result.steps.find((s: any) => s.name === 'mint')
      const burnStep    = result.steps.find((s: any) => s.name === 'burn')
      const approveStep = result.steps.find((s: any) => s.name === 'approve')

      // Arc SDK: txHash is at step.txHash OR step.data.txHash
      const getHash = (step: any): string =>
        realTxHash(step?.txHash || step?.data?.txHash || step?.values?.txHash || '')

      const stepHashMap: Record<string, string> = {
        approve:     getHash(approveStep),
        burn:        getHash(burnStep),
        attestation: '',
        mint:        getHash(mintStep),
      }


      // ── 10. Mark all steps done with their real hashes ────────────────────
      // Used to reset every step back to 'pending' here and replay through
      // active -> done one at a time with artificial delays, purely so each
      // of the 4 checklist circles visibly animated in sequence even if the
      // timer had pre-completed them all instantly. That replay ran AFTER
      // kit.bridge() already resolved - i.e. after the funds had actually
      // moved - and the progress ring reads its percentage straight from
      // this same bridgeSteps state, so the reset made the ring visibly
      // drop back down and re-fill right when the transfer was already
      // done, looking like it had restarted. The ring doesn't need a
      // step-by-step reveal the way 4 separate checklist circles did - one
      // direct update to the real, final state (same pattern the UB path
      // already uses) lets it ease smoothly to 100% via its own CSS
      // transition instead of replaying a fake sequence.
      setBridgeSteps(prev => prev.map(s => ({
        ...s,
        status: 'done' as BridgeStepStatus,
        verified: true,
        message: STEP_DONE_MESSAGE[s.name] || s.message,
        txHash: s.txHash || stepHashMap[s.name],
        completedAt: s.completedAt || Date.now(),
      })))

      // BUG FIX: this used to try getHash(burnStep) FIRST - meaning `txHash`
      // (used below on the success screen as "View on {destination chain}
      // Explorer") was usually the Arc-side BURN hash, not the destination
      // MINT hash. That hash only ever existed on Arc's explorer, so pairing
      // it with EXPLORER_BY_SDK[chain.sdk] (the destination chain's
      // explorer) produced a link to a transaction that never happened on
      // that chain - "transaction not found". The ActivityService comment
      // just below even already assumed finalHash was the mint hash; the
      // priority order here just never matched that. Mint is now tried
      // first (matching what "destination-chain arrival hash" actually
      // means), with burn kept separately as burnHash for its own,
      // correctly-paired Arc explorer link.
      const mintHash  = getHash(mintStep) || finalTxHashRef.current || ''
      const burnHash  = getHash(burnStep) || ''
      const finalHash = mintHash || burnHash || getHash(approveStep) || ''
      // Rewards (18 Nov 2026): the Arc-side transaction (CCTP burn, or the
      // Gateway deposit) is checked on-chain by the server - then it earns a
      // scratch card and moves the multichain offer.
      const arcSideHash = burnHash || getHash(result.steps.find((s: any) => s.name === 'deposit')) || ''
      if (arcSideHash) void import('@/lib/scratchCards').then(m => m.reportMultichainTransfer(arcSideHash)).catch(() => {})

      if (finalHash) setTxHash(finalHash)

      const completionSec = Math.round((Date.now() - bridgeStartRef.current) / 1000)

      setSuccessInfo({
        sentAmount:     numAmount,
        receiverGets:   feeEstimate.receiverGets || Math.max(0, numAmount - feeEstimate.totalFee),
        totalFees:      feeEstimate.totalFee,
        completionTime: completionSec,
        txHash:         finalHash,
        // Only a REAL mint hash here - never the burnHash fallback that
        // finalHash carries for forwarder transfers. getHash(mintStep) is
        // empty when Circle's forwarder submitted the mint.
        mintTxHash:     getHash(mintStep) || '',
        burnTxHash:     burnHash,
      })

      // Finalize the activity row that was already written early, the
      // moment the burn event fired (see handleEvent above) - this PATCHes
      // that exact row to 'completed' with the mint hash, rather than
      // attempting a second insert for the same transaction. If the burn
      // event never actually fired (best-effort SDK event, genuinely
      // absent this run), there's no early row to find, and
      // markBridgeCompleted() itself falls back to a full upsert - so this
      // is a superset of the old behavior, never a regression from it.
      try {
        const { walletAddress: bwa } = useAuthStore.getState()
        const srcChainName = ARC_CHAIN_KEY
        const dstChainName = chain.sdk || chain.name || selectedChain
        // The Arc-side departure hash (row's primary tx_hash) and the REAL
        // destination mint hash (destination_tx_hash) - the latter only when
        // one genuinely exists. finalHash falls back to burnHash for
        // forwarder transfers, so passing it as destination_tx_hash was
        // writing the Arc burn hash into the destination slot; a later
        // server-side reconcile (blockchain-indexer) can still backfill the
        // real mint hash once the forwarder's mint is observed on-chain.
        const departureHash = burnHash || finalHash
        const realMintHash = getHash(mintStep) || ''
        // ROOT-CAUSE FIX: this used to call markBridgeCompleted() -
        // status:'completed', unconditionally - the moment departureHash
        // (the Arc-side BURN) existed, regardless of whether realMintHash
        // was ever found. For a Circle forwarder-relayed transfer,
        // realMintHash is empty by design (see this function's own
        // comment above: "getHash(mintStep) is empty when Circle's
        // forwarder submitted the mint") - meaning EVERY forwarded
        // transfer got marked 'completed' in the database the instant the
        // burn confirmed, with no verification the destination mint had
        // happened at all. Confirmed directly against production data:
        // every 'completed' bridge row from before this fix has
        // attempts=0 and updated_at==created_at, meaning transfer-worker
        // (which DOES verify the real mint on-chain) never touched them -
        // something else marked them done instantly. This was that
        // "something else." The app showed a green checkmark while the
        // recipient's wallet may never have actually received anything.
        //
        // Fix: only call markBridgeCompleted (which sets status:
        // 'completed') when realMintHash is a genuine, observed hash.
        // Otherwise leave the row exactly as Activity.bridge wrote it at
        // burn-time - 'pending' - so transfer-worker's own on-chain
        // verification (which already handles the forwarder case this
        // client-side check can't see) is the one that actually confirms
        // arrival and completes it. The UI's own success screen above is
        // unaffected either way - it's just no longer also writing a
        // false completion to the database.
        if (departureHash && realMintHash) {
          import('@/lib/ActivityService').then(({ Activity }) => {
            Activity.markBridgeCompleted({
              walletAddress:      bwa ?? '',
              txHash:             departureHash,
              destinationTxHash:  realMintHash,
              amount:             parseFloat(amount) || 0,
              sourceChain:        srcChainName,
              destinationChain:   dstChainName,
              destinationAddress: address,
            }).catch((e: any) => console.error('[MultichainSend] markBridgeCompleted failed:', e?.message))
          }).catch((e: any) => console.error('[MultichainSend] import ActivityService failed:', e?.message))
        }
        // Bridge tx on-chain - source of truth
      } catch {}

      // Refresh balance
      try {
        // Drops at once by the amount sent, then the chain's figure (retried while stale).
        refreshBalancesAfterTx(senderAddress, { spent: numAmount })
        // Destination chain just received USDC — update the Hub's external balance instantly.
        const destChainId = chain.sdk || chain.name || selectedChain
        refreshScope({ kind: 'external', wallet: senderAddress, chains: [destChainId] })
        notifyExternalBalanceChanged(destChainId, senderAddress)
      } catch {}

      logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'result', label: 'SUCCESS', data: { finalHash } })
      stopTicker()
      resetUBTransientState()
      setStep('success')
      clearResumableOperation('multichain_transfer')

    } catch (err: any) {
      const msg = err?.shortMessage
        || err?.reason
        || err?.data?.message
        || err?.message
        || 'Transfer failed. Please try again.'
      console.error('[Bridge] Failed:', msg, err)
      logTestEvent({ runId: testRunId, flow: 'transfer', chainId: chain.id, service: testService, kind: 'error', label: 'FAILED', data: { message: msg } })

      // Defense in depth: "no runners?!" is ethers' FallbackProvider saying
      // every provider it was given is permanently marked dead (see
      // getArcFallbackProvider above for how that happens and why it's
      // normally avoided). If it ever surfaces anyway, evict the cached
      // provider now so the NEXT attempt (the user's "Try Again") builds a
      // fresh one instead of hitting the same wedged instance again.
      if (/no runners/i.test(msg)) resetArcFallbackProvider()
      stopStepTimer()
      stopTicker()
      // Plain wording only when nothing moved yet (no burn, no Unified
      // Balance deposit) - after that the exact error stays up front.
      const nothingMoved = !burnTxHashRef.current && !ubDepositCompletedRef.current
      const shown = (nothingMoved || /no runners/i.test(msg)) ? friendlyTransferError(msg) : msg
      setTxError(shown)
      setTxErrorDetail(shown === msg ? '' : msg)
      setBridgeSteps(prev => prev.map(s => s.status === 'active' ? { ...s, status: 'error', message: 'Step failed' } : s))
      setStep('failed')
      // If the burn never happened, nothing irreversible occurred - safe to
      // drop the marker, exactly like a normal retry. If it DID happen (see
      // the "may still complete on its own" message above), deliberately
      // keep it: the transfer might still land via the forwarder, and a
      // later refresh should still be able to check on it rather than
      // losing track of a real, irreversible burn.
      if (!burnTxHashRef.current) clearResumableOperation('multichain_transfer')

      // Failed history: only when NOTHING left the wallet (no burn, no
      // Unified Balance deposit). A move that already burned / deposited is
      // finished through Recover instead - it never shows as plain "Failed"
      // (lib/failure.ts needsRecovery). Uncertain outcomes aren't recorded.
      if (!burnTxHashRef.current && !ubDepositedAmountRef.current && !ubDepositTxRef.current) {
        const { walletAddress: failWa } = useAuthStore.getState()
        import('@/lib/failure').then(({ classifyFailure, recordFailure }) => recordFailure({
          feature: 'transfer', walletAddress: failWa, amount: parseFloat(amount) || 0, token: tokenSym || 'USDC',
          sourceChain: ARC_CHAIN_KEY, destinationChain: chain.sdk || chain.name || selectedChain,
          counterparty: address || undefined, failure: classifyFailure(err),
          metadata: { route: isTokenRoute ? 'cctpx' : chain.ub ? 'ub' : 'cctp' },
        })).catch(() => {})
      }

      // UB transfers that got as far as depositing into Unified Balance
      // before failing have real USDC sitting there with no forward path -
      // start the 7-day trustless recovery back to the Arc wallet right
      // now rather than leaving it to "Retry anyway" as the only option.
      // Fire-and-forget: this must never throw into or block the failure
      // screen the user is already looking at. Safe to call even if spend
      // secretly succeeded despite the error (see ubFundRecovery.ts) - the
      // "Transfer Status Unclear" case gets this too, since there's no way
      // to be certain from here whether spend actually landed.
      // Guarded by ubRecoveryStartedRef so a deposit whose spend fails more
      // than once (first attempt + a manual retry) can't kick off two
      // parallel recoveries for the same funds. The ref is set SYNCHRONOUSLY,
      // before the async import, so a fast "Retry" tap in the gap before
      // setUbRecoveryInitiated() resolves still sees recovery as in-progress
      // and refuses to re-enter the deposit/spend path.
      if (chain.ub && ubDepositedAmountRef.current && !ubRecoveryStartedRef.current) {
        const { walletAddress: wAddr, signer: pKey } = useAuthStore.getState()
        if (wAddr && pKey) {
          ubRecoveryStartedRef.current = true
          // Record where the money was going; the user then chooses in
          // Multichain Hub → Recover: send it on to this same destination,
          // or back to their own wallet (no 7-day lock).
          const stuckAmount = ubDepositedAmountRef.current!
          const depositTx = ubDepositTxRef.current ?? undefined
          const written = import('@/lib/ubFundRecovery').then(({ recordUbStuckTransfer, ubStuckKey }) => {
            const key = ubStuckKey(depositTx)
            if (ubStuckRecordRef.current) ubStuckRecordRef.current.key = key
            return recordUbStuckTransfer({
              walletAddress: wAddr,
              amount: stuckAmount,
              destinationChain: chain.sdk,
              destinationLabel: chain.name,
              destinationAddress: address,
              depositTx,
              key,
            })
          }).catch(() => false)
          ubStuckRecordRef.current = { key: '', written }
          written.then(ok => setUbRecoveryInitiated(ok)).catch(() => {})
        }
      }
    }
    } finally {
      // Released only once the whole attempt has fully settled (success,
      // failed, or unclear) - this is what actually closes the double-submit
      // window described above, rather than the early setLoading(false).
      isConfirmingRef.current = false
      releaseMoveLock()
      clearInterval(stageWatch)
      for (const [action, handler] of kitListeners.splice(0)) { try { _sharedKit?.off(action, handler) } catch { /* already gone */ } }
      for (const [target, action, handler] of ubListeners.splice(0)) { try { target?.off?.(action, handler) } catch { /* already gone */ } }
    }
  }

  // ── Per-step timeout detection ───────────────────────────────────────────────
  const activeStep = bridgeSteps.find(s => s.status === 'active')

  // Two-tier waiting UI. The first tier fires while a step is still well
  // inside Circle's own documented normal range (attestation is
  // "usually 20-90 seconds" per Circle's docs - see the label rendered
  // below) and is intentionally calm/informational, not a warning: a user
  // sitting at 45-60s on mint is not looking at a stuck transfer, they're
  // looking at a completely normal CCTP Fast Transfer. The second tier
  // only fires once a step has run well past that normal range, and is
  // the one that should actually read as "something may be off."
  const STEP_INFO_SECS: Record<string, number> = {
    approve:     20,
    burn:        20,
    attestation: 30,
    mint:        30,
  }
  const STEP_WARN_SECS: Record<string, number> = {
    approve:     60,
    burn:        60,
    attestation: 150,
    mint:        150,
  }
  // Who submits the destination mint: Circle's forwarder, or MeshPort's
  // relayer on chains where the forwarder's mint fails (Ethereum Sepolia).
  const transferForwarder = !chain.ub && circleForwarderMintsTo(chain.sdk)
  // EURC / cirBTC: always Circle's forwarder (CCTPx), never MeshPort's relayer.
  const meshportMints = isTokenRoute ? false : chain.ub ? gatewaySelfMintsTo(chain.sdk) : !transferForwarder
  const STEP_INFO_HINT: Record<string, string> = {
    approve:     'Waiting on your wallet to confirm the approval.',
    burn:        'Waiting on Arc to confirm the burn.',
    attestation: "Circle's attestation service is signing off on the burn. This step normally takes 20-90 seconds - nothing to worry about yet.",
    mint:        meshportMints
      ? "MeshPort's relayer is submitting the mint on the destination chain. This is normal and usually resolves within a minute or two."
      : "Circle's forwarder is submitting the mint on the destination chain. This is normal and usually resolves within a minute or two.",
    ubAttest:    'Circle Gateway is checking your Unified Balance and attesting the transfer.',
    spend:       meshportMints
      ? "MeshPort's relayer is minting on the destination chain. This usually resolves within a minute."
      : "Circle's forwarder is minting on the destination chain. This usually resolves within a minute.",
  }
  const STEP_TIMEOUT_HINT: Record<string, string> = {
    approve:     'Wallet may be slow to sign. Check your RPC connection.',
    burn:        'Arc RPC may be congested. Check ArcScan for activity.',
    attestation: "This is past Circle's normal 20-90s attestation window. Your funds are safe on Arc - still waiting on Circle's network.",
    mint:        meshportMints
      ? "The destination mint is taking longer than usual. Your funds are not lost - MeshPort's relayer is still waiting for it to confirm."
      : 'Destination mint is taking longer than usual. Your funds are not lost - still waiting on Circle to submit it.',
    spend:       'The destination mint is taking longer than usual. Your funds are safe in your Unified Balance - if it fails they appear in Multichain Hub → Recover.',
  }
  const activeStepElapsed = activeStep?.startedAt
    ? Math.floor((Date.now() - activeStep.startedAt) / 1000)
    : 0
  const stepInfoThreshold = activeStep ? (STEP_INFO_SECS[activeStep.name] ?? 20) : 20
  const stepWarnThreshold = activeStep ? (STEP_WARN_SECS[activeStep.name] ?? 120) : 120
  const showStepInfo = !!activeStep && activeStepElapsed > stepInfoThreshold && activeStepElapsed <= stepWarnThreshold
  const showStepTimeout = !!activeStep && activeStepElapsed > stepWarnThreshold
  const stepInfoHint = activeStep ? (STEP_INFO_HINT[activeStep.name] ?? '') : ''
  const stepTimeoutHint = activeStep ? (STEP_TIMEOUT_HINT[activeStep.name] ?? '') : ''
  // The shared progress page's view of this transfer (see lib/moveSteps).
  const transferStepTexts = moveSteps({
    kind: 'transfer', route: chain.ub ? 'ub' : 'cctp', from: 'Arc', to: chain.name,
    amount: isTokenRoute ? fmtTokAmount(numAmount) : formatAmount(numAmount), recipient: address ? `${address.slice(0, 6)}…${address.slice(-4)}` : undefined,
    forwarder: transferForwarder, token: tokenSym,
  })
  const transferStepIndex = indexFromStepStates(bridgeSteps.map(s => s.status))

  // Held in a variable (not returned directly) so the exact same JSX renders
  // either as the whole page (mobile) or as the left column of the desktop
  // 2-column layout below - never duplicated.
  // ── Form pieces ── one copy of each, laid out either as the single form
  // card (desktop / standalone page) or, inside the Hub on a phone, split
  // over the two slide-up sheets below.
  const formTitle = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
      <div style={{ width: 44, height: 44, borderRadius: 14, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'color-mix(in srgb, var(--brand) 16%, transparent)', border: '1px solid color-mix(in srgb, var(--brand) 30%, transparent)' }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--brand-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 19, fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.3px' }}>Cross-Chain Transfer</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>Send {bridgeToken === 'USDC' ? 'USDC' : bridgeToken} from Arc to {bridgeToken === 'USDC' ? 'any chain' : 'supported chains'}</div>
      </div>
    </div>
  )
  const formBalance = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '14px 16px', borderRadius: 16,
      background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)', border: '1px solid var(--border)' }}>
      <span style={{ minWidth: 0, fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>Arc Balance</span>
      {/* Amount + unit never split across lines on narrow phones. */}
      <span style={{ flexShrink: 0, whiteSpace: 'nowrap', fontSize: 17, fontWeight: 800, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{bridgeToken === 'USDC' ? formatAmount(balance) : bridgeToken === 'cirBTC' ? trimTrailingZeros((tokenBalance ?? 0).toFixed(8)) : formatAmount(tokenBalance ?? 0)} {bridgeToken}</span>
    </div>
  )
  const chainNetwork = chain.testnet.startsWith(chain.name) ? (chain.testnet.slice(chain.name.length).trim() || 'Testnet') : chain.testnet
  // From → To: two compact cards (logo beside the text) with an arrow between.
  // Amounts in the token being sent (cirBTC keeps its 8 decimals).
  const fmtTok = (n: number) => bridgeToken === 'cirBTC' ? trimTrailingZeros(n.toFixed(8)) : formatAmount(n)
  const tokenChar = bridgeToken === 'USDC' ? '$' : bridgeToken === 'EURC' ? '€' : ''
  const coinOptions = BRIDGE_TOKENS.filter(t => t.id === 'USDC' || isCoinEnabled(settingsMap, t.id))
  const pickToken = (t: BridgeToken) => {
    setTokenPickerOpen(false)
    if (t === bridgeToken) return
    setBridgeToken(t); setAmount(''); setFeeChangedNotice('')
  }
  // Destination chain: every enabled chain as a chip in one sliding row on
  // the form - slide and tap to switch, no pop-up or separate page.
  const pickChain = (id: ChainId) => {
    if (id !== selectedChain) {
      setSelectedChain(id)
      if (address) handleAddressChange(address)
    }
  }
  // The chip row itself is shared (ChainChips) with every pay page that picks a chain.
  const formChainChips = (
    <ChainChips ariaLabel="Destination chain" selected={chain.id} onSelect={id => pickChain(id as ChainId)}
      style={{ margin: '10px -14px 0', padding: '10px 14px 0', borderTop: '1px solid var(--border)' }}
      chains={OFFERED_CHAINS.map(c => ({ id: c.id, label: c.name, logo: <ChainLogoImg id={c.id} size={24}/> }))}
      before={isTokenRoute && (tokenRoutes.loading || !OFFERED_CHAINS.length) && (
        <span style={{ fontSize: 13, color: tokenRoutes.error || !tokenRoutes.loading ? 'var(--warning-text)' : 'var(--text-secondary)', padding: '10px 2px' }}>
          {tokenRoutes.loading ? `Checking which chains take ${tokenSym}…`
            : tokenRoutes.error ? `Couldn't check where ${tokenSym} can go - try again in a moment`
            : `No chain takes ${tokenSym} from Arc right now`}
        </span>
      )} />
  )
  // The form's cards (14 Dec 2026): white on the page, like Home's.
  const formCard: React.CSSProperties = {
    background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: '12px 14px',
    boxShadow: '0 1px 2px rgba(0,0,0,0.04), 0 6px 18px -10px rgba(0,0,0,0.18)',
  }
  // From → To in one card (14 Dec 2026): Arc and its balance above, the
  // chain it goes to below (how fast it lands), and the chains to pick from
  // under them - the "Destination chain" row used to repeat the To card.
  // One row (small phones): From Arc and its balance → To the chain and how
  // fast it lands, then the chains to pick from.
  const routeEnd = (logo: React.ReactNode, label: string, name: string, sub: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
      <span style={{ width: 34, height: 34, borderRadius: '50%', flex: 'none', display: 'grid', placeItems: 'center', background: 'var(--bg)', border: '1px solid var(--border)' }}>{logo}</span>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', lineHeight: 1.25 }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{label}</span>
        <span style={{ fontSize: 15, fontWeight: 750, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{sub}</span>
      </span>
    </div>
  )
  const formDestination = (
    <div style={formCard}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 24px minmax(0, 1fr)', alignItems: 'center', gap: 8 }}>
        {routeEnd(<img decoding="async" src="/logos/chains/arc.svg" alt="" width={22} height={22} />, 'From', 'Arc',
          `${isTokenRoute ? (tokenBalance === null ? '…' : fmtTok(tokenBalance)) : formatAmount(balance)} ${tokenSym}`)}
        <span aria-hidden style={{ width: 24, height: 24, borderRadius: '50%', display: 'grid', placeItems: 'center', color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 12%, transparent)' }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>
        </span>
        {routeEnd(<ChainLogoImg id={chain.id} size={22}/>, `To · ${chainNetwork}`, chain.name, `Arrives ${chain.time}`)}
      </div>
      {formChainChips}
    </div>
  )
  // Route: a two-way switch (only when both are possible), with one line on
  // how the chosen one works.
  const routeSwitchable = availableMechanisms.length > 1
  const formRoute = (
    <div ref={routeRef} role="group" aria-label="How should it travel?" style={{ ...formCard, padding: routeSwitchable ? '5px 5px 10px' : '12px 14px', scrollMarginBottom: 12 }}>
      {routeSwitchable && (
        <div role="radiogroup" aria-label="Route" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 4, padding: 4, borderRadius: 16,
          background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)' }}>
          {([['ub', 'Unified Balance', effectiveUb], ['cctp', 'CCTP', !effectiveUb]] as const).map(([id, name, on]) => (
            <button key={id} role="radio" aria-checked={on} onClick={() => setSelectedRoute(id)}
              style={{ height: 36, borderRadius: 11, border: 'none', cursor: 'pointer', fontSize: 'min(14px, 3.6vw)', fontWeight: on ? 700 : 600,
                background: on ? 'var(--brand)' : 'transparent', color: on ? '#fff' : 'var(--text-secondary)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, padding: '0 4px', minWidth: 0 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
              <SpeedTag fast on={on} />
            </button>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginTop: routeSwitchable ? 9 : 0, padding: routeSwitchable ? '0 10px' : '0 2px' }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--brand-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: 1 }}>
          {effectiveUb ? <path d="M13 2L4 14h7l-1 8 9-12h-7z"/> : <path d="M4 8h14l-3-3M20 16H6l3 3"/>}
        </svg>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: 'var(--text-secondary)' }}>
          {/* One short line, same style as Bring Funds. */}
          {isTokenRoute
            ? <><b style={{ color: 'var(--text-primary)', fontWeight: 600 }}>Via Circle CCTPx</b> · 20–90s · native {tokenSym}</>
            : effectiveUb
            ? <><b style={{ color: 'var(--text-primary)', fontWeight: 600 }}>Via Circle Gateway</b> · ~60s · native USDC</>
            : <><b style={{ color: 'var(--text-primary)', fontWeight: 600 }}>Burn & mint</b> · 20–90s · native USDC</>}
        </p>
      </div>
    </div>
  )
  const formRecipient = (
    <div style={formCard}>
      {/* "Send to" with Use my address beside it (small phones: one row less). */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8, minHeight: 28 }}>
        <label htmlFor="mt-recipient" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)' }}>Send to</label>
        {(() => {
          // Solana addresses are case-sensitive (base58); EVM ones aren't.
          const sol = chain.sdk === 'Solana_Devnet'
          const mine = sol ? mySolanaAddress : senderAddress
          return !!mine && (sol ? address !== mine : address.toLowerCase() !== mine.toLowerCase())
        })() && (
          <button onClick={() => handleAddressChange((chain.sdk === 'Solana_Devnet' ? mySolanaAddress : senderAddress)!)} style={{ height: 28, flexShrink: 0, background: 'color-mix(in srgb, var(--brand) 10%, transparent)', border: 'none', borderRadius: 999, padding: '0 12px', cursor: 'pointer', fontSize: 13, fontWeight: 650, color: 'var(--brand-text)' }}>
            Use my address
          </button>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 4px 4px 14px', borderRadius: 16,
        background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)',
        border: addrHint.type === 'ok' ? '1px solid color-mix(in srgb, var(--success) 45%, transparent)'
          : addrHint.type === 'error' ? '1px solid color-mix(in srgb, var(--danger) 45%, transparent)' : '1px solid var(--border)' }}>
        {/* Wraps onto a second line so the whole address stays readable. */}
        <textarea id="mt-recipient" ref={recipientRef} rows={1}
          className="flex-1 bg-transparent text-text-primary text-[15px] focus:outline-none placeholder-text-secondary"
          style={{ minWidth: 0, padding: '9px 0', lineHeight: '22px', resize: 'none', overflow: 'hidden', wordBreak: 'break-all', display: 'block', fontFamily: address ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : 'inherit' }}
          placeholder={chain.sdk === 'Solana_Devnet' ? 'Solana address' : `0x… address on ${chain.name}`}
          value={address} onChange={e => handleAddressChange(e.target.value.replace(/\s+/g, ''))}
          onKeyDown={e => { if (e.key === 'Enter') e.preventDefault() }}
          spellCheck={false} autoComplete="off" autoCapitalize="off" autoCorrect="off" enterKeyHint="done"
        />
        <button onClick={e => {
            prewarmCamera()
            // Desktop: scan inside this panel, not the whole screen. Phones keep the scanner page.
            if (isDesktopMq) { setScanAnchor((e.currentTarget.closest('[data-hub-page]') as HTMLElement | null) ?? (e.currentTarget.closest('[data-flow-scroller]') as HTMLElement | null) ?? document.body); return }
            navigate('/scanner?mode=wallet&returnTo=/multichain')
          }} aria-label="Scan QR"
          className="w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
          <QrCode className="w-[18px] h-[18px] text-text-secondary"/>
        </button>
      </div>
      {addrHint.text && addrHint.type !== '' && (
      <div style={{ display: 'flex', alignItems: 'center', marginTop: 6 }}>
          <span style={{ marginLeft: 'auto', fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, textAlign: 'right',
            color: addrHint.type === 'ok' ? 'var(--success-text)' : addrHint.type === 'error' ? 'var(--danger-text)' : 'var(--warning-text)' }}>
            {/* A valid wallet address: say where the money lands, always
                naming the chain currently picked above. */}
            {addrHint.type === 'ok' && <CheckCircle className="w-3 h-3 flex-shrink-0"/>}
            {addrHint.type === 'ok' && isEVMAddress(address) ? `Receives ${tokenSym} on ${chain.testnet}` : addrHint.text}
          </span>
      </div>
      )}
    </div>
  )
  const setMaxAmount = () => {
    // EURC / cirBTC: all of it - the fee is paid in USDC, not from the token.
    if (isTokenRoute) { const d = bridgeTokenDecimals(bridgeToken); setAmount(trimTrailingZeros((Math.floor(sendBalance * 10 ** d) / 10 ** d).toFixed(d))); return }
    // Static reserve: no live fee fetch until Review.
    const maxAmount = Math.max(0, balance - feeReserveEstimate)
    setAmount(trimTrailingZeros((Math.floor(maxAmount * 1e6) / 1e6).toFixed(6)))
  }
  const belowMin = !isTokenRoute && numAmount > 0 && numAmount < MIN_AMOUNT
  // More than the Arc balance: say so (Review is already off - formValid).
  const overBalance = numAmount > sendBalance
  const amountBad = belowMin || overBalance
  const feeLine = overBalance
    ? <span style={{ fontWeight: 700, color: 'var(--danger-text)' }}>Max {isTokenRoute ? fmtTok(sendBalance) : formatAmount(Math.max(0, balance - feeReserveEstimate))} {tokenSym}</span>
    : belowMin
    ? <span style={{ fontWeight: 700, color: 'var(--danger-text)' }}>Minimum ${MIN_AMOUNT}</span>
    // feeReserveEstimate is only Max's safety margin, not a fee - real fees
    // are priced on Review, so no number is shown here.
    : <span>Fees on next step</span>
  const formAmount = (
    <div style={{ ...formCard, border: `1px solid ${amountBad ? 'var(--danger)' : 'var(--border)'}` }}>
      {/* No "Amount" heading (small phones): the coin pill names it.
          Same field on desktop (typed in) and mobile (opens the keypad). */}
      <div>
        <AmountField
          value={amount}
          onChange={v => setAmount(sanitizeAmountInput(v, bridgeTokenDecimals(bridgeToken)))}
          onTap={desktopInput ? undefined : () => setShowAmountPad(true)}
          editing={amountFocus}
          boxRef={amountBoxRef}
          onMax={setMaxAmount}
          invalid={amountBad}
          ariaLabel={`Amount in ${tokenSym}`}
          symbol={tokenChar}
          // The coin: USDC, or EURC / cirBTC (Circle CCTPx) - the same pill and list as Swap.
          tokenPicker={coinOptions.length > 1 ? (
            <div className="flex-shrink-0" style={{ position: 'relative', zIndex: tokenPickerOpen ? 41 : undefined }}>
              <button onClick={() => setTokenPickerOpen(v => !v)} aria-expanded={tokenPickerOpen} aria-label={`Coin: ${tokenSym}`}
                className="flex items-center gap-2 rounded-full active:opacity-70 transition-opacity"
                style={{ height: 40, padding: '0 10px 0 6px', background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)', border: 'none', cursor: 'pointer' }}>
                <img decoding="async" src={bridgeTokenInfo(bridgeToken).logo} alt="" width={26} height={26} style={{ borderRadius: '50%' }} />
                <span className="text-[15px] font-bold text-text-primary">{tokenSym}</span>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--text-secondary)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"
                  style={{ transform: tokenPickerOpen ? 'rotate(180deg)' : undefined, transition: 'transform 0.15s' }}><path d="M6 9l6 6 6-6"/></svg>
              </button>
              <AnimatePresence>
                {tokenPickerOpen && (
                  <TokenMenu selected={bridgeToken} onClose={() => setTokenPickerOpen(false)} ariaLabel="Choose coin"
                    options={coinOptions.map(t => ({ id: t.id, label: t.id, icon: <img decoding="async" src={t.logo} alt="" width={26} height={26} style={{ borderRadius: '50%' }} /> }))}
                    onSelect={id => pickToken(id as BridgeToken)} />
                )}
              </AnimatePresence>
            </div>
          ) : undefined}
          token={{ label: tokenSym, logo: bridgeTokenInfo(bridgeToken).logo }}
          // USDC / EURC: round amounts (EURC's fee is paid in USDC, so all of it can go);
          // cirBTC: shares of the balance.
          quick={bridgeToken === 'cirBTC' ? percentAmounts([0.25, 0.5, 0.75], sendBalance, bridgeTokenDecimals('cirBTC'), setAmount)
            : bridgeToken === 'EURC' ? quickAmounts([10, 50, 100], '€', setAmount, sendBalance)
            : quickAmounts([10, 50, 100], '$', setAmount, Math.max(0, balance - feeReserveEstimate))}
        />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, gap: 8, fontSize: 13, color: 'var(--text-secondary)' }}>
          {/* One line each: short labels, no wrapping (they used to break onto two lines). */}
          <span style={{ whiteSpace: 'nowrap' }}>Balance: {isTokenRoute ? (tokenBalance === null ? '…' : fmtTok(tokenBalance)) : formatAmount(balance)} {tokenSym}</span>
          <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, textAlign: 'right' }}>{feeLine}</span>
        </div>
      </div>
    </div>
  )
  const amountKeypad = (
    <AmountKeypad
      open={showAmountPad}
      value={amount}
      onChange={v => setAmount(v)}
      balance={sendBalance}
      token={tokenSym}
      decimals={bridgeTokenDecimals(bridgeToken)}
      // Same reserve as the inline Max button below - this sheet
      // has its own separate Max button and was filling in the
      // full balance too. No live fee estimate is fetched here
      // (that only happens on Review now) - this is a static,
      // conservative reserve just to leave enough USDC for the
      // transaction to actually execute.
      feeReserve={isTokenRoute ? 0 : feeReserveEstimate}
      // Removed - this page already has its own inline Max
      // button in the balance row just below (see the comment
      // above), so the sheet's copy was a duplicate. Dropping
      // it also shortens the sheet enough that the amount box
      // above stays partially visible instead of being fully
      // covered when the keypad opens.
      showMax={false}
      error={numAmount > sendBalance ? 'Insufficient balance' : undefined}
      onClose={() => setShowAmountPad(false)}
      onDone={() => setShowAmountPad(false)}
    />
  )
  const formGasWarning = gasWarning ? (
      <div className="flex items-start gap-2 p-3 rounded-xl" style={{background:'color-mix(in srgb, var(--warning) 8%, transparent)', border:'1px solid color-mix(in srgb, var(--warning) 25%, transparent)'}}>
        <AlertCircle className="w-4 h-4 text-warning flex-shrink-0 mt-0.5"/>
        <p className="text-xs text-warning">{gasWarning}</p>
      </div>
    ) : null
  // Folds a form piece away while the amount is in focus.
  const foldable = (node: React.ReactNode) => (
    <motion.div initial={false} aria-hidden={amountFocus || undefined}
      animate={amountFocus ? { height: 0, opacity: 0, marginBottom: -18 } : { height: 'auto', opacity: 1, marginBottom: 0 }}
      transition={{ duration: 0.28, ease: EASE_OUT }}
      style={{ overflow: amountFocus ? 'hidden' : 'visible', pointerEvents: amountFocus ? 'none' : undefined }}>
      {node}
    </motion.div>
  )
  // One line on where it goes, shown in place of the folded fields.
  const amountFocusLine = (
    <motion.div initial={false}
      animate={amountFocus ? { height: 'auto', opacity: 1, marginBottom: 0 } : { height: 0, opacity: 0, marginBottom: -18 }}
      transition={{ duration: 0.28, ease: EASE_OUT }} style={{ overflow: 'hidden' }}>
      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.4, color: 'var(--text-secondary)' }}>
        Transferring to {isEVMAddress(address)
          ? <b style={{ color: 'var(--text-primary)', fontWeight: 600, fontFamily: 'ui-monospace, monospace' }}>{address.slice(0, 6)}…{address.slice(-6)}</b>
          : null}{isEVMAddress(address) ? ' on ' : ''}<b style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{chain.testnet}</b>
      </p>
    </motion.div>
  )
  const reviewButton = (
    <button disabled={!canContinue} onClick={handleContinue}
      className="active:scale-[.98] transition"
      style={{ width: '100%', height: 56, borderRadius: 18, fontSize: 16, fontWeight: 700, border: 'none', color: '#fff',
        background: 'var(--brand)', cursor: canContinue ? 'pointer' : 'not-allowed', opacity: canContinue ? 1 : 0.45 }}>
      {(isTokenRoute ? numAmount > 0 : numAmount >= MIN_AMOUNT) ? `Review ${fmtTok(numAmount)} ${tokenSym} transfer` : 'Review'}
    </button>
  )
  const flow = (
    <div ref={flowRootRef} className="relative flex flex-col bg-bg h-full"
      // Hub on a phone: processing → result is a full page over Review.
      data-hub-page={procPage ? '' : undefined}
      // Desktop: the same screens in the Hub's right-hand panel.
      style={procPage ? (isDesktopMq ? { ...HUB_PANEL_BOX, zIndex: 45 } : { position: 'fixed', inset: 0, zIndex: 45, maxWidth: 430, margin: '0 auto', background: 'transparent' }) : undefined}>
      <div ref={procPageRef} className="flex-1 overflow-y-auto px-3 pb-3" style={{
        // Hub on a phone: the processing page slides in from the right over
        // Review and the passcode sheet (which both stay underneath until it
        // has arrived - their `leaveUnder`), so it sits above the sheet: the
        // sheet's dim used to fade out on top of it, greying the page.
        ...(procPage ? { position: 'relative', zIndex: 60, background: 'var(--bg)', paddingTop: 'var(--safe-top)', boxShadow: isDesktopMq ? undefined : pushLook().shadow } : {}),
        // Success: this column stops scrolling and hands its full height to
        // the receipt, which scrolls its own details above a pinned
        // View in Hub / Done bar (see SuccessReceipt's `actions`).
        ...(step === 'success' ? { overflowY: 'hidden', display: 'flex', flexDirection: 'column', minHeight: 0, paddingBottom: 0 } : {}),
      }}>
        {/* Full-screen success flash (portaled), drawn over the processing view.
            It stays until the receipt's check circle has mounted, so the
            processing view is never uncovered in between. */}
        {step === 'success' && (successPhase === 'flash' || !heroCheckEl) && (
          <SuccessFlash title="Transfer Successful" checkRef={flashCheckRef} viaBiometric={paidViaBiometric} circleReady={flashCircleReady} onCircleReady={() => setFlashCircleReady(true)} rect={isDesktopMq ? flashColumnRect : null} radius={20} />
        )}
        <AnimatePresence initial={false} mode="wait">

          {showResumed && (
            <motion.div key="resumed" initial={false} style={{ minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
              <TrackedMove info={resumed!} onClose={closeResumed} backIcon={isDesktopMq ? 'close' : 'back'}
                onViewHub={() => { closeResumed(); navigate('/multichain', { state: { tab: 'activity' } }) }}
                onArrived={() => clearResumableOperation('multichain_transfer')} />
            </motion.div>
          )}

          {/* ── FORM ─────────────────────────────────────────────────────── */}
          {!showResumed && (step === 'form' || step === 'review' || step === 'confirm') && (
            // The Hub's Transfer card. Its pages (Transfer Funds, Review) open
            // over it as HubPages, which move the Hub underneath themselves;
            // leaving for processing it goes at once, so the processing page
            // slides in already showing its own screen.
            <motion.div key="form" initial={false} exit={{ opacity: 0, transition: { duration: 0 } }} className="space-y-2.5 pt-1">

              {/* ── Transfer Out form (Arc Bridge layout, MeshPort brand) ── */}
              <div style={{ background: 'var(--surface)', border: '1px solid var(--card-border)', borderRadius: 22, padding: 18, display: 'flex', flexDirection: 'column', gap: 16 }}>
                {formTitle}
                {formBalance}
                <button onClick={() => setFormSheet(1)}
                  className="active:scale-[.98] transition"
                  style={{ width: '100%', padding: '14px 0', borderRadius: 16, fontSize: 15, fontWeight: 700, border: 'none',
                    cursor: 'pointer', color: '#fff', background: 'var(--brand)' }}>
                  Transfer Funds
                </button>
              </div>

            </motion.div>
          )}

          {/* ── BROADCASTING ──────────────────────────────────────────────────
               The one Multichain progress page (MoveProgress): the real SDK
               steps from the first one, Track Progress in place, "safe to
               leave" once Circle's forwarder will finish it. It also stays up
               underneath the success flash (portaled on top) so the screen is
               never blank while the flash's circle grows. ── */}
          {(step === 'broadcasting' || (step === 'success' && successPhase === 'flash')) && (
            // No fade of its own: it arrives with the processing page's push.
            <motion.div key="broadcasting" initial={false}
              style={{ minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
              <MoveProgress
                kind="transfer" route={chain.ub ? 'ub' : 'cctp'} token={tokenSym}
                fromLabel="Arc" toLabel={chain.name} amount={numAmount}
                steps={transferStepTexts}
                current={transferStepIndex}
                failed={bridgeSteps.find(s => s.status === 'error')?.message || null}
                safe={transferSafe}
                activeElapsed={activeStep ? activeStepElapsed : undefined}
                txs={bridgeSteps.map(s => s.txHash
                  ? { hash: s.txHash, href: s.name === 'mint' || s.name === 'spend' ? explorerTxUrl(chain.sdk, s.txHash) : arcExplorerTxUrl(s.txHash) }
                  : undefined)}
                onViewHub={() => navigate('/multichain', { state: { tab: 'activity' } })}
                notes={<>
                  {/* Normal-range wait - calm/informational, not a warning. */}
                  {showStepInfo && (
                    <div className="flex items-start gap-2 p-3 mt-2 bg-brand/10 border border-brand/20 rounded-xl">
                      <Clock className="w-4 h-4 text-brand-text flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs text-brand-text font-semibold">Still processing</p>
                        <p className="text-xs text-brand-text/80 mt-0.5">{stepInfoHint}</p>
                      </div>
                    </div>
                  )}
                  {/* Genuinely past Circle's normal window. */}
                  {showStepTimeout && (
                    <div className="flex items-start gap-2 p-3 mt-2 bg-warning/10 border border-warning/30 rounded-xl">
                      <AlertCircle className="w-4 h-4 text-warning flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="text-xs text-warning font-semibold">Taking longer than usual</p>
                        <p className="text-xs text-warning/80 mt-0.5">{stepTimeoutHint}</p>
                      </div>
                    </div>
                  )}
                </>}
              />
            </motion.div>
          )}

          {/* ── SUCCESS ─── full-screen flash → hero-card takeover, identical
               mechanic to MultichainClaimPage's completed-claim screen: the
               whole screen flashes brand color with a big checkmark +
               "Transfer Successful", holds briefly, then that panel shrinks
               away while the traveling checkmark bridges into the detailed
               hero card that fades in underneath. Arc is the origin here
               (sends go Arc → destination), mirroring how Claims show the
               source chain in reverse. ── */}
          {step === 'success' && successPhase === 'collapsed' && (() => {
            const txHash = (chain.ub ? bridgeSteps.find(s => s.name === 'spend')?.txHash : '') || successInfo?.txHash || finalTxHashRef.current || ''
            const approveHash = bridgeSteps.find(s => s.name === 'approve' || s.name === 'deposit')?.txHash
            const burnHash = bridgeSteps.find(s => s.name === 'burn')?.txHash
            const sourceHash = burnHash || approveHash || ''
            const shortHash = txHash ? `${txHash.slice(0, 6)}...${txHash.slice(-4)}` : '-'
            const timeLabel = new Date().toLocaleString('en-US', {
              month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
            })
            const fmtAmount = `${fmtTok(successInfo?.sentAmount || numAmount)} ${tokenSym}`
            const sourceHref = arcExplorerTxUrl(sourceHash)
            // Only build the destination-explorer link from a REAL destination
            // mint/spend hash - never from `txHash`, which for forwarder
            // transfers is the Arc-side burn/deposit hash and would produce a
            // "transaction not found" link on the destination chain's
            // explorer. Empty for every forwarder transfer (Circle's
            // Forwarding Service submits the mint with no locally-signed hash).
            const destMintHash = successInfo?.mintTxHash
              || bridgeSteps.find(s => s.name === 'mint' || s.name === 'spend')?.txHash || ''
            const destHref = explorerTxUrl(chain.sdk, destMintHash)
            // True when the transfer genuinely succeeded but no destination tx
            // hash exists to link to - surface a one-liner instead of just
            // silently dropping the button.
            const forwarderMint = !destHref
            // All fee components (bridge/protocol fee + forwarder fee +
            // network gas) rolled into one number - successInfo.totalFees
            // is set from feeEstimate.totalFee at the moment this transfer
            // actually completed, so it reflects what was really charged,
            // not a live re-estimate that could've since drifted.
            const totalFeesLabel = `${trimTrailingZeros((successInfo?.totalFees ?? feeEstimate.totalFee).toFixed(4))} USDC`
            // Exact once read back; until then a USDC CCTP figure is the quote.
            const gotMark = !successInfo?.confirmed && !chain.ub && !isTokenRoute ? '≈ ' : ''
            // Process checklist - the actual bridge steps this transfer
            // went through (approve → burn → attestation → mint for CCTP
            // chains, or the 2-step Gateway path for ub chains), all
            // rendered as already-done since this only ever mounts after
            // the transfer has actually succeeded.
            const processSteps = bridgeSteps

            return (
            <motion.div key="done-step" style={{ position: 'relative', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>

              {travelRect && !travelDone && (
                <TravelingCheckmark from={travelRect.from} to={travelRect.to} toStroke="var(--success)" />
              )}

              {successPhase === 'collapsed' && (
              <div style={{ margin: '0 -12px', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
                <SuccessReceipt promo="multichain" page={{ gift: <ScratchGift />, chip: 'Sent',
                  // Share sends the same receipt as the transfer's history card (15 Dec 2026).
                  onShare: () => {
                    const other = chain.name.replace(/\s+(Sepolia|Testnet|Fuji|Amoy|Devnet)$/i, '').trim() || chain.name
                    const toSelf = chain.sdk === 'Solana_Devnet' ? address === mySolanaAddress : address.toLowerCase() === (senderAddress ?? '').toLowerCase()
                    const sent = `${tokenChar}${fmtTok(successInfo?.sentAmount || numAmount)}`
                    const got = `${gotMark}${tokenChar}${fmtTok(successInfo?.receiverGets || 0)}`
                    const fees = successInfo?.totalFees ?? feeEstimate.totalFee
                    return shareTxDetail({
                      title: 'Transfer details', status: 'success', amountLabel: 'Amount sent', amount: sent, unit: tokenSym,
                      pill: { icon: 'hub', text: 'Transfer' },
                      parties: [
                        { label: 'To', name: '', address: address || undefined, chain: other, addressOnly: true },
                        { label: 'From', name: '', address: senderAddress || undefined, chain: 'Arc', addressOnly: true },
                      ],
                      flow: { sent: { label: 'You transferred', value: sent }, got: { label: toSelf ? 'You received' : 'Receiver got', value: got },
                        ...(fees > 0 ? { fee: `$${trimTrailingZeros(fees.toFixed(4))}` } : {}) },
                      steps: [], whenLabel: 'Sent at', when: receiptWhen(),
                      hashes: [
                        ...(sourceHash ? [{ label: 'Sent on Arc', hash: sourceHash }] : []),
                        ...(destMintHash ? [{ label: `Received on ${other}`, hash: destMintHash }] : []),
                      ],
                      detailsTitle: 'Transfer details',
                      details: [
                        { label: 'Status', value: 'Completed', tone: 'ok' },
                        ...(sourceHref && sourceHash ? [{ label: 'Arc explorer', value: 'View on ArcScan', href: sourceHref }] : []),
                        ...(destHref && destMintHash ? [{ label: 'Destination explorer', value: `View on ${other}`, href: destHref }] : []),
                      ],
                    })
                  },
                  hero: { amount: <ReceiptAmount value={`${tokenChar}${fmtTok(successInfo?.sentAmount || numAmount)}`} unit={tokenSym} />, line: <>Moved from Arc to {chain.name}</> } }}
                  style={{ height: 'auto', flex: 1, minHeight: 0 }}
                  actions={[
                    { label: 'Done', onClick: () => navigate('/multichain'), primary: true },
                  ]}
                  title="Transfer Complete"
                  subtitle={<>Moved from Arc to {chain.name}</>}
                  pill={`Completed in ${transferElapsedSeconds} seconds`}
                  rows={[
                    { label: 'You Sent', value: fmtAmount },
                    { label: 'Recipient Received', value: `${gotMark}${fmtTok(successInfo?.receiverGets || 0)} ${tokenSym}`, positive: true },
                    // Your own wallet reads "Self", as in the history.
                    ...(address ? [{ label: 'Recipient', value: (chain.sdk === 'Solana_Devnet' ? address === mySolanaAddress : address.toLowerCase() === (senderAddress ?? '').toLowerCase()) ? 'Self' : `${address.slice(0, 6)}…${address.slice(-4)}` }] : []),
                    ...(txHash ? [{ label: 'Transaction Hash', value: shortHash, onCopy: () => copyTransferHash(txHash), copied: hashCopied }] : []),
                    { label: 'Time', value: timeLabel },
                  ]}
                  steps={processSteps.map(s => s.label)}
                  detailRows={[
                    { label: 'Bridge', value: isTokenRoute ? 'Circle CCTPx' : chain.ub ? 'Circle Gateway' : 'Circle CCTP' },
                    { label: 'Total Fees', value: totalFeesLabel },
                  ]}
                  links={[
                    ...(sourceHref ? [{ title: chain.ub ? 'View on Arc Explorer' : isTokenRoute ? 'View Send on Arc Explorer' : 'View Burn on Arc Explorer', explorer: 'ArcScan', hash: sourceHash, href: sourceHref }] : []),
                    ...(destHref ? [{ title: chain.ub ? `View on ${chain.name}` : isTokenRoute ? `View Delivery on ${chain.name}` : `View Mint on ${chain.name}`, explorer: chain.name, hash: destMintHash, href: destHref }] : []),
                  ]}
                  linksNote={forwarderMint && sourceHref
                    ? `${gotMark}${fmtTok(successInfo?.receiverGets || 0)} ${tokenSym} was delivered on ${chain.name} by Circle's Forwarding Service - there's no separate destination transaction hash to view.`
                    : undefined}
                  onPrimary={() => navigate('/multichain')}
                  checkRef={heroCheckCallback}
                  revealed={travelDone}
                  checkContent={paidViaBiometric && travelDone
                    ? <FlashAuthIcon key="landing-toggle" viaBiometric loop size={34} color="var(--success)" />
                    : undefined}
                />
              </div>
              )}
            </motion.div>
            )
          })()}

          {/* ── FAILED ────────────────────────────────────────────────────────── */}
          {step === 'failed' && (() => {
            // Circle's Forwarder relayer service failing to submit the mint is
            // a distinct failure mode from approve/burn failing outright: the
            // burn has ALREADY happened at that point, funds are already gone
            // from Arc, and the mint may still land on its own (another party
            // can submit it with the attestation Circle already signed).
            // A blind "Try Again" here restarts the WHOLE flow - a fresh
            // approve + burn + attestation + mint - while the original burn's
            // mint could still complete independently, risking an unwanted
            // double-burn. Steer the user to check their destination balance
            // first, matching what Circle's own error text already says.
            // Text-based detection alone misses a real case: if kit.bridge()
            // THROWS (rejects) instead of resolving with a {state:'error'}
            // result - e.g. an exception while polling for attestation after
            // burn already succeeded - this never gets the chance to match
            // 'relayer failed to forward' text, because that phrasing only
            // ever appears in a resolved error result, not a thrown one. But
            // bridgeSteps (updated live via kit.on('bridge.burn', ...))
            // already reflects the true on-chain state regardless of how the
            // failure surfaced. If burn is marked 'done' here, the USDC was
            // actually burned on Arc - funds DID leave the wallet - so
            //
            // UB FIX: this was checking `s.name === 'burn'` unconditionally -
            // a CCTP-only step name (see STEP_DEFS above). The UB flow's
            // equivalent completed-source-side-action step is named
            // 'deposit' (see UB_STEP_DEFS), which never matches 'burn'. That
            // meant this check could NEVER fire on the UB path: if the
            // deposit step succeeded and the spend/forwarder step then
            // failed - exactly what a "Forwarder transfer failed:
            // ON_CHAIN_FAILURE" error means - the page still said "No funds
            // were moved," even though the deposit had already moved USDC
            // out of the wallet and into the Unified Balance. Branch on
            // chain.ub so each flow checks its own step name, and recognize
            // the UB forwarder's own failure text alongside CCTP's.
            // burnTxHashRef is the authoritative signal here: it's set from
            // the real `bridge.burn` event / resolved burn step, so it stays
            // correct even when kit.bridge() threw (timeout, RPC blip, a
            // later step erroring) before the auto-advance timer flipped the
            // burn checklist row to 'done' - the case where this screen used
            // to wrongly say "No funds were moved".
            const burnAlreadyDone = !!burnTxHashRef.current
              || bridgeSteps.some(s => s.name === 'burn' && s.status === 'done')
            const depositAlreadyDone = !!ubDepositedAmountRef.current
              || bridgeSteps.some(s => s.name === 'deposit' && s.status === 'done')
            const sourceActionAlreadyDone = chain.ub ? depositAlreadyDone : burnAlreadyDone
            // "Transfer spec has already been used" - Gateway's way of saying
            // this exact spend request was already accepted and processed
            // once before. Seen in practice on slow/flaky connections: the
            // first kit.unifiedBalance.spend() call actually reaches Gateway
            // and succeeds, but the response never makes it back to the
            // client (timeout, dropped connection), so it looks like a plain
            // failure here - a resubmission of the same request then gets
            // correctly rejected as a duplicate. The transfer itself already
            // went through; only this particular network round-trip failed.
            const mintMayHaveSucceeded = sourceActionAlreadyDone
              || /relayer failed to forward|mint may still have succeeded|forwarder transfer failed|already been used|transfer spec/i.test(txError)
            return (
            <motion.div key="failed" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={MOBILE_TAB_FADE_TRANSITION} className="text-center py-8 space-y-5">
              <div className="w-24 h-24 bg-danger/20 rounded-full flex items-center justify-center mx-auto"><XCircle className="w-14 h-14 text-danger" /></div>
              <div>
                <h2 className="text-2xl font-bold text-text-primary">
                  {chain.ub
                    ? (mintMayHaveSucceeded ? 'Transfer Status Unclear' : 'Transfer Failed')
                    : (mintMayHaveSucceeded ? 'Bridge Status Unclear' : 'Bridge Failed')}
                </h2>
                <p className="text-text-secondary mt-1 text-sm">{mintMayHaveSucceeded ? 'Your funds may have already arrived' : 'No funds were moved'}</p>
              </div>

              {/* Show which step failed */}
              {bridgeSteps.some(s => s.status === 'error') && (
                <div className="space-y-1.5">
                  {bridgeSteps.map((s, i) => s.status !== 'pending' && (
                    <div key={i} className={`flex items-center gap-2 px-3 py-2 rounded-2xl text-sm ${s.status === 'done' ? 'text-success' : s.status === 'error' ? 'text-danger bg-danger/5 border border-danger/20' : 'text-text-secondary'}`}>
                      {s.status === 'done' ? <CheckCircle className="w-3.5 h-3.5 flex-shrink-0" /> : s.status === 'error' ? <XCircle className="w-3.5 h-3.5 flex-shrink-0" /> : null}
                      {s.label}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex items-start gap-3 p-4 bg-danger/10 border border-danger/30 rounded-xl text-left">
                <AlertCircle className="w-5 h-5 text-danger flex-shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-text-secondary" style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{txError || 'Unknown error occurred'}</p>
                  {txErrorDetail && (
                    <details className="mt-2">
                      <summary className="text-xs text-text-secondary cursor-pointer select-none">Technical details</summary>
                      <p className="text-[12px] font-mono text-text-secondary mt-1.5 max-h-40 overflow-y-auto" style={{ overflowWrap: 'anywhere', wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>{txErrorDetail}</p>
                    </details>
                  )}
                </div>
              </div>

              {/* UB only: initiateUBRecovery already started the moment this
                  failure was caught (see the outer catch block above) - this
                  is Circle's trustless removeFund() escape hatch, not a
                  "someone will look into it" promise. Shown as its own,
                  reassuring block distinct from the generic error box above,
                  since "your funds are safe and coming back" is the single
                  most important thing to land here, not buried next to a
                  raw error string. */}
              {chain.ub && ubRecoveryInitiated && (
                <div className="flex items-start gap-3 p-4 bg-success/10 border border-success/30 rounded-xl text-left">
                  <CheckCircle className="w-5 h-5 text-success flex-shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-success">Your funds are safe</p>
                    <p className="text-xs text-text-secondary mt-1">
                      Your USDC is held in your Unified Balance. Open Multichain Hub → Recover to send it
                      to {chain.name} ({address.slice(0, 6)}…{address.slice(-4)}) or back to your own wallet.
                    </p>
                  </div>
                </div>
              )}

              {/* Circle's SDK labels "RPC endpoint error on <chain>" using
                  whichever chain's step was active, NOT necessarily the
                  chain whose RPC actually failed - verified directly
                  against @circle-fin/app-kit source. A burn-step failure
                  can be caused by the destination chain's RPC being
                  unreachable, not Arc's. Worth knowing before assuming
                  Arc itself is the problem. */}
              {/RPC endpoint error/i.test(txError) && (
                <p className="text-xs text-text-secondary text-left px-1">
                  This message names the step that was running, not necessarily which
                  network's RPC failed - it can point to the destination chain too.
                  Check your browser console's Network tab for the actual failing request
                  if this keeps happening.
                </p>
              )}

              {mintMayHaveSucceeded ? (
                <>
                  <button onClick={() => navigate('/multichain', { state: { tab: 'activity' } })}
                    style={{ width: '100%', padding: '14px 0', borderRadius: 14, border: 'none', fontSize: 15, fontWeight: 700, color: '#FFFFFF', background: 'var(--brand)', cursor: 'pointer' }}>
                    Check Balance First
                  </button>
                  {chain.ub && ubRecoveryInitiated ? (
                    <button onClick={() => navigate('/multichain', { state: { tab: 'recovery' } })}
                      className="w-full py-3 rounded-xl bg-transparent border border-border text-text-secondary font-medium text-sm">
                      Open Recover
                    </button>
                  ) : isTokenRoute && burnTxHashRef.current ? (
                    // EURC / cirBTC already left Arc: Circle's forwarder
                    // delivers it - there's no mint to finish, and a retry
                    // would send it twice.
                    <p className="text-xs text-center" style={{ color: 'var(--text-secondary)' }}>
                      Your {tokenSym} already left Arc - Circle delivers it to {chain.name}. Check there before sending again.
                    </p>
                  ) : (
                    !chain.ub && burnTxHashRef.current ? (
                    // The USDC already left Arc and Circle has (or will have)
                    // attested it - finish THIS transfer's mint through
                    // MeshPort's relayer. Never sends a second transfer.
                    <>
                      <button disabled={finishingMint}
                        onClick={async () => {
                          const burn = burnTxHashRef.current
                          if (!burn) return
                          setFinishingMint(true); setFinishMintError('')
                          try {
                            const { finishCctpMintViaRelayer } = await import('@/lib/cctpRecovery')
                            const done = await finishCctpMintViaRelayer({ sourceChain: ARC_CHAIN_KEY, destinationChain: chain.sdk, burnTxHash: burn })
                            if (!done?.mintTxHash) { setFinishMintError('Circle hasn’t confirmed this transfer yet - try again in a minute.'); return }
                            setTxHash(done.mintTxHash)
                            setSuccessInfo({
                              sentAmount: numAmount,
                              receiverGets: feeEstimate.receiverGets || Math.max(0, numAmount - feeEstimate.totalFee),
                              totalFees: feeEstimate.totalFee,
                              completionTime: Math.round((Date.now() - bridgeStartRef.current) / 1000),
                              txHash: done.mintTxHash, mintTxHash: done.mintTxHash, burnTxHash: burn,
                            })
                            const { walletAddress: bwa } = useAuthStore.getState()
                            import('@/lib/ActivityService').then(({ Activity }) => Activity.markBridgeCompleted({
                              walletAddress: bwa ?? '', txHash: burn, destinationTxHash: done.mintTxHash,
                              amount: parseFloat(amount) || 0, sourceChain: ARC_CHAIN_KEY,
                              destinationChain: chain.sdk || chain.name || selectedChain, destinationAddress: address,
                            })).catch(() => {})
                            clearResumableOperation('multichain_transfer')
                            setStep('success')
                          } catch (e: any) {
                            setFinishMintError(e?.message || 'Couldn’t finish the transfer - try again from Multichain Hub → Recover.')
                          } finally {
                            setFinishingMint(false)
                          }
                        }}
                        className="w-full py-3 rounded-xl bg-transparent border border-border text-text-primary font-semibold text-sm">
                        {finishingMint ? 'Finishing…' : 'Finish transfer'}
                      </button>
                      {finishMintError && <p role="alert" className="text-xs text-center" style={{ color: 'var(--danger-text)' }}>{finishMintError}</p>}
                    </>
                    ) : (
                    <button onClick={() => { setStep('confirm'); setPassEntry(''); setPassError('') }}
                      className="w-full py-3 rounded-xl bg-transparent border border-border text-text-secondary font-medium text-sm">
                      {chain.ub && depositAlreadyDone
                        ? 'Resume send (won’t deposit again)'
                        : 'Retry anyway (may double-send)'}
                    </button>
                    )
                  )}
                </>
              ) : (
                <button onClick={() => { setStep('confirm'); setPassEntry(''); setPassError('') }} className="w-full py-3.5 rounded-xl bg-brand font-semibold shadow-elevation-2" style={{ color: '#fff' }}>Try Again</button>
              )}
            </motion.div>
            )
          })()}

        </AnimatePresence>
      </div>

      {/* ── Hub (phone): the form as a full page that slides in from the
          right. Review opens the same way on top; the passcode, amount
          keypad and chain picker open above them. Always rendered so it
          animates out too; leaving for processing it stays under the
          processing page until that has slid in. ── */}
        <HubPage open={formSheet === 1 && !showResumed && (step === 'form' || step === 'review' || step === 'confirm')}
          behind={step !== 'form'} leaveUnder={procPage}
          header={
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '16px 20px 12px' }}>
              <HubPageBack onClick={() => setFormSheet(0)} />
              <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>Transfer Funds</span>
            </div>
          }
          footer={reviewButton}>
          {/* Moves up with the amount keypad so the amount stays in view. */}
          <motion.div animate={{ y: -keypadLift }} initial={false} transition={KEYPAD_SPRING}
            style={{ padding: '0 16px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>
            {foldable(formDestination)}
            {foldable(formRecipient)}
            {amountFocusLine}
            {formAmount}
            {foldable(formRoute)}
            {formGasWarning && foldable(formGasWarning)}
          </motion.div>
          {/* The amount keypad belongs to this page: drawn with the Hub
              underneath, iPhone kept it behind this page - it only showed
              after going back to the Hub. */}
          {!desktopInput && amountKeypad}
        </HubPage>

      {scanAnchor && (
        <PanelScanner anchor={scanAnchor} wallet onClose={() => setScanAnchor(null)}
          onWallet={addr => { setScanAnchor(null); handleAddressChange(addr) }} />
      )}

      {/* ── REVIEW page - a Hub page opened over Transfer Funds (level 1):
          slides in from the right on a phone, fades in the right-hand panel
          on desktop; Back reverses it. The passcode sheet opens on top. It
          gives way to the processing screen without sliding back. */}
      <HubPage open={step === 'review' || step === 'confirm'} level={1} leaveUnder={procPage}>
          {/* Fills the page so Back / Confirm sit at the bottom, like the form's buttons. */}
          <div className={isDesktopMq ? 'px-5 py-4 flex flex-col' : 'px-4 flex flex-col'}
            style={isDesktopMq ? { flex: '1 0 auto' } : { flex: '1 0 auto', paddingTop: 12, paddingBottom: 'calc(var(--safe-bottom) + 20px)' }}>
            <div className="flex items-center gap-3 py-2 mb-1">
              <button onClick={() => { setStep('form'); setFeeChangedNotice('') }} className="back-btn" aria-label="Back to transfer"
                // This column has 16px side padding (page headers 20px): line the arrow up with them.
                style={isDesktopMq ? undefined : { marginLeft: -6 }}>
                <ArrowLeft className="w-5 h-5 text-text-primary" />
              </button>
              <h1 className="text-lg font-bold text-text-primary">Review Transfer</h1>
            </div>
            <div className={`space-y-3 pt-1${isDesktopMq ? '' : ' flex-1 flex flex-col'}`}>

              {/* Summary hero */}
              <div className="rounded-2xl p-3.5 flex flex-col items-center gap-2 text-center"
                style={{background:'var(--surface)', border:'1px solid var(--border)'}}>
                <ChainLogoImg id={chain.id} size={38}/>
                <div>
                  <p className="text-2xl font-bold text-text-primary">{fmtTok(numAmount)} {tokenSym}</p>
                  <p className="text-sm mt-1" style={{color:'var(--text-secondary)'}}>{chain.name}</p>
                  <p className="text-[13px] mt-1.5 font-mono font-semibold text-text-primary px-2" style={{wordBreak:'break-all', lineHeight:1.45}}>{address}</p>
                  <p className="text-[12px] mt-1.5" style={{color:'var(--warning-text)'}}>Check the address carefully. Transfers can't be reversed.</p>
                </div>
              </div>

              {/* Fee-changed notice - shown briefly when the background poll
                  that keeps this screen's fee numbers fresh (while Review is
                  open, before the passcode sheet) detects the forwarder fee
                  moved. The numbers below already reflect the new total;
                  this is just a heads-up why. Auto-clears on its own. */}
              {feeChangedNotice && (
                <div className="rounded-xl px-3.5 py-2.5 text-xs font-medium text-center"
                  style={{background:'color-mix(in srgb, var(--warning) 12%, transparent)', border:'1px solid color-mix(in srgb, var(--warning) 30%, transparent)', color:'var(--warning-text)'}}>
                  {feeChangedNotice}
                </div>
              )}

              {/* Fee rows */}
              <div className="rounded-2xl overflow-hidden" style={{background:'var(--surface)', border:'1px solid var(--border)'}}>
                {/* While fees load, the same rows show with placeholder bars
                    (not a one-line "Fetching fees…" box) so the card is already
                    full size and nothing jumps when the numbers arrive. */}
                {(() => {
                  const loading = feeEstimate.loading
                  const bar = (w: number) => (
                    <span aria-hidden className="mp-skel" style={{ display: 'inline-block', width: w, height: 12, borderRadius: 6,
                      background: 'color-mix(in srgb, var(--text-primary) 10%, transparent)' }} />
                  )
                  // The same rows while loading and after: decided by the route,
                  // not by the fee values, so the card never changes height.
                  const usd = (n: number) => n > 0 ? `${trimTrailingZeros(n.toFixed(4))} USDC` : 'Free'
                  const forwarderRow = isTokenRoute || chain.ub || circleForwarderMintsTo(chain.sdk) || feeEstimate.forwarderFee > 0
                  // Unified Balance: the same rows as a Unified Balance Bring -
                  // Circle Gateway's fee (its 0.005% + the burn intent's gas,
                  // what Gateway takes from the balance), the forwarding fee
                  // when Circle's forwarder mints, Arc gas for the deposit
                  // (paid from the wallet), the total, and what arrives: Gateway
                  // mints exactly the signed value (maxFee only caps the fees).
                  const fee4 = (n: number) => `${trimTrailingZeros(n.toFixed(4))} USDC`
                  const ubGatewayFee = feeEstimate.bridgeFee + feeEstimate.networkFee
                  const arcGas = feeEstimate.arcGas ?? 0
                  const ubTotal = ubGatewayFee + feeEstimate.forwarderFee + feeEstimate.kitFee + arcGas
                  const ubRows: Array<[string, string | null, string]> = [
                    ['You Send', `${fmtTok(numAmount)} ${tokenSym}`, 'var(--text-primary)'],
                    ['Circle Gateway fee', loading ? null : `${feeEstimate.approx ? 'Up to ' : ''}${fee4(ubGatewayFee)}`, 'var(--warning)'],
                    ...(loading || feeEstimate.forwarderFee > 0 ? [['Forwarding fee', loading ? null : fee4(feeEstimate.forwarderFee), 'var(--warning)'] as [string, string | null, string]] : []),
                    ...((!loading && feeEstimate.kitFee > 0) ? [['Service Fee', fee4(feeEstimate.kitFee), 'var(--warning)'] as [string, string | null, string]] : []),
                    ['Arc gas (deposit)', loading ? null : arcGas > 0 ? fee4(arcGas) : '~$0.01', 'var(--success)'],
                    ['Total fees', loading ? null : `Up to ${fee4(ubTotal)}`, 'var(--text-primary)'],
                    // Fees are on top of the amount: what leaves the wallet.
                    ['You Pay', loading ? null : `Up to ${fee4(numAmount + ubTotal)}`, 'var(--text-primary)'],
                    ['Est. Time', '~60s', 'var(--accent)'],
                  ]
                  const rows: Array<[string, string | null, string]> = !isTokenRoute && chain.ub ? ubRows : [
                    ['You Send', `${fmtTok(numAmount)} ${tokenSym}`, 'var(--text-primary)'],
                    // UB/Gateway doesn't bridge (no lock-and-mint) - this
                    // field holds the Gateway protocol fee there, not a
                    // bridge fee, so it needs its own label or it
                    // contradicts the "Circle Gateway" caption right below
                    // this list. CCTP keeps its original "Bridge Fee" label
                    // and value untouched.
                    [isTokenRoute ? 'Circle Fee' : chain.ub ? 'Protocol Fee' : 'Bridge Fee', loading ? null : usd(feeEstimate.bridgeFee), feeEstimate.bridgeFee > 0 ? 'var(--warning)' : 'var(--success)'],
                    // The custom ('kit') fee - normally 0, so normally no row.
                    ...((!loading && feeEstimate.kitFee > 0) ? [['Service Fee', `${trimTrailingZeros(feeEstimate.kitFee.toFixed(4))} USDC`, 'var(--warning)'] as [string, string | null, string]] : []),
                    ...(forwarderRow ? [['Forwarder Fee', loading ? null : usd(feeEstimate.forwarderFee), feeEstimate.forwarderFee > 0 ? 'var(--warning)' : 'var(--success)'] as [string, string | null, string]] : []),
                    ['Network Gas', loading ? null : feeEstimate.networkFee > 0 ? `${trimTrailingZeros(feeEstimate.networkFee.toFixed(4))} USDC` : '~$0.01', 'var(--success)'],
                    // Solana: Circle's fees are paid on top (the receiver gets the amount): what leaves the wallet.
                    ...(chain.sdk === 'Solana_Devnet' && !isTokenRoute ? [['You Pay', loading ? null : `${trimTrailingZeros((numAmount + feeEstimate.onTop).toFixed(4))} USDC`, 'var(--text-primary)'] as [string, string | null, string]] : []),
                    ['Est. Time', effectiveUb ? '~60s' : '20–90s', 'var(--accent)'],
                  ]
                  return (
                    <>
                      {rows.map(([label, value, color]) => (
                        <div key={label} className="flex justify-between items-center px-3 py-2">
                          <span className="text-sm" style={{color:'var(--text-secondary)'}}>{label}</span>
                          {value === null ? bar(78) : <span className="text-sm font-semibold" style={{color}}>{value}</span>}
                        </div>
                      ))}
                      <div className="flex justify-between items-center px-3 py-2.5 mt-1"
                        style={{background:'color-mix(in srgb, var(--brand) 8%, transparent)', borderRadius: 14}}>
                        <span className="text-sm font-bold text-text-primary">Receiver Gets</span>
                        {loading ? bar(92) : <span className="text-sm font-bold" style={{color:'var(--success-text)'}}>{feeEstimate.approx ? '≈ ' : ''}{isTokenRoute ? `${fmtTok(feeEstimate.receiverGets)} ${tokenSym}` : `${trimTrailingZeros(feeEstimate.receiverGets.toFixed(4))} USDC`}</span>}
                      </div>
                      {/* Stand-in numbers (the live fee couldn't be fetched): say so - they're retried every few seconds. */}
                      {!loading && feeEstimate.approx && (
                        <p className="text-xs px-3 pt-2" style={{ color: 'var(--text-secondary)' }}>
                          Estimated fees - the live fee couldn't be loaded yet. Updating…
                        </p>
                      )}
                    </>
                  )
                })()}
              </div>

              <p className="text-xs text-center px-4" style={{color:'var(--text-secondary)'}}>{isTokenRoute ? `Circle CCTPx · recipient receives native ${tokenSym} · fees are paid in USDC` : chain.ub ? 'Circle Gateway · recipient receives native USDC' : 'Circle CCTP v2 · recipient receives native USDC'}</p>

              {/* Two equal buttons, same size as the form's Cancel / Review. */}
              <div className="flex" style={{ gap: 10, paddingTop: 12, ...(isDesktopMq ? {} : { marginTop: 'auto' }) }}>
                <button onClick={() => { setStep('form'); setFeeChangedNotice('') }}
                  className="active:scale-[.98] transition"
                  style={{ flex: 1, padding: '14px 0', borderRadius: 16, fontSize: 15, fontWeight: 600, cursor: 'pointer',
                    color: 'var(--text-secondary)', background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)', border: '1px solid var(--border)' }}>
                  Back
                </button>
                <button
                  disabled={feeEstimate.loading || !quoteUsable}
                  onClick={() => { if (feeEstimate.loading || !quoteUsable) return; setFeeChangedNotice(''); setStep('confirm'); setPassEntry(''); setPassError('') }}
                  className="text-white active:scale-[.98] transition-transform disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100"
                  style={{ flex: 1, padding: '14px 0', borderRadius: 16, fontSize: 15, fontWeight: 700, cursor: 'pointer',
                    background:'var(--brand)', border: '1px solid color-mix(in srgb, black 12%, transparent)', boxShadow: feeEstimate.loading ? 'none' : 'var(--shadow-2)'}}>
                  {feeEstimate.loading ? 'Fetching fees…' : !quoteUsable ? 'Can’t send right now' : 'Confirm & Transfer'}
                </button>
              </div>
            </div>
          </div>
      </HubPage>

      {/* ── Confirm & Pay: the app's passcode step (PinSheet) - phone: the
          bottom sheet with the keypad; desktop: the authorize dialog in the
          right-hand panel. A small summary card (where and how much); the fee
          breakdown is on the Review page underneath. Phone Back closes the
          sheet (back to Review) like any sheet. ── */}
      <PinSheet open={step === 'confirm'} id="mt-pass"
        // The amount, the quoted fees and a little room for them to move.
        onClose={() => { setStep('review'); setPassEntry(''); setPassError('') }}
        title={desktopInput ? 'Authorize Transfer' : 'Confirm transfer'}
        subtitle={desktopInput ? `To ${chain.name}` : `Authorise ${tokenChar}${fmtTok(numAmount)} ${tokenSym} to ${chain.name}`}
        amountLabel={`${tokenChar}${fmtTok(numAmount)} ${tokenSym}`} placement="panel"
        card={{ label: 'Transferring to', name: chain.name, amount: `${tokenChar}${fmtTok(numAmount)}`, unit: tokenSym }} bioVerb="Transfer"
        value={passEntry} onChange={v => { setPassEntry(v); setPassError('') }} error={passError || undefined}
        onComplete={(_, viaBiometric) => { if (!loading) { setPaidViaBiometric(!!viaBiometric); handleConfirm() } }}
        // Right passcode → the processing page comes in over the sheet.
        leaveUnder={procPage} />

    </div>
  )

  return flow
}
