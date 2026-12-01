// A settlement record's networks as Settle all sheet rows. While this phone
// runs the settlement, its live stage per network (sending / bridging /
// verifying) is finer than the record's, so it is used when given.
import type { Settlement, SettlementLeg } from '@/lib/settlements'
import type { SettleProgressRow } from './ui/types'
import { LEG_STUCK_AFTER_MS } from '@/lib/settlementRecovery'
import { chainLogoSrc } from '@/lib/chainLogos'
import { arcExplorerTxUrl, explorerTxUrl } from '@/lib/chainExplorers'
import { chainLabel, type RunRow } from './settlement'

const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** A settlement that still needs looking at: running, or a network that didn't arrive. */
export function needsAttention(s: Settlement, now = Date.now()): boolean {
  return s.status === 'running' || s.legs.some(l => l.status === 'failed' || isStuck(l, now))
}

/** Left its network, not on Arc, and much slower than usual. */
export function isStuck(l: SettlementLeg, now = Date.now()): boolean {
  if (l.status !== 'sent' && l.status !== 'sending') return false
  if (l.status === 'sending' && !l.burnTxHash) return false
  return now - Date.parse(l.updatedAt) > LEG_STUCK_AFTER_MS
}

export function legStage(l: SettlementLeg, live?: RunRow): SettleProgressRow['stage'] {
  switch (l.status) {
    case 'arrived': return 'arrived'
    case 'skipped': return 'skipped'
    case 'failed': return 'failed'
    case 'planned': return live?.stage === 'sending' ? 'sending' : 'waiting'
    case 'sending': return l.burnTxHash ? 'bridging' : 'sending'
    case 'sent': return live && (live.stage === 'verifying' || live.stage === 'bridging') ? live.stage : 'bridging'
    default: return 'waiting'
  }
}

export function legRows(s: Settlement, live: RunRow[] = [], recover: Record<string, SettleProgressRow['recover']> = {}, now = Date.now()): SettleProgressRow[] {
  return s.legs.map(l => {
    const run = live.find(r => r.id === l.chain)
    const stage = legStage(l, run)
    const value = l.amount ?? l.plannedAmount
    const left = !!l.burnTxHash || l.status === 'sent' || l.status === 'arrived'
    return {
      id: l.id, label: chainLabel(l.chain), logo: chainLogoSrc(l.chain),
      amount: usd(stage === 'arrived' ? (l.arrivedAmount ?? value) : value), stage,
      message: l.status === 'skipped' ? l.reason ?? undefined : run?.message,
      value, arrived: l.arrivedAmount ?? undefined, fee: l.meshportFee ?? undefined,
      leftNetwork: left,
      stuck: stage !== 'arrived' && stage !== 'failed' && isStuck(l, now),
      // Only a leg that left its network and has a claim can be finished.
      recoverable: left && !!l.claimId,
      recover: recover[l.id],
      burnHash: l.burnTxHash ?? undefined, burnHref: l.burnTxHash ? explorerTxUrl(l.chain, l.burnTxHash) ?? undefined : undefined,
      arcHash: l.arcTxHash ?? undefined, arcHref: l.arcTxHash ? arcExplorerTxUrl(l.arcTxHash) ?? undefined : undefined,
      // A leg's last change: when it was sent (still moving) or when it landed.
      sentAt: stage !== 'arrived' ? l.updatedAt : undefined,
      arrivedAt: stage === 'arrived' ? l.updatedAt : undefined,
    }
  })
}
