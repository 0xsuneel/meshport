// src/lib/businessArrivals.ts
//
// "Payment received" the moment USDC lands in a business wallet on another
// network (1 Dec 2026). Alchemy's webhook (or the indexer) writes a
// chain_events row 1-3 s after the transfer; merchant-pay's payment check
// only records the payment ~15 s later (it verifies it on-chain and finds
// who sent a bridged one). The business app listens to chain_events for its
// own wallet and raises the card and voice from the first signal; the
// payment check's record arrives later under the same chain + tx, so the
// alert never repeats.
//
// Not a payment (no alert): the business's own money - a transfer from its
// own address, or a bridge (mint) arriving where the business itself just
// sent USDC from Arc - and anything but USDC.
import { supabase } from '@/lib/supabase'
import { subscribeWithRetry } from '@/lib/chatService'
import { externalChainKey } from '@/blockchain/chains'

const ZERO = '0x0000000000000000000000000000000000000000'
/** How far back the business's own transfer to a network explains a mint arriving there. */
const OWN_TRANSFER_WINDOW_MS = 30 * 60_000

export type Arrival = { id: string; chain: string; txHash: string; from: string; amount: number; createdAt: string; mint: boolean }

/** A chain_events row as an arrival into this wallet on another network, or null. */
export function arrivalFrom(row: any, wallet: string): Arrival | null {
  if (!row || row.event_type !== 'transfer_detected') return null
  const chainId = String(row.chain_id ?? '')
  if (!chainId || chainId === 'arc') return null
  if (String(row.wallet_address ?? '').toLowerCase() !== wallet.toLowerCase()) return null
  const assets: string[] = Array.isArray(row.assets) ? row.assets : []
  if (!assets.includes('USDC')) return null
  const m = row.metadata ?? {}
  const amount = Number(m.amount)
  const tx = String(row.tx_hash ?? '').toLowerCase()
  if (!(amount > 0) || !/^0x[0-9a-f]{64}$/.test(tx)) return null
  const from = String(m.from ?? m.sender ?? ZERO).toLowerCase()
  if (from === wallet.toLowerCase()) return null // its own money moving
  return { id: String(row.id), chain: externalChainKey(chainId), txHash: tx, from, amount, createdAt: String(row.created_at ?? new Date().toISOString()), mint: from === ZERO }
}

/** A bridge mint the business caused itself: it sent USDC from Arc to this network just now. */
export async function isOwnBridgeArrival(wallet: string, a: Arrival): Promise<boolean> {
  if (!a.mint) return false
  const chains = [a.chain, a.chain === 'Polygon_Sepolia' ? 'Polygon_Amoy_Testnet' : a.chain]
  try {
    const { data } = await supabase.from('activity').select('id, destination_tx_hash')
      .eq('wallet_address', wallet.toLowerCase()).eq('activity_type', 'bridge').in('destination_chain', chains)
      .gte('created_at', new Date(Date.now() - OWN_TRANSFER_WINDOW_MS).toISOString()).limit(5)
    return (data ?? []).some((r: any) => !r.destination_tx_hash || String(r.destination_tx_hash).toLowerCase() === a.txHash)
  } catch {
    return false
  }
}

/**
 * Who sent a bridged payment (a mint names no sender): the payer's own
 * MeshPort transfer to this business (business_bridge_sender). Waits at most
 * `waitMs`; null when unknown (then the card says "from a bridge").
 */
export async function bridgeSender(wallet: string, a: Arrival, waitMs = 1500): Promise<{ wallet: string; username: string | null } | null> {
  if (!a.mint) return null
  const ask = Promise.resolve(supabase.rpc('business_bridge_sender', { p_wallet: wallet, p_chain: a.chain, p_tx: a.txHash, p_amount: a.amount }))
    .then(({ data }) => {
      const w = typeof data?.wallet === 'string' && /^0x[0-9a-f]{40}$/.test(data.wallet) ? data.wallet : null
      return w ? { wallet: w, username: typeof data?.username === 'string' && data.username ? String(data.username).replace(/\.arc$/i, '') : null } : null
    }, () => null)
  return Promise.race([ask, new Promise<null>(r => setTimeout(() => r(null), waitMs))])
}

/** New arrivals into this business wallet on other networks, live. */
export function subscribeBusinessArrivals(wallet: string, onArrival: (a: Arrival) => void): () => void {
  const w = wallet.toLowerCase()
  return subscribeWithRetry(supabase, `biz-arrivals-${w}`, c => c
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chain_events', filter: `wallet_address=eq.${w}` }, payload => {
      const a = arrivalFrom((payload as any)?.new, w)
      if (a) onArrival(a)
    }))
}
