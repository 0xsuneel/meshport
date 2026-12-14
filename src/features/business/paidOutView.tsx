// Business → Payments → Paid out: money the business sent - Pay staff and
// supplier runs (one row per run, everyone paid inside), single payments and
// cross-chain (Multichain) transfers from Arc to another network -
// newest first, by day. Rows and the detail page are the wallet's own
// Activity ones, so a run reads the same everywhere.
import { useEffect, useMemo, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { ArrowUpRight } from 'lucide-react'
import { fetchActivity, type ActivityRecord } from '@/lib/ActivityService'
import { ActivityRow, DetailSheet, HistoryDay, groupByDate } from '@/features/activity/ActivityPage'
import { Skeleton } from './ui'

const LIMIT = 60
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** What counts as paid out: sent payments, sent bulk runs and cross-chain transfers out of Arc that didn't fail. */
export function isPaidOut(r: ActivityRecord): boolean {
  if (r.status === 'failed') return false
  if (r.activityType === 'send') return true
  // Multichain transfer: USDC (or EURC / cirBTC) sent from Arc to another network.
  if (r.activityType === 'bridge') return !r.sourceChain || /^arc/i.test(r.sourceChain)
  return r.activityType === 'bulk' && r.metadata?.direction !== 'received'
}

export default function PaidOutView({ walletAddress }: { walletAddress: string | null }) {
  const [rows, setRows] = useState<ActivityRecord[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [selected, setSelected] = useState<ActivityRecord | null>(null)

  useEffect(() => {
    if (!walletAddress) { setRows([]); return }
    let live = true
    setRows(null); setFailed(false)
    const meta = { failed: false }
    Promise.all([
      fetchActivity(walletAddress, { activityType: 'bulk', limit: LIMIT, meta }),
      fetchActivity(walletAddress, { activityType: 'send', limit: LIMIT, meta }),
      fetchActivity(walletAddress, { activityType: 'bridge', limit: LIMIT, meta }),
    ]).then(([bulk, send, bridge]) => {
      if (!live) return
      const seen = new Set<string>()
      const list = [...bulk, ...send, ...bridge].filter(isPaidOut).filter(r => !seen.has(r.id) && !!seen.add(r.id))
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      setRows(list); setFailed(meta.failed)
    }).catch(() => { if (live) { setRows([]); setFailed(true) } })
    return () => { live = false }
  }, [walletAddress])

  const groups = useMemo(() => groupByDate(rows ?? []), [rows])
  // This month's total, for the card on top.
  const month = useMemo(() => {
    const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime()
    const list = (rows ?? []).filter(r => new Date(r.createdAt).getTime() >= start)
    return { total: list.reduce((s, r) => s + (Number(r.usdValue) || Number(r.amount) || 0), 0), count: list.length }
  }, [rows])

  return (
    <div className="pb-6">
      {rows === null ? (
        <div className="flex flex-col gap-2 px-5 pt-3">{[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center text-center py-14 px-8">
          <span className="inline-flex items-center justify-center size-12 rounded-2xl bg-surface border border-border mb-3"><ArrowUpRight className="size-5 text-text-muted" /></span>
          <p className="text-sm font-medium text-text-secondary">{failed ? 'Could not load payments sent' : 'Nothing paid out yet'}</p>
          <p className="text-xs text-text-muted mt-1 max-w-[260px]">Payments to staff and suppliers and transfers to other networks show up here, with everyone paid and the transaction.</p>
        </div>
      ) : (
        <>
          <div className="mx-5 mt-3 flex items-center justify-between rounded-2xl bg-surface border border-card-border px-4 py-3">
            <span className="text-[13px] text-text-secondary">Paid out this month</span>
            <span className="text-right">
              <span className="block text-[15px] font-bold tabular-nums text-text-primary">{money(month.total)}</span>
              <span className="block text-[12px] text-text-muted">{month.count} {month.count === 1 ? 'payment' : 'payments'}</span>
            </span>
          </div>
          {groups.map(group => (
            <div key={group.label} className="px-4">
              <HistoryDay label={group.label}>
                {group.items.map((item, i, arr) => (
                  <ActivityRow key={item.id} record={item} inPanel timeOnly isFirst={i === 0} isLast={i === arr.length - 1} onSelect={() => setSelected(item)} />
                ))}
              </HistoryDay>
            </div>
          ))}
        </>
      )}
      <AnimatePresence>
        {selected && <DetailSheet key="detail" record={selected} onClose={() => setSelected(null)} />}
      </AnimatePresence>
    </div>
  )
}
