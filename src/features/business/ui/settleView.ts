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
  if (r.stage === 'failed') return r.leftNetwork ? "Didn't arrive yet - your money is safe, press Recover" : r.message || "Didn't finish"
  if (r.stuck) return 'Taking longer than usual - press Recover'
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
