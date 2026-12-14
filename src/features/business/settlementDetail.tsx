// A settlement from Business → Settlements as the app's history card
// (19 Nov 2026): the same card Activity shows for it.
import type { TxDetail } from '@/components/ui/TxDetailPage'
import { ownAccountName } from '@/lib/ownName'
import type { Claim } from '@/lib/claimService'
import { arcExplorerTxUrl, explorerTxUrl } from '@/lib/chainExplorers'
import { chainLabel } from './settlement'
import { settlementCounts, type Settlement, type SettlementLeg } from '@/lib/settlements'

/** Each transaction once: the same hash (e.g. one Arc transfer for several networks) isn't listed twice. */
export function uniqueHashes<T extends { hash: string }>(list: T[]): T[] {
  const seen = new Set<string>()
  return list.filter(h => { const k = h.hash.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
}

/** The exact amount (up to 6 decimals, no trailing zeros). */
const exact = (n: number) => String(Number(n.toFixed(6)))

export function settlementDetail(c: Claim, me: { handle?: string; address?: string }): TxDetail {
  const ok = c.status === 'completed'
  const failed = c.status === 'failed'
  const other = chainLabel(c.sourceChain) || 'the other chain'
  const amount = c.arrivedAmount ?? c.amount
  const at = new Date(c.completedAt || c.createdAt)
  const when = `${at.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}, ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
  const sourceHash = c.bridgeTxHash || c.txHash || null
  const sourceHref = sourceHash ? explorerTxUrl(c.sourceChain, sourceHash) : null
  const arcHref = c.destinationTxHash ? arcExplorerTxUrl(c.destinationTxHash) : null
  const fee = c.arrivedAmount != null && c.amount > c.arrivedAmount ? c.amount - c.arrivedAmount : null
  return {
    title: 'Settlement details', status: ok ? 'success' : failed ? 'failed' : 'pending',
    amountLabel: 'Amount settled', amount: `+$${exact(amount)}`, unit: 'USDC',
    pill: { icon: 'hub', text: ok ? 'Settled to Arc' : failed ? 'Settlement' : 'Settling to Arc' },
    // Cross-chain, as a transfer's receipt (15 Dec 2026): the two addresses
    // and their chains, then what left and what landed, with the fee.
    parties: [
      { label: 'From', name: ownAccountName(), address: c.walletAddress || me.address, chain: other, addressOnly: true },
      { label: 'To', name: ownAccountName(), address: me.address, chain: 'Arc', addressOnly: true },
    ],
    flow: !failed ? {
      sent: { label: 'Sent', value: `$${exact(c.amount)}` },
      got: { label: ok ? 'Arrived' : 'Arriving', value: `$${exact(amount)}` },
      ...(fee && fee > 0 ? { fee: `$${exact(fee)}` } : {}),
    } : undefined,
    steps: ['Settlement approved', <>Sent on <b>{other}</b></>, <>Confirmed by <b>Circle</b></>, <>Delivered on <b>Arc</b></>],
    whenLabel: 'Settled at', when,
    hashes: uniqueHashes([
      ...(sourceHash ? [{ label: `Sent on ${other}`, hash: sourceHash, href: sourceHref ?? undefined }] : []),
      ...(c.destinationTxHash ? [{ label: 'Received on Arc', hash: c.destinationTxHash, href: arcHref ?? undefined }] : []),
    ]),
    detailsTitle: 'Settlement details',
    details: [
      { label: 'Status', value: ok ? 'Completed' : failed ? 'Failed' : 'Processing', tone: ok ? 'ok' : failed ? 'bad' : undefined },
      ...(c.meshportFee ? [{ label: 'MeshPort fee', value: `$${exact(c.meshportFee)} USDC` }] : []),
    ],
    promo: false,
  }
}

/**
 * A Settle all record as one receipt: the settlement ID and total, then each
 * network - its amount and both hashes (sent on it, received on Arc), or why
 * it was skipped (its money never left).
 */
export function settlementRecordDetail(s: Settlement, me: { handle?: string; address?: string }): TxDetail {
  const counts = settlementCounts(s)
  const ok = s.status === 'completed' || s.status === 'partial'
  const failed = s.status === 'failed'
  const at = new Date(s.finishedAt || s.createdAt)
  const when = `${at.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}, ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`
  const nets = (n: number) => `${n} network${n === 1 ? '' : 's'}`
  const legLine = (l: SettlementLeg) => {
    const amt = `$${exact(l.arrivedAmount ?? l.amount ?? l.plannedAmount)}`
    if (l.status === 'arrived') return `${amt} · arrived`
    if (l.status === 'skipped') return `Skipped · ${l.reason ?? 'not sent'}`
    if (l.status === 'failed') return `${amt} · needs attention`
    return `${amt} · on its way`
  }
  const skipped = s.legs.filter(l => l.status === 'skipped')
  const arcTransfers = new Set(s.legs.map(l => l.arcTxHash).filter(Boolean)).size
  return {
    title: 'Settlement details', status: ok ? 'success' : failed ? 'failed' : 'pending',
    amountLabel: 'Amount settled', amount: `+$${exact(s.arrivedTotal)}`, unit: 'USDC',
    pill: { icon: 'hub', text: counts.arrived === counts.networks ? nets(counts.networks) : `${counts.arrived} of ${nets(counts.networks)}` },
    // Why a network was left out, in plain sight (its money never left it).
    reason: skipped.length ? <>{skipped.map(l => <span key={l.id} className="block"><b>{chainLabel(l.chain)} skipped.</b> {l.reason ?? 'Not sent.'}</span>)}</> : undefined,
    parties: [
      { label: 'From', name: ownAccountName(), address: s.walletAddress || undefined, chain: nets(counts.moved) },
      { label: 'To', name: 'You', you: true, handle: me.handle, address: me.address, chain: 'Arc' },
    ],
    steps: ['Settle all started', <>Sent on <b>{nets(counts.moved)}</b></>, <>Confirmed by <b>Circle</b></>, <>Delivered on <b>Arc</b></>],
    whenLabel: s.status === 'running' ? 'Started at' : 'Settled at', when,
    hashes: uniqueHashes(s.legs.flatMap(l => [
      ...(l.burnTxHash ? [{ label: `Sent on ${chainLabel(l.chain)}`, hash: l.burnTxHash, href: explorerTxUrl(l.chain, l.burnTxHash) ?? undefined }] : []),
      ...(l.arcTxHash ? [{ label: `${chainLabel(l.chain)} received on Arc`, hash: l.arcTxHash, href: arcExplorerTxUrl(l.arcTxHash) ?? undefined }] : []),
    ])),
    // Each network as its own journey: sent there, received on Arc.
    hashGroups: (() => {
      const seen = new Set<string>()
      return s.legs.filter(l => l.burnTxHash || l.arcTxHash).map(l => {
        const net = chainLabel(l.chain)
        const steps = [
          ...(l.burnTxHash ? [{ label: `Sent on ${net}`, hash: l.burnTxHash, href: explorerTxUrl(l.chain, l.burnTxHash) ?? undefined }] : []),
          ...(l.arcTxHash ? [{ label: 'Received on Arc', hash: l.arcTxHash, href: arcExplorerTxUrl(l.arcTxHash) ?? undefined }] : []),
        ].filter(h => { const k = h.hash.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
        const amt = l.arrivedAmount ?? l.amount ?? l.plannedAmount
        return {
          title: `${net} → Arc`, amount: `$${exact(amt)}`,
          note: l.status === 'arrived' ? undefined : l.status === 'failed' ? 'Needs attention' : 'On its way to Arc',
          steps,
        }
      }).filter(g => g.steps.length)
    })(),
    reference: { label: 'Settlement ID', value: s.code },
    detailsTitle: 'Settlement details',
    details: [
      { label: 'Settlement ID', value: s.code, copy: s.code },
      { label: 'Status', value: s.status === 'completed' ? 'Completed' : s.status === 'partial' ? 'Completed · some networks need attention' : failed ? 'Not completed' : 'Processing',
        tone: s.status === 'completed' ? 'ok' : failed ? 'bad' : undefined },
      { label: 'Networks', value: counts.skipped ? `${counts.arrived} of ${counts.networks} · ${counts.skipped} skipped` : `${counts.arrived} of ${counts.networks}` },
      // Each network lands on Arc as its own transfer - what ArcScan shows.
      ...(arcTransfers > 0 ? [{ label: 'On Arc', value: `Arrived in ${arcTransfers} transfer${arcTransfers === 1 ? '' : 's'} (one per network)` }] : []),
      ...s.legs.map(l => ({ label: chainLabel(l.chain), value: legLine(l),
        tone: l.status === 'arrived' ? 'ok' as const : l.status === 'failed' ? 'bad' as const : undefined })),
      ...(s.feesTotal > 0 ? [{ label: 'MeshPort fee', value: `$${exact(s.feesTotal)} USDC` }] : []),
    ],
    promo: false,
  }
}
