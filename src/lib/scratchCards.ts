import { supabase } from './supabase'
import { MAX_CLAIM_POINTS, MIN_CLAIM_POINTS } from './rewards'

// Scratch cards (18 Nov 2026) - every confirmed Pay payment wins one
// (supabase/migrations/20261118090000_scratch_cards.sql). The prize is decided
// by the server when it confirms the payment and stays hidden until the card
// is scratched: the app can only list cards (id + date) and scratch one.

export interface RewardSummary {
  /** USDC won on scratch cards, not yet claimed to the wallet (micro-USDC). */
  usdcMicro: number
  usdcLifetimeMicro: number
  points: number
  /** Cards waiting to be scratched. */
  cards: number
}

export interface ScratchPrize {
  /** 'none': better luck next time. */
  kind: 'points' | 'usdc' | 'none'
  points: number
  usdcMicro: number
  /** Scratched before (nothing credited this time). */
  already: boolean
}

/** 1 contract point = 500 micro-USDC (1000 points = 0.5 USDC). */
export const MICRO_PER_POINT = 500

export async function fetchRewardSummary(): Promise<RewardSummary> {
  const { data, error } = await supabase.rpc('my_reward_summary')
  if (error) throw error
  const d = (data ?? {}) as Record<string, unknown>
  return {
    usdcMicro: Number(d.usdc_micro) || 0,
    usdcLifetimeMicro: Number(d.usdc_lifetime_micro) || 0,
    points: Number(d.points) || 0,
    cards: Number(d.cards) || 0,
  }
}

export async function fetchScratchCards(): Promise<{ id: string; createdAt: string }[]> {
  const { data, error } = await supabase.rpc('my_scratch_cards')
  if (error) throw error
  return ((data ?? []) as { id: string; created_at: string }[]).map(c => ({ id: c.id, createdAt: c.created_at }))
}

/** Reveals and credits a card's prize (once; scratching again credits nothing). */
export async function scratchCard(id: string): Promise<ScratchPrize> {
  const { data, error } = await supabase.rpc('scratch_card', { p_card: id })
  if (error) throw error
  const d = (data ?? {}) as Record<string, unknown>
  return {
    kind: d.kind === 'usdc' ? 'usdc' : d.kind === 'none' ? 'none' : 'points',
    points: Number(d.points) || 0,
    usdcMicro: Number(d.usdc_micro) || 0,
    already: !!d.already,
  }
}

/** Contract points a USDC-rewards claim asks for: all of it, within one claim's limits (0 = not enough yet). */
export function usdcClaimPoints(usdcMicro: number, limit = MAX_CLAIM_POINTS): number {
  const pts = Math.min(limit, Math.floor(usdcMicro / MICRO_PER_POINT))
  return pts >= MIN_CLAIM_POINTS ? pts : 0
}

/** USDC needed before a claim can be made ($0.05). */
export const MIN_USDC_CLAIM_MICRO = MIN_CLAIM_POINTS * MICRO_PER_POINT

export const fmtUsdcMicro = (micro: number) => `$${(micro / 1e6).toFixed(2)}`

// The success page's gift badge reads the count of cards waiting; listeners
// let the Rewards page and the badge stay in step after a scratch.
type Listener = (cards: number) => void
const listeners = new Set<Listener>()
export function onCardCount(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn) } }
export function emitCardCount(n: number) { listeners.forEach(fn => { try { fn(n) } catch { /* listener */ } }) }

export interface ScratchWin { id: string; kind: 'points' | 'usdc'; points: number; usdcMicro: number; payAmount: number; scratchedAt: string }

/** Scratched cards with their prizes, newest first (Activity → Rewards). */
/** Today's limits (UTC day): 50 points, $1.00 USDC, 10 cards. */
export interface RewardToday { points: number; pointsLimit: number; usdcMicro: number; usdcLimitMicro: number; cards: number; cardsLimit: number }
export async function fetchRewardToday(): Promise<RewardToday | null> {
  const { data, error } = await supabase.rpc('my_reward_today')
  if (error || !data) return null
  const d = data as Record<string, unknown>
  return {
    points: Number(d.points) || 0, pointsLimit: Number(d.points_limit) || 50,
    usdcMicro: Number(d.usdc_micro) || 0, usdcLimitMicro: Number(d.usdc_limit_micro) || 1_000_000,
    cards: Number(d.cards) || 0, cardsLimit: Number(d.cards_limit) || 10,
  }
}

/** A multichain transfer that left Arc: the server checks it on-chain, then
 *  it earns a scratch card and moves the multichain offer. Best effort. */
export function reportMultichainTransfer(arcTxHash: string): void {
  if (!/^0x[0-9a-fA-F]{64}$/.test(arcTxHash)) return
  void supabase.functions.invoke('multichain-reward', { body: { txHash: arcTxHash } }).catch(() => {})
}

export async function fetchScratchHistory(limit = 100): Promise<ScratchWin[]> {
  const { data, error } = await supabase.rpc('my_scratch_history', { p_limit: limit })
  if (error) throw error
  return ((data ?? []) as Record<string, unknown>[]).map(r => ({
    id: String(r.id), kind: r.kind === 'usdc' ? 'usdc' : 'points', points: Number(r.points) || 0,
    usdcMicro: Number(r.usdc_micro) || 0, payAmount: Number(r.pay_amount) || 0, scratchedAt: String(r.scratched_at),
  }))
}

// ── Active offers (supabase/migrations/20261118110000_reward_offers.sql,
// 20261206035817_rewards_v3_tiers_weekly_offers.sql) ──
// Activated by the person; each confirmed qualifying action moves the
// progress on the server; finishing one wins its prize card. One activation
// per offer per 7 days. Flat offers pay a known prize; random ones a range,
// sometimes better luck.
export interface OfferPrize {
  type: 'flat' | 'random'
  /** Flat USDC, in cents. */
  usdcCents: number | null
  /** Flat points. */
  points: number | null
  /** Random range, in cents. */
  minCents: number; maxCents: number
  /** Random: chance (%) of better luck next time. */
  losePct: number
}
export interface RewardOffer {
  id: string; title: string; line: string; steps: number; minUsd: number; windowDays: number
  /** What counts: Pay payments, shop (merchant) payments, transfers, swaps. */
  kind: 'pay' | 'merchant' | 'multichain' | 'swap'
  /** A step was already counted today (one a day). */
  steppedToday: boolean
  activatedAt: string | null; expiresAt: string | null; progress: number; completedAt: string | null
  prize: OfferPrize
  /** When it can be activated again (7 days after the last activation); null = now. */
  availableAt: string | null
  /** running · done (won its card) · expired (ran out) · idle (can be activated) */
  state: 'running' | 'done' | 'expired' | 'idle'
}

/** One my_offers row → an offer, as of `now`. */
export function toOffer(r: Record<string, unknown>, now = Date.now()): RewardOffer {
  const steps = Number(r.steps) || 1
  const progress = Number(r.progress) || 0
  const expiresAt = r.expires_at ? String(r.expires_at) : null
  const completedAt = r.completed_at ? String(r.completed_at) : null
  const next = r.next_available_at ? String(r.next_available_at) : null
  const availableAt = next && Date.parse(next) > now ? next : null
  const running = !!r.activated_at && progress < steps && !completedAt && !!expiresAt && Date.parse(expiresAt) > now
  // Finished or ran out: shown as such until it can be activated again.
  const state: RewardOffer['state'] = running ? 'running'
    : !r.activated_at || !availableAt ? 'idle'
    : progress >= steps ? 'done'
    : 'expired'
  const num = (v: unknown) => (v == null || v === '' ? null : Number(v))
  return {
    kind: r.kind === 'merchant' ? 'merchant' : r.kind === 'multichain' ? 'multichain' : r.kind === 'swap' ? 'swap' : 'pay',
    steppedToday: !!r.last_step_day && String(r.last_step_day) === new Date(now).toISOString().slice(0, 10),
    id: String(r.id), title: String(r.title), line: String(r.line), steps, minUsd: Number(r.min_usd) || 0, windowDays: Number(r.window_days) || 0,
    activatedAt: r.activated_at ? String(r.activated_at) : null, expiresAt, progress, completedAt,
    prize: {
      type: r.prize_type === 'flat' ? 'flat' : 'random',
      usdcCents: num(r.flat_usdc_cents), points: num(r.flat_points),
      minCents: Number(r.usdc_min_cents) || 0, maxCents: Number(r.usdc_max_cents) || 0, losePct: Number(r.lose_pct) || 0,
    },
    availableAt: state === 'running' || state === 'idle' ? null : availableAt,
    state,
  }
}

/** "Win $0.25" · "Win 30 points" · "Win up to $0.20". */
export function prizeLabel(p: OfferPrize): string {
  const usd = (c: number) => `$${(c / 100).toFixed(2)}`
  if (p.type === 'flat') return p.usdcCents ? `Win ${usd(p.usdcCents)}` : `Win ${p.points ?? 0} points`
  return `Win up to ${usd(p.maxCents)}`
}

/** "13 Dec" - the day an offer can be activated again. */
export function availableDay(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export async function fetchOffers(): Promise<RewardOffer[]> {
  const { data, error } = await supabase.rpc('my_offers')
  if (error) throw error
  return ((data ?? []) as Record<string, unknown>[]).map(r => toOffer(r))
}

export async function activateOffer(id: string): Promise<void> {
  const { error } = await supabase.rpc('activate_offer', { p_offer: id })
  if (error) throw error
}

/** "3 days left" / "5 hours left" / "Ends soon". */
export function timeLeft(iso: string | null): string {
  if (!iso) return ''
  const ms = Date.parse(iso) - Date.now()
  if (ms <= 0) return 'Ended'
  const h = Math.floor(ms / 3_600_000)
  if (h >= 48) return `${Math.ceil(ms / 86_400_000)} days left`
  if (h >= 1) return `${h} hour${h === 1 ? '' : 's'} left`
  return 'Ends soon'
}
