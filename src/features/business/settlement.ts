// Business → settlement: moves the store's USDC from other chains to its Arc
// balance. Built only on the CCTP service and the claim service:
//
//   readExternalBalances   what is sitting on each CCTP chain
//   merchantClaimAll       Settle all: burns on each chain over CCTP
//                          (MeshPort's relayer pays the gas), one claim per chain
//   bringFundsGasless      Settle one chain, any time (like Bring Funds)
//   claimService           live claim rows: each chain's stage until the
//                          USDC is minted on Arc, plus the settlement history
//
// Settle all is ONE settlement record (lib/settlements): every network is a
// leg, the legs run in parallel, a network that can't go is skipped with its
// reason (its money never left), and the record totals itself on the server.
// If the record service isn't on the server yet, Settle all runs as before.
//
// The Business tab owns the rules here: a minimum per chain, an optional
// wait between settlements (Admin → Features), the passcode check and
// a Circle wallet signature (the key is split between this device and Circle).
import { getReadySigner } from '@/lib/paymentReadiness'
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react'
import { useAuthStore } from '@/store'
import type { WalletAccount } from '@/wallet'
import { useSettingsStore } from '@/store/settingsStore'
import { readExternalBalances, readExternalChainBalance, notifyExternalBalanceChanged, EXTERNAL_BALANCE_EVENT } from '@/blockchain/BlockchainManager'
import { canBringOverCctp } from '@/lib/gaslessBridge'
import { isChainEnabledForSettle } from '@/lib/featureFilters'
import { chainLogoSrc } from '@/lib/chainLogos'
import { subscribeToClaim, subscribeToWalletClaims, type Claim, type ClaimStatus } from '@/lib/claimService'
import { lastClaimAllAt, CLAIM_ALL_COOLDOWN_MS, CLAIM_ALL_MIN_CHAIN } from '@/lib/ubClaim'
import { useLeaveGuard } from '@/lib/leaveGuard'
import { logBusiness } from '@/lib/businessActivity'
import {
  startSettlement, reportLeg, watchSettlement, listSettlements, lastSettlementAt, planLegs, skipReason, skipCodeFor, openLegsAfterError,
  SettlementsUnavailable, type Settlement, type SkipCode,
} from '@/lib/settlements'
import { lastRead } from './lastRead'

const NAMES: Record<string, string> = {
  Arc_Testnet: 'Arc', Ethereum_Sepolia: 'Ethereum', Base_Sepolia: 'Base', Arbitrum_Sepolia: 'Arbitrum', Optimism_Sepolia: 'Optimism',
  Polygon_Sepolia: 'Polygon', Polygon_Amoy: 'Polygon', Polygon_Amoy_Testnet: 'Polygon', Avalanche_Fuji: 'Avalanche', HyperEVM_Testnet: 'HyperEVM', Sei_Testnet: 'Sei', Unichain_Sepolia: 'Unichain',
  Linea_Sepolia: 'Linea', World_Chain_Sepolia: 'World Chain', Sonic_Testnet: 'Sonic', Codex_Testnet: 'Codex', Ink_Testnet: 'Ink', Plume_Testnet: 'Plume',
  Solana_Devnet: 'Solana',
}
export const chainLabel = (id: string) => /^unknown$/i.test(id || '') ? 'another network' : NAMES[id] ?? id.replace(/_(Sepolia|Testnet|Fuji)$/, '').replace(/_/g, ' ')

/** Smallest amount worth settling from one chain (the CCTP fee comes out of it). */
// Same as Settle all: below $1 a network's fees and limits make the move fail.
const SINGLE_MIN = CLAIM_ALL_MIN_CHAIN

export type ChainFunds = { id: string; label: string; logo: string; balance: number }
export type Stage = 'waiting' | 'sending' | 'bridging' | 'verifying' | 'arrived' | 'failed' | 'skipped'
export type RunRow = ChainFunds & { stage: Stage; message?: string; claimId?: string }

/** Where a filed claim is, as a settlement stage. */
export function claimStage(s: ClaimStatus): Stage {
  if (s === 'completed') return 'arrived'
  if (s === 'failed') return 'failed'
  if (s === 'verifying' || s === 'settling') return 'verifying'
  return 'bridging'
}

// ── Funds on other chains ────────────────────────────────────────────────

// Each network's USDC as last read, per wallet: a Business tab opened again
// shows it at once and re-reads quietly (lastRead.ts).
const seenBalances = lastRead<Record<string, number>>()

function useChainFunds() {
  const wallet = useAuthStore(s => s.walletAddress)
  const flags = useSettingsStore(s => s.settings)
  const flagsLoaded = useSettingsStore(s => s.loaded)
  const [balances, setBalancesState] = useState<Record<string, number> | null>(() => seenBalances.get(wallet) ?? null)
  const setBalances = useCallback((next: (m: Record<string, number> | null) => Record<string, number>) => {
    setBalancesState(m => { const v = next(m); seenBalances.set(wallet, v); return v })
  }, [wallet])
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!wallet) { setBalancesState({}); return }
    let live = true
    const put = (id: string, b: number) => { if (live) setBalances(m => ({ ...(m ?? {}), [id]: b })) }
    readExternalBalances(wallet, flags, flagsLoaded)
      .then(r => { if (live) setBalances(() => Object.fromEntries(r.chains.map(c => [c.chainId, c.balance]))) })
      .catch(() => { if (live) setBalances(m => m ?? {}) })
    const onBalance = (e: Event) => { const d = (e as CustomEvent).detail; if (d?.chainId) put(d.chainId, d.balance) }
    window.addEventListener(EXTERNAL_BALANCE_EVENT, onBalance)
    // A claim that just moved re-reads its source chain.
    const stop = subscribeToWalletClaims(wallet, claims => {
      const fresh = claims.filter(c => c.status !== 'completed' || Date.now() - Date.parse(c.updatedAt) < 120_000)
      for (const id of new Set(fresh.map(c => c.sourceChain))) readExternalChainBalance(id as never, wallet).then(b => put(id, b)).catch(() => {})
    })
    const every = setInterval(() => setTick(t => t + 1), 5 * 60_000)
    return () => { live = false; window.removeEventListener(EXTERNAL_BALANCE_EVENT, onBalance); stop(); clearInterval(every) }
  }, [wallet, flags, flagsLoaded, tick, setBalances])

  // Every CCTP chain that was checked and Admin Panel → Chains → Business →
  // Settle has on, $0 ones included (shown dimmed).
  const allChains = useMemo<ChainFunds[] | undefined>(() => balances === null ? undefined
    : Object.entries(balances).filter(([id]) => canBringOverCctp(id) && isChainEnabledForSettle(flags, id))
      .map(([id, balance]) => ({ id, label: chainLabel(id), logo: chainLogoSrc(id), balance }))
      .sort((a, b) => b.balance - a.balance || a.label.localeCompare(b.label)), [balances, flags])
  const chains = useMemo(() => allChains?.filter(c => c.balance > 0), [allChains])

  return { chains, allChains, rescan: useCallback(() => setTick(t => t + 1), []) }
}

// ── One settlement run ───────────────────────────────────────────────────

type RunState = { rows: RunRow[]; running: boolean }
type RunAction =
  | { type: 'start'; rows: ChainFunds[]; only?: string[] }
  | { type: 'row'; id: string; patch: Partial<RunRow> }
  | { type: 'fail'; ids: string[]; message: string }
  | { type: 'end' }

function runReducer(s: RunState, a: RunAction): RunState {
  switch (a.type) {
    case 'start':
      return { running: true, rows: a.only
        ? s.rows.map(r => a.only!.includes(r.id) ? { ...r, stage: 'waiting', message: undefined, claimId: undefined } : r)
        : a.rows.map(c => ({ ...c, stage: 'waiting' })) }
    case 'row':
      return { ...s, rows: s.rows.map(r => r.id === a.id ? { ...r, ...a.patch } : r) }
    case 'fail':
      return { ...s, rows: s.rows.map(r => a.ids.includes(r.id) && (r.stage === 'waiting' || r.stage === 'sending') ? { ...r, stage: 'failed', message: a.message } : r) }
    case 'end':
      return { ...s, running: false }
  }
}

export async function unlockSigner(passcode?: string): Promise<WalletAccount> {
  const signer = await getReadySigner(passcode, { silent: true })
  if (!signer) throw new Error('Wallet is locked - unlock MeshPort and try again')
  return signer
}

/**
 * Activity log: one "Settled to Arc" line per Settle, written only once money
 * has left at least one network - with the networks and the amount that did
 * (after MeshPort's fee). A Settle that failed or moved nothing writes nothing.
 */
function logSettled(sent: Map<string, number>) {
  const moved = [...sent.entries()].filter(([, a]) => a > 0)
  if (!moved.length) return
  void logBusiness('settle_run', { target: moved.map(([id]) => chainLabel(id)).join(', '), amount: moved.reduce((t, [, a]) => t + a, 0) })
}

const SENT_NO_CLAIM = 'Sent - it will show in history shortly'

// When the last Settle all ran, per wallet (the wait between them): known on
// the next visit, so the Balance tab doesn't open on "Checking…" again.
const seenLastSettle = lastRead<number>()

export function useSettlement() {
  const wallet = useAuthStore(s => s.walletAddress)
  const passcodeHash = useAuthStore(s => s.passcode)
  const { chains, allChains, rescan } = useChainFunds()
  const [run, dispatch] = useReducer(runReducer, { rows: [], running: false })
  useLeaveGuard(run.running, 'Settle')

  // Wait between settlements (Admin → Features "merchant_claim_all_cooldown").
  // Both read on every render (a hook can't sit behind the condition).
  const waitOn = useSettingsStore(s => s.isEnabled('merchant_claim_all_cooldown', true))
  const waitSetting = useSettingsStore(s => s.getValue('merchant_claim_all_cooldown'))
  const waitHours = waitOn ? (Number(waitSetting) || CLAIM_ALL_COOLDOWN_MS / 3_600_000) : 0
  const [lastAt, setLastAtState] = useState<number | null>(() => seenLastSettle.get(wallet) ?? null)
  const setLastAt = useCallback((at: number) => { seenLastSettle.set(wallet, at); setLastAtState(at) }, [wallet])
  const [now, setNow] = useState(Date.now())
  // The wait counts from the last settlement on ANY device (the server's record), or this phone's.
  useEffect(() => {
    if (!wallet) return
    Promise.all([lastClaimAllAt(wallet).catch(() => 0), lastSettlementAt(wallet).catch(() => 0)])
      .then(([a, b]) => setLastAt(Math.max(a, b)), () => setLastAt(seenLastSettle.get(wallet) ?? 0))
  }, [wallet, setLastAt])
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  const nextAt = lastAt && waitHours ? lastAt + waitHours * 3_600_000 : 0

  const due = (chains ?? []).filter(c => c.balance >= CLAIM_ALL_MIN_CHAIN)
  const total = due.reduce((s, c) => s + c.balance, 0)

  // Follow each filed claim to Arc.
  const claimKey = run.rows.map(r => r.claimId ?? '').join(',')
  useEffect(() => {
    const stops = run.rows.filter(r => r.claimId).map(r =>
      subscribeToClaim(r.claimId!, c => dispatch({ type: 'row', id: r.id, patch: { stage: claimStage(c.status), message: c.status === 'failed' ? c.error ?? undefined : undefined } })))
    return () => stops.forEach(s => s())
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [claimKey])

  const recordsOn = useSettingsStore(st => st.isEnabled('settlement_records', true))
  const [record, setRecord] = useState<Settlement | null>(null)
  const [recordId, setRecordId] = useState<string | null>(null)
  useEffect(() => (recordId ? watchSettlement(recordId, setRecord) : undefined), [recordId])

  const settle = async (passcode?: string, only?: string[]) => {
    if (!wallet || run.running) return
    const list = only ? run.rows.filter(r => only.includes(r.id)) : due
    if (!list.length) return
    dispatch({ type: 'start', rows: list, only })
    // The record's open legs, and how far each got (for closing them if this errors).
    let legIds: Map<string, string> | null = null
    const legState = new Map<string, 'sending' | 'done'>()
    try {
      const signer = await unlockSigner(passcode)
      const { merchantClaimAll } = await import('@/lib/ubClaim')
      const rowOf = (id: string) => list.find(c => c.id === id)

      // ── Settlement record: checks first, then every network at once ──
      legIds = null
      let chainsToMove = list.map(c => ({ chainId: c.id, balance: c.balance }))
      if (recordsOn) {
        // Each network's balance again, now, with a time limit: one that
        // doesn't answer, or holds too little, is skipped before signing.
        const fresh: Record<string, number | null> = Object.fromEntries(await Promise.all(list.map(async c => {
          try {
            const b = await Promise.race([
              readExternalChainBalance(c.id as never, wallet),
              new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 8_000)),
            ])
            return [c.id, Number(b)] as const
          } catch { return [c.id, null] as const }
        })))
        const plan = planLegs(list, fresh, CLAIM_ALL_MIN_CHAIN)
        try {
          const started = await startSettlement(wallet, plan)
          legIds = new Map(started.legs.map(l => [l.chain, l.id]))
          setRecordId(started.id)
          for (const l of plan) if (l.skip) legState.set(l.chain, 'done')
          for (const l of plan) if (l.skip) dispatch({ type: 'row', id: l.chain, patch: { stage: 'skipped', message: l.skip.reason } })
          chainsToMove = plan.filter(l => !l.skip).map(l => ({ chainId: l.chain, balance: l.amount }))
        } catch (e) {
          if (!(e instanceof SettlementsUnavailable)) throw e
          legIds = null // the server doesn't have records yet: settle as before
        }
      }

      // What actually left each network (for the Activity log, once it has).
      const sent = new Map<string, number>()
      const r = await merchantClaimAll({
        walletAddress: wallet, signer,
        chains: chainsToMove,
        concurrency: legIds ? 4 : 1,
        onStep: st => {
          if (st.state === 'done' && !sent.has(st.chainId)) sent.set(st.chainId, chainsToMove.find(x => x.chainId === st.chainId)?.balance ?? 0)
          // A leg that never left its network shows as skipped (below), not failed.
          if (legIds && st.state === 'error') return
          dispatch({ type: 'row', id: st.chainId, patch:
            st.state === 'error' ? { stage: 'failed', message: st.msg }
            : st.state === 'done' ? { stage: 'bridging', claimId: st.claimId }
            : { stage: 'sending', message: st.msg } })
        },
        onLeg: legIds ? async l => {
          const legId = legIds!.get(l.chainId)
          if (!legId) return
          if (l.kind === 'sending') { legState.set(l.chainId, 'sending'); return reportLeg(legId, { status: 'sending' }) }
          legState.set(l.chainId, 'done')
          if (l.kind === 'sent') { sent.set(l.chainId, l.amount); return reportLeg(legId, { status: 'sent', burnHash: l.burnHash, claimId: l.claimId, amount: l.amount, fee: l.fee }) }
          const code: SkipCode = skipCodeFor(l.error)
          const c = rowOf(l.chainId)
          const reason = skipReason(code, c?.label ?? chainLabel(l.chainId), chainsToMove.find(x => x.chainId === l.chainId)?.balance ?? c?.balance ?? 0)
          dispatch({ type: 'row', id: l.chainId, patch: { stage: 'skipped', message: reason } })
          return reportLeg(legId, { status: 'skipped', code, reason })
        } : undefined,
      })
      if (r.cctp > 0 && !only) setLastAt(Date.now())
      logSettled(sent)
      rescan()
    } catch (e) {
      dispatch({ type: 'fail', ids: list.map(c => c.id), message: e instanceof Error ? e.message : 'Settle failed' })
      // Close the record's open legs now, so the business isn't told "a
      // settlement is already running" for the next 15 minutes.
      if (legIds) {
        const ids = legIds
        await Promise.all(openLegsAfterError(ids, legState).map(({ chain, code }) => {
          const c = list.find(x => x.id === chain)
          const reason = skipReason(code, c?.label ?? chainLabel(chain), c?.balance ?? 0)
          dispatch({ type: 'row', id: chain, patch: { stage: 'skipped', message: reason } })
          return reportLeg(ids.get(chain)!, { status: 'skipped', code, reason })
        }))
      }
    }
    dispatch({ type: 'end' })
  }

  /** Settle one chain now (no wait between settlements, like Bring Funds). */
  const settleOne = async (chainId: string, passcode?: string) => {
    const c = (chains ?? []).find(x => x.id === chainId)
    if (!wallet || run.running || !c) return
    dispatch({ type: 'start', rows: [c] })
    // The sheet shows this move, not the last Settle all.
    setRecordId(null); setRecord(null)
    let legId: string | null = null
    let burned = false
    try {
      if (c.balance < SINGLE_MIN) throw new Error(`Needs at least $${SINGLE_MIN.toFixed(2)} on ${c.label}`)
      const signer = await unlockSigner(passcode)
      const [{ bringFundsGasless }, { submitClaimAfterBurn }] = await Promise.all([import('@/lib/gaslessBridge'), import('@/lib/claimService')])
      const amount = Math.floor(c.balance * 1e6) / 1e6
      // One network is a settlement too: its own ID, steps and receipt. If
      // the record can't start (another one running, or no record service),
      // the move goes ahead without it.
      if (recordsOn) {
        try {
          const started = await startSettlement(wallet, [{ chain: c.id, amount }])
          legId = started.legs[0]?.id ?? null
          setRecordId(started.id)
          if (legId) await reportLeg(legId, { status: 'sending' })
        } catch { legId = null }
      }
      dispatch({ type: 'row', id: c.id, patch: { stage: 'sending', message: 'Signing…' } })
      const r = await bringFundsGasless({ chainId: c.id, amountUsdc: amount, signer, walletAddress: wallet,
        onStatus: msg => dispatch({ type: 'row', id: c.id, patch: { stage: 'sending', message: msg } }) })
      burned = true
      // The money has left: from here on nothing may show this as failed.
      const net = Math.max(0, amount - r.fee)
      let claimId: string | undefined
      try {
        // Sent by its hash first, so the record never calls it unsent.
        if (legId) await reportLeg(legId, { status: 'sent', burnHash: r.txHash, amount: net, fee: r.fee })
        notifyExternalBalanceChanged(c.id, wallet, { spent: amount })
        // The claim is the burned amount: MeshPort's fee was taken before the burn.
        const claim = await submitClaimAfterBurn({ walletAddress: wallet, sourceChain: c.id, amount: net, txHash: r.txHash, meshportFee: r.fee })
        claimId = claim.claimId ?? undefined
        if (legId && claimId) await reportLeg(legId, { status: 'sent', burnHash: r.txHash, claimId, amount: net, fee: r.fee })
        logSettled(new Map([[c.id, net]]))
        rescan()
      } catch { /* the burn stands; its claim is filed from Arc's side */ }
      dispatch({ type: 'row', id: c.id, patch: claimId
        ? { stage: 'bridging', message: undefined, claimId }
        : { stage: 'bridging', message: SENT_NO_CLAIM } })
    } catch (e) {
      // Never left its network: the settlement says why (no fee).
      if (legId && !burned) {
        const code = skipCodeFor(e)
        await reportLeg(legId, { status: 'skipped', code, reason: skipReason(code, c.label, c.balance) })
      }
      dispatch(burned
        ? { type: 'row', id: c.id, patch: { stage: 'bridging', message: SENT_NO_CLAIM } }
        : { type: 'fail', ids: [c.id], message: e instanceof Error ? e.message.slice(0, 120) : 'Settle failed' })
    }
    dispatch({ type: 'end' })
  }

  const checkPasscode = async (code: string) => {
    if (!passcodeHash) return true
    const { verifyPasscode } = await import('@/lib/security')
    return verifyPasscode(code, passcodeHash)
  }

  return {
    chains, allChains, rescan, due, total, settleOne, singleMin: SINGLE_MIN,
    checked: lastAt !== null, ready: lastAt !== null && now >= nextAt, nextAt, waitHours,
    run: run.rows, running: run.running, needsPasscode: !!passcodeHash,
    checkPasscode, settle,
    /** The settlement record of the latest Settle all (live), if the server keeps records. */
    record,
  }
}

/** This business's settlement records, newest first; refreshed while one runs. */
export function useSettlementRecords(watchKey?: string | null): Settlement[] | undefined {
  const wallet = useAuthStore(s => s.walletAddress)
  const [list, setList] = useState<Settlement[] | undefined>(undefined)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!wallet) { setList([]); return }
    let live = true
    listSettlements(wallet).then(l => { if (live) setList(l) }, () => { if (live) setList(x => x ?? []) })
    return () => { live = false }
  }, [wallet, tick, watchKey])
  const running = !!list?.some(s => s.status === 'running')
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setTick(x => x + 1), 10_000)
    return () => clearInterval(t)
  }, [running])
  return list
}

/** This wallet's settlements (claims), live. */
export function useSettlementHistory(): Claim[] | undefined {
  const wallet = useAuthStore(s => s.walletAddress)
  const [claims, setClaims] = useState<Claim[] | undefined>(undefined)
  useEffect(() => {
    if (!wallet) { setClaims([]); return }
    return subscribeToWalletClaims(wallet, setClaims)
  }, [wallet])
  return claims
}
