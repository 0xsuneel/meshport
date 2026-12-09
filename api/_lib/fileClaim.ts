// A Bring's claim, filed by the server that sent the burn (bridge-relay for
// EVM chains, solana-fee-payer for Solana) right after it's out - so the Bring
// is in History even when the app is closed or reloaded before it files the
// claim itself (9 Dec: 2 USDC from Ethereum arrived with nothing in History).
// claim-submit keeps one claim per burn, so the app's own filing afterwards
// gets the same claim.

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim()

/**
 * Files the claim as the signed-in person (their own sign-in, so claim-submit
 * makes the same checks as when the app files it). `burnedUnits`: what Circle
 * delivers (USDC base units, MeshPort's fee already taken); `feeUnits`:
 * MeshPort's fee. Best-effort: never throws.
 */
export async function fileClaimForBurn(authorization: string, wallet: string, sourceChain: string, txHash: string, burnedUnits: bigint, feeUnits: bigint, doFetch: typeof fetch = fetch): Promise<void> {
  if (!SUPABASE_URL || !/^Bearer\s+\S+/i.test(authorization) || burnedUnits <= 0n || !wallet) return
  const anon = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim()
  try {
    const r = await doFetch(`${SUPABASE_URL}/functions/v1/claim-submit`, {
      method: 'POST',
      headers: { Authorization: authorization, ...(anon ? { apikey: anon } : {}), 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress: wallet.toLowerCase(), sourceChain, amount: Number(burnedUnits) / 1e6, txHash, meshportFee: Number(feeUnits) / 1e6 }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!r.ok) console.warn('[file-claim] not filed here (the app files it)', sourceChain, txHash, r.status)
  } catch (e: any) {
    console.warn('[file-claim] not filed here (the app files it)', sourceChain, txHash, e?.message || e)
  }
}
