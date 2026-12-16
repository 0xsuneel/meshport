// src/features/multichain/MultichainRecoveryPage.tsx
// MAINNET FIX: ARC_CHAIN_KEY replaces all 'Arc_Testnet' literals so recovery
// works correctly on both testnet and mainnet deployments.
const ARC_CHAIN_KEY = (import.meta.env.VITE_NETWORK_ENV as string | undefined) === 'mainnet'
  ? 'Arc'
  : 'Arc_Testnet'
//
// One place to recover money stuck in a cross-chain move:
//   • CCTP claims into Arc   → re-queue MeshPort's relayer
//   • CCTP transfers out     → mint on the destination with your own wallet
//   • Expired attestations   → ask Circle to re-attest
//   • Unified Balance        → shows 7-day withdrawals (lib/ubFundRecovery.ts)
//                              and completes any that are ready; sends any
//                              Unified Balance left on other chains to Arc
// Every action checks the chain first, so a transfer that already arrived is
// simply marked completed - nothing can be minted twice.

import { getReadySigner } from '@/lib/paymentReadiness'
import { isSolanaAddress } from '@/lib/solana'
import { ArrowLeft } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '@/store'
import type { WalletAccount } from '@/wallet'
import {
  listRecoverable, inspectCctp, retryClaimRelay, requestReattest, selfMintTransfer,
  listPendingUbRecoveries, type RecoveryItem, type CctpDiagnosis,
} from '@/lib/cctpRecovery'
import { useLeaveGuard } from '@/lib/leaveGuard'
import { errorText } from '@/lib/errorText'

const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--soft-edge)', boxShadow: 'var(--soft-card)', borderRadius: 16, padding: 16 }
// How long Circle's hold on a failed delivery can last before the 7-day
// withdrawal of the on-chain balance is offered (it normally ends in hours).
const STUCK_HOLD_FALLBACK_MS = 6 * 60 * 60 * 1000
const btn: React.CSSProperties = { padding: '10px 14px', borderRadius: 12, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-primary)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }

const STATE_TEXT: Record<CctpDiagnosis['state'], string> = {
  already_minted: 'Funds already arrived - marked completed.',
  waiting_attestation: 'Circle has not attested this burn yet. It will finish on its own.',
  ready_relay: 'Ready - MeshPort can finish this on Arc (no gas needed).',
  ready_self_mint: 'Ready - MeshPort can finish the mint on the destination (no gas needed).',
  forwarder_only: "Only Circle's forwarder can finish this one. It usually completes on its own.",
  needs_reattest: 'The attestation expired. Request a new one, then check again.',
  no_message: 'Circle has no record of this burn.',
  unsupported_chain: 'This chain is not supported for recovery.',
  relay_queued: 'Queued - MeshPort will mint on Arc within a few minutes.',
  reattest_requested: 'New attestation requested. Check again in a few minutes.',
  reattest_failed: 'Could not request a new attestation. Try again later.',
  reattest_pending: 'Still processing - Circle is issuing a new attestation. Check again in a few minutes.',
}

function fmtEta(ms: number): string {
  const m = Math.max(1, Math.round(ms / 60000))
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60), r = m % 60
  if (h < 24) return r ? `${h} h ${r} min` : `${h} h`
  const d = Math.floor(h / 24), rh = h % 24
  return rh ? `${d} d ${rh} h` : `${d} d`
}

export function RecoveryPanel({ showHeader = false }: { showHeader?: boolean }) {
  const navigate = useNavigate()
  const walletAddress = useAuthStore(s => s.walletAddress)
  const [items, setItems] = useState<RecoveryItem[]>([])
  const [ub, setUb] = useState<Array<{ id: string; amount: number; readyAt: string }>>([])
  // What the Gateway contract says about the withdrawal (the real unlock).
  const [ubChain, setUbChain] = useState<import('@/lib/ubFundRecovery').UbWithdrawalStatus | null>(null)
  // Confirmed Unified Balance sitting on non-Arc chains (e.g. a UB claim left mid-way).
  const [ubHeld, setUbHeld] = useState<Array<{ chain: string; confirmed: number; pending: number }>>([])
  // Leftover fee dust per chain (each below UB_MIN_SWEEP). Shown only once it totals UB_DUST_CLAIM_MIN.
  const [ubDust, setUbDust] = useState<Array<{ chain: string; amount: number }>>([])
  // Failed UB transfers (Arc → other chain) still sitting in the Arc Unified Balance.
  const [ubStuck, setUbStuck] = useState<Array<import('@/lib/ubFundRecovery').UbStuckTransfer & { available: number; onChain: number }>>([])
  // Arc Unified Balance not reserved for a stuck transfer above - it's the
  // person's, and was never listed anywhere.
  const [ubArc, setUbArc] = useState(0)
  const [loading, setLoading] = useState(true)
  const everLoaded = useRef(false)
  if (!loading) everLoaded.current = true
  const [busy, setBusy] = useState<string | null>(null)
  // A recovery send is in flight: hold Back / sidebar until it returns.
  useLeaveGuard(busy !== null, 'Recovery')
  const [result, setResult] = useState<Record<string, { diag?: CctpDiagnosis; error?: string }>>({})

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await listRecoverable()
      setItems([...r.claims, ...r.transfers].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
      if (walletAddress) {
        let list = await listPendingUbRecoveries(walletAddress)
        if (list.length) {
          const { getUbWithdrawalStatus, reconcileUbWithdrawals } = await import('@/lib/ubFundRecovery')
          const st = await getUbWithdrawalStatus(walletAddress)
          // Already paid out on-chain → clear the stale card instead of
          // offering a "Complete" that can only fail.
          if (await reconcileUbWithdrawals(walletAddress, st)) list = await listPendingUbRecoveries(walletAddress)
          setUbChain(list.length ? st : null)
        } else setUbChain(null)
        setUb(list)
      }
      if (walletAddress) {
        try {
          const [{ AppKit }, { getUnifiedBalances, UB_MIN_SWEEP }] = await Promise.all([import('@circle-fin/app-kit'), import('@/lib/ubClaim')])
          const kit = new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
          const rows = await getUnifiedBalances(kit, walletAddress)
          // Dust (below UB_MIN_SWEEP per chain) isn't listed - moving it alone
          // costs a whole fee; the next Bring from that chain sends it along.
          setUbHeld(rows.filter(r => r.chain !== ARC_CHAIN_KEY && (r.confirmed >= UB_MIN_SWEEP || r.pending >= UB_MIN_SWEEP)))
          setUbDust([])
          // Stuck transfers draw on the Arc Unified Balance, oldest first.
          try {
            const { listUbStuckTransfers, getArcGatewayOnChainBalance } = await import('@/lib/ubFundRecovery')
            let arcLeft = rows.filter(r => r.chain === ARC_CHAIN_KEY).reduce((s, r) => s + r.confirmed, 0)
            const open = await listUbStuckTransfers(walletAddress)
            // What the contract itself holds - the 7-day withdrawal's limit,
            // which Circle's hold on a failed delivery doesn't lower.
            let chainLeft = open.length ? (await getArcGatewayOnChainBalance(walletAddress)) ?? 0 : 0
            // A transfer out of the Unified Balance is charged on Arc only some
            // time after it's delivered (field 1 Nov: delivered 14:48, charged
            // 15:04). Until then the contract still counts that money as
            // available - Circle's figure doesn't. Withdrawing the contract's
            // figure then took money owed to a delivered transfer (the 14:49
            // 7-day withdrawal), and the next transfer was refused. So after any
            // recent transfer out of Arc, only Circle's figure is offered.
            if (open.length && chainLeft > arcLeft) {
              const since = new Date(Date.now() - STUCK_HOLD_FALLBACK_MS).toISOString()
              const { supabase } = await import('@/lib/supabase')
              const { data: recent } = await supabase.from('activity').select('id')
                .eq('wallet_address', walletAddress.toLowerCase()).eq('activity_type', 'bridge')
                .eq('source_chain', ARC_CHAIN_KEY).gte('created_at', since).limit(1)
              // Unknown (query failed) counts as recent: never withdraw on a guess.
              if (!recent || recent.length) chainLeft = arcLeft
            }
            const stuck = open.map(t => {
              const available = Math.min(t.amount, arcLeft)
              arcLeft = Math.max(0, arcLeft - available)
              const onChain = Math.min(t.amount, chainLeft)
              chainLeft = Math.max(0, chainLeft - onChain)
              return { ...t, available, onChain }
            })
            // Keep every open stuck transfer visible. While Circle still holds
            // the amount for the failed delivery (its attestation, ~10 min),
            // the Arc balance reads low - show it, just without buttons.
            setUbStuck(stuck)
            setUbArc(arcLeft >= UB_MIN_SWEEP ? arcLeft : 0)
          } catch { setUbStuck([]); setUbArc(0) }
        } catch { setUbHeld([]); setUbDust([]); setUbStuck([]); setUbArc(0) }
      }
    } catch (e) {
      setResult(p => ({ ...p, _list: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setLoading(false)
  }, [walletAddress])

  useEffect(() => { void load() }, [load])

  const run = async (key: string, fn: () => Promise<CctpDiagnosis | { mintTxHash: string }>) => {
    setBusy(key)
    try {
      const r = await fn()
      const diag = 'mintTxHash' in r ? { state: 'already_minted' as const, destinationMintTxHash: r.mintTxHash } : r
      setResult(p => ({ ...p, [key]: { diag } }))
      if (diag.state === 'already_minted' || diag.state === 'relay_queued') setTimeout(() => { void load() }, 1500)
    } catch (e) {
      setResult(p => ({ ...p, [key]: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }

  const getSigner = async (): Promise<WalletAccount> => {
    const signer = await getReadySigner()
    if (!signer) throw new Error("Couldn't unlock your wallet on this device.")
    return signer
  }

  const completeUb = async () => {
    setBusy('ub')
    try {
      const { checkAndCompleteUBRecoveries } = await import('@/lib/ubFundRecovery')
      const r = await checkAndCompleteUBRecoveries({ walletAddress: walletAddress!, signer: await getSigner() })
      if (r.notReadyEtaMs != null) setResult(p => ({ ...p, ub: { error: `Not ready yet - Circle unlocks it on-chain in about ${fmtEta(r.notReadyEtaMs!)}.` } }))
      else if (r.error) setResult(p => ({ ...p, ub: { error: r.error } }))
      else if (r.completed > 0) setResult(p => ({ ...p, ub: {} }))
      await load()
    } catch (e) {
      setResult(p => ({ ...p, ub: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }

  const sendHeldToArc = async (chain: string, amount: number) => {
    const key = `ubheld:${chain}`
    setBusy(key)
    try {
      const [{ AppKit }, { createWalletAdapter }, { estimateUbClaimFee, finishHeldUbToArc }] = await Promise.all([
        import('@circle-fin/app-kit'), import('@/wallet'), import('@/lib/ubClaim'),
      ])
      const kit = new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
      const adapter = await createWalletAdapter({ account: await getSigner() })
      // Say what Circle's fee takes before anything moves.
      const fee = await estimateUbClaimFee({ kit, adapter, walletAddr: walletAddress!, fromChain: chain, amount })
      const name = chain.replace(/_(Sepolia|Testnet|Fuji|Amoy_Testnet)$/, '').replace(/_/g, ' ')
      if (fee.receiveAtLeast <= 0) throw new Error(`Circle's fee to move this out of ${name} (${fee.approx ? 'up to' : 'about'} ${fee.total.toFixed(2)} USDC) is more than ${amount.toFixed(2)} USDC. Use the 7-day withdrawal instead - it has no Circle fee.`)
      if (!window.confirm(`Send ${amount.toFixed(2)} USDC from ${name} to your Arc wallet?\n\nCircle's fee: ${fee.approx ? 'up to' : 'about'} ${fee.total.toFixed(4)} USDC\nYou receive: ${fee.approx ? '≈ ' : ''}${fee.receiveAtLeast.toFixed(4)} USDC\n\nThe 7-day withdrawal has no Circle fee.`)) { setBusy(null); return }
      const out = await finishHeldUbToArc({ kit, adapter, walletAddr: walletAddress!, chain, amount })
      setResult(p => ({ ...p, [key]: { diag: { state: 'already_minted', detail: out.serverId
        ? `Sending about ${out.received.toFixed(2)} USDC to Arc - it finishes by itself, you can leave this page.`
        : `${out.received.toFixed(2)} USDC sent to Arc` } } }))
      setTimeout(() => { void load() }, 1500)
    } catch (e) {
      setResult(p => ({ ...p, [key]: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }

  // Arc Unified Balance → Arc wallet: same chain, so no Circle transfer fee -
  // only Arc gas (paid in USDC) for the mint the wallet submits itself.
  const moveArcUb = async () => {
    const key = 'ubarc'
    setBusy(key)
    try {
      const [{ AppKit }, { createWalletAdapter }, { spendUnifiedTo, recordUbClaim }] = await Promise.all([
        import('@circle-fin/app-kit'), import('@/wallet'), import('@/lib/ubClaim'),
      ])
      const kit = new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
      const adapter = await createWalletAdapter({ account: await getSigner() })
      const out = await spendUnifiedTo({ kit, adapter, fromChain: ARC_CHAIN_KEY, amount: ubArc, toChain: ARC_CHAIN_KEY, recipient: walletAddress!, selfMint: true })
      // History: "Recovered via UB · Arc"
      await recordUbClaim({ walletAddr: walletAddress!, sdkChainId: ARC_CHAIN_KEY, received: out.received, claimedAmount: ubArc, arcTxHash: out.txHash, recovered: true })
      setResult(p => ({ ...p, [key]: { diag: { state: 'already_minted', detail: `${out.received.toFixed(2)} USDC moved to your Arc wallet` } } }))
      setTimeout(() => { void load() }, 1500)
    } catch (e) {
      setResult(p => ({ ...p, [key]: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }

  const claimDust = async () => {
    const key = 'ubdust'
    setBusy(key)
    try {
      const [{ AppKit }, { createWalletAdapter }, { spendDustToArc, recordUbClaim }] = await Promise.all([
        import('@circle-fin/app-kit'), import('@/wallet'), import('@/lib/ubClaim'),
      ])
      const kit = new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
      const adapter = await createWalletAdapter({ account: await getSigner() })
      const total = ubDust.reduce((s, d) => s + d.amount, 0)
      const out = await spendDustToArc({ kit, adapter, walletAddr: walletAddress!, dust: ubDust })
      // History: "Recovered via UB · Unified Balance"
      await recordUbClaim({ walletAddr: walletAddress!, sdkChainId: 'Unified_Balance', received: out.received, claimedAmount: total, arcTxHash: out.txHash, recovered: true })
      setResult(p => ({ ...p, [key]: { diag: { state: 'already_minted', detail: `${out.received.toFixed(2)} USDC sent to Arc` } } }))
      setTimeout(() => { void load() }, 1500)
    } catch (e) {
      setResult(p => ({ ...p, [key]: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }
  const dustTotal = ubDust.reduce((s, d) => s + d.amount, 0)

  // Trustless last resort: Circle's 7-day on-chain withdrawal. Needs nobody -
  // not MeshPort, not Circle's API - only the user's own wallet. Started only
  // when the user taps it; completes by itself on the next app open after 7 days.
  const withdrawTrustless = async (key: string, p: { chain: string; amount: number; label: string; replaceRowId?: string }) => {
    const where = p.chain === ARC_CHAIN_KEY ? 'your Arc wallet' : `your wallet on ${p.chain.replace(/_/g, ' ')}`
    if (!window.confirm(`Withdraw ${p.amount.toFixed(2)} USDC to ${where} without Circle's service?\n\nThis is an on-chain withdrawal only you can do. The funds are locked for 7 days, then return automatically. Use it only if sending normally keeps failing.`)) return
    setBusy(key)
    try {
      const { initiateUBRecovery } = await import('@/lib/ubFundRecovery')
      await initiateUBRecovery({
        walletAddress: walletAddress!, signer: await getSigner(), amount: p.amount.toFixed(6),
        destinationChainLabel: p.label, chain: p.chain, replaceRowId: p.replaceRowId, throwOnError: true,
      })
      setResult(r => ({ ...r, [key]: { diag: { state: 'already_minted', detail: `Withdrawal started - ${p.amount.toFixed(2)} USDC returns to ${where} in 7 days.` } } }))
      setTimeout(() => { void load() }, 1500)
    } catch (e) {
      setResult(r => ({ ...r, [key]: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }

  const resolveStuck = async (t: (typeof ubStuck)[number], mode: 'refund' | 'forward') => {
    const key = `ubstuck:${t.id}`
    // Which button: both are disabled while either runs, only this one says "Sending…".
    setBusy(`${key}:${mode}`)
    try {
      const { resolveUbStuckTransfer } = await import('@/lib/ubFundRecovery')
      const out = await resolveUbStuckTransfer({ walletAddress: walletAddress!, signer: await getSigner(), item: t, mode, available: t.available })
      const where = mode === 'refund' ? 'your Arc wallet' : `${t.destinationLabel}`
      setResult(p => ({ ...p, [key]: { diag: { state: 'already_minted', detail: `${out.received.toFixed(2)} USDC sent to ${where}` } } }))
      setTimeout(() => { void load() }, 1500)
    } catch (e) {
      setResult(p => ({ ...p, [key]: { error: errorText(e, 'Something went wrong - try again') } }))
    }
    setBusy(null)
  }

  const now = Date.now()
  // The contract decides; the saved date is only used if it couldn't be read.
  const ubReady = ubChain ? (ubChain.blocksLeft === 0 ? ub : []) : ub.filter(u => new Date(u.readyAt).getTime() <= now)
  const ubLabel = (u: { readyAt: string }) => ubChain
    ? (ubChain.blocksLeft === 0 ? 'ready to complete' : `ready in about ${fmtEta(ubChain.etaMs)}`)
    : (new Date(u.readyAt).getTime() <= now ? 'ready to complete' : `ready ${new Date(u.readyAt).toLocaleString()}`)

  return (
    // While a recovery runs this panel stays live; the rest of the app is held.
    <div data-leave-guard={busy !== null ? '' : undefined} style={showHeader
      ? { padding: 20, maxWidth: 640, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 12 }
      : { display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        {showHeader && <button onClick={() => navigate('/multichain')} className="back-btn" aria-label="Back"><ArrowLeft className="w-5 h-5 text-text-primary" /></button>}
        {showHeader
          ? <h1 style={{ fontSize: 20, fontWeight: 700, color: 'var(--text-primary)' }}>Recover funds</h1>
          : <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{loading ? 'Checking your moves…' : `${items.length + ub.length + ubHeld.length + ubStuck.length + (ubDust.length ? 1 : 0) + (ubArc > 0 ? 1 : 0)} to review`}</span>}
        <button onClick={() => void load()} style={{ ...btn, marginLeft: 'auto' }} disabled={loading}>{loading ? 'Checking…' : 'Refresh'}</button>
      </div>

      {result._list?.error && <div role="alert" style={{ ...card, color: 'var(--danger-text)' }}>{result._list.error}</div>}

      {/* Stays up while Refresh re-checks (no blink), and never under an error. */}
      {(!loading || everLoaded.current) && !result._list?.error && items.length === 0 && ub.length === 0 && ubHeld.length === 0 && ubDust.length === 0 && ubStuck.length === 0 && ubArc === 0 && (
        <div style={{ ...card, color: 'var(--text-secondary)' }}>Nothing stuck. All your cross-chain moves have finished.</div>
      )}

      {items.map(it => {
        const key = `${it.kind}:${it.id}`
        const r = result[key]
        const state = r?.diag?.state
        // A step already running for this row (from this list, or the last
        // check). While it runs the same step isn't offered again.
        // After a check, the checked state decides (a fresh attestation makes
        // it actionable again); before one, the step recorded on the row does.
        const inProgress = state
          ? state === 'relay_queued' || state === 'reattest_requested' || state === 'reattest_pending'
          : !!it.action
        const running = inProgress ? (r?.diag?.action ?? it.action ?? null) : null
        const lockedByMeshPort = running?.by === 'meshport'
        const shownState = state ?? (running?.kind === 'reattest' ? 'reattest_pending' : running?.kind === 'relay' ? 'relay_queued' : undefined)
        const actionBtn = (label: string, fn: () => Promise<CctpDiagnosis | { mintTxHash: string }>) => (
          <button style={{ ...btn, ...(lockedByMeshPort ? { opacity: 0.45, cursor: 'not-allowed' } : {}) }}
            disabled={busy === key || lockedByMeshPort} onClick={() => run(key, fn)}>{label}</button>
        )
        return (
          <div key={key} style={{ ...card, ...(lockedByMeshPort ? { opacity: 0.7 } : {}) }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', fontWeight: 600 }}>
              <span>{it.kind === 'claim' ? `${it.chain.replace(/_/g, ' ')} → Arc` : `Arc → ${it.chain.replace(/_/g, ' ')}`}</span>
              <span>{it.amount} USDC</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              {it.status}{it.error ? ` · ${it.error}` : ''} · {new Date(it.createdAt).toLocaleString()}
            </div>

            {lockedByMeshPort && (
              <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-secondary)' }}>
                MeshPort is already {running!.kind === 'reattest' ? 'getting a new attestation for' : 'finishing'} this - no action needed.
              </div>
            )}
            {shownState && !lockedByMeshPort && (
              <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-primary)' }}>
                {STATE_TEXT[shownState]}{r?.diag?.detail && shownState !== 'reattest_pending' ? ` (${r.diag.detail})` : ''}
              </div>
            )}
            {r?.error && <div role="alert" style={{ fontSize: 13, marginTop: 10, color: 'var(--danger-text)' }}>{r.error}</div>}

            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              <button style={btn} disabled={busy === key} onClick={() => run(key, () => inspectCctp(it.kind, it.id))}>
                {busy === key ? 'Working…' : 'Check status'}
              </button>
              {/* Started by MeshPort: its steps stay visible but dimmed and disabled. */}
              {lockedByMeshPort && running?.kind === 'reattest' && actionBtn('Request new attestation', async () => requestReattest(it.kind, it.id))}
              {lockedByMeshPort && running?.kind === 'relay' && actionBtn('Let MeshPort finish it', async () => retryClaimRelay(it.id))}
              {/* Started by the user: hidden until it finishes or the new attestation expires. */}
              {!inProgress && state === 'ready_relay' && (
                actionBtn('Finish it now', () => retryClaimRelay(it.id))
              )}
              {!inProgress && state === 'ready_self_mint' && actionBtn('Finish it now', async () => selfMintTransfer(it.id, await getSigner()))}
              {!inProgress && state === 'needs_reattest' && actionBtn('Request new attestation', () => requestReattest(it.kind, it.id))}
            </div>
          </div>
        )
      })}

      {ubStuck.map(t => {
        const key = `ubstuck:${t.id}`
        const r = result[key]
        const isBusy = !!busy && busy.startsWith(`${key}:`)
        // After a failed forwarder delivery Circle keeps the delivered amount
        // reserved until that delivery expires, so the Arc balance reads low.
        // Acting on the remainder then would send only the fee allowance and
        // close the row, stranding the rest when it's released - so hold the
        // buttons back until it's released (or, failing that, for a day).
        const held = Math.max(0, t.amount - t.available)
        const holding = held > Math.max(0.5, t.amount * 0.05)
          && Date.now() - new Date(t.createdAt).getTime() < 24 * 60 * 60 * 1000
        // Circle normally lets go within a few hours. Past that, the money is
        // still in the wallet's Gateway balance on-chain (the contract doesn't
        // see Circle's hold), so the 7-day withdrawal can take it back.
        const heldLong = held > 0.01 && Date.now() - new Date(t.createdAt).getTime() > STUCK_HOLD_FALLBACK_MS
        const canWithdraw = (heldLong ? t.onChain : t.available) >= 0.1
        const withdrawAmount = heldLong ? t.onChain : t.available
        const row = (label: string, value: string, mono = false) => (
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13, padding: '6px 0', borderTop: '1px solid var(--border)' }}>
            <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
            <span style={{ color: 'var(--text-primary)', fontWeight: 600, textAlign: 'right', wordBreak: 'break-all', fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined }}>{value}</span>
          </div>
        )
        return (
          <div key={key} style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', fontWeight: 600 }}>
              <span>Transfer to {t.destinationLabel} didn’t finish</span>
              <span>{t.amount.toFixed(2)} USDC</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '4px 0 10px' }}>
              Held safely in your Unified Balance · {new Date(t.createdAt).toLocaleString()}
            </div>
            {held > 0.01 && row('Available now', `${t.available.toFixed(2)} USDC`)}
            {held > 0.01 && row('Still held by Circle', `${held.toFixed(2)} USDC`)}
            {/* What the Gateway contract on Arc holds for this wallet - when it's more than
                Circle's "available", the gap is something Circle's API is holding back. */}
            {held > 0.01 && Number.isFinite(t.onChain) && row('In the Gateway contract on Arc', `${t.onChain.toFixed(2)} USDC`)}
            {row('Destination chain', t.destinationLabel)}
            {row('Destination address', t.destinationAddress, true)}
            {r?.diag?.detail && <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-primary)' }}>{r.diag.detail}</div>}
            {r?.error && <div role="alert" style={{ fontSize: 13, marginTop: 10, color: 'var(--danger-text)' }}>{r.error}</div>}
            {(holding || t.available < 0.1) ? (
              <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                {heldLong
                  ? <>Circle is still holding {held.toFixed(2)} USDC for the delivery that didn&apos;t finish and hasn&apos;t released it.
                      It&apos;s still in your Unified Balance - you can take it back yourself below, no Circle needed.</>
                  : <>Circle is still holding {held.toFixed(2)} USDC for the delivery that didn&apos;t finish. It isn&apos;t lost - Circle
                      usually releases it within a few hours. Tap Refresh later, then choose where to send it.</>}
              </div>
            ) : (
            <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
              {/* A Solana destination that isn't a real address (e.g. lowercased) can never be delivered to. */}
              {t.destinationLabel === 'Solana' && t.destinationAddress && !isSolanaAddress(t.destinationAddress) ? (
                <div style={{ flexBasis: '100%', fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                  This Solana address isn&apos;t valid (Solana addresses are case-sensitive), so it can&apos;t be sent there. Send it back to your wallet, then transfer again with the exact address.
                </div>
              ) : (
              <button style={{ ...btn, flex: 1 }} disabled={isBusy} onClick={() => void resolveStuck(t, 'forward')}>
                {busy === `${key}:forward` ? 'Sending…' : `Send to ${t.destinationLabel}`}
              </button>
              )}
              <button style={{ ...btn, flex: 1 }} disabled={isBusy} onClick={() => void resolveStuck(t, 'refund')}>
                {busy === `${key}:refund` ? 'Sending…' : 'Send back to my wallet'}
              </button>
            </div>
            )}
            {(heldLong || !holding) && canWithdraw && (
              <button style={{ ...btn, marginTop: 8, width: '100%', fontSize: 13, ...(heldLong ? {} : { color: 'var(--text-secondary)' }) }} disabled={isBusy}
                onClick={() => void withdrawTrustless(key, { chain: ARC_CHAIN_KEY, amount: withdrawAmount, label: t.destinationLabel, replaceRowId: t.id })}>
                Withdraw {withdrawAmount.toFixed(2)} USDC without Circle (7-day wait)
              </button>
            )}
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 8 }}>
              The destination can’t be changed. Circle’s Gateway fee is taken from the amount. If sending keeps failing,
              the 7-day withdrawal needs no one but your own wallet.
            </div>
          </div>
        )
      })}

      {ubDust.length > 0 && (
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', fontWeight: 600 }}>
            <span>Leftover balance</span>
            <span>{dustTotal.toFixed(2)} USDC</span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            Small amounts left in your Unified Balance after earlier claims, on {ubDust.length} chain{ubDust.length === 1 ? '' : 's'}: {ubDust.map(d => d.chain.replace(/_(Sepolia|Testnet|Fuji|Amoy_Testnet)$/, '').replace(/_/g, ' ')).join(', ')}. Claim it back to your Arc wallet in one transfer.
          </div>
          {result.ubdust?.diag?.detail && <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-primary)' }}>{result.ubdust.diag.detail}</div>}
          {result.ubdust?.error && <div role="alert" style={{ fontSize: 13, marginTop: 10, color: 'var(--danger-text)' }}>{result.ubdust.error}</div>}
          <button style={{ ...btn, marginTop: 12 }} disabled={busy === 'ubdust'} onClick={() => void claimDust()}>
            {busy === 'ubdust' ? 'Sending…' : 'Claim back to Arc'}
          </button>
        </div>
      )}

      {ubArc > 0 && (
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', fontWeight: 600 }}>
            <span>Unified Balance on Arc</span>
            <span>{ubArc.toFixed(2)} USDC</span>
          </div>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
            Left in your Unified Balance on Arc. Moving it to your Arc wallet has no Circle transfer fee - only Arc gas.
          </div>
          {result.ubarc?.diag?.detail && <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-primary)' }}>{result.ubarc.diag.detail}</div>}
          {result.ubarc?.error && <div role="alert" style={{ fontSize: 13, marginTop: 10, color: 'var(--danger-text)' }}>{result.ubarc.error}</div>}
          <button style={{ ...btn, marginTop: 12 }} disabled={busy === 'ubarc'} onClick={() => void moveArcUb()}>
            {busy === 'ubarc' ? 'Moving…' : 'Move to Arc wallet'}
          </button>
        </div>
      )}

      {ubHeld.map(h => {
        const key = `ubheld:${h.chain}`
        const r = result[key]
        return (
          <div key={key} style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', fontWeight: 600 }}>
              <span>Unified Balance on {h.chain.replace(/_/g, ' ')}</span>
              <span>{h.confirmed.toFixed(2)} USDC</span>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
              {h.pending > 0.01 ? `${h.pending.toFixed(2)} USDC still confirming on that chain` : 'Ready to send to your Arc wallet'}
            </div>
            {r?.diag?.detail && <div style={{ fontSize: 13, marginTop: 10, color: 'var(--text-primary)' }}>{r.diag.detail}</div>}
            {r?.error && <div role="alert" style={{ fontSize: 13, marginTop: 10, color: 'var(--danger-text)' }}>{r.error}</div>}
            {h.confirmed >= 0.1 && (
              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <button style={btn} disabled={busy === key} onClick={() => void sendHeldToArc(h.chain, h.confirmed)}>
                  {busy === key ? 'Sending…' : 'Send to Arc'}
                </button>
                <button style={{ ...btn, color: 'var(--text-secondary)' }} disabled={busy === key}
                  onClick={() => void withdrawTrustless(key, { chain: h.chain, amount: h.confirmed, label: 'Arc' })}>
                  Withdraw on {h.chain.replace(/_(Sepolia|Testnet|Fuji|Amoy_Testnet)$/, '').replace(/_/g, ' ')} (7-day wait)
                </button>
              </div>
            )}
          </div>
        )
      })}

      {ub.length > 0 && (
        <div style={card}>
          <div style={{ color: 'var(--text-primary)', fontWeight: 600 }}>Unified Balance withdrawals</div>
          {ub.map(u => (
            <div key={u.id} style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 6 }}>
              {u.amount} USDC · {ubLabel(u)}
            </div>
          ))}
          {ubChain && ubChain.withdrawing > ub.reduce((t, u) => t + u.amount, 0) + 0.01 && (
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 6 }}>
              {ubChain.withdrawing.toFixed(2)} USDC in total is being withdrawn - all of it comes back to your Arc wallet together.
            </div>
          )}
          {result.ub?.error && <div role="alert" style={{ fontSize: 13, marginTop: 8, color: 'var(--danger-text)' }}>{result.ub.error}</div>}
          {ubReady.length > 0 && (
            <button style={{ ...btn, marginTop: 12 }} disabled={busy === 'ub'} onClick={() => void completeUb()}>
              {busy === 'ub' ? 'Completing…' : 'Complete withdrawal to Arc'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** Standalone route (/multichain-recovery) - same panel with a header. */
export function MultichainRecoveryPage() {
  // Its own scroll area: the app shell clips anything taller than the screen.
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', paddingBottom: 'calc(var(--safe-bottom) + 24px)' }}>
      <RecoveryPanel showHeader />
    </div>
  )
}
