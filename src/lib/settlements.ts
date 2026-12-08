// src/lib/settlements.ts
//
// Business → Settle all as ONE settlement record (Phase 1, 1 Dec 2026).
// Every network moved is a LEG of one settlement: one ID (STL-YYYYMMDD-XXXX),
// one total, one status. The database works out totals and status from the
// legs (supabase/migrations/20261201100000_settlement_records.sql); the app
// only starts a settlement and reports each leg moving:
//
//   startSettlement   settlement_start - one per Settle all, the legs planned
//                     (or already skipped, with the reason)
//   reportLeg         settlement_leg_update - sending / sent (burn + claim) /
//                     skipped (never left its network: reason, no fee)
//   watchSettlement   the record and its legs, live (Realtime + a poll)
//
// Legs still land on Arc one CCTP mint each (the claim worker is unchanged);
// the record completes when the last leg ends and sends one push.
import { supabase } from '@/lib/supabase'
import { subscribeWithRetry } from '@/lib/chatService'

export type SettlementStatus = 'running' | 'completed' | 'partial' | 'failed'
export type LegStatus = 'planned' | 'sending' | 'sent' | 'arrived' | 'failed' | 'skipped'
export type SkipCode = 'too_small' | 'network_slow' | 'balance_changed' | 'rejected' | 'signature_expired' | 'not_confirmed' | 'not_started'

export interface SettlementLeg {
  id: string; chain: string; plannedAmount: number; amount: number | null; status: LegStatus
  reasonCode: string | null; reason: string | null; burnTxHash: string | null; claimId: string | null
  meshportFee: number | null; arrivedAmount: number | null; arcTxHash: string | null; updatedAt: string
}
export interface Settlement {
  id: string; code: string; walletAddress: string; status: SettlementStatus
  expectedTotal: number; arrivedTotal: number; feesTotal: number; legsCount: number
  createdAt: string; finishedAt: string | null; legs: SettlementLeg[]
}

const num = (v: unknown) => (v == null ? null : Number(v))
function mapLeg(r: any): SettlementLeg {
  return {
    id: r.id, chain: r.source_chain, plannedAmount: Number(r.planned_amount) || 0, amount: num(r.amount), status: r.status,
    reasonCode: r.reason_code ?? null, reason: r.reason ?? null, burnTxHash: r.burn_tx_hash ?? null, claimId: r.claim_id ?? null,
    meshportFee: num(r.meshport_fee), arrivedAmount: num(r.arrived_amount), arcTxHash: r.arc_tx_hash ?? null, updatedAt: r.updated_at,
  }
}
function mapSettlement(r: any, legs: any[] = []): Settlement {
  return {
    id: r.id, code: r.code, walletAddress: r.wallet_address, status: r.status,
    expectedTotal: Number(r.expected_total) || 0, arrivedTotal: Number(r.arrived_total) || 0, feesTotal: Number(r.fees_total) || 0,
    legsCount: Number(r.legs_count) || 0, createdAt: r.created_at, finishedAt: r.finished_at ?? null,
    legs: legs.map(mapLeg).sort((a, b) => a.chain.localeCompare(b.chain)),
  }
}

// ── Skip reasons (what the business reads) ────────────────────────────────
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** The sentence for a skipped leg. Only not_confirmed may have left its network. */
export function skipReason(code: SkipCode, network: string, amount: number): string {
  switch (code) {
    case 'too_small': return `${usd(amount)} on ${network} is too small to settle after fees.`
    case 'network_slow': return `${network} isn't responding right now. Your ${usd(amount)} is still on ${network}.`
    case 'balance_changed': return `Your ${network} balance changed. It'll be settled next time.`
    case 'signature_expired': return `Approval timed out for ${network}. Settle again to include it.`
    // It may have left: never promise the money is still there.
    case 'not_confirmed': return `We couldn't confirm ${network} was sent. If it left, it still arrives on Arc and shows in history. If not, it stays on ${network} for next time.`
    case 'not_started': return `${network} wasn't started. Your ${usd(amount)} is still on ${network}.`
    case 'rejected':
    default: return `${network} rejected the transfer. No fee was charged.`
  }
}

/** Which skip a failed send was, from its error. Never "lost": these all fail before the burn. */
export function skipCodeFor(err: unknown): SkipCode {
  const m = (err instanceof Error ? err.message : String(err ?? '')).toLowerCase()
  // Sent but its confirmation didn't come back: it may have left. Never say "no fee" for these.
  if (/not confirmed|still pending|may still|check activity|already submitted|0x[0-9a-f]{64}/.test(m)) return 'not_confirmed'
  if (/expired|deadline|validbefore|timed out waiting for (your )?approval/.test(m)) return 'signature_expired'
  if (/insufficient|exceeds balance|balance (is )?too low|not enough/.test(m)) return 'balance_changed'
  if (/timeout|timed out|network|fetch|failed to fetch|rpc|503|502|504|unavailable|econn/.test(m)) return 'network_slow'
  if (/too small|minimum|at least/.test(m)) return 'too_small'
  return 'rejected'
}

/**
 * After Settle all errors: the record's legs still open, and how to close
 * each. One never started still has its money; one that was sending may have
 * left, so it is never told "no fee" or "still there".
 */
export function openLegsAfterError(legIds: Map<string, string>, state: Map<string, 'sending' | 'done'>): Array<{ chain: string; code: SkipCode }> {
  return [...legIds.keys()].filter(chain => state.get(chain) !== 'done')
    .map(chain => ({ chain, code: state.get(chain) === 'sending' ? 'not_confirmed' as const : 'not_started' as const }))
}

/** A planned leg, or one skipped before signing. */
export type PlannedLeg = { chain: string; amount: number; skip?: { code: SkipCode; reason: string } }

/**
 * Checks before signing: each network's fresh balance (read against a time
 * limit) decides its leg. Too small after fees, or a network that doesn't
 * answer, is skipped with its reason - nothing is signed for it.
 */
export function planLegs(
  chains: Array<{ id: string; label: string; balance: number }>,
  fresh: Record<string, number | null>,
  minAmount: number,
): PlannedLeg[] {
  return chains.map(c => {
    const now = fresh[c.id]
    if (now === null || now === undefined) return { chain: c.id, amount: c.balance, skip: { code: 'network_slow', reason: skipReason('network_slow', c.label, c.balance) } }
    const amount = Math.floor(now * 1e6) / 1e6
    if (amount < minAmount) return { chain: c.id, amount, skip: { code: 'too_small', reason: skipReason('too_small', c.label, amount) } }
    return { chain: c.id, amount }
  })
}

// ── Server calls ─────────────────────────────────────────────────────────

/** settlement_start isn't on this server yet (migration not deployed): Settle all uses its old path. */
export class SettlementsUnavailable extends Error {}

export async function startSettlement(wallet: string, legs: PlannedLeg[]): Promise<{ id: string; code: string; legs: Array<{ id: string; chain: string }> }> {
  const { data, error } = await supabase.rpc('settlement_start', {
    p_wallet: wallet,
    p_legs: legs.map(l => ({ chain: l.chain, amount: Number(l.amount.toFixed(6)), skip: l.skip ?? null })),
  })
  if (error) {
    if (error.code === 'PGRST202' || /settlement_start/.test(error.message) && /not find|does not exist/i.test(error.message)) throw new SettlementsUnavailable(error.message)
    if (/settlement_running/.test(error.message)) throw new Error('A settlement is already running. Open it to see its progress.')
    throw new Error(error.message || 'Could not start the settlement')
  }
  return data as { id: string; code: string; legs: Array<{ id: string; chain: string }> }
}

/** Reports a leg moving. Best effort for progress; never blocks the money moving. */
export async function reportLeg(legId: string, p:
  | { status: 'sending' }
  | { status: 'sent'; burnHash?: string; claimId?: string; amount?: number; fee?: number }
  | { status: 'skipped'; code: SkipCode; reason: string }): Promise<void> {
  const args: Record<string, unknown> = { p_leg: legId, p_status: p.status }
  if (p.status === 'sent') Object.assign(args, { p_burn_hash: p.burnHash ?? null, p_claim_id: p.claimId ?? null, p_amount: p.amount ?? null, p_fee: p.fee ?? null })
  if (p.status === 'skipped') Object.assign(args, { p_reason_code: p.code, p_reason: p.reason })
  for (let i = 0; i < 3; i++) {
    const { error } = await supabase.rpc('settlement_leg_update', args)
    if (!error) return
    await new Promise(r => setTimeout(r, 600 * (i + 1)))
  }
}

export async function getSettlement(id: string): Promise<Settlement | null> {
  const [{ data: s }, { data: legs }] = await Promise.all([
    supabase.from('settlements').select('*').eq('id', id).maybeSingle(),
    supabase.from('settlement_legs').select('*').eq('settlement_id', id),
  ])
  return s ? mapSettlement(s, legs ?? []) : null
}

/** This business's settlements, newest first, with their legs. */
export async function listSettlements(wallet: string, limit = 30): Promise<Settlement[]> {
  const { data: rows, error } = await supabase.from('settlements').select('*')
    .eq('wallet_address', wallet.toLowerCase()).order('created_at', { ascending: false }).limit(limit)
  if (error || !rows?.length) return []
  const { data: legs } = await supabase.from('settlement_legs').select('*').in('settlement_id', rows.map(r => r.id))
  return rows.map(r => mapSettlement(r, (legs ?? []).filter(l => l.settlement_id === r.id)))
}

/** When this business last started a settlement that moved money (any device). */
export async function lastSettlementAt(wallet: string): Promise<number> {
  // Only Settle all counts (several networks): moving one network has no wait.
  const { data } = await supabase.from('settlements').select('created_at, status')
    .eq('wallet_address', wallet.toLowerCase()).neq('status', 'failed').gt('legs_count', 1).order('created_at', { ascending: false }).limit(1)
  return data?.[0] ? Date.parse(data[0].created_at) || 0 : 0
}

/** The settlement and its legs, live: Realtime, plus a poll while it runs. */
export function watchSettlement(id: string, onChange: (s: Settlement) => void): () => void {
  let live = true
  const refresh = () => { getSettlement(id).then(s => { if (live && s) onChange(s) }, () => {}) }
  refresh()
  const stop = subscribeWithRetry(supabase, `settlement-${id}`, c => c
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settlement_legs', filter: `settlement_id=eq.${id}` }, refresh)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settlements', filter: `id=eq.${id}` }, refresh),
  { onReconnect: refresh })
  const poll = setInterval(refresh, 8_000)
  return () => { live = false; clearInterval(poll); stop() }
}

// ── Summaries for the screens ────────────────────────────────────────────

export function settlementCounts(s: Settlement) {
  const moving = s.legs.filter(l => l.status !== 'skipped')
  return {
    networks: s.legs.length,
    moved: moving.length,
    arrived: s.legs.filter(l => l.status === 'arrived').length,
    skipped: s.legs.filter(l => l.status === 'skipped').length,
    failed: s.legs.filter(l => l.status === 'failed').length,
  }
}

/** "Settled $899.92 from 3 of 4 networks" and friends. */
export function settlementHeadline(s: Settlement): string {
  const c = settlementCounts(s)
  if (s.status === 'running') return `Settling ${usd(s.expectedTotal)} from ${c.moved} network${c.moved === 1 ? '' : 's'}`
  if (s.status === 'failed') return 'Nothing was settled'
  const of = c.arrived === c.networks ? `${c.arrived}` : `${c.arrived} of ${c.networks}`
  return `Settled ${usd(s.arrivedTotal)} from ${of} network${c.networks === 1 ? '' : 's'}`
}
