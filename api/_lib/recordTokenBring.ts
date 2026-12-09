// An EURC / cirBTC Bring's History line, written by bridge-relay (which sends
// the transfer) - so it's in History even when the app is closed or reloaded
// before it writes it (9 Dec). This route has no `claims` row: the line is the
// record. Written as the signed-in person (their own sign-in, the same access
// rules as the app's own write), once the transfer is confirmed on its chain,
// then marked completed when Circle's forwarder delivers it on Arc. The app
// writes the same line (one per transfer and wallet: a duplicate is ignored)
// and marks it completed too, so whichever runs first, the result is the same.

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim()
const IRIS_BASES = ['https://iris-api-sandbox.circle.com', 'https://iris-api.circle.com']

// Mirror of src/lib/chainExplorers.ts EXPLORER_BASE (that file reads Vite's
// env, which the server doesn't have) - only for the line's explorer link.
const EXPLORER_BASE: Record<string, string> = {
  Ethereum_Sepolia: 'https://sepolia.etherscan.io',
  Base_Sepolia: 'https://sepolia.basescan.org',
  Arbitrum_Sepolia: 'https://sepolia.arbiscan.io',
  Optimism_Sepolia: 'https://sepolia-optimistic.etherscan.io',
  Polygon_Amoy_Testnet: 'https://amoy.polygonscan.com',
  Polygon_Sepolia: 'https://amoy.polygonscan.com',
  Avalanche_Fuji: 'https://subnets-test.avax.network/c-chain',
  HyperEVM_Testnet: 'https://explore-testnet.hyperpc.app',
  Sei_Testnet: 'https://testnet.seiscan.io',
  Sonic_Testnet: 'https://testnet.sonicscan.org',
  Unichain_Sepolia: 'https://unichain-sepolia.blockscout.com',
  World_Chain_Sepolia: 'https://sepolia.worldscan.org',
  Linea_Sepolia: 'https://sepolia.lineascan.build',
  Ink_Testnet: 'https://explorer-sepolia.inkonchain.com',
  XDC_Apothem: 'https://testnet.xdcscan.com',
  Plume_Testnet: 'https://testnet-explorer.plume.org',
  Monad_Testnet: 'https://testnet.monadscan.com',
}

export interface TokenBring {
  authorization: string
  wallet: string
  chainKey: string
  domain: number
  symbol: string
  decimals: number
  txHash: string
  /** What arrives on Arc (token base units, MeshPort's fee already taken). */
  receiveUnits: bigint
  feeUnits: bigint
}

const units = (v: bigint, decimals: number) => Number(v) / 10 ** decimals

/** The History line the app writes for this Bring (ActivityService.claim). */
export function tokenBringRow(b: TokenBring) {
  const base = EXPLORER_BASE[b.chainKey]
  const receive = units(b.receiveUnits, b.decimals)
  return {
    wallet_address: b.wallet.toLowerCase(),
    tx_hash: b.txHash.toLowerCase(),
    activity_type: 'claim',
    amount: receive,
    usd_value: receive,
    token_symbol: b.symbol,
    source_chain: b.chainKey,
    destination_chain: 'Arc_Testnet',
    status: 'pending',
    explorer_url: base ? `${base}/tx/${b.txHash.toLowerCase()}` : null,
    metadata: { route: 'cctpx', claimed_amount: receive, ...(b.feeUnits > 0n ? { meshport_fee: units(b.feeUnits, b.decimals) } : {}) },
  }
}

/**
 * After the transfer is sent: once `confirmed()` says it landed on its chain,
 * writes the History line, then marks it completed when Circle delivers it on
 * Arc (before `deadline`, ms). Best-effort: never throws; the app does the same.
 */
export async function recordTokenBring(b: TokenBring, confirmed: () => Promise<boolean>, deadline: number, doFetch: typeof fetch = fetch, pollMs = 3_000): Promise<void> {
  if (!SUPABASE_URL || !/^Bearer\s+\S+/i.test(b.authorization) || b.receiveUnits <= 0n || !b.wallet) return
  const anon = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim()
  const headers = { Authorization: b.authorization, ...(anon ? { apikey: anon } : {}), 'Content-Type': 'application/json' }
  try {
    if (!(await confirmed())) return
    const row = tokenBringRow(b)
    const put = await doFetch(`${SUPABASE_URL}/rest/v1/activity?on_conflict=tx_hash,wallet_address`, {
      method: 'POST', headers: { ...headers, Prefer: 'return=minimal,resolution=ignore-duplicates' }, body: JSON.stringify(row),
      signal: AbortSignal.timeout(10_000),
    })
    if (!put.ok && put.status !== 409) { console.warn('[token-bring] line not written here (the app writes it)', b.chainKey, b.txHash, put.status); return }
    // Circle's forwarder delivers it on Arc: its transaction completes the line.
    while (Date.now() < deadline) {
      const mint = await forwardTx(b.domain, b.txHash, doFetch)
      if (mint) {
        await doFetch(`${SUPABASE_URL}/rest/v1/activity?tx_hash=eq.${row.tx_hash}&wallet_address=eq.${row.wallet_address}&status=eq.pending`, {
          method: 'PATCH', headers: { ...headers, Prefer: 'return=minimal' },
          body: JSON.stringify({ status: 'completed', destination_tx_hash: mint.toLowerCase() }), signal: AbortSignal.timeout(10_000),
        })
        return
      }
      await new Promise(r => setTimeout(r, pollMs))
    }
  } catch (e: any) {
    console.warn('[token-bring] line not written here (the app writes it)', b.chainKey, b.txHash, e?.message || e)
  }
}

/** Circle's delivery transaction on Arc for this transfer, once it's done (null until then). */
async function forwardTx(domain: number, txHash: string, doFetch: typeof fetch): Promise<string | null> {
  for (const base of IRIS_BASES) {
    try {
      const r = await doFetch(`${base}/v2/messages/${domain}?transactionHash=${txHash}`, { signal: AbortSignal.timeout(6_000) })
      if (!r.ok) continue
      const m = ((await r.json()) as { messages?: Array<{ forwardTxHash?: string; forwardState?: string }> }).messages?.[0]
      if (!m) continue
      const state = String(m.forwardState ?? '').toUpperCase()
      if (m.forwardTxHash && /^0x[0-9a-fA-F]{64}$/.test(m.forwardTxHash) && (state === 'COMPLETE' || state === 'CONFIRMED')) return m.forwardTxHash
      return null
    } catch { /* the other Iris */ }
  }
  return null
}
