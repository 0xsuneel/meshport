// What the Settle all sheet shows, worked out from its rows: the total
// moving to Arc, how much has arrived, each network in plain words, and the
// networks grouped by where they are (needs attention / on the way /
// arrived / not moved).
import type { SettleProgressRow } from './types'

export type SettleGroup = 'attention' | 'moving' | 'arrived' | 'skipped'

/** How far along one network is (0-1), for its line and its piece of the bar. */
export function rowProgress(r: SettleProgressRow): number {
  switch (r.stage) {
    case 'arrived': return 1
    case 'verifying': return 0.8
    case 'bridging': return 0.5
    case 'sending': return 0.2
    default: return 0
  }
}

export function rowGroup(r: SettleProgressRow): SettleGroup {
  if (r.stage === 'skipped') return 'skipped'
  if (r.stage === 'arrived') return 'arrived'
  if (r.stage === 'failed' || r.stuck) return 'attention'
  return 'moving'
}

/** One plain sentence for a network. */
export function rowLine(r: SettleProgressRow): string {
  if (r.stage === 'skipped') return r.message || 'Not moved'
  if (r.stage === 'arrived') return 'In your Arc balance'
  if (r.stage === 'failed') return r.leftNetwork ? "Didn't arrive yet - your money is safe" : r.message || "Didn't finish"
  if (r.stuck) return 'Taking longer than usual'
  if (r.stage === 'verifying') return 'Almost there - arriving on Arc'
  if (r.stage === 'bridging') return 'Circle is confirming it'
  if (r.stage === 'sending') return r.message && !/^sign/i.test(r.message) ? r.message : `Sending from ${r.label}`
  return 'Waiting to start'
}

export interface SettleSummary {
  /** Everything moving to Arc (skipped networks left out). */
  expected: number
  /** Already in the Arc balance. */
  arrived: number
  fees: number
  networks: number
  done: number
  /** Still on its way (nothing failed or stuck). */
  inFlight: number
  groups: Record<SettleGroup, SettleProgressRow[]>
  /** Every network has ended (arrived, skipped, failed). */
  finished: boolean
}

export function summarize(rows: SettleProgressRow[]): SettleSummary {
  const groups: Record<SettleGroup, SettleProgressRow[]> = { attention: [], moving: [], arrived: [], skipped: [] }
  for (const r of rows) groups[rowGroup(r)].push(r)
  const moved = rows.filter(r => r.stage !== 'skipped')
  const arrived = groups.arrived.reduce((s, r) => s + (r.arrived ?? r.value ?? 0), 0)
  return {
    expected: moved.reduce((s, r) => s + (r.stage === 'arrived' ? (r.arrived ?? r.value ?? 0) : (r.value ?? 0)), 0),
    arrived,
    fees: rows.reduce((s, r) => s + (r.fee ?? 0), 0),
    networks: moved.length,
    done: groups.arrived.length,
    inFlight: groups.moving.length,
    groups,
    finished: moved.every(r => r.stage === 'arrived' || r.stage === 'failed'),
  }
}

export const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// ── Steps ─────────────────────────────────────────────────────────────────
export type StepState = 'done' | 'now' | 'todo' | 'warn'
export interface Step {
  title: string
  state: StepState
  /** Right side: a time ("10:42"), a count ("1 of 3") or how long ("32 min"). */
  aside?: string
  sub?: string
  link?: { hash: string; href?: string }
  /** This step is where Recover goes (stuck or failed after leaving its network). */
  recover?: boolean
}

export const clock = (iso?: string | null) => {
  if (!iso) return undefined
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? undefined : d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
}
const since = (iso?: string | null, now = Date.now()) => {
  const t = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(t)) return undefined
  const m = Math.max(1, Math.round((now - t) / 60000))
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`
}

/** One network's journey: sent from it → Circle confirms → received on Arc. */
export function networkSteps(r: SettleProgressRow, now = Date.now()): Step[] {
  const sent = r.stage === 'bridging' || r.stage === 'verifying' || r.stage === 'arrived' || (r.stage === 'failed' && !!r.leftNetwork)
  const arrived = r.stage === 'arrived'
  const stuck = !arrived && sent && (r.stuck || r.stage === 'failed')
  return [
    { title: `Sent from ${r.label}`, state: sent ? 'done' : r.stage === 'sending' ? 'now' : r.stage === 'failed' ? 'warn' : 'todo',
      aside: sent ? clock(r.sentAt) : undefined,
      sub: sent ? `${usd(r.value ?? 0)} left your ${r.label} balance${r.fee ? ` · fee ${usd(r.fee)}` : ''}`
        : r.stage === 'failed' ? (r.message || "Didn't leave - your money is still there") : r.stage === 'sending' ? 'Signing and sending' : undefined,
      link: sent && r.burnHash ? { hash: r.burnHash, href: r.burnHref } : undefined },
    stuck
      ? { title: 'Taking longer than usual', state: 'warn', aside: since(r.sentAt, now), sub: 'Your money is safe. Recover checks it and finishes it on Arc.', recover: !!r.recoverable }
      : { title: arrived ? 'Confirmed by Circle' : 'Circle is confirming', state: arrived ? 'done' : sent ? 'now' : 'todo',
          sub: !arrived && sent ? 'Circle checks the transfer before it reaches Arc' : undefined },
    { title: arrived ? 'Received on Arc' : 'Credited to your Arc balance', state: arrived ? 'done' : 'todo',
      aside: arrived ? clock(r.arrivedAt) : undefined,
      sub: arrived ? `${usd(r.arrived ?? r.value ?? 0)} in your Arc balance` : r.value ? `${usd(Math.max(0, (r.value ?? 0)))} arrives` : undefined,
      link: arrived && r.arcHash ? { hash: r.arcHash, href: r.arcHref } : undefined },
  ]
}

/** Moving one network: you approved it, then its journey. */
export function singleSteps(r: SettleProgressRow, startedAt?: string | null, now = Date.now()): Step[] {
  const started = r.stage !== 'waiting'
  return [{ title: 'You approved it', state: started ? 'done' : 'now', aside: started ? clock(startedAt) : undefined }, ...networkSteps(r, now)]
}

/** Settle all as a whole: balances checked → sent from N networks → arriving on Arc → complete. */
export function overallSteps(rows: SettleProgressRow[], startedAt?: string | null, totals?: { expected: number; arrived: number }): Step[] {
  const s = summarize(rows)
  const moved = rows.filter(r => r.stage !== 'skipped')
  const skipped = s.groups.skipped
  const sending = moved.some(r => r.stage === 'waiting' || r.stage === 'sending')
  const allIn = moved.length > 0 && moved.every(r => r.stage === 'arrived')
  const net = (n: number) => `${n} network${n === 1 ? '' : 's'}`
  return [
    { title: 'Checked your balances', state: 'done', aside: clock(startedAt),
      sub: `${net(rows.length)}${skipped.length ? ` · ${skipped.map(r => r.label).join(', ')} skipped` : ''}` },
    { title: `Sent from ${net(moved.length)}`, state: sending ? 'now' : 'done', sub: 'All at once, one approval' },
    { title: 'Arriving on Arc', state: allIn ? 'done' : sending ? 'todo' : s.groups.attention.length ? 'warn' : 'now',
      aside: moved.length ? `${s.done} of ${moved.length}` : undefined,
      sub: s.groups.attention.length ? `${net(s.groups.attention.length)} need${s.groups.attention.length === 1 ? 's' : ''} attention - open it below` : 'Circle confirms each network' },
    { title: 'Settlement complete', state: allIn ? 'done' : 'todo', sub: `${usd(allIn ? totals?.arrived ?? s.arrived : totals?.expected ?? s.expected)} in your Arc balance` },
  ]
}
