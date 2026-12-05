import { ScratchGift } from '@/components/rewards/ScratchGift'
import { useStaggerIn } from '@/lib/staggerIn'
import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { prepareSigner, getReadySigner } from '@/lib/paymentReadiness'
import { quoteAccount } from '@/wallet/account'
import { timeQuote } from '@/lib/quoteTiming'
import { startMoveTimer, type MoveTimer } from '@/lib/moveTimings'
import { TokenMenu } from '@/components/ui/TokenMenu'
import { HistoryIcon } from '@/components/ui/HistoryRow'
import { PinSheet } from '@/components/ui/PinSheet'
import { spendScope } from '@/lib/walletConfirm'
import { AmountKeypad, sanitizeAmountInput, tokenDecimals } from '@/components/ui/AmountKeypad'
import { DesktopTwoColumn } from '@/components/layout/DesktopTwoColumn'
import { AmountField } from '@/components/ui/AmountField'
import { TransactionComplete } from '@/components/ui/TransactionComplete'
import { SuccessReceipt, ReceiptAmount } from '@/components/ui/SuccessReceipt'
import { TxDetailPage } from '@/components/ui/TxDetailPage'
import { TravelingCheckmark } from '@/components/ui/TravelingCheckmark'
import { SuccessFlash } from '@/components/ui/SuccessFlash'
import { ScreenPush } from '@/components/ui/ScreenPush'
import { useKeypadLift, KEYPAD_SPRING } from '@/hooks/useKeypadLift'
import { FlashAuthIcon } from '@/components/ui/FlashAuthIcon'
import type { SwapProgress } from '@/lib/swapService'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  ArrowLeft, ArrowUpDown, Settings, RefreshCw, ChevronDown, Clock, } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { MOBILE_TAB_FADE_TRANSITION, PUSH_OPEN_MS } from '@/lib/motion'
import { useAuthStore, useWalletStore, useUIStore } from '@/store'
import { useSettingsStore } from '@/store/settingsStore'
import { isCoinEnabled } from '@/lib/featureFilters'
import { estimateTransferFee } from '@/lib/arcService'
import { formatAmount, cn, copyToClipboard, trimTrailingZeros } from '@/lib/utils'
import { saveResumableOperation, getResumableOperation, clearResumableOperation } from '@/lib/resumableOperation'
import { hasAnyActivityForTx } from '@/lib/ActivityService'
import { amountFontSize } from '@/lib/amountFontSize'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { DesktopHistoryPanel, DesktopHistoryEmpty } from '@/components/ui/DesktopHistoryPanel'
import { MeshLoader } from '@/components/ui/MeshLoader'
import { ARC_EXPLORER } from '@/lib/chainExplorers'
import { settleBalancesAfterSwap, BALANCES_STALE_EVENT, pendingTxBalance, isLaggingRead, type TxToken } from '@/lib/balanceRefresh'
import { loadAssetSlot, saveAssetSlot } from '@/lib/assetSlot'
import { readArcBalanceOrThrow } from '@/blockchain/BlockchainManager'
import { useLeaveGuard } from '@/lib/leaveGuard'
import { pressable } from '@/lib/pressable'
import { SkeletonCards } from '@/components/ui/Skeleton'
import { errorText } from '@/lib/errorText'
import { appLocale } from '@/lib/appLocale'

// ── Token definitions ─────────────────────────────────────────────────────────
// Arc Testnet: only USDC, EURC, cirBTC supported for swap (per Arc docs)
const EURC_CONTRACT   = '0x89B50855Aa3bE2F677cD6303Cec089B5F319D72a'
const CIRBTC_CONTRACT = '0xf0C4a4CE82A5746AbAAd9425360Ab04fbBA432BF'

const SWAP_TOKENS = [
  { id: 'USDC',   label: 'USDC',   sub: 'USD Coin',      logo: '/logos/tokens/usdc.png',       color: 'var(--usdc-icon)', decimals: 6,  contract: '' },
  { id: 'EURC',   label: 'EURC',   sub: 'Euro Coin',     logo: '/logos/tokens/eurc.png', color: 'var(--brand-text)', decimals: 6,  contract: EURC_CONTRACT },
  { id: 'cirBTC', label: 'cirBTC', sub: 'Circle Bitcoin', logo: '/logos/tokens/cirbtc.png',       color: '#F7931A', decimals: 8,  contract: CIRBTC_CONTRACT },
]

type Token = typeof SWAP_TOKENS[0]
type Step  = 'idle'|'estimating'|'estimated'|'confirming'|'swapping'|'done'|'failed'

interface Estimate {
  estimatedOutput: { amount: string; token: string }
  stopLimit:       { amount: string; token: string }
  fees: Array<{ token: string; amount: string; type: string }>
  /** Real network/gas cost for this swap, from Circle's SDK (same field
   * MultichainTransferPage's bridge estimate reads) - not always present, so
   * consumers should still have a fallback. */
  gasFee: number
}

// ── Swap history in Supabase activity table ──────────────────────────────────
interface SwapRecord {
  id:         string
  tokenIn:    string
  tokenOut:   string
  amountIn:   string
  amountOut:  string
  txHash:     string
  timestamp:  number
  status:     'success' | 'failed'
  explorerUrl?: string
}

// History is now stored in Supabase activity table (no localStorage)
// SwapPage shows recent history loaded from ActivityService
// Desktop: keeps a step's main button in view at the bottom of the scrolling column.
const STICKY_CTA = { position: 'sticky', bottom: 0, zIndex: 5, background: 'var(--bg)', paddingBottom: 12 } as const

function addToHistory(_r: SwapRecord, _w: string | null) { /* noop - Supabase handles this */ }
function loadHistory(_w: string | null): SwapRecord[] { return [] }

function timeAgo(ts: number): string {
  const date = new Date(ts)
  const diff = Date.now() - ts
  const secs = Math.floor(diff / 1000)
  const mins = Math.floor(diff / 60000)
  const hrs  = Math.floor(diff / 3600000)
  const days = Math.floor(diff / 86400000)
  if (secs < 60)  return 'Just now'
  if (mins < 60)  return `${mins}m ago`
  if (hrs  < 24)  return `${hrs}h ago`
  if (days === 1) return `Yesterday ${date.toLocaleTimeString(appLocale(), {hour:'numeric',minute:'2-digit'})}`
  if (days < 7)   return date.toLocaleDateString(appLocale(), {weekday:'short'}) + ' ' + date.toLocaleTimeString(appLocale(), {hour:'numeric',minute:'2-digit'})
  if (days < 365) return date.toLocaleDateString(appLocale(), {month:'short',day:'numeric'}) + ', ' + date.toLocaleTimeString(appLocale(), {hour:'numeric',minute:'2-digit'})
  return date.toLocaleDateString(appLocale(), {month:'short',day:'numeric',year:'numeric'}) + ', ' + date.toLocaleTimeString(appLocale(), {hour:'numeric',minute:'2-digit'})
}

// USDC/EURC are both ~$1-pegged, so 3 decimals reads fine everywhere.
// cirBTC is BTC-pegged (ARC_TOKENS.cirBTC.decimals = 8) -- a realistic
// cirBTC amount like 0.00025 displayed as "0.00" (or even "0.000000" at
// the old 6-decimal cap several spots below used) silently showed the
// wrong amount. Matches PaySendPage.tsx's / ChatPage.tsx's own identical
// helper -- kept as its own local copy here rather than a new shared
// cross-file import, consistent with how those two files already do it.
// Display only: typing (field and keypad) is capped at the token's on-chain
// precision, tokenDecimals().
function swapTokenDecimals(id: string): number {
  return id === 'cirBTC' ? 8 : 3
}
/** Circle's swap fees, per token ("0.0002 EURC + 0.01 USDC"). Pure. */
export function swapFeesText(fees: Array<{ amount?: string; token?: string }>): string {
  const byToken = new Map<string, number>()
  for (const f of fees) {
    const n = parseFloat(f.amount || '0')
    if (!Number.isFinite(n) || n <= 0) continue
    const raw = String(f.token ?? '')
    const t = SWAP_TOKENS.find(x => x.id.toLowerCase() === raw.toLowerCase() || (!!x.contract && x.contract.toLowerCase() === raw.toLowerCase()))?.id ?? (raw || 'USDC')
    byToken.set(t, (byToken.get(t) ?? 0) + n)
  }
  if (!byToken.size) return '0'
  return [...byToken].map(([t, n]) => `~${trimTrailingZeros(n.toFixed(t === 'cirBTC' ? 8 : 4))} ${t}`).join(' + ')
}
// Currency sign for the line under each amount: it used to be "$" for every
// token, so 18.4 EURC read as "$18.4" and 0.001 cirBTC as "$0.001".
function swapTokenSymbolChar(id: string): string {
  return id === 'USDC' ? '$' : id === 'EURC' ? '€' : '₿'
}

// ── Sub-components ────────────────────────────────────────────────────────────
function TLogo({ t, size=32 }: { t: Token; size?: number }) {
  const [ok, setOk] = useState(true)
  const s = { width:size, height:size, borderRadius:'50%', objectFit:'cover' as const, flexShrink:0 as const }
  if (ok) return <img decoding="async" src={t.logo} alt={t.id} style={s} onError={() => setOk(false)}/>
  return (
    <div style={{ ...s, background:`${t.color}22`, border:`1.5px solid ${t.color}55`,
      display:'flex', alignItems:'center', justifyContent:'center' }}>
      <span style={{ fontSize:size*.32, fontWeight:700, color:t.color }}>{t.id.slice(0,2)}</span>
    </div>
  )
}

// Swap's token list, floating from the token pill (see TokenMenu).
function TokenDropdown({ selected, exclude, onSelect, onClose }: {
  selected: Token; exclude: Token; onSelect: (t: Token) => void; onClose: () => void
}) {
  const settings = useSettingsStore((s) => s.settings)
  const availableTokens = SWAP_TOKENS.filter(t => isCoinEnabled(settings, t.id))
  return (
    <TokenMenu selected={selected.id} onClose={onClose}
      options={availableTokens.map(t => ({ id: t.id, label: t.id, icon: <TLogo t={t} size={26}/>, disabled: t.id === exclude.id }))}
      onSelect={id => { const t = availableTokens.find(x => x.id === id); if (t) onSelect(t) }} />
  )
}

// Recent Swaps shows the latest 20; See all opens the main Activity's Swap tab.
const SWAP_RECENT = 20

function SwapHistoryItem({ r, onOpen, flash, inPanel }: { r: SwapRecord; onOpen: () => void; flash?: boolean; inPanel?: boolean }) {
  const amtOut = parseFloat(r.amountOut || '0')
  const fmtOut = trimTrailingZeros(r.tokenOut === 'cirBTC' ? amtOut.toFixed(6) : amtOut.toFixed(2))
  const isFailed = r.status !== 'success'
  const statusColor = isFailed ? 'var(--danger)' : 'var(--success)'
  return (
    // A clean list like the main Activity: no divider lines; the row last
    // opened flashes once when its receipt closes.
    <div {...pressable(onOpen)} className={flash ? 'mp-last-opened' : undefined} style={{
      display: 'flex', alignItems: 'center', gap: 12, padding: inPanel ? '11px 16px' : '11px 4px',
      cursor: 'pointer',
    }}>
      {/* Same icon as Activity's swap rows. */}
      <HistoryIcon tone={isFailed ? 'failed' : 'out'} icon="swap" />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>
          Swap {r.tokenIn} → {r.tokenOut}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 2 }}>
          <span style={{ fontSize: 11, color: statusColor, fontWeight: 600 }}>{isFailed ? 'Failed' : 'Completed'}</span>
          <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>· {timeAgo(r.timestamp)}</span>
        </div>
      </div>

      <div style={{ textAlign: 'right', flexShrink: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: isFailed ? 'var(--danger-text)' : 'var(--success-text)' }}>
          {isFailed ? '-' : `+${fmtOut} ${r.tokenOut}`}
        </div>
      </div>
    </div>
  )
}

function HistoryDetail({ r, onClose }: { r: SwapRecord; onClose: () => void }) {
  const tIn  = SWAP_TOKENS.find(t => t.id === r.tokenIn)  ?? SWAP_TOKENS[0]
  const tOut = SWAP_TOKENS.find(t => t.id === r.tokenOut) ?? SWAP_TOKENS[1]
  const amtIn  = parseFloat(r.amountIn  || '0')
  const amtOut = parseFloat(r.amountOut || '0')
  const rate   = amtOut > 0 && amtIn > 0 ? trimTrailingZeros((amtOut / amtIn).toFixed(4)) : '-'
  // Tapping a Swap history card reopens the same receipt a live swap ends on.
  const ok = r.status === 'success'
  const fmtIn  = `${trimTrailingZeros(amtIn.toFixed(swapTokenDecimals(tIn.id)))} ${tIn.id}`
  const fmtOut = amtOut > 0 ? `${trimTrailingZeros(amtOut.toFixed(swapTokenDecimals(tOut.id)))} ${tOut.id}` : `- ${tOut.id}`
  // The same Swap details card as Activity (18 Nov 2026).
  const sym = (t: string) => t === 'USDC' ? '$' : t === 'EURC' ? '€' : ''
  const aIn = trimTrailingZeros(amtIn.toFixed(swapTokenDecimals(tIn.id)))
  const aOut = amtOut > 0 ? trimTrailingZeros(amtOut.toFixed(swapTokenDecimals(tOut.id))) : ''
  const got = ok && !!aOut
  const whenFull = ((d: Date) => `${d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}, ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`)(new Date(r.timestamp))
  return (
    <TxDetailPage onClose={onClose} detail={{
      title: 'Swap details', status: ok ? 'success' : 'failed', amountLabel: got ? 'You got' : 'You paid',
      amount: got ? `${sym(tOut.id)}${aOut}` : `${sym(tIn.id)}${aIn}`, unit: got ? tOut.id : tIn.id,
      exchange: got ? { paid: fmtIn, got: fmtOut } : undefined,
      pill: { icon: 'swap', text: 'Swap' }, reason: ok ? undefined : `The swap to ${tOut.id} did not complete`,
      steps: ['Swap approved', <>Sent <b>{fmtIn}</b></>, got ? <>Received <b>{fmtOut}</b></> : <>Receive <b>{tOut.id}</b></>],
      whenLabel: 'Swapped at', when: whenFull,
      hashes: r.txHash ? [{ label: 'Transaction hash', hash: r.txHash }] : [],
      detailsTitle: 'Swap details',
      details: [
        { label: 'Status', value: ok ? 'Completed' : 'Failed', tone: ok ? 'ok' : 'bad' },
        ...(rate !== '-' ? [{ label: 'Rate', value: `1 ${r.tokenIn} ≈ ${rate} ${r.tokenOut}` }] : []),
        { label: 'Network', value: 'Arc Testnet' },
        ...(r.txHash ? [{ label: 'Explorer', value: 'View on ArcScan', href: `${ARC_EXPLORER}/tx/${r.txHash}` }] : []),
      ],
      promo: 'swap',
    }} />
  )
}

// ── Swap progress checklist ───────────────────────────────────────────────────
// Same three steps as the reference Arc wallet (approve → submit → confirm),
// but each one moves on a real on-chain event reported by swapService's
// provider (see SwapProgress there), not on a fixed timer.
type SwapProgressState = {
  approve: 'active' | 'sent' | 'done' | 'skipped'
  submit: 'waiting' | 'active' | 'done'
  confirm: 'waiting' | 'active' | 'done'
  approveHash?: string
  swapHash?: string
}
const INITIAL_SWAP_PROGRESS: SwapProgressState = { approve: 'active', submit: 'waiting', confirm: 'waiting' }

function applySwapProgress(s: SwapProgressState, p: SwapProgress): SwapProgressState {
  switch (p.kind) {
    case 'stage':
      return s // timing only
    case 'approve-sent':
      return { ...s, approve: 'sent', approveHash: p.hash }
    case 'swap-sent':
      // No approval transaction seen: the allowance was already in place or
      // covered by a permit signature.
      return { ...s, approve: s.approve === 'active' ? 'skipped' : 'done', submit: 'done', confirm: 'active', swapHash: p.hash }
    case 'confirmed':
      if (p.hash === s.approveHash && p.success) return { ...s, approve: 'done', submit: s.submit === 'waiting' ? 'active' : s.submit }
      if (p.hash === s.swapHash && p.success) return { ...s, confirm: 'done' }
      return s
  }
}

// Top of the "Swapping…" screen: live pill with total elapsed time, then the
// two amounts at Review's size. The receive amount pulses until the swap
// lands (mp-swap-shimmer in index.css; still under reduced motion).
function SwapProcessingHero({ step, tokenIn, tokenOut, amountIn, amountOut, minOut }: {
  step: string; tokenIn: Token; tokenOut: Token; amountIn: string; amountOut: string; minOut: string
}) {
  const running = step === 'swapping'
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (!running) return
    const started = Date.now()
    setElapsed(0)
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(t)
  }, [running])
  const fmt = (s: number) => `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`
  const inStr  = trimTrailingZeros(parseFloat(amountIn).toFixed(swapTokenDecimals(tokenIn.id)))
  const outStr = trimTrailingZeros(parseFloat(amountOut).toFixed(swapTokenDecimals(tokenOut.id)))
  const minNum = parseFloat(minOut)

  return (
    <div className="flex flex-col items-center" style={{ position: 'relative', gap: 6, paddingTop: 4 }}>
      <div className="flex items-center" style={{
        gap: 8, padding: '6px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600,
        color: running ? 'var(--brand-text)' : 'var(--success-text)',
        background: running ? 'color-mix(in srgb, var(--brand) 18%, transparent)' : 'color-mix(in srgb, var(--success) 14%, transparent)',
        border: `1px solid ${running ? 'color-mix(in srgb, var(--brand-text) 35%, transparent)' : 'color-mix(in srgb, var(--success) 35%, transparent)'}`,
      }}>
        <span className={running ? 'mp-swap-live' : undefined} style={{ width: 7, height: 7, borderRadius: '50%', background: 'currentColor' }}/>
        {running ? `Processing on Arc · ${fmt(elapsed)}` : 'Completed on Arc'}
      </div>

      <div className="flex items-center" style={{ gap: 10, marginTop: 10 }}>
        <TLogo t={tokenIn} size={28}/>
        <span className="font-extrabold text-text-primary" style={{ fontSize: amountFontSize(inStr, 30), letterSpacing: '-0.7px', lineHeight: 1.1 }}>
          {inStr} {tokenIn.id}
        </span>
      </div>
      <div className="flex items-center justify-center" aria-hidden="true"
        style={{ width: 34, height: 34, borderRadius: '50%', border: '1px solid var(--border)', margin: '4px 0', color: 'var(--brand-text)', overflow: 'hidden' }}>
        <svg className={running ? 'mp-swap-arrow' : undefined} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="5 12 12 19 19 12"/></svg>
      </div>
      <div className="flex items-center" style={{ gap: 10 }}>
        <TLogo t={tokenOut} size={28}/>
        <span className={cn('font-extrabold', running && 'mp-swap-shimmer')}
          style={{ fontSize: amountFontSize(outStr, 30), letterSpacing: '-0.7px', lineHeight: 1.1, color: 'var(--brand-text)' }}>
          ≈ {outStr} {tokenOut.id}
        </span>
      </div>
      <p className="text-xs text-center" style={{ color: 'var(--text-secondary)', marginTop: 6 }}>
        {minNum > 0 ? `At least ${trimTrailingZeros(minNum.toFixed(swapTokenDecimals(tokenOut.id)))} ${tokenOut.id} · ` : ''}Keep this page open
      </p>
    </div>
  )
}

function SwapChecklist({ step, error, txHash, progress }: { step: string; error: string; txHash?: string; progress: SwapProgressState }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    if (step !== 'swapping') { setElapsed(0); return }
    const t = setInterval(() => setElapsed(e => e + 1), 1000)
    return () => clearInterval(t)
  }, [step])

  const isDone   = step === 'done'
  const isFailed = step === 'failed'
  const approveOk = isDone || progress.approve === 'done' || progress.approve === 'skipped'
  const submitOk  = isDone || progress.submit === 'done'
  const confirmOk = isDone || progress.confirm === 'done'

  const fmt = (s: number) => `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`

  const stepDefs = [
    {
      label: 'Token approval',
      msg: progress.approve === 'skipped' ? 'No separate approval needed'
        : approveOk ? 'Confirmed on Arc'
        : progress.approve === 'sent' ? 'Sent · waiting for Arc'
        : 'On-chain approval for this swap',
      done: approveOk, active: !approveOk,
    },
    {
      label: 'Swap transaction',
      msg: submitOk ? 'Swap broadcast to Arc' : 'Signing & broadcasting',
      done: submitOk, active: approveOk && !submitOk,
    },
    {
      label: 'Arc confirmation',
      msg: confirmOk ? 'Tokens received in wallet' : 'Arc · ~1s blocks',
      done: confirmOk, active: submitOk && !confirmOk,
    },
  ]
  const swapHash = progress.swapHash || txHash

  return (
    <div style={{ background: 'color-mix(in srgb, var(--text-primary) 3%, transparent)', border: '1px solid var(--border)', borderRadius: 16, padding: '18px 18px 18px 16px' }}>
      {stepDefs.map((s, i) => {
        const isLast = i === stepDefs.length - 1
        const errored = isFailed && s.active
        return (
          <div key={s.label} style={{ display: 'flex', gap: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ position: 'relative', width: 24, height: 24, flexShrink: 0 }}>
                <div style={{
                  width: 24, height: 24, borderRadius: '50%',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  background: s.done ? 'color-mix(in srgb, var(--success) 15%, transparent)' : errored ? 'color-mix(in srgb, var(--danger) 15%, transparent)' : s.active ? 'color-mix(in srgb, var(--brand) 15%, transparent)' : 'color-mix(in srgb, var(--text-primary) 4%, transparent)',
                  border: s.done ? '1.5px solid var(--success)' : errored ? '1.5px solid var(--danger)' : s.active ? '1.5px solid var(--brand)' : '1.5px solid color-mix(in srgb, var(--text-primary) 15%, transparent)',
                }}>
                  {s.done ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--success)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  ) : errored ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--danger)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                    </svg>
                  ) : s.active ? (
<MeshLoader size={15} label="In progress" />
                  ) : (
                    // A step still to come: its number, as on the other progress lists.
                    <span style={{ fontSize: 11, fontWeight: 700, lineHeight: 1, color: 'var(--text-secondary)', fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>
                  )}
                </div>
              </div>
              {!isLast && (
                <div style={{ position: 'relative', width: 1.5, flex: 1, minHeight: 22, margin: '2px 0', background: 'var(--border)', overflow: 'hidden' }}>
                  <motion.div
                    initial={false}
                    animate={{ scaleY: s.done ? 1 : 0 }}
                    transition={{ duration: 0.35, ease: 'easeOut' }}
                    style={{ position: 'absolute', inset: 0, background: 'var(--success)', transformOrigin: 'top' }}
                  />
                </div>
              )}
            </div>
            <div style={{ paddingBottom: isLast ? 0 : 18, flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <p style={{ fontSize: 14, fontWeight: 500, margin: '0 0 2px', color: s.done ? 'var(--success-text)' : errored ? 'var(--danger-text)' : s.active ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
                  {s.label}
                </p>
                {s.active && !isFailed && (
                  <span style={{ fontSize: 11, color: 'var(--brand-text)', flexShrink: 0 }}>{fmt(elapsed)}</span>
                )}
              </div>
              <p style={{ fontSize: 12, margin: 0, color: 'var(--text-secondary)' }}>{isFailed && s.active ? (error || 'Transaction failed') : s.msg}</p>
              {(i === 0 ? progress.approveHash : i === 1 && s.done ? swapHash : undefined) && (() => {
                const h = (i === 0 ? progress.approveHash : swapHash)!
                return (
                  <a href={`${ARC_EXPLORER}/tx/${h}`} target="_blank" rel="noopener noreferrer"
                    style={{ fontSize: 11, color: 'var(--brand-text)', fontFamily: 'monospace', marginTop: 2, display: 'block', textDecoration: 'none' }}>
                    {h.slice(0, 16)}…
                  </a>
                )
              })()}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── Main SwapPage ─────────────────────────────────────────────────────────────
/** Price impact shown as a warning from 2% (the arc-neobank sample's idea, MeshPort's threshold). */
const HIGH_IMPACT_BPS = 200
function formatImpact(bps: number): string {
  return bps < 1 ? 'under 0.01%' : `${(bps / 100).toFixed(2)}%`
}

export function SwapPage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  // Short phones (SE, small Androids with browser bars): the main button
  // sticks to the bottom like desktop, so it's never below the fold.
  const shortPhone = useMediaQuery('(max-height: 700px)')
  const stickyCta = isDesktop || shortPhone
  const navigate  = useNavigate()
  const signer = useAuthStore(s => s.signer)
  const walletAddress = useAuthStore(s => s.walletAddress)
  const storedPasscode = useAuthStore(s => s.passcode)
  const { balance } = useWalletStore()

  // ?from= - opened from a token's own page (Home → Assets): start on that
  // token, swapping into USDC (or EURC when it's USDC).
  const [searchParams] = useSearchParams()
  const [tokenIn,      setTokenIn]      = useState(() => SWAP_TOKENS.find(t => t.id === searchParams.get('from')) ?? SWAP_TOKENS[0])
  const [tokenOut,     setTokenOut]     = useState(() => searchParams.get('from') && searchParams.get('from') !== 'USDC' && SWAP_TOKENS.some(t => t.id === searchParams.get('from')) ? SWAP_TOKENS[0] : SWAP_TOKENS[1])
  const settingsMap = useSettingsStore((s) => s.settings)
  const settingsLoaded = useSettingsStore((s) => s.loaded)
  useEffect(() => {
    if (!settingsLoaded) return
    const enabled = SWAP_TOKENS.filter(t => isCoinEnabled(settingsMap, t.id))
    if (enabled.length < 2) return // not enough coins to swap - page itself stays gated by FeatureGate
    if (!enabled.find(t => t.id === tokenIn.id))  setTokenIn(enabled[0])
    if (!enabled.find(t => t.id === tokenOut.id)) setTokenOut(enabled.find(t => t.id !== tokenIn.id) ?? enabled[1])
  }, [settingsLoaded, settingsMap, tokenIn.id, tokenOut.id])
  const [amountIn,     setAmountIn]     = useState('')
  const [showAmountPad, setShowAmountPad] = useState(false)
  const amountBoxRef = useRef<HTMLDivElement>(null)
  const keypadLift = useKeypadLift(showAmountPad, amountBoxRef, !isDesktop)
  const [estimate,     setEstimate]     = useState<Estimate|null>(null)
  // Price impact of the shown quote, in basis points (lib/swapService
  // estimatePriceImpactBps): null until known, or when it can't be worked out.
  const [impactBps, setImpactBps] = useState<number | null>(null)
  useEffect(() => {
    setImpactBps(null)
    const out = estimate?.estimatedOutput?.amount
    if (!out || !(parseFloat(amountIn) > 0)) return
    let cancelled = false
    void (async () => {
      const live = useAuthStore.getState()
      const signer = live.signer ?? (live.walletAddress ? quoteAccount(live.walletAddress) : null)
      if (!signer) return
      const { estimatePriceImpactBps } = await import('@/lib/swapService')
      const bps = await estimatePriceImpactBps({
        signer, tokenIn: tokenIn.id, tokenOut: tokenOut.id,
        amountIn: parseFloat(amountIn).toFixed(6), amountOut: out, slippageBps: slippage,
      })
      if (!cancelled) setImpactBps(bps)
    })()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- recomputed for each new quote only
  }, [estimate])
  // True only while a debounced live quote (fetched as the person types the
  // amount, before they've tapped Swap) is in flight. Kept separate from
  // step === 'estimating' since that's reserved for the explicit "just
  // tapped Swap, blocking" fetch in handleReview.
  const [liveQuoteLoading, setLiveQuoteLoading] = useState(false)
  // Set when the quote is re-checked immediately before executing the swap
  // (see handleConfirm) and the fee/output turns out to have moved since
  // this screen was first shown - surfaced as a banner instead of silently
  // executing against the stale numbers.
  const [quoteChangedNotice, setQuoteChangedNotice] = useState('')
  const [step,         setStep]         = useState<Step>('idle')
  // After the passcode the swap is on-chain: hold Back / sidebar until it lands.
  useLeaveGuard(step === 'swapping', 'Swap')
  const [error,        setError]        = useState('')
  const [isUncertainFailure, setIsUncertainFailure] = useState(false)
  const [passEntry,    setPassEntry]    = useState('')
  const [passError,    setPassError]    = useState('')
  const [showPasscodeSheet, setShowPasscodeSheet] = useState(false)
  const [txHash,       setTxHash]       = useState('')
  const [amountOut,    setAmountOut]    = useState('')
  const [slippage,     setSlippage]     = useState(500)
  const [showSettings, setShowSettings] = useState(false)
  const [pickerFor,    setPickerFor]    = useState<'in'|'out'|null>(null)
  // Token balances (fetched from RPC)
  // EURC / cirBTC open with the last amounts read (Home saves them too), not
  // 0 until this page's own read lands.
  const [tokenBals,    setTokenBals]    = useState<Record<string, number>>(() => {
    const slot = loadAssetSlot(walletAddress)
    return { USDC: balance, EURC: slot.eurc, cirBTC: slot.cirbtc }
  })
  // Swap history
  const [history,      setHistory]      = useState<SwapRecord[]>(() => loadHistory(walletAddress))
  // Until the swap history has loaded, an empty list means "not known yet"
  // (skeleton), not "no swaps" - the empty state flashed on every open.
  const [historyLoaded, setHistoryLoaded] = useState(false)
  // The swaps arrive one after another as the history shows (19 Nov 2026).
  const swapRevealRef = useRef<HTMLDivElement>(null)
  useStaggerIn(swapRevealRef, history.length > 0)
  const [histDetail,   setHistDetail]   = useState<SwapRecord|null>(null)
  const [histFlashId, setHistFlashId] = useState<string | null>(null)
  // Mirrors the last quote's total fee so the silent Review-poll can detect
  // a change without depending on a stale closure.
  const totalFeesRef = useRef(0)

  // ─── Resume an in-flight swap after a refresh ────────────────────────────
  // If the page reloads while a swap was still "swapping"/finishing up, don't
  // drop back to the empty form with zero record it might already be
  // on-chain - that's exactly the situation most likely to make someone
  // submit it again by accident. Restore enough state to render the
  // swapping/success screen and check the real activity table (the actual
  // source of truth, not this marker) for what happened.
  useEffect(() => {
    const marker = getResumableOperation('swap')
    if (!marker) return
    const ctx = marker.context as Record<string, any>
    const foundIn  = SWAP_TOKENS.find(t => t.id === ctx.tokenInId)
    const foundOut = SWAP_TOKENS.find(t => t.id === ctx.tokenOutId)
    if (foundIn)  setTokenIn(foundIn)
    if (foundOut) setTokenOut(foundOut)
    setAmountIn(String(ctx.amountIn ?? ''))
    setAmountOut(String(ctx.amountOut ?? ''))
    setTxHash(marker.txHash)
    setStep('swapping')

    let cancelled = false
    let attempts = 0
    const wallet = (ctx.walletAddress as string | undefined) || walletAddress
    const poll = async () => {
      if (cancelled || !wallet) return
      attempts++
      const found = await hasAnyActivityForTx(wallet, marker.txHash)
      if (cancelled) return
      if (found) {
        setStep('done')
        clearResumableOperation('swap')
        return
      }
      if (attempts >= 8) {
        // Couldn't confirm either way within a reasonable window - don't
        // spin forever, and don't silently drop the marker either. Point
        // at Activity, the real source of truth, instead of guessing.
        setError('Still confirming - check Activity for the latest status.')
        return
      }
      setTimeout(poll, 1500)
    }
    poll()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // Estimated native-gas cost (in USDC, Arc's native gas token) - used only
  // to hold back gas when the Max button is tapped and tokenIn is USDC, so
  // the swap tx doesn't fail for lack of gas. Same estimate Send uses.
  const [estimatedFee, setEstimatedFee] = useState(0.001)
  useEffect(() => { estimateTransferFee(0).then(setEstimatedFee) }, [])

  // ── Pre-warm the Swap SDK and Arc RPC proxy on mount ─────────────────────────
  // SECURITY FIX (transaction audit): this used to POST a real private key to
  // api/swap-proxy for a throwaway dummy estimate, purely to warm a Vercel
  // container + its require()'d SDK modules before the user typed anything.
  // Swap now signs/estimates entirely client-side (see swapService.ts's own
  // header comment) - there's no more server container to warm, and warming
  // never needs a private key at all. warmSwapSdk() just pre-imports the same
  // heavy SDK modules so the browser's module cache is already populated by
  // the time the user's real first estimate runs.
  // warmArcRpc() is also fired here (instead of waiting for the passcode
  // sheet) so the RPC proxy cold-start is off the critical path by the time
  // the user taps Swap → enters their passcode.
  useEffect(() => {
    // After the page has slid in: loading Circle's SDK is the heaviest work in
    // the app, and run during the slide it stalled the opening animation. It's
    // usually loaded already (AppLayout's idle preload); a quote asked for
    // before this fires loads it itself (estimateSwapLocal), as before.
    const sdk = window.setTimeout(() => { import('@/lib/swapService').then(({ warmSwapSdk }) => warmSwapSdk()).catch(() => {}) }, PUSH_OPEN_MS + 50)
    prepareSigner()
    import('@/lib/arcService').then(m => m.warmArcRpc()).catch(() => {})
    import('@/lib/swapIntentService').then(m => { void m.warmSwapIntent() }).catch(() => {})
    return () => window.clearTimeout(sdk)
  }, [])

  // ─── Success screen - same full-screen flash → hero-card takeover
  // PaySendPage uses for a completed payment, reused here for a completed
  // swap so the two feel identical. Two phases: 'flash' (whole screen
  // flashes brand color with a big checkmark + "Swapped Successfully"),
  // then 'collapsed' (that panel shrinks away while the detailed hero +
  // transaction card fades in underneath).
  const [successPhase, setSuccessPhase] = useState<'flash' | 'collapsed'>('flash')
  const [hashCopied, setHashCopied] = useState(false)
  const { showToastMessage } = useUIStore()
  // Whether THIS swap's passcode came from a biometric check vs typed
  // manually - drives which icon (checkmark vs fingerprint/Face ID) shows
  // on the flash->hero success animation. Set from PinKeypad's onComplete
  // second argument, same as PaySendPage.
  const [paidViaBiometric, setPaidViaBiometric] = useState(false)
  useEffect(() => {
    if (step !== 'done') { setSuccessPhase('flash'); return }
    const t = setTimeout(() => setSuccessPhase('collapsed'), 1500)
    return () => clearTimeout(t)
  }, [step])

  // Gates FlashAuthIcon's own bio->check swap - flips true only once the
  // white circle below has actually finished its spring entrance
  // (onAnimationComplete), not on a guessed timer. Reset alongside
  // successPhase so a second swap in the same session gets a fresh flash
  // instead of starting pre-armed. Same pattern as PaySendPage.
  const [flashCircleReady, setFlashCircleReady] = useState(false)
  useEffect(() => { if (successPhase === 'flash') setFlashCircleReady(false) }, [successPhase])

  // Wall-clock duration of the swap, measured start-to-finish, purely for
  // the success screen's "Completed in X Seconds" pill.
  const swapStartRef = useRef(0)
  const [swapElapsedSeconds, setSwapElapsedSeconds] = useState('0.00')

  // Traveling checkmark: flash position -> hero card's own checkmark spot
  // (same manual getBoundingClientRect + transform technique PaySendPage
  // uses, via the shared TravelingCheckmark component).
  const flashCheckRef = useRef<HTMLDivElement>(null)
  const heroCheckRef = useRef<HTMLDivElement>(null)
  // The receipt's check circle, once it's on screen: the flash stays up
  // until then, so there's never a frame with neither on screen.
  const [heroCheckEl, setHeroCheckEl] = useState<HTMLDivElement | null>(null)
  const heroCheckCallback = useCallback((el: HTMLDivElement | null) => { heroCheckRef.current = el; setHeroCheckEl(el) }, [])
  const lastFlashRectRef = useRef<DOMRect | null>(null)
  const [travelRect, setTravelRect] = useState<{ from: DOMRect; to: DOMRect } | null>(null)
  const [travelDone, setTravelDone] = useState(false)
  // Desktop's flash overlay used to portal straight to `document.body` with
  // `position:fixed; inset:0` - meaning it flashed the ENTIRE screen,
  // covering the Recent History column too, not just the flow column the
  // rest of this page's desktop layout confines itself to. It was ported
  // to `document.body` in the first place because PageTransition's
  // motion.div (wraps every route) leaves a stray transform on itself,
  // which makes it the containing block for any `position:fixed`
  // descendant - so a naive non-portalled fixed overlay rendered sized/
  // positioned to that transformed ancestor instead of the viewport. The
  // portal still needs to happen for that reason, but on desktop the
  // overlay's rect is now pinned to this ref (the same flow-column
  // wrapper `flow` already renders inside further down) instead of the
  // full viewport, so it visually respects the two-column layout.
  const desktopColumnRef = useRef<HTMLDivElement>(null)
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
  // "Maximum update depth exceeded"). Gating on [successPhase, isDesktop]
  // makes it fire once per entry into the flash phase instead.
  useLayoutEffect(() => {
    if (isDesktop && successPhase === 'flash' && desktopColumnRef.current) {
      setFlashColumnRect(desktopColumnRef.current.getBoundingClientRect())
    }
  }, [successPhase, isDesktop])

  // Measured before paint, once the receipt's check circle is mounted, so
  // the traveling checkmark is on screen in the receipt's very first frame.
  useLayoutEffect(() => {
    if (successPhase !== 'collapsed') { setTravelDone(false); setTravelRect(null); return }
    if (!heroCheckEl) return
    const from = lastFlashRectRef.current
    const to = heroCheckEl.getBoundingClientRect()
    if (!from) { setTravelDone(true); return }
    setTravelRect({ from, to })
    const t = setTimeout(() => setTravelDone(true), 520)
    return () => clearTimeout(t)
  }, [successPhase, heroCheckEl])

  const copySwapHash = async () => {
    if (!txHash) return
    const ok = await copyToClipboard(txHash)
    setHashCopied(true)
    showToastMessage(ok ? 'Transaction hash copied' : 'Could not copy hash', ok ? 'success' : 'error')
    setTimeout(() => setHashCopied(false), 1500)
  }

  // Sync USDC balance from store
  useEffect(() => { setTokenBals(b => ({ ...b, USDC: balance })) }, [balance])

  // Load swap history from Supabase activity table on mount
  useEffect(() => {
    if (!walletAddress) return
    import('@/lib/ActivityService').then(({ fetchActivity }) => {
      fetchActivity(walletAddress, { activityType: 'swap', limit: SWAP_RECENT }).then(records => {
        setHistoryLoaded(true)
        if (!records.length) return
        const mapped: SwapRecord[] = records.map(r => ({
          id:         r.id,
          tokenIn:    r.metadata?.tokenIn  ?? r.tokenSymbol ?? 'USDC',
          tokenOut:   r.metadata?.tokenOut ?? 'EURC',
          amountIn:   String(r.metadata?.amountIn  ?? r.amount ?? 0),
          amountOut:  String(r.metadata?.amountOut ?? 0),
          txHash:     r.txHash ?? '',
          timestamp:  new Date(r.createdAt).getTime(),
          status:     r.status === 'completed' ? 'success' : r.status as any,
          explorerUrl: r.explorerUrl,
        }))
        setHistory(mapped)
      }).catch(() => setHistoryLoaded(true))
    }).catch(() => setHistoryLoaded(true))
  }, [walletAddress])

  // EURC / cirBTC balances. A failed read keeps what's shown (never $0).
  // `untilChanged`: after a swap, read again for ~12s until the chain shows a
  // new figure - an RPC node can answer from the block before the swap.
  const tokenBalsRef = useRef(tokenBals)
  tokenBalsRef.current = tokenBals
  const refreshOtherTokens = useCallback((untilChanged = false) => {
    if (!walletAddress) return
    // After a swap: "changed" means moved from the amount before it.
    const before = {
      EURC: pendingTxBalance(walletAddress, 'EURC')?.before ?? tokenBalsRef.current.EURC,
      cirBTC: pendingTxBalance(walletAddress, 'CIRBTC')?.before ?? tokenBalsRef.current.cirBTC,
    }
    const gaps = untilChanged ? [0, 1500, 2500, 3500, 5000] : [0]
    let i = 0
    let fails = 0
    const read = async () => {
      const opts = { ttlMs: 0, staleMs: 0 }
      const [eurcRead, cirbtcRead] = await Promise.all([
        readArcBalanceOrThrow(walletAddress, 'EURC', opts).catch(() => null),
        CIRBTC_CONTRACT ? readArcBalanceOrThrow(walletAddress, 'CIRBTC', opts).catch(() => null) : Promise.resolve(null),
      ])
      // A node still a block behind the swap doesn't replace its new amounts.
      const eurc = eurcRead != null && !isLaggingRead(walletAddress, 'EURC', eurcRead) ? eurcRead : null
      const cirbtc = cirbtcRead != null && !isLaggingRead(walletAddress, 'CIRBTC', cirbtcRead) ? cirbtcRead : null
      setTokenBals(b => ({ ...b, ...(eurc != null ? { EURC: eurc } : {}), ...(cirbtc != null ? { cirBTC: cirbtc } : {}) }))
      if (eurc != null || cirbtc != null) saveAssetSlot(walletAddress, { ...(eurc != null ? { eurc } : {}), ...(cirbtc != null ? { cirbtc } : {}) })
      // A read that failed (weak connection) is tried again soon - it used to
      // be the only read, so a dropped request left the old figure up until
      // something else happened to refresh it.
      if ((eurcRead == null || (CIRBTC_CONTRACT && cirbtcRead == null)) && fails < 4) {
        setTimeout(read, 1500 * 2 ** fails++) // 1.5s, 3s, 6s, 12s
        return
      }
      const changed = (eurc != null && Math.abs(eurc - before.EURC) > 1e-12) || (cirbtc != null && Math.abs(cirbtc - before.cirBTC) > 1e-12)
      if (!changed && ++i < gaps.length) setTimeout(read, gaps[i])
    }
    void read()
  }, [walletAddress])
  useEffect(() => { refreshOtherTokens() }, [refreshOtherTokens])
  // Something changed balances elsewhere (EURC / cirBTC received, a payment…).
  useEffect(() => {
    const onStale = () => refreshOtherTokens(true)
    window.addEventListener(BALANCES_STALE_EVENT, onStale)
    return () => window.removeEventListener(BALANCES_STALE_EVENT, onStale)
  }, [refreshOtherTokens])

  // Helper: get balance for tokenIn
  const inBalance = tokenBals[tokenIn.id] ?? 0
  const outBalance = tokenBals[tokenOut.id] ?? 0

  // SECURITY FIX (transaction audit, 2026-09-17): this used to POST the raw
  // private key to api/swap-proxy so a Vercel serverless function could
  // sign there. Estimate/swap now run entirely client-side via
  // swapService.ts (same AppKit + Circle adapter pattern
  // Multichain Claim/Transfer already run in the browser) - the key never
  // leaves this device. Signature/return shape unchanged so every call site
  // below (handleReview, the live-quote effects, handleConfirm) needed no
  // changes at all.
  const callProxy = useCallback(async (action: 'estimate' | 'swap', extraParams?: Record<string, any>): Promise<any> => {
    // Read fresh from the store rather than the closed-over `signer`
    // value - this callback's identity (and therefore its closure) only
    // updates on the NEXT render after the store changes, but handleReview's
    // on-demand restore-then-continue (see its own comment) can populate the
    // store and then call this SAME already-captured callProxy within the
    // same tick, before that re-render happens. Reading live state here is
    // what makes that actually work instead of silently using the stale
    // null it closed over.
    // The swap itself: the readiness check (lib/paymentReadiness) - joins
    // the open handleConfirm started with the passcode, and refuses a signer
    // that isn't this account's. An estimate only needs one already open.
    // An estimate signs nothing: the open signer if there is one, otherwise
    // the address alone (quoteAccount) - it no longer waits for the wallet.
    const live = useAuthStore.getState()
    const activeSigner = action === 'swap' ? await getReadySigner()
      : live.signer ?? (live.walletAddress ? quoteAccount(live.walletAddress) : null)
    if (action === 'swap' && activeSigner) moveTimerRef.current?.mark('wallet_open')
    if (!activeSigner) {
      throw Object.assign(new Error('Wallet unavailable - unlock your wallet and try again.'), { isUncertain: false })
    }

    const tokenInId   = extraParams?.tokenIn  ?? tokenIn.id
    const tokenOutId  = extraParams?.tokenOut ?? tokenOut.id
    const amountInStr = extraParams?.amountIn ?? parseFloat(amountIn).toFixed(6)

    // Same timeout protection the old fetch-based version had - if the SDK
    // call stalls (e.g. waiting on a tx that never confirms), this stops the
    // UI from sitting on "Swapping…" forever with no way out. A swap gets
    // more time than an estimate since it's doing real on-chain work. This
    // doesn't cancel the underlying SDK call (no cancellation hook exists
    // for it), only stops waiting on it - same real-world effect the old
    // AbortController-based timeout had, since aborting that fetch never
    // guaranteed the server-side operation itself stopped either.
    const timeoutMs = action === 'swap' ? 60000 : 20000
    const { estimateSwapLocal, executeSwapLocal, abandonSwap } = await import('@/lib/swapService')
    const withTimeout = <T,>(p: Promise<T>): Promise<T> => Promise.race([
      p,
      new Promise<T>((_, reject) => setTimeout(() => {
        if (action !== 'swap') { reject(Object.assign(new Error('Request timed out.'), { isUncertain: false })); return }
        // Out of time. If the swap transaction never went out, it is switched
        // off for good (abandonSwap) - definitely nothing was swapped, and it
        // can't go through later. Only a swap that WAS sent is "couldn't confirm".
        const sent = abandonSwap() === 'sent'
        reject(Object.assign(
          new Error(sent
            ? "This is taking longer than expected - it may have already gone through. Check your balance or Activity before retrying."
            : "The swap didn't go through - nothing was swapped. Please try again."),
          { isUncertain: sent }
        ))
      }, timeoutMs)),
    ])


    if (action === 'estimate') {
      return withTimeout(estimateSwapLocal({
        signer: activeSigner, tokenIn: tokenInId, tokenOut: tokenOutId,
        amountIn: amountInStr, slippageBps: slippage,
      }))
    }
    const running = withTimeout(executeSwapLocal({
      signer: activeSigner, walletAddress: walletAddress ?? '',
      tokenIn: tokenInId, tokenOut: tokenOutId, amountIn: amountInStr, slippageBps: slippage,
      attemptId: extraParams?.attemptId, intentId: extraParams?.intentId,
      minAmountOut: extraParams?.minAmountOut,
      onProgress: extraParams?.onProgress,
    }))
    swapRunningRef.current = running
    return running
  }, [tokenIn, tokenOut, amountIn, slippage, walletAddress])

  // ── Live quote - fetches once the amount keypad closes ─────────────────
  // Triggered by the keypad closing (Done button or tapping the backdrop -
  // both just flip showAmountPad to false), not by every keystroke, so
  // typing "1", "0", "0" doesn't fire three requests. Only runs while the
  // form is still 'idle' (i.e. before Swap is tapped); Review's own polling
  // effect below takes over once step === 'confirming'. A requestId guards
  // against a stale response landing after the amount/tokens changed again.
  const liveQuoteReqId = useRef(0)
  // When the quote on screen was fetched; Review refreshes it at once if older.
  const quoteAtRef = useRef(0)
  const QUOTE_FRESH_MS = 15_000
  const wasAmountPadOpen = useRef(false)
  const prevTokenPairRef = useRef({ in: tokenIn.id, out: tokenOut.id })

  // Clear out a stale quote the moment the amount/token/slippage actually
  // changes, so a leftover number from a previous input never lingers.
  // Also clears any error from a previous amount/token combo so it doesn't
  // linger on screen after the person changes what they're swapping.
  useEffect(() => {
    const amt = parseFloat(amountIn)
    liveQuoteReqId.current++ // invalidate any in-flight fetch from before this change
    setLiveQuoteLoading(false)
    setError('')
    if (!amountIn || isNaN(amt) || amt <= 0 || tokenIn.id === tokenOut.id) {
      setEstimate(null)
      if (!['confirming','swapping','done','failed'].includes(step)) setStep('idle')
      return
    }
    setEstimate(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountIn, tokenIn, tokenOut, slippage])

  // Shared fetch body - extracted so both the mobile "keypad just closed"
  // trigger below AND the desktop debounced-typing trigger (there's no
  // keypad-close event on desktop anymore, see the effect after this one)
  // can call the exact same quote logic instead of duplicating it.
  const runLiveQuote = useCallback(async () => {
    const amt = parseFloat(amountIn)
    if (!amt || amt <= 0 || tokenIn.id === tokenOut.id) return
    // Wallet not loaded into the store yet (e.g. this effect firing on
    // initial mount, before useAuthStore hydrates signer/walletAddress).
    // callProxy would otherwise send a request with an empty signer and
    // the server would correctly 400 with "Missing required fields" - wait
    // silently instead of surfacing that as a user-facing error; the caller
    // (the debounced-typing effect / keypad-close effect) re-fires this once
    // amountIn/tokenIn/tokenOut change again, and separately whenever
    // signer itself becomes available (see the effect below).
    // Read live: this callback is only rebuilt when the inputs change, so a
    // closed-over signer stays null after the wallet loads and the
    // "retry once the wallet is ready" effect below silently did nothing.
    const auth = useAuthStore.getState()
    if (!auth.walletAddress) return
    const myReqId = ++liveQuoteReqId.current
    setLiveQuoteLoading(true)
    try {
      const est = await timeQuote(`swap ${tokenIn.id}->${tokenOut.id}${auth.signer ? '' : ' (wallet not open yet)'}`, () => callProxy('estimate', {
        tokenIn: tokenIn.id, tokenOut: tokenOut.id, amountIn: amt.toFixed(6),
      }))
      if (liveQuoteReqId.current !== myReqId) return // amount/token changed since this fired - drop it
      const gasFee = (est.gasFees ?? []).reduce((s: number, f: any) => s + (parseFloat(f.amount) || 0), 0)
      const freshTotalFees = (est.fees ?? []).reduce((s: number, f: any) => s + (parseFloat(f.amount) || 0), 0)
      totalFeesRef.current = freshTotalFees
      quoteAtRef.current = Date.now()
      setEstimate({ estimatedOutput: est.estimatedOutput, stopLimit: est.stopLimit, fees: est.fees ?? [], gasFee })
    } catch (e: any) {
      if (liveQuoteReqId.current !== myReqId) return // amount/token changed since this fired - drop it
      // Used to be silent here on the theory that "Swap" hasn't been
      // tapped yet, so nothing needed to show. But callProxy already
      // console.errors this failure (see below) regardless of whether
      // anyone's watching devtools, so the person was left staring at a
      // "0.00" receive amount with the real reason ("no route
      // available", a testnet liquidity gap, etc.) visible only in the
      // console. Surfacing it here matches what handleReview would show
      // if they tapped Swap anyway, just a beat earlier and without
      // making them take that extra step to find out why.
      setError(errorText(e, "Couldn't get a price right now - try again"))
    } finally {
      if (liveQuoteReqId.current === myReqId) setLiveQuoteLoading(false)
    }
  // Slippage is part of the quote (its "at least" amount): a change re-quotes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amountIn, tokenIn, tokenOut, slippage, callProxy])

  useEffect(() => {
    const justClosed = wasAmountPadOpen.current && !showAmountPad
    wasAmountPadOpen.current = showAmountPad

    // Switching the token pair (e.g. EURC -> cirBTC) with an amount already
    // typed and the keypad already closed used to sit silently on the
    // cleared 0.00 from the effect above until Swap was tapped - nothing
    // re-triggered a fetch, because the only trigger was a keypad
    // open->close transition, and the keypad never moved. Tracking the
    // previous pair and firing when it changes WHILE the keypad is closed
    // covers that case too. Deliberately gated on `!showAmountPad`, not
    // just "pair changed" - amountIn changes on every keystroke while the
    // keypad is open, and this must not fire mid-typing.
    const pairChanged = prevTokenPairRef.current.in !== tokenIn.id || prevTokenPairRef.current.out !== tokenOut.id
    prevTokenPairRef.current = { in: tokenIn.id, out: tokenOut.id }
    const pairChangedWhileClosed = pairChanged && !showAmountPad

    if ((!justClosed && !pairChangedWhileClosed) || step !== 'idle') return
    runLiveQuote()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAmountPad, tokenIn, tokenOut])

  // Retry the quote once the wallet finishes loading. Covers the case where
  // the person typed an amount (or the keypad-close/debounce effects fired)
  // while signer/walletAddress were still empty - those calls were
  // skipped by runLiveQuote's own guard above, so nothing would otherwise
  // ever re-fetch once the wallet becomes ready.
  const hadWalletRef = useRef(false)
  useEffect(() => {
    // The address is enough for a quote (quoteAccount) - not the signer.
    const hasWallet = Boolean(walletAddress)
    if (hasWallet && !hadWalletRef.current && step === 'idle') runLiveQuote()
    hadWalletRef.current = hasWallet
  }, [signer, walletAddress, step, runLiveQuote])

  // BUG FIX (live report -- "entered amount, no quote/rate shown"): mobile
  // previously relied ENTIRELY on catching the keypad's open->closed
  // transition (justClosed above) or a token-pair change while closed to
  // ever fire a quote -- there was no fallback. Any path that left a valid
  // amount sitting in `amountIn` without going through one of those two
  // exact edges (e.g. the component remounting with an amount already
  // present from a previous render/navigation, so the keypad is "closed"
  // from the very first render and never actually transitions) meant
  // `estimate` stayed null forever and "You receive" was stuck showing a
  // static, muted "0.00" with no spinner and no error -- nothing wrong
  // visible, just silently never fetched. This was NOT related to the
  // home-balance refresh; it only ever affected this page's own quote
  // trigger. Desktop already had a robust debounce-on-amountIn safety net
  // below; extending the exact same one to mobile (previously skipped
  // entirely there) closes the gap for both platforms with one change,
  // and is harmless overlap with the keypad-close trigger above (repeat
  // calls for an already-fetched amount are deduped by requestId in
  // runLiveQuote, not literally re-rendered twice).
  useEffect(() => {
    if (step !== 'idle') return
    const amt = parseFloat(amountIn)
    if (!amt || amt <= 0 || tokenIn.id === tokenOut.id) return
    const t = setTimeout(() => { runLiveQuote() }, 500)
    return () => clearTimeout(t)
  }, [amountIn, tokenIn, tokenOut, slippage, step, runLiveQuote])

  // ── Fetch (and keep fresh) the quote while Review ('confirming') is open ──
  // This is the ONLY place the swap quote/fee is calculated. It fires once
  // on arrival at Review, then polls quietly in the background for as long
  // as Review stays open - before the passcode sheet - so a moved rate shows
  // up automatically. Never re-fetched once the passcode has been entered
  // (see handleConfirm).
  useEffect(() => {
    // Frozen while the passcode sheet is open: the quote confirmed is the
    // one the swap's intent records (min output, expected output) - it used
    // to keep refreshing under the passcode entry.
    if (step !== 'confirming' || showPasscodeSheet) return
    let cancelled = false
    const fetchQuote = async (silent: boolean) => {
      const amt = parseFloat(amountIn)
      if (!amt || amt <= 0) return
      try {
        const est = await callProxy('estimate', {
          tokenIn: tokenIn.id, tokenOut: tokenOut.id, amountIn: amt.toFixed(6),
        })
        if (cancelled) return
        const gasFee = (est.gasFees ?? []).reduce((s: number, f: any) => s + (parseFloat(f.amount) || 0), 0)
        const freshTotalFees = (est.fees ?? []).reduce((s: number, f: any) => s + (parseFloat(f.amount) || 0), 0)
        if (silent) {
          const prevTotal = totalFeesRef.current
          if (prevTotal > 0) {
            const delta = Math.abs(freshTotalFees - prevTotal)
            if (delta > Math.max(0.0002, prevTotal * 0.02)) {
              setQuoteChangedNotice(`Swap fee updated: ${swapFeesText(est.fees ?? [])}`)
              setTimeout(() => setQuoteChangedNotice(''), 6000)
            }
          }
        }
        totalFeesRef.current = freshTotalFees
        quoteAtRef.current = Date.now()
        setEstimate({ estimatedOutput: est.estimatedOutput, stopLimit: est.stopLimit, fees: est.fees ?? [], gasFee })
      } catch {
        // Silent refresh failures don't disturb what's already on screen -
        // the person can still confirm against the last good quote.
      }
    }
    // The quote Review opened with may have been fetched a while ago on the
    // form: refresh it now (in place, no spinner) rather than 20s from now.
    if (Date.now() - quoteAtRef.current > QUOTE_FRESH_MS) void fetchQuote(true)
    const interval = setInterval(() => fetchQuote(true), 20000)
    return () => { cancelled = true; clearInterval(interval) }
   
  }, [step, showPasscodeSheet, amountIn, tokenIn, tokenOut, slippage, callProxy])

  // ── Fetch the quote once, transitioning the form into Review on success ──
  // The only trigger for the very first quote fetch - tapping Swap. Nothing
  // fetches before this.
  const handleReview = async () => {
    const amt = parseFloat(amountIn)
    if (!amt || amt <= 0 || tokenIn.id === tokenOut.id) return
    // BUG FIX (2026-09-03): this used to give up the INSTANT signer
    // happened to be null, with zero attempt to actually restore it first -
    // so "wallet is still loading" showed even in the completely ordinary
    // case where restoration just hadn't finished yet (e.g. this is the
    // first thing tapped right after a fresh page load) or was one call
    // away from succeeding (a mnemonic-based wallet, or a passcode already
    // stashed this session - see restoreWallet.ts). One on-demand attempt
    // here covers both: it's fast and local for create/import-seed wallets
    // (no network at all - instant), and for import-privkey it
    // reuses whatever the app has already been trying in the background.
    // Only genuinely falls through to the error message below if this
    // attempt ALSO fails - at which point "still loading" is honest rather
    // than a message that would never resolve on its own if the real issue
    // is that the wallet needs the passcode re-entered (see
    // WalletRecoveryBanner, which now offers exactly that inline).
    if (!signer || !walletAddress) {
      if (!(await getReadySigner())) {
        setError('Your wallet needs to be unlocked - check the banner at the top of the app, or try again in a moment.')
        setStep('idle')
        return
      }
    }
    // A live quote (fetched while typing, see the debounced effect above)
    // may already be sitting there for these exact inputs - if so, skip
    // straight to Review instead of firing a redundant duplicate fetch.
    // Review's own polling effect refreshes it again shortly after anyway.
    if (estimate && !liveQuoteLoading) { setError(''); setStep('confirming'); return }
    setStep('estimating'); setError('')
    try {
      const est = await timeQuote(`swap ${tokenIn.id}->${tokenOut.id}${useAuthStore.getState().signer ? '' : ' (wallet not open yet)'}`, () => callProxy('estimate', {
        tokenIn: tokenIn.id, tokenOut: tokenOut.id, amountIn: amt.toFixed(6),
      }))
      const gasFee = (est.gasFees ?? []).reduce((s: number, f: any) => s + (parseFloat(f.amount) || 0), 0)
      const freshTotalFees = (est.fees ?? []).reduce((s: number, f: any) => s + (parseFloat(f.amount) || 0), 0)
      totalFeesRef.current = freshTotalFees
      quoteAtRef.current = Date.now()
      setEstimate({ estimatedOutput: est.estimatedOutput, stopLimit: est.stopLimit, fees: est.fees ?? [], gasFee })
      setStep('confirming')
    } catch (e: any) {
      setError(errorText(e, "Couldn't get a price right now - try again"))
      setEstimate(null)
      setStep('idle')
    }
  }

  // Real on-chain progress for the checklist (see SwapProgress in
  // swapService.ts) - replaces the old fixed "approve after 5s" timer.
  const confirmLockRef = useRef(false)
  const [swapProgress, setSwapProgress] = useState<SwapProgressState>(INITIAL_SWAP_PROGRESS)
  // Step timings for this swap (lib/moveTimings → Supabase move_timings).
  const moveTimerRef = useRef<MoveTimer | null>(null)
  const rawSwapError = useRef('')
  const onSwapProgress = useCallback((p: SwapProgress) => {
    moveTimerRef.current?.mark(p.kind === 'stage' ? p.name : p.kind)
    setSwapProgress(prev => applySwapProgress(prev, p))
  }, [])
  useEffect(() => {
    const t = moveTimerRef.current
    if (!t || t.finished) return
    if (step === 'done') t.finish({ ok: true, txHash: txHash || undefined })
    else if (step === 'failed') t.finish({ ok: false, error: rawSwapError.current ? `${error} | ${rawSwapError.current}` : error })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])
  // The swap's own outcome, even if the screen closes first (5 Dec 2026): the
  // swap keeps running after the screen goes, so its timing row waits for it
  // instead of reading "screen closed before the end" - which counted swaps
  // that went through as failures.
  const swapRunningRef = useRef<Promise<any> | null>(null)
  useEffect(() => () => {
    const t = moveTimerRef.current
    const running = swapRunningRef.current
    if (!t || t.finished) return
    if (!running) { t.finish({ ok: false, error: 'screen closed before the end', outcome: false }); return }
    running.then(
      (r: any) => t.finish(r?.txHash ? { ok: true, txHash: r.txHash } : { ok: false, error: 'screen closed; swap returned no transaction' }),
      (e: any) => t.finish({ ok: false, error: `screen closed; ${String(e?.message ?? e).slice(0, 120)}` }),
    )
  }, [])

  const executeSwap = useCallback(async () => {
    swapStartRef.current = Date.now()
    setSwapProgress(INITIAL_SWAP_PROGRESS)
    setStep('swapping'); setError(''); setIsUncertainFailure(false); rawSwapError.current = ''
    const amt = parseFloat(amountIn)

    // ── The intent first, then the swap (same rule as Pay) ───────────────────
    // These used to run in parallel, the swap sent with no intent IDs and the
    // intent attached afterwards; when creating the intent failed the swap
    // still happened, with no ledger intent (only a console warning). Now the
    // swap starts only once its intent exists, and carries its IDs
    // (recordCompletion / markAttemptSubmitted use them). A failed intent
    // means nothing was sent.
    const decimalsInVal = tokenIn.decimals
    const amountInAtomic = BigInt(Math.round(amt * Math.pow(10, decimalsInVal))).toString()
    const minOut = estimate?.stopLimit?.amount ?? null
    const expectedOut = estimate?.estimatedOutput?.amount ?? null
    const toAtomicOrNull = (v: string | null, decimals: number) => {
      if (v == null) return null
      const n = parseFloat(v)
      if (!Number.isFinite(n)) return null
      // Down, not to nearest: a minimum rounded up could cancel a swap that met the one shown.
      return BigInt(Math.floor(n * Math.pow(10, decimals))).toString()
    }
    // The same minimum as a decimal amount, cut (never rounded up) to the
    // token's decimals - App Kit refuses more decimals than the token has.
    const toDecimalMinOrNull = (v: string | null, decimals: number) => {
      const t = (v ?? '').trim()
      const m = /^(\d+)(?:\.(\d+))?$/.exec(t)
      if (!m) return null
      const frac = (m[2] ?? '').slice(0, decimals).replace(/0+$/, '')
      return frac ? `${m[1]}.${frac}` : m[1]
    }

    let attemptId: string | null = null

    try {
      // While the server records the intent (seconds on a slow connection -
      // field 11 Nov: 7.6 s before the wallet was even asked), the wallet opens
      // and Circle's swap kit loads alongside it; the swap itself still starts
      // only once the intent exists.
      void getReadySigner().catch(() => null)
      void import('@/lib/swapService').then(m => m.warmSwapSdkReady()).catch(() => {})
      const intentResult = await import('@/lib/swapIntentService').then(({ createSwapIntent }) =>
        createSwapIntent({
          walletAddress: walletAddress ?? '',
          idempotencyKey: crypto.randomUUID(),
          chainId: 'arc',
          amountInAtomic,
          decimalsIn: decimalsInVal,
          tokenInAddress: tokenIn.contract || null,
          tokenInSymbol: tokenIn.id,
          isNativeIn: !tokenIn.contract,
          tokenOutAddress: tokenOut.contract || null,
          tokenOutSymbol: tokenOut.id,
          decimalsOut: tokenOut.decimals,
          minAmountOutAtomic: toAtomicOrNull(minOut, tokenOut.decimals),
          expectedAmountOutAtomic: toAtomicOrNull(expectedOut, tokenOut.decimals),
          slippageBps: slippage ?? null,
          routerAddress: null,
        }))
      if (!intentResult.success || !intentResult.attemptId || !intentResult.intentId) {
        throw Object.assign(new Error("Couldn't prepare the swap - nothing was sent. Try again."), { isUncertain: false, cause: intentResult.error })
      }
      attemptId = intentResult.attemptId
      moveTimerRef.current?.mark('intent')
      const result = await callProxy('swap', {
        tokenIn: tokenIn.id, tokenOut: tokenOut.id, amountIn: parseFloat(amountIn).toFixed(6),
        onProgress: onSwapProgress, attemptId: intentResult.attemptId, intentId: intentResult.intentId,
        // The minimum shown on Review ("At least …") is the one enforced -
        // as a decimal amount (App Kit converts it to base units itself).
        minAmountOut: toDecimalMinOrNull(minOut, tokenOut.decimals),
      })
      const hash   = result?.txHash ?? ''
      const aOut   = result?.amountOut || estimate?.estimatedOutput?.amount || '0'
      setTxHash(hash); setAmountOut(aOut)

      // Persist enough to resume this exact screen if the page gets
      // refreshed while still "swapping"/finishing up below - without
      // this, a refresh mid-swap drops back to the empty form with no
      // record a swap might already be on-chain, which is exactly the
      // situation most likely to make someone submit it again by
      // accident. Cleared once this reaches a terminal state ('done' or
      // 'failed') below.
      if (hash) {
        saveResumableOperation('swap', hash, {
          amountIn, amountOut: aOut, tokenInId: tokenIn.id, tokenOutId: tokenOut.id, walletAddress,
        })
      }

      // Persist the real tx_hash server-side IMMEDIATELY - fire-and-forget
      // (recordCompletion has the IDs too; this one lands first).
      if (hash && attemptId) {
        import('@/lib/swapIntentService').then(({ markSwapAttemptSubmitted }) => {
          markSwapAttemptSubmitted(attemptId!, hash).catch(() => { /* best-effort */ })
        }).catch(() => {})
      }

      // Save to history
      const rec: SwapRecord = {
        id:          hash || String(Date.now()),
        tokenIn:     tokenIn.id, tokenOut: tokenOut.id,
        amountIn,    amountOut:  aOut,
        txHash:      hash,
        timestamp:   Date.now(),
        status:      'success',
        explorerUrl: hash ? `${ARC_EXPLORER}/tx/${hash}` : '',
      }
      // BUG FIX (2026-09-03): this used to be unguarded, unlike every other
      // post-swap step below it (notifications, the Activity write, balance
      // refresh, points - all already wrapped in their own try/catch as
      // best-effort). If it threw for any reason (a full/blocked
      // localStorage, e.g. Safari private browsing or a mobile WebView
      // storage quota, or a serialization edge case), the exception
      // propagated straight to this function's OUTER catch below - AFTER
      // the swap had already broadcast successfully and `hash` was already
      // a real, confirmed transaction hash. That outer catch doesn't know
      // the difference between "never broadcast" and "broadcast fine, a
      // local bookkeeping write failed afterward" - it set step='failed'
      // and (since this isn't an `isUncertain` SDK/RPC error) wrote a false
      // 'failed' Activity row on top of a swap that had already succeeded
      // and moved the user's funds. This is the exact mechanism behind
      // reports of a successful swap being shown as failed. Local-history
      // bookkeeping failing is never a reason to call the swap itself a
      // failure - it's best-effort, same as everything else here.
      //
      // SECOND BUG FIX, same block (2026-09-03): `setHistory(loadHistory(...))`
      // used to run right after this. addToHistory/loadHistory are both
      // deliberate no-op stubs now (see their own comment a few hundred
      // lines up - history moved to the Supabase-backed fetch further up
      // this file) - loadHistory() unconditionally returns []. Calling
      // setHistory([]) immediately after every single swap wiped the
      // in-memory history list to empty the instant a swap completed, on
      // both mobile and desktop (same component, same state) - this is the
      // literal cause of "recent history disappears" right after swapping.
      // The Supabase-backed mount effect would eventually repopulate it on
      // a future remount, but not on this same render, and not for the
      // ongoing/just-added swap either. Prepending the new record to the
      // existing in-memory list is what actually keeps history visible AND
      // shows the swap that just happened, immediately.
      try {
        addToHistory(rec, walletAddress)
        setHistory(prev => [rec, ...prev])
      } catch (e) {
        console.warn('[Swap] addToHistory failed (non-fatal, swap already succeeded):', e)
      }

      // In-app notification - guaranteed to show in the Notifications page
      // regardless of OS push permission/subscription state.
      import('@/lib/notifications').then(({ notifySwapComplete }) => {
        notifySwapComplete({ amountOut: parseFloat(aOut) || 0, tokenOut: tokenOut.id })
      }).catch(() => {})

      // The phone-shade notification comes from the in-app one above
      // (store → lib/systemNotify.ts) - a server self-push too would stack a
      // second entry on this device.

      // Save to centralized activity table
      if (walletAddress) {
        import('@/lib/ActivityService').then(({ Activity }) => {
          Activity.swap({
            walletAddress,
            txHash:    hash || rec.id,
            amountIn:  parseFloat(amountIn) || 0,
            amountOut: parseFloat(aOut) || 0,
            tokenIn:   tokenIn.id,
            tokenOut:  tokenOut.id,
            status:    'completed',
          }).catch(() => {})
        }).catch(() => {})
      }

      // Proactive safety net - normally the write above lands within a
      // second or two and this is a harmless no-op (the scan finds the row
      // already there and skips it). But if that direct write silently
      // fails after its own retries (e.g. a network blip right as the app
      // is backgrounded), the swap previously had no way to show up in
      // Activity/Notifications until the next time this tab happened to
      // remount or regain focus - which, on mobile, can be minutes or never
      // for that session. Nudging the same reconciliation scan AppLayout
      // already runs on mount/focus lets it self-heal within seconds
      // instead. Safe to call this often - it's idempotent and this exact
      // race is what the scan's own poll-with-delay guard exists to handle
      // (see claim-recovery-scan/index.ts).
      if (walletAddress) {
        // SUPABASE REDUCTION: proxy through /api/bridge-relay (service-key auth)
        // instead of calling the Edge Function directly with the anon key.
        import('@/lib/supabase').then(({ authApiHeaders }) => authApiHeaders()).then(headers =>
          fetch('/api/bridge-relay', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'claim_recovery_scan' }),
          })
        ).catch(() => {})
      }

      // PERF FIX: fire-and-forget. The success
      // screen already knows the swap's real output amount from the swap
      // result itself; re-fetching the on-chain balance display is a
      // background refresh, not a precondition for "done".
      (async () => {
        try {
          // No arithmetic: the balances are read from the chain at the block the
          // swap landed in (USDC pays the gas, the output is what the pool really
          // paid), so what shows here is what the explorer and the wallet show.
          const settled = await settleBalancesAfterSwap(walletAddress ?? '', result?.blockNumber)
          if (settled) {
            setTokenBals(b => ({ ...b, USDC: settled.USDC.after, EURC: settled.EURC.after, cirBTC: settled.CIRBTC.after }))
            // No amount from the receipt: show what actually arrived.
            if (!result?.amountOut && tokenOut.id !== 'USDC') {
              const k = tokenOut.id === 'cirBTC' ? 'CIRBTC' : tokenOut.id as TxToken
              const got = settled[k].after - settled[k].before
              if (got > 0) setAmountOut(String(got))
            }
          }
        } catch {}
      })()
      const elapsedMs = swapStartRef.current ? Date.now() - swapStartRef.current : 0
      setSwapElapsedSeconds((elapsedMs / 1000).toFixed(2))
      setStep('done')
      clearResumableOperation('swap')
    } catch (e: any) {
      const uncertain = !!e?.isUncertain
      // swap-proxy flags an outcome it can't be sure of (isUncertain); any
      // other error means the swap did not happen - one exact reason, shown
      // here and on the failed Activity row (lib/failure.ts).
      const { classifyFailure, classifyPreBroadcastFailure, recordFailure } = await import('@/lib/failure')
      const failure = uncertain ? classifyFailure(e) : classifyPreBroadcastFailure(e)
      const msg = failure.message
      // Uncertain outcomes (a confirmation-check/RPC failure after the
      // transaction may have already broadcast - see swap-proxy.js's
      // extractError) skip writing a 'failed' record entirely. Asserting
      // failure here would be actively wrong if the swap actually landed -
      // the server already made a best-effort defensive recording of the
      // real 'swap' row if it could find a txHash in the error, and
      // deposit-scan-all will pick up the real outcome regardless. Writing
      // a conflicting client-side 'failed' row on top of that only adds
      // confusion, not information.
      if (!uncertain) {
        const failedRec: SwapRecord = {
          id: String(Date.now()), tokenIn: tokenIn.id, tokenOut: tokenOut.id,
          amountIn, amountOut: '0', txHash: '', timestamp: Date.now(), status: 'failed',
        }
        addToHistory(failedRec, walletAddress)
        // Same fix as the success path above - loadHistory() is a no-op
        // stub that always returns [], so this used to wipe history to
        // empty on every genuine failure too, not just on success.
        setHistory(prev => [failedRec, ...prev])
        if (walletAddress && failure.definite) {
          void recordFailure({
            feature: 'swap', walletAddress, amount: parseFloat(amountIn) || 0, token: tokenIn.id, failure,
            metadata: { tokenIn: tokenIn.id, tokenOut: tokenOut.id, amountIn: parseFloat(amountIn) || 0, amountOut: 0 },
          })
        }
      }
      setIsUncertainFailure(uncertain)
      // The timing row keeps the underlying error too (Circle's / the
      // network's words), so a failed swap can be explained from Supabase -
      // the screen's message alone ("didn't go through") couldn't.
      const raw = typeof e?.rawError === 'string' && e.rawError ? e.rawError : (e?.message ?? '')
      if (raw && raw !== msg) rawSwapError.current = raw
      setError(msg); setStep('failed')
      // An uncertain outcome may still land: keep (or write) the recovery
      // marker for the swap that may be on its way - clearing it here let the
      // next open forget it. Only a definite failure clears it.
      if (uncertain) {
        const pendingHash = await import('@/lib/swapService').then(m => m.swapInFlightHash()).catch(() => null)
        if (pendingHash) saveResumableOperation('swap', pendingHash, { amountIn, amountOut: estimate?.estimatedOutput?.amount ?? '', tokenInId: tokenIn.id, tokenOutId: tokenOut.id, walletAddress })
      } else {
        clearResumableOperation('swap')
      }
    }
  }, [callProxy, onSwapProgress, tokenIn, tokenOut, amountIn, slippage, estimate, walletAddress])

  const handleConfirm = async () => {
    // One confirm, one swap: a double tap on Confirm Swap (or a repeated
    // keypad / biometric completion) ran this twice before the sheet closed,
    // starting two swaps. Released when this attempt ends without swapping,
    // or when the swap itself has finished (done / failed).
    if (confirmLockRef.current) return
    confirmLockRef.current = true
    try {
    const timer = startMoveTimer('swap', { route: `${tokenIn.id}>${tokenOut.id}`, chain: 'Arc_Testnet', token: tokenIn.id })
    if (storedPasscode) {
      if (passEntry.length < 6) { setPassError('Enter your 6-digit passcode'); return }
      prepareSigner(passEntry) // opens the wallet alongside the passcode check
      const { verifyPasscode } = await import('@/lib/security')
      if (!await verifyPasscode(passEntry, storedPasscode)) { setPassError('Incorrect passcode'); setPassEntry(''); return }
      timer.mark('passcode')
    }
    // Gas on Arc is always paid in native USDC, no matter which token is
    // being swapped - a EURC/cirBTC→USDC swap still needs leftover native
    // USDC to pay for it. `gasShortfall` (component scope, shared with the
    // Max button and the warning banner on the review screen) already
    // covers this using the real SDK gas figure when available, or the
    // transfer-based guess before that. This is the last line of defense
    // in case someone reaches the passcode sheet before the warning banner
    // caught it (e.g. balance changed after the review screen loaded).
    if (gasShortfall > 0) {
      setPassError(`Not enough USDC left for network gas. Need ~${trimTrailingZeros(gasNeeded.toFixed(4))} USDC for gas, would have ${trimTrailingZeros(usdcAfterSwap.toFixed(4))} USDC left.`)
      setPassEntry('')
      return
    }

    // Fees/quote are never (re-)calculated at this point. The quote was
    // already fetched - and kept fresh via polling - while the user was on
    // Review (see the Review-step effect above); whatever is in `estimate`
    // right now is what they saw and confirmed against. We execute against
    // that quote rather than firing another SDK call from the passcode
    // sheet.
    setPassEntry(''); setPassError(''); setShowPasscodeSheet(false)
    moveTimerRef.current = timer
    swapRunningRef.current = null
    await executeSwap()
    } finally {
      confirmLockRef.current = false
    }
  }

  // Half-turns of the ⇅ arrow: it turns 180° each flip, always the same
  // way, so the change of direction is visible.
  const [flipTurns, setFlipTurns] = useState(0)
  const flip = () => {
    const prev = tokenIn; setTokenIn(tokenOut); setTokenOut(prev)
    setAmountIn(''); setEstimate(null); setStep('idle')
    setFlipTurns(t => t + 1)
  }

  // Circle's swap fees are in their own tokens (EURC, cirBTC, USDC): shown
  // per token, never added up as dollars (0.00001 cirBTC is not "$0.00001").
  // Arc's network gas is a separate fee, in USDC. App Kit's swap estimate
  // no longer includes gas (no gasFees in 1.20), so - as for gasNeeded below -
  // it is Arc's live transfer fee scaled to a swap's gas.
  const swapFeeText = swapFeesText(estimate?.fees ?? [])
  const SWAP_GAS_MULTIPLIER = 12 // swap ≈ 150k-250k gas vs. 21k for a transfer
  const networkFee = estimate ? (estimate.gasFee > 0 ? estimate.gasFee : estimatedFee * SWAP_GAS_MULTIPLIER) : 0
  const networkFeeText = networkFee > 0 ? `~${trimTrailingZeros(networkFee.toFixed(4))} USDC` : '-'
  const isActive  = ['idle','estimating'].includes(step)
  // A valid amount whose quote is on its way (the 500ms typing debounce, or
  // the fetch itself): shown as loading, never as a grey "0" that then
  // turns into a spinner and back - and the rate line keeps its place.
  const validQuoteInput = parseFloat(amountIn || '0') > 0 && tokenIn.id !== tokenOut.id
  const quotePending = isActive && validQuoteInput && !estimate && !error && !!walletAddress
  const quoteLoading = step === 'estimating' || liveQuoteLoading || quotePending

  // Gas on Arc is always paid in native USDC, no matter which token is
  // being swapped - a EURC/cirBTC → USDC swap still needs leftover native
  // USDC to pay for it. Prefer the real SDK gas figure (estimate.gasFee)
  // once an estimate has loaded; fall back to a scaled transfer-fee guess
  // before that. Shared by the Max button, the pre-flight confirm check,
  // and the inline warning below so they never disagree with each other.
  const MIN_GAS_RESERVE = 0.02
  const gasNeeded = estimate && estimate.gasFee > 0
    ? Math.max(estimate.gasFee * 1.15, MIN_GAS_RESERVE)
    : Math.max(estimatedFee * SWAP_GAS_MULTIPLIER, MIN_GAS_RESERVE)
  const usdcAfterSwap = balance - (tokenIn.id === 'USDC' ? (parseFloat(amountIn) || 0) : 0)
  // Desktop quick amounts: a share of the fee-safe Max (USDC pays Arc's gas
  // out of this same balance, so Max holds back gasNeeded for it).
  const setSwapPart = (part: number) => {
    const maxSendable = Math.max(0, inBalance - (tokenIn.id === 'USDC' ? gasNeeded : 0))
    setAmountIn(parseFloat((maxSendable * part).toFixed(swapTokenDecimals(tokenIn.id))).toString())
    setEstimate(null)
  }
  const gasShortfall  = Math.max(0, gasNeeded - usdcAfterSwap)

  // The Swap CTA used to be the ONLY trigger for the first quote fetch, so
  // gating it on `estimate` existing would have deadlocked (nothing would
  // ever populate it). That's no longer true: the live-quote effects above
  // now reliably fetch a background quote as soon as a valid amount/pair is
  // set, on both mobile and desktop (see the debounce fix). So this can now
  // also require that live quote to have actually landed before enabling -
  // matching Multichain Claim's Confirm Amount gating -- instead of letting
  // someone tap Swap against a rate that hasn't shown up yet.
  // Which screen the swap is on, for the page-style push between them.
  const swapScreen = isActive ? 'form' : 'review'
  // The header's back arrow returns to the form from these (see the header).
  const backToForm = step === 'confirming' || (step === 'failed' && !isUncertainFailure)
  // Leaving the amount page closes the slippage panel (it only lives there).
  useEffect(() => { if (!isActive) setShowSettings(false) }, [isActive])
  const canReview = step === 'idle'
    && parseFloat(amountIn || '0') > 0
    && tokenIn.id !== tokenOut.id
    && parseFloat(amountIn) <= inBalance
    && gasShortfall <= 0
    && !!estimate
    && !liveQuoteLoading

  // Format balance for display depending on token
  // One format for both sides: stablecoins at 2 fixed decimals (rounded down,
  // so it never shows more than you hold), cirBTC up to 8; then the symbol.
  const fmtBal = (id: string, val: number) => id === 'cirBTC'
    ? `${trimTrailingZeros(val.toFixed(8))} cirBTC`
    : `${(Math.floor(val * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${id}`


  // Held in a variable (not returned directly) so the exact same JSX renders
  // either as the whole page (mobile) or as the left column of the desktop
  // 2-column layout below - never duplicated.
  const flow = (
    // Desktop: no `overflow-hidden`/inner `overflow-y-auto` split here - this
    // whole flow already sits inside a single scrolling column (the desktop
    // 2-column wrapper below), so the mobile sticky-header-over-clipped-body
    // trick would just clip tall content (Review/Progress/Done screens) with
    // no way to reach what's below the fold. Mobile keeps that trick
    // unchanged (its ancestor chain provides the bounded height it needs).
    <div className={isDesktop ? "flex flex-col" : "flex-1 flex flex-col overflow-hidden"} style={{ background:'var(--bg)' }}>

      {/* Header - on desktop, the Done step swaps this for a compact
          centered "Success" header (same padding/size as
          MultichainClaimPage's own done-step header) instead of the full
          Swap/settings header, so its height matches DesktopHistoryPanel's
          own header row and the two columns' content starts at the same
          Y instead of Swap's taller header pushing it down further. */}
      {/* Success screen supplies its own back+title header inside the hero
          card (matching PaySendPage's completed-payment screen), so the
          normal Swap header is skipped entirely once a swap has landed. */}
      {(step !== 'done' || successPhase === 'flash' || !heroCheckEl) && (
        <div className={cn("header-row flex-shrink-0 justify-between px-5 pt-header pb-header", !isDesktop && "sticky top-0 z-20 mp-glass-header")}
          style={isDesktop ? { background:'color-mix(in srgb, var(--bg) 95%, transparent)', backdropFilter:'blur(12px)', WebkitBackdropFilter:'blur(12px)', borderBottom:'1px solid color-mix(in srgb, var(--text-primary) 5%, transparent)' } : undefined}>
          <div className="flex items-center gap-3">
            {!isDesktop && (
              // Review / a definite failure: back to the swap form (pushes back
              // like the in-page Back button) instead of leaving Swap. An
              // uncertain failure keeps Home - that screen leads with Check
              // Activity, not a retry. While swapping, Home raises Stay / Leave.
              <button onClick={() => backToForm
                  ? (setStep('idle'), setError(''), setQuoteChangedNotice(''))
                  // Back where Swap was opened from (Balance, an asset page...),
                  // like the phone's Back; Home only when opened directly.
                  : (window.history.state?.idx ?? 0) > 0 ? navigate(-1) : navigate('/')}
                aria-label={backToForm ? 'Back to swap' : 'Back'}
                className="back-btn">
                <ArrowLeft className="w-5 h-5 text-text-primary"/>
              </button>
            )}
            <h1 className="text-xl font-bold text-text-primary">Swap</h1>
          </div>
          {/* Slippage settings: amount page only (not on review, swapping or the result).
              Fades with the page change instead of popping out. Its 36px
              slot stays in every step: the header was 8px shorter without
              it, so Review's whole content jumped up mid-slide when the
              button finished fading. */}
          <div className="w-9 h-9 flex-shrink-0">
          <AnimatePresence initial={false}>
          {isActive && (
          <motion.button key="slippage" onClick={() => setShowSettings(s => !s)} aria-label="Slippage settings"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={MOBILE_TAB_FADE_TRANSITION}
            className="mp-hit mp-hit-sm w-9 h-9 rounded-2xl flex items-center justify-center active:scale-95"
            style={showSettings ? { background:'var(--brand)' } : { background:'var(--surface)', border:'1px solid color-mix(in srgb, var(--text-primary) 6%, transparent)' }}>
            <Settings className="w-4 h-4 text-text-secondary"/>
          </motion.button>
          )}
          </AnimatePresence>
          </div>
        </div>
      )}

      {/* Scrollable content (desktop: plain - the ancestor column scrolls) */}
      <div className={isDesktop ? undefined : "flex-1 overflow-y-auto"}>
      {/* Swap form ⇄ Review push like pages (Review, swapping and the
          success flash are one screen). */}
      {/* Phone: form ⇄ Review push like pages. Desktop: ScreenPush's quick
          fade in place (Review → swapping → success stay one screen, so the
          success flash is untouched). */}
      <ScreenPush screenKey={swapScreen} back={swapScreen === 'form'} style={isDesktop ? undefined : { minHeight: '100%' }}>
      {/* Phone success: this column fills the screen so the receipt card can
          sit in the middle with equal space above and below. */}
      {/* Glides up with the number pad on short phones so "You pay" stays in
          view above it (useKeypadLift; the pad is portalled, so this
          transform doesn't move it). */}
      <motion.div animate={{ y: -keypadLift }} initial={false} transition={KEYPAD_SPRING}
        className={cn("px-4 pt-4 pb-8 space-y-3", !isDesktop && step === 'done' && successPhase === 'collapsed' && "flex-1 flex flex-col")}>

        {/* Settings panel */}
        {/* Closing it on the form animates; leaving the form (Swap → Review)
            removes it at once, so it doesn't collapse inside the Review
            screen that is sliding in. */}
        <AnimatePresence custom={isActive}>
        {showSettings && isActive && (
          <motion.div key="set" initial={{ height:0, opacity:0 }} animate={{ height:'auto', opacity:1 }} transition={MOBILE_TAB_FADE_TRANSITION}
            variants={{ leave: (stillOnForm: boolean) => stillOnForm ? { height: 0, opacity: 0 } : { opacity: 0, transition: { duration: 0 } } }}
            exit="leave" className="overflow-hidden">
            <div className="p-4 rounded-2xl space-y-3" style={{ background:'var(--surface)', border:'1px solid color-mix(in srgb, var(--brand) 20%, transparent)' }}>
              <p className="text-xs font-semibold text-text-secondary">Slippage Tolerance</p>
              <div className="flex gap-2">
                {[100,300,500].map(b => (
                  <button key={b} onClick={() => setSlippage(b)}
                    className="flex-1 py-2.5 rounded-xl text-sm font-bold transition"
                    style={{ background: slippage===b ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 5%, transparent)', color: slippage===b ? '#fff' : 'var(--text-secondary)' }}>
                    {b/100}%
                  </button>
                ))}
              </div>
            </div>
          </motion.div>
        )}
        </AnimatePresence>

        {/* Swap card */}
        {/* Testnet liquidity notice */}
        {isActive && (
        <div className="flex items-start gap-2 rounded-xl px-3 py-2"
          style={{ background: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 20%, transparent)' }}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0, marginTop: 1 }}>
            <circle cx="8" cy="8" r="7" stroke="var(--warning)" strokeWidth="1.4"/>
            <path d="M8 5v4M8 11v.5" stroke="var(--warning)" strokeWidth="1.4" strokeLinecap="round"/>
          </svg>
          <p className="text-[11px] leading-snug" style={{ color: 'var(--warning-text)' }}>
            Arc swap liquidity can be unstable. If you get "No route available", try a smaller amount or wait a few minutes.
          </p>
        </div>
        )}
        {isActive && (
        <div style={{ position: 'relative' }}>
          {/* You pay - the amount field rings while the number pad is open */}
          <div ref={amountBoxRef} className="rounded-3xl" style={{
            padding: '16px 18px 14px', background: 'var(--surface)',
            border: '1px solid var(--soft-edge)', boxShadow: 'var(--card-soft)',
          }}>
            <div className="flex items-center justify-between">
              <p className="text-[13px] text-text-secondary">You pay</p>
              <p className="text-[13px]" style={{ color: parseFloat(amountIn || '0') > inBalance ? 'var(--danger-text)' : 'var(--text-secondary)', fontWeight: parseFloat(amountIn || '0') > inBalance ? 600 : undefined }}>Balance {fmtBal(tokenIn.id, inBalance)}</p>
            </div>
            <div style={{ marginTop: 12 }}>
              <AmountField
                value={amountIn}
                // Typed (desktop) with the same decimals cap as the keypad
                // (the token's on-chain precision).
                onChange={raw => { setAmountIn(sanitizeAmountInput(raw, tokenDecimals(tokenIn.id))); setEstimate(null) }}
                symbol={swapTokenSymbolChar(tokenIn.id)}
                tokenPicker={
                  <div className="flex-shrink-0" style={{ position: 'relative', zIndex: pickerFor === 'in' ? 41 : undefined }}>
                    <button onClick={() => setPickerFor(v => v === 'in' ? null : 'in')} aria-expanded={pickerFor === 'in'}
                      className="w-full flex items-center gap-2 rounded-full active:opacity-70 transition-opacity"
                      style={{ height: 40, padding: '0 10px 0 6px', background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)' }}>
                      <TLogo t={tokenIn} size={26}/>
                      <span className="text-[15px] font-bold text-text-primary">{tokenIn.id}</span>
                      <ChevronDown className="w-3.5 h-3.5 text-text-secondary" style={{ transform: pickerFor === 'in' ? 'rotate(180deg)' : undefined, transition: 'transform 0.15s' }}/>
                    </button>
                    <AnimatePresence>
                      {pickerFor === 'in' && (
                        <TokenDropdown selected={tokenIn} exclude={tokenOut} onClose={() => setPickerFor(null)}
                          onSelect={t => { setTokenIn(t); setAmountIn(''); setEstimate(null) }} />
                      )}
                    </AnimatePresence>
                  </div>
                }
                // Mobile: the same field opens the number pad.
                onTap={isDesktop ? undefined : () => setShowAmountPad(true)}
                editing={showAmountPad && !isDesktop}
                invalid={parseFloat(amountIn || '0') > inBalance}
                ariaLabel={`Amount in ${tokenIn.id}`}
                // Same fee-safe ceiling as Max everywhere else: USDC pays
                // Arc's native gas out of this same balance, so the parts
                // hold back gasNeeded for it.
                quick={inBalance > 0 ? ([['25%', 0.25], ['50%', 0.5], ['75%', 0.75]] as const).map(([label, part]) => ({ label, onClick: () => setSwapPart(part) })) : []}
                onMax={inBalance > 0 ? () => setSwapPart(1) : undefined}
              />
            </div>
            {!isDesktop && (
              <AmountKeypad
                // The amount field above has its own quick amounts and Max.
                showMax={false}
                open={showAmountPad}
                value={amountIn}
                onChange={v => { setAmountIn(v); setEstimate(null) }}
                balance={inBalance}
                token={tokenIn.id}
                onClose={() => setShowAmountPad(false)}
                onDone={() => setShowAmountPad(false)}
                // Arc's native gas token is USDC, so a USDC→X swap pays gas
                // out of the same balance being swapped - hold back enough
                // to cover it so the swap tx doesn't fail for lack of gas.
                // Other tokenIn options aren't the native gas token, so Max
                // fills in the full balance. Same `gasNeeded` figure the
                // pre-flight check and warning banner below already use.
                feeReserve={tokenIn.id === 'USDC' ? gasNeeded : 0}
                // Shown in the keypad while it's open (the banner below takes
                // over once it's closed).
                error={parseFloat(amountIn || '0') > inBalance ? `Insufficient ${tokenIn.id} balance` : undefined}
              />
            )}
          </div>

          {/* Swap direction - sits over the gap between the two cards */}
          <div style={{ position: 'relative', height: 6 }}>
            {/* Centred by a wrapper: the button's own transform is free for the
                press scale (an inline translate here used to cancel it). */}
            <div style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)', zIndex: 1 }}>
            <button onClick={flip} aria-label="Swap direction"
              className="mp-press"
              style={{
                width: 44, height: 44, borderRadius: 14, background: 'var(--surface)', border: '4px solid var(--bg)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
              <ArrowUpDown className="w-4 h-4" style={{ color: 'var(--brand-text)', transform: `rotate(${flipTurns * 180}deg)`, transition: 'transform 250ms var(--ease-out)' }}/>
            </button>
            </div>
          </div>

          {/* You receive */}
          <div className="rounded-3xl" style={{ padding: '16px 18px', background: 'var(--tile-mint)', border: 'none' }}>
            <div className="flex items-center justify-between">
              <p className="text-[13px] text-text-secondary">You receive</p>
              <p className="text-[13px] text-text-secondary">Balance {fmtBal(tokenOut.id, outBalance)}</p>
            </div>
            <div className="flex items-center justify-between gap-3" style={{ marginTop: 12 }}>
              <div className="min-w-0 flex items-center" style={{ height: 44 }}>
                {quoteLoading
                  ? <RefreshCw className="w-5 h-5 text-[var(--brand)] animate-spin"/>
                  : estimate
                  ? <span className="font-extrabold" style={{ fontSize: amountFontSize(estimate.estimatedOutput.amount, 40), lineHeight: 1, letterSpacing: '-1px', color: 'var(--brand-text)' }}>
                      {trimTrailingZeros(parseFloat(estimate.estimatedOutput.amount).toFixed(swapTokenDecimals(tokenOut.id)))}
                    </span>
                  : <span className="font-extrabold" style={{ fontSize: 40, lineHeight: 1, letterSpacing: '-1px', color: 'var(--text-muted)' }}>0.00</span>
                }
              </div>
              <div className="flex-shrink-0" style={{ position: 'relative', zIndex: pickerFor === 'out' ? 41 : undefined }}>
                <button onClick={() => setPickerFor(v => v === 'out' ? null : 'out')} aria-expanded={pickerFor === 'out'}
                  className="w-full flex items-center gap-2 rounded-full active:opacity-70 transition-opacity"
                  style={{ height: 40, padding: '0 10px 0 6px', background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)' }}>
                  <TLogo t={tokenOut} size={26}/>
                  <span className="text-[15px] font-bold text-text-primary">{tokenOut.id}</span>
                  <ChevronDown className="w-3.5 h-3.5 text-text-secondary" style={{ transform: pickerFor === 'out' ? 'rotate(180deg)' : undefined, transition: 'transform 0.15s' }}/>
                </button>
                <AnimatePresence>
                  {pickerFor === 'out' && (
                    <TokenDropdown selected={tokenOut} exclude={tokenIn} onClose={() => setPickerFor(null)}
                      onSelect={t => { setTokenOut(t); setEstimate(null) }} />
                  )}
                </AnimatePresence>
              </div>
            </div>
            {estimate && !quoteLoading && (
              <p className="text-[13px]" style={{ marginTop: 12, color: 'var(--text-muted)' }}>
                {swapTokenSymbolChar(tokenOut.id)}{formatAmount(parseFloat(estimate.estimatedOutput.amount), swapTokenDecimals(tokenOut.id))}
              </p>
            )}
          </div>
        </div>
        )}

        {/* Rate and fee, one quiet line under the cards */}
        {isActive && (estimate || quoteLoading) && (
          <div className="flex items-center justify-between text-[13px]" style={{ padding: '0 6px', color: 'var(--text-secondary)', minHeight: 20 }}>
            {estimate && !quoteLoading ? (
              <>
                <span>
                  1 {tokenIn.id} = {trimTrailingZeros((parseFloat(estimate.estimatedOutput.amount)/parseFloat(amountIn)).toFixed(
                    tokenOut.id === 'cirBTC' ? 8 : 4
                  ))} {tokenOut.id}
                </span>
                <span>Fee {swapFeeText}</span>
              </>
            ) : (
              // Same line, placeholder bars, while the quote loads.
              <>
                <span aria-hidden className="mp-skel" style={{ width: 130, height: 12, borderRadius: 6, background: 'color-mix(in srgb, var(--text-primary) 10%, transparent)' }} />
                <span aria-hidden className="mp-skel" style={{ width: 70, height: 12, borderRadius: 6, background: 'color-mix(in srgb, var(--text-primary) 10%, transparent)' }} />
              </>
            )}
          </div>
        )}
        {/* A large swap that moves the price: said before Review, not only on it. */}
        {isActive && estimate && !quoteLoading && impactBps != null && impactBps >= HIGH_IMPACT_BPS && (
          <p className="text-[13px]" style={{ padding: '0 6px', marginTop: 4, color: 'var(--warning-text)' }}>
            Price impact {formatImpact(impactBps)}: this amount gets a worse rate than a small swap. A smaller amount may get a better one.
          </p>
        )}

        {/* Error */}
        {/* (The failed screen shows the reason itself.) */}
        {error && !['confirming','swapping','failed'].includes(step) && (
          <div className="rounded-2xl p-3.5 space-y-1.5"
            style={{ background: 'color-mix(in srgb, var(--danger) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--danger) 20%, transparent)' }}>
            {/* BUG FIX: a raw error message can be one long, space-free
                string (e.g. a hex revert payload) with no natural word
                boundaries -- without wordBreak this overflowed straight
                past the box edge on both mobile and desktop instead of
                wrapping. */}
            <p className="text-sm font-semibold text-danger" style={{ wordBreak: 'break-word', overflowWrap: 'break-word' }}>{error}</p>
            {(error.toLowerCase().includes('route') || error.toLowerCase().includes('liquidity') || error.toLowerCase().includes('testnet')) && (
              <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                Arc pool liquidity is shared and can run low. Try a smaller amount, wait a minute, or check back later.
              </p>
            )}
          </div>
        )}

        {/* Pre-flight balance/gas warning - same figures canReview checks,
            surfaced here so a disabled Swap button isn't a mystery. Uses
            only the static gas-reserve fallback (gasNeeded), since no live
            quote is fetched until Swap is actually tapped. */}
        {step === 'idle' && !error && parseFloat(amountIn || '0') > 0 && (
          parseFloat(amountIn) > inBalance ? (
            <div className="rounded-2xl p-3.5" style={{ background: 'color-mix(in srgb, var(--danger) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--danger) 20%, transparent)' }}>
              <p className="text-sm font-semibold text-danger">Insufficient {tokenIn.id} balance</p>
            </div>
          ) : gasShortfall > 0 ? (
            <div className="rounded-2xl p-3.5" style={{ background: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)' }}>
              <p className="text-xs" style={{ color: 'var(--warning-text)' }}>
                Insufficient USDC to cover network gas. This swap needs ~{trimTrailingZeros(gasNeeded.toFixed(4))} USDC for gas, but only {trimTrailingZeros(usdcAfterSwap.toFixed(4))} USDC would be left.
              </p>
            </div>
          ) : null
        )}

        {/* Confirm sheet - also hosts the progress checklist once the passcode is
            entered, so "Review Swap" stays the one screen from confirm through
            completion instead of jumping to a separate swapping screen. */}
        {/* No AnimatePresence here: this has no exit animation, and being
            kept for an extra frame while the receipt mounted showed the
            progress screen above the receipt for a frame. */}
        {/* Stays up under the success flash (until the receipt takes over),
            so the flash never grows over an empty screen. */}
        {(step === 'confirming' || step === 'swapping' || (step === 'done' && (successPhase === 'flash' || !heroCheckEl))) && (
          <motion.div key="conf" initial={false} data-leave-guard={step === 'swapping' ? '' : undefined}
            className="space-y-3" style={{ position: 'relative', overflow: 'clip', borderRadius: 24, padding: 2 }}>

            <p className="text-center text-sm font-bold text-text-primary" style={{ position: 'relative' }}>
              {step === 'confirming' ? 'Review swap' : 'Swapping…'}
            </p>

            {/* Quote-changed notice - shown briefly when the background poll
                that keeps this screen's quote fresh (while Review is open,
                before the passcode sheet) detects the fee/rate moved. The
                numbers above already reflect the new quote; this is just a
                heads-up why. Auto-clears on its own. */}
            {quoteChangedNotice && step === 'confirming' && (
              <div className="rounded-xl px-3.5 py-2.5 text-xs font-medium text-center" style={{ position: 'relative', background:'color-mix(in srgb, var(--warning) 12%, transparent)', border:'1px solid color-mix(in srgb, var(--warning) 30%, transparent)', color:'var(--warning-text)' }}>
                {quoteChangedNotice}
              </div>
            )}

            {step === 'confirming' ? (
              /* Review: the two amounts large and stacked, the guaranteed
                 minimum spelled out, then one list of details. */
              <>
                <div className="flex flex-col items-center" style={{ position: 'relative', gap: 6, paddingTop: 8 }}>
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>You pay</p>
                  <div className="flex items-center" style={{ gap: 10 }}>
                    <TLogo t={tokenIn} size={30}/>
                    <span className="font-extrabold text-text-primary" style={{ fontSize: amountFontSize(amountIn, 36), letterSpacing: '-0.8px', lineHeight: 1.1 }}>
                      {trimTrailingZeros(parseFloat(amountIn).toFixed(swapTokenDecimals(tokenIn.id)))} {tokenIn.id}
                    </span>
                  </div>
                  <div className="flex items-center justify-center" aria-hidden="true"
                    style={{ width: 38, height: 38, borderRadius: '50%', border: '1px solid var(--border)', margin: '8px 0', color: 'var(--brand-text)' }}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="5 12 12 19 19 12"/></svg>
                  </div>
                  <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>You receive about</p>
                  <div className="flex items-center" style={{ gap: 10 }}>
                    <TLogo t={tokenOut} size={30}/>
                    <span className="font-extrabold" style={{ fontSize: amountFontSize(estimate?.estimatedOutput?.amount ?? '', 36), letterSpacing: '-0.8px', lineHeight: 1.1, color: 'var(--brand-text)' }}>
                      {trimTrailingZeros(parseFloat(estimate?.estimatedOutput?.amount ?? '0').toFixed(swapTokenDecimals(tokenOut.id)))} {tokenOut.id}
                    </span>
                  </div>
                  {parseFloat(estimate?.stopLimit?.amount ?? '0') > 0 && (
                    <p className="text-[13px] text-center" style={{ color: 'var(--text-secondary)', marginTop: 4 }}>
                      At least <strong className="font-semibold text-text-primary">{trimTrailingZeros(parseFloat(estimate!.stopLimit.amount).toFixed(swapTokenDecimals(tokenOut.id)))} {tokenOut.id}</strong>, or the swap is cancelled
                    </p>
                  )}
                </div>

                <div className="rounded-2xl" style={{ position: 'relative', marginTop: 20, padding: '4px 16px', background: 'var(--surface)', border: '1px solid var(--border)' }}>
                  {[
                    ['Rate', `1 ${tokenIn.id} = ${estimate ? trimTrailingZeros((parseFloat(estimate.estimatedOutput.amount)/parseFloat(amountIn)).toFixed(tokenOut.id === 'cirBTC' ? 8 : 4)) : '-'} ${tokenOut.id}`],
                    ...(impactBps != null ? [['Price impact', formatImpact(impactBps)]] : []),
                    ['Swap fee', swapFeeText],
                    ['Network fee', networkFeeText],
                    ['Network', 'Arc'],
                    ['Routed by', 'LiFi (third party)'],
                  ].map(([l, v], i, rows) => (
                    <div key={l} className="flex justify-between items-center" style={{ padding: '12px 0', borderBottom: i < rows.length - 1 ? '1px solid var(--border)' : 'none' }}>
                      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>{l}</span>
                      <span className="text-sm font-semibold" style={{ color: l === 'Price impact' && (impactBps ?? 0) >= HIGH_IMPACT_BPS ? 'var(--warning-text)' : 'var(--text-primary)' }}>{v}</span>
                    </div>
                  ))}
                </div>
                {/* Circle's swap-tokens skill: swaps go through a third-party
                    aggregator (currently LiFi) - say so before the swap. */}
                <p className="text-[11px] text-center" style={{ color: 'var(--text-secondary)', marginTop: 10, lineHeight: 1.4 }}>
                  Circle routes this swap through LiFi, a third-party aggregator (it may change by route); LiFi's terms apply.
                </p>
              </>
            ) : (
            /* Processing hero - the Review amounts stay put (nothing jumps on
               Confirm); a live pill and a shimmering receive amount say it's
               running. The checklist below carries the per-step detail. */
            <SwapProcessingHero step={step} tokenIn={tokenIn} tokenOut={tokenOut}
              amountIn={amountIn} amountOut={estimate?.estimatedOutput?.amount ?? '0'}
              minOut={estimate?.stopLimit?.amount ?? '0'}/>
            )}

            {step === 'confirming' && gasShortfall > 0 && (
              // Same shortfall the Max button and the passcode-time check
              // use - surfaced here too, before the passcode sheet even
              // opens, since a EURC/cirBTC→USDC swap still needs native
              // USDC left for gas and that's easy to miss if you're only
              // watching the EURC/cirBTC balance.
              <div className="rounded-2xl px-4 py-3 flex items-start gap-2.5" style={{ position: 'relative', background: 'color-mix(in srgb, var(--warning) 8%, transparent)', border: '1px solid color-mix(in srgb, var(--warning) 30%, transparent)' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--warning)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: 1 }}>
                  <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
                <p className="text-xs" style={{ color: 'var(--warning-text)' }}>
                  Insufficient USDC to cover network gas. This swap needs ~{trimTrailingZeros(gasNeeded.toFixed(4))} USDC for gas, but only {trimTrailingZeros(usdcAfterSwap.toFixed(4))} USDC would be left.
                </p>
              </div>
            )}

            {step === 'confirming' ? (
              /* Confirm (full width), then a quiet way back to edit */
              <div className="flex flex-col items-stretch" style={{ position: 'relative', gap: 6, paddingTop: 12, ...(stickyCta ? STICKY_CTA : {}) }}>
                <button onClick={() => { setQuoteChangedNotice(''); setPassEntry(''); setPassError(''); setShowPasscodeSheet(true) }}
                  disabled={gasShortfall > 0 || !estimate}
                  className="w-full rounded-2xl text-base font-bold active:scale-[0.98] transition-transform disabled:opacity-40 disabled:active:scale-100"
                  style={{ height: 56, background: 'var(--brand)', color: '#fff', border: 'none' }}>
                  Confirm swap
                </button>
                <button onClick={() => { setStep('idle'); setError(''); setQuoteChangedNotice('') }}
                  className="w-full text-sm font-semibold active:opacity-70"
                  style={{ height: 44, color: 'var(--text-secondary)' }}>
                  Edit swap
                </button>
              </div>
            ) : (
              /* Progress checklist - shown in place of the buttons once the
                 passcode has been confirmed and the swap is executing */
              <>
                <p className="text-xs font-semibold px-1" style={{ color:'var(--text-secondary)', letterSpacing:'0.06em', textTransform:'uppercase', position: 'relative' }}>Progress</p>
                <SwapChecklist step={step} error={error} txHash={txHash} progress={swapProgress}/>
              </>
            )}
          </motion.div>
        )}

        {/* ─── Full-screen success takeover - identical mechanic to
            PaySendPage's completed-payment screen: the whole screen flashes
            brand color with a big checkmark + "Swapped Successfully",
            holds briefly, then that panel shrinks away while the
            traveling checkmark bridges into the detailed hero card that
            fades in underneath. ─────────────────────────────────────── */}
        {step === 'done' && (successPhase === 'flash' || !heroCheckEl) && (
  <SuccessFlash title="Swapped Successfully" checkRef={flashCheckRef} viaBiometric={paidViaBiometric} circleReady={flashCircleReady} onCircleReady={() => setFlashCircleReady(true)} rect={isDesktop ? flashColumnRect : null} radius={20} />
)}

        {travelRect && !travelDone && (
          <TravelingCheckmark from={travelRect.from} to={travelRect.to} toStroke="var(--success)" />
        )}

        <AnimatePresence>
        {step === 'done' && successPhase === 'collapsed' && (() => {
          const timeLabel = new Date().toLocaleString('en-US', {
            month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
          })
          const inNum = parseFloat(amountIn), outNum = parseFloat(amountOut || '0')
          const fmtIn  = `${trimTrailingZeros(inNum.toFixed(swapTokenDecimals(tokenIn.id)))} ${tokenIn.id}`
          const fmtOut = `${trimTrailingZeros(outNum.toFixed(swapTokenDecimals(tokenOut.id)))} ${tokenOut.id}`
          return (
          <motion.div key="done" initial={false} style={isDesktop ? { margin: '-16px -16px 0' } : { margin: '-16px -16px -32px', flex: 1, display: 'flex', flexDirection: 'column' }}>
            <SuccessReceipt promo="swap" page={{ title: 'Swap successful', gift: <ScratchGift />, noShare: true, chip: 'Swapped',
              hero: { amount: <ReceiptAmount value={`+${trimTrailingZeros(outNum.toFixed(swapTokenDecimals(tokenOut.id)))}`} unit={tokenOut.id} />, line: `Swapped from ${fmtIn} on Arc` } }}
              style={isDesktop ? undefined : { height: 'auto', flex: 1 }}
              title="Swap Successful!"
              subtitle={<>{tokenIn.id} → {tokenOut.id} on Arc</>}
              pill={`Completed in ${swapElapsedSeconds} seconds`}
              rows={[
                { label: 'You Paid', value: fmtIn },
                { label: 'You Received', value: fmtOut, positive: true },
                ...(txHash ? [{ label: 'Transaction Hash', value: `${txHash.slice(0, 6)}…${txHash.slice(-4)}`, onCopy: copySwapHash, copied: hashCopied }] : []),
                { label: 'Time', value: timeLabel },
              ]}
              detailRows={[
                ...(inNum > 0 && outNum > 0 ? [{ label: 'Rate', value: `1 ${tokenIn.id} = ${trimTrailingZeros((outNum / inNum).toFixed(4))} ${tokenOut.id}` }] : []),
                { label: 'Swap fee', value: swapFeeText },
                { label: 'Network', value: 'Arc' },
              ]}
              fullHash={txHash || undefined}
              links={txHash ? [{ title: 'View on ArcScan', explorer: 'ArcScan', hash: txHash, href: `${ARC_EXPLORER}/tx/${txHash}` }] : undefined}
              // Desktop: back to a fresh swap here, beside the updated Recent
              // History (like Transfer / Bring); phone: Home.
              onPrimary={isDesktop ? () => { setStep('idle'); setAmountIn(''); setEstimate(null); setError(''); setTxHash('') } : () => navigate('/')}
              checkRef={heroCheckCallback}
              revealed={travelDone}
              checkContent={paidViaBiometric && travelDone
                ? <FlashAuthIcon key="landing-toggle" viaBiometric loop size={34} color="var(--success)" />
                : undefined}
            />
          </motion.div>
          )
        })()}
        </AnimatePresence>

        {/* Failed */}
        <AnimatePresence>
        {step === 'failed' && (
          <div style={{ margin: '0 -20px' }}>
            <TransactionComplete
              status="failed"
              title={isUncertainFailure ? "Couldn't Confirm Swap" : 'Swap Failed'}
              subtitle={isUncertainFailure
                ? "We couldn't confirm this finished, but it may have already gone through."
                : (error || 'Something went wrong')}
              rows={[
                { label: 'From',    value: `${trimTrailingZeros(parseFloat(amountIn).toFixed(swapTokenDecimals(tokenIn.id)))} ${tokenIn.id}` },
                { label: 'To',      value: tokenOut.id },
                { label: 'Reason',  value: isUncertainFailure ? 'Could not confirm result'
                    : error?.includes('price moved') ? 'Price moved below your minimum'
                    : error?.includes('route') || error?.includes('liquidity') ? 'No liquidity on Arc' : 'Transaction failed', color: 'var(--danger-text)' },
                ...(isUncertainFailure
                  ? [{ label: 'Before retrying', value: 'Check your balance or Activity first', color: 'var(--warning-text)' }]
                  : error?.includes('price moved')
                  ? [{ label: 'Fix', value: 'Get a new quote and try again', color: 'var(--warning-text)' }]
                  : error?.toLowerCase().includes('route') || error?.toLowerCase().includes('liquidity')
                  ? [{ label: 'Fix', value: 'Try smaller amount or wait a few minutes', color: 'var(--warning-text)' }]
                  : []),
              ]}
              primaryLabel={isUncertainFailure ? 'Check Activity' : 'Try Again'}
              primaryAction={isUncertainFailure ? () => navigate('/activity') : () => { setStep('idle'); setError('') }}
              secondaryLabel={isUncertainFailure ? 'Try Again Anyway' : 'Back to Home'}
              secondaryAction={isUncertainFailure ? () => { setStep('idle'); setError(''); setIsUncertainFailure(false) } : () => navigate('/')}
            />
          </div>
        )}
        </AnimatePresence>

        {/* CTA */}
        {isActive && (
          // Desktop: pinned to the bottom of the scrolling column so it stays
          // in view on a short window.
          <div style={stickyCta ? STICKY_CTA : undefined}>
          <motion.button whileTap={{ scale:.98 }}
            onClick={() => { setPassEntry(''); setPassError(''); handleReview() }}
            disabled={!canReview}
            className="w-full py-4 rounded-2xl text-base font-bold disabled:opacity-35 transition-opacity"
            style={{ background: 'var(--brand)', color: '#fff', border: 'none' }}>
            {quoteLoading ? 'Getting quote...' : `Swap ${tokenIn.id} → ${tokenOut.id}`}
          </motion.button>
          </div>
        )}

        {/* ── Swap History ──────────────────────────────────────────────── */}
        {/* Desktop shows this in the always-visible right column instead
            (see the 2-column split below) - !isDesktop here just prevents
            it from ALSO rendering inline in the left column there. Mobile
            behavior (isActive-gated) is completely unchanged. */}
        {isActive && !isDesktop && (
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between px-1">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-text-secondary"/>
                <p className="text-sm font-semibold text-text-secondary">Recent Swaps</p>
              </div>
              {history.length > 0 && (
                <button onClick={() => navigate('/activity?filter=swap')}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 600, color: 'var(--brand-text)', padding: 0 }}>
                  See all
                </button>
              )}
            </div>

            {history.length === 0 && !historyLoaded ? (
              <SkeletonCards count={3} />
            ) : history.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 gap-3 rounded-2xl"
                style={{ background:'color-mix(in srgb, var(--text-primary) 2%, transparent)', border:'1px solid color-mix(in srgb, var(--text-primary) 5%, transparent)' }}>
                <div className="w-12 h-12 rounded-2xl flex items-center justify-center"
                  style={{ background:'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
                  <ArrowUpDown className="w-6 h-6 text-text-muted"/>
                </div>
                <p className="text-sm font-semibold text-text-secondary">No swaps yet</p>
                <p className="text-xs text-text-muted text-center px-8">Your completed swaps will appear here</p>
              </div>
            ) : (
              <div ref={swapRevealRef}>
                {history.slice(0, SWAP_RECENT).map(r => (
                  <SwapHistoryItem key={r.id} r={r} onOpen={() => { setHistFlashId(null); setHistDetail(r) }} flash={r.id === histFlashId}/>
                ))}
              </div>
            )}
          </div>
        )}

      </motion.div>
      </ScreenPush>
      </div>

      {/* Passcode step - opens on Swap tap, same page, no navigation. With no
          passcode set, a plain "Confirm Swap" button stands in for the keypad. */}
      <PinSheet
        // The wallet counts the approval and the swap against what's being swapped.
        walletConfirm={{ scope: spendScope([{ asset: tokenIn.id as 'USDC' | 'EURC' | 'cirBTC', amount: parseFloat(amountIn || '0') }]) }}
        open={showPasscodeSheet}
        onClose={() => { setShowPasscodeSheet(false); setPassEntry(''); setPassError('') }}
        id="sw-pass"
        title={isDesktop ? (storedPasscode ? 'Authorize Swap' : 'Confirm Swap') : 'Confirm swap'}
        subtitle={isDesktop ? `For ~${trimTrailingZeros(parseFloat(estimate?.estimatedOutput?.amount ?? '0').toFixed(swapTokenDecimals(tokenOut.id)))} ${tokenOut.id}`
          : `Swap ${trimTrailingZeros(parseFloat(amountIn || '0').toFixed(swapTokenDecimals(tokenIn.id)))} ${tokenIn.id} for ~${trimTrailingZeros(parseFloat(estimate?.estimatedOutput?.amount ?? '0').toFixed(swapTokenDecimals(tokenOut.id)))} ${tokenOut.id}`}
        amountLabel={`${trimTrailingZeros(parseFloat(amountIn || '0').toFixed(swapTokenDecimals(tokenIn.id)))} ${tokenIn.id}`}
        card={{
          label: 'Swapping', name: `${tokenIn.id} → ${tokenOut.id}`,
          detail: `Get ~${trimTrailingZeros(parseFloat(estimate?.estimatedOutput?.amount ?? '0').toFixed(swapTokenDecimals(tokenOut.id)))} ${tokenOut.id}`,
          amount: trimTrailingZeros(parseFloat(amountIn || '0').toFixed(swapTokenDecimals(tokenIn.id))), unit: tokenIn.id,
        }}
        bioVerb="Swap"
        anchor={desktopColumnRef.current}
        value={passEntry}
        onChange={v => { setPassEntry(v); setPassError('') }}
        error={passError || undefined}
        fallbackConfirm={storedPasscode ? undefined : { label: 'Confirm Swap', onConfirm: () => handleConfirm() }}
        onComplete={(_, viaBiometric) => { setPaidViaBiometric(!!viaBiometric); handleConfirm() }}
      />

      {/* History detail modal */}
      <AnimatePresence>
      {histDetail && (
        <HistoryDetail r={histDetail} onClose={() => { setHistFlashId(histDetail.id); setHistDetail(null) }}/>
      )}
      </AnimatePresence>
    </div>
  )

  if (!isDesktop) return flow

  // ── Desktop: flow (left) + Swap History (right), independently scrollable ──
  // Reuses the exact same `history` state/fetch and `SwapHistoryItem` row
  // component the mobile inline list already uses - just always visible
  // here (not gated to the idle/estimating step) and opens the same
  // `HistoryDetail` modal (rendered above, inside `flow`) on tap.
  // The shared 65/35 desktop layout (DesktopTwoColumn).
  return (
    <DesktopTwoColumn
      mainRef={desktopColumnRef}
      main={flow}
      side={
        <DesktopHistoryPanel title="Recent History" onViewAll={() => navigate('/activity?filter=swap')}>
          {history.length === 0 && !historyLoaded ? (
            <SkeletonCards count={3} />
          ) : history.length === 0 ? (
            <DesktopHistoryEmpty label="Your completed swaps will appear here" />
          ) : (
            history.slice(0, SWAP_RECENT).map(r => (
              <SwapHistoryItem key={r.id} r={r} onOpen={() => { setHistFlashId(null); setHistDetail(r) }} flash={r.id === histFlashId} inPanel />
            ))
          )}
        </DesktopHistoryPanel>
      }
    />
  )
}
