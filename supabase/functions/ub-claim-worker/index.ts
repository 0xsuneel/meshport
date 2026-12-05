// supabase/functions/ub-claim-worker/index.ts
//
// Finishes "Bring Funds via Unified Balance" claims on the server, so they
// land on Arc even if the phone is locked or the app is closed.
//
// The device already did the only steps that need the user's key:
//   1. deposited USDC into Gateway on the source chain, and
//   2. signed the Gateway burn intent (recipient = the user's own Arc wallet)
//      - stored as ub_claim_intents.transfer_body.
// This worker (pg_cron, every minute) waits until Gateway shows the deposit
// as confirmed, submits the signed intent to POST /v1/transfer with
// enableForwarder=true (Circle's forwarder mints on Arc - no relayer gas),
// then polls GET /v1/transfer/{id} and writes the Activity row.
//
// A signed intent can only ever move the user's own Gateway balance to the
// recipient inside the signed spec, so storing it holds no spending power
// beyond finishing this exact claim. No private key is involved.

import { isCronOrLegacyServiceCaller } from '../_shared/cronAuth.ts'
import { createClient } from 'jsr:@supabase/supabase-js@2'

const GATEWAY = 'https://gateway-api-testnet.circle.com'
const ARC_EXPLORER = 'https://explorer.testnet.arc.io' // Arc's official explorer (docs.arc.io)
const WAIT_LIMIT_MS = 24 * 60 * 60 * 1000 // give up waiting for a confirmed deposit after 24h
const MAX_ERRORS = 20
// Completion push - same endpoint, secret and wording as claim-worker's
// notifyClaimComplete (CCTP claims). Unified Balance claims never sent one,
// so a Bring by Unified Balance finished silently unless the app was open.
const APP_BASE_URL = (Deno.env.get('APP_BASE_URL') || 'https://meshport.xyz').trim()
const PUSH_INTERNAL_SECRET = (Deno.env.get('PUSH_INTERNAL_SECRET') || '').trim()

function serviceKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (legacy) return legacy
  const raw = Deno.env.get('SUPABASE_SECRET_KEYS')
  if (raw) {
    try {
      const p = JSON.parse(raw)
      const c = p?.service_role ?? p?.SUPABASE_SERVICE_ROLE_KEY ?? Object.values(p ?? {})[0]
      if (typeof c === 'string' && c) return c
    } catch { /* fall through */ }
  }
  throw new Error('No Supabase service role key found')
}
const db = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey())

// Only the cron job (service-role JWT) may run the sweep. verify_jwt has
// already checked the signature; here we check the role claim.
function isServiceCaller(req: Request): boolean {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const part = jwt.split('.')[1]
  if (!part) return false
  try {
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))
    return json?.role === 'service_role'
  } catch { return false }
}

type Intent = { maxFee: string; spec: { sourceDomain: number; sourceDepositor: string; value: string; destinationRecipient: string } }

function intentsOf(body: any): Intent[] {
  const out: Intent[] = []
  for (const entry of Array.isArray(body) ? body : []) {
    if (entry?.burnIntent) out.push(entry.burnIntent)
    for (const i of entry?.burnIntentSet?.intents ?? []) out.push(i)
  }
  return out
}

const toAddress = (b32: string) => '0x' + String(b32).replace(/^0x/, '').slice(-40).toLowerCase()

async function gw(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; json: any }> {
  const r = await fetch(`${GATEWAY}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(15000),
  })
  const json = await r.json().catch(() => ({}))
  return { ok: r.ok, status: r.status, json }
}

/** true when every depositor's confirmed Gateway balance covers value + maxFee. */
async function depositConfirmed(intents: Intent[]): Promise<boolean> {
  const need = new Map<string, { domain: number; depositor: string; atomic: bigint }>()
  for (const i of intents) {
    const depositor = toAddress(i.spec.sourceDepositor)
    const key = `${i.spec.sourceDomain}:${depositor}`
    const cur = need.get(key) ?? { domain: Number(i.spec.sourceDomain), depositor, atomic: 0n }
    cur.atomic += BigInt(i.spec.value) + BigInt(i.maxFee ?? '0')
    need.set(key, cur)
  }
  const sources = [...need.values()].map(n => ({ domain: n.domain, depositor: n.depositor }))
  const res = await gw('/v1/balances', { method: 'POST', body: JSON.stringify({ token: 'USDC', sources }) })
  if (!res.ok) throw new Error(`balances http ${res.status}: ${JSON.stringify(res.json).slice(0, 200)}`)
  for (const n of need.values()) {
    const row = (res.json?.balances ?? []).find((b: any) =>
      Number(b.domain) === n.domain && String(b.depositor).toLowerCase() === n.depositor)
    // API returns a decimal string in USDC units.
    const [whole, frac = ''] = String(row?.balance ?? '0').split('.')
    const atomic = BigInt(whole || '0') * 1_000_000n + BigInt((frac + '000000').slice(0, 6))
    if (atomic < n.atomic) return false
  }
  return true
}

async function recordActivity(row: any, mintTx: string | null) {
  const key = row.deposit_tx ? String(row.deposit_tx).toLowerCase() : `ubclaim_${row.id}`
  const amount = Number(row.send_amount ?? row.amount)
  const sourceChain = row.source_chain === 'Polygon_Amoy_Testnet' ? 'Polygon_Sepolia' : row.source_chain
  const { error } = await db.from('activity').upsert({
    wallet_address:      String(row.wallet_address).toLowerCase(),
    tx_hash:             key,
    destination_tx_hash: mintTx ? mintTx.toLowerCase() : null,
    activity_type:       'claim',
    amount,
    usd_value:           amount,
    arrived_amount:      amount,
    token_symbol:        'USDC',
    source_chain:        sourceChain,
    destination_chain:   'Arc_Testnet',
    status:              'completed',
    explorer_url:        mintTx ? `${ARC_EXPLORER}/tx/${mintTx}` : null,
    metadata:            {
      route: 'ub', claimed_amount: Number(row.amount), ub_intent_id: row.id, server_finished: true,
      ...(row.merchant ? { merchant: true } : {}),
      ...(row.auto_convert ? { auto_convert: true, chains: row.source_chains ?? [] } : {}),
    },
  }, { onConflict: 'tx_hash,wallet_address', ignoreDuplicates: true })
  if (error) console.error('[ub-claim-worker] activity write failed', row.id, error.message)
}

async function processWaiting(row: any) {
  // Business auto-convert: the combined other-chain → Arc transfer is signed at
  // the deposit run and submitted at its scheduled time (an hour later).
  if (row.not_before && new Date(row.not_before).getTime() > Date.now()) return 'scheduled'
  const intents = intentsOf(row.transfer_body)
  if (intents.length === 0) {
    await db.from('ub_claim_intents').update({ status: 'failed', last_error: 'No burn intent in body' }).eq('id', row.id)
    return 'failed'
  }
  if (!(await depositConfirmed(intents))) {
    const since = Math.max(new Date(row.created_at).getTime(), row.not_before ? new Date(row.not_before).getTime() : 0)
    if (Date.now() - since > WAIT_LIMIT_MS) {
      // Funds (if any) are still in the user's Unified Balance; the app's
      // auto-finish / Recover takes over.
      await db.from('ub_claim_intents').update({ status: 'expired', last_error: 'Deposit never confirmed within 24h' }).eq('id', row.id)
      return 'expired'
    }
    return 'waiting'
  }
  const res = await gw('/v1/transfer?enableForwarder=true', { method: 'POST', body: JSON.stringify(row.transfer_body) })
  const transferId = res.json?.transferId
  if (res.ok && transferId) {
    await db.from('ub_claim_intents').update({ status: 'submitted', transfer_id: transferId, last_error: null }).eq('id', row.id)
    row.transfer_id = transferId
    return 'submitted'
  }
  const msg = `transfer http ${res.status}: ${JSON.stringify(res.json).slice(0, 300)}`
  const attempts = (row.attempts ?? 0) + 1
  await db.from('ub_claim_intents').update({
    attempts, last_error: msg, ...(attempts >= MAX_ERRORS ? { status: 'failed' } : {}),
  }).eq('id', row.id)
  return 'error'
}

async function notifyUbClaimComplete(row: any): Promise<void> {
  if (!PUSH_INTERNAL_SECRET) {
    console.warn('[ub-claim-worker] PUSH_INTERNAL_SECRET not set - skipping completion push, claim itself is unaffected')
    return
  }
  try {
    const wallet = String(row.wallet_address || '').toLowerCase()
    const { data: user } = await db.from('users').select('id').eq('wallet_address', wallet).maybeSingle()
    if (!user?.id) return
    const amount = Number(row.send_amount ?? row.amount) || 0
    const chains: string[] = Array.isArray(row.source_chains) && row.source_chains.length ? row.source_chains : [row.source_chain]
    const label = (c: string) => String(c || '').replace(/_Amoy_Testnet|_Sepolia|_Testnet|_Fuji/g, '').replace(/_/g, ' ')
    const chainLabel = chains.length > 1 ? `${chains.length} chains` : label(chains[0])
    const merchant = !!row.merchant
    await fetch(`${APP_BASE_URL}/api/push?action=send-internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${PUSH_INTERNAL_SECRET}` },
      body: JSON.stringify({
        userId: user.id,
        ...(merchant
          ? { title: 'Settled to Arc', body: `$${amount.toFixed(2)} USDC from ${chainLabel} is in your Arc balance` }
          : { title: `Bring from ${chainLabel}`, body: `$${amount.toFixed(2)} USDC arrived on Arc from ${chainLabel}` }),
        url: '/multichain',
        tag: `claim-complete-ub-${row.id}`,
      }),
    })
  } catch (e) {
    console.warn('[ub-claim-worker] completion push failed (non-fatal):', e instanceof Error ? e.message : e)
  }
}

async function processSubmitted(row: any) {
  const res = await gw(`/v1/transfer/${encodeURIComponent(row.transfer_id)}`)
  if (!res.ok) return 'pending'
  const status = String(res.json?.status ?? '')
  const mintTx = typeof res.json?.transactionHash === 'string' ? res.json.transactionHash : null
  if (status === 'finalized' || (status === 'confirmed' && mintTx)) {
    const { data: done } = await db.from('ub_claim_intents').update({ status: 'completed', mint_tx: mintTx, completed_at: new Date().toISOString(), last_error: null })
      .eq('id', row.id).neq('status', 'completed').select('id')
    await recordActivity(row, mintTx)
    // Only the run that actually completed it pushes (no duplicates).
    if ((done?.length ?? 0) > 0) await notifyUbClaimComplete(row)
    return 'completed'
  }
  if (status === 'failed' || status === 'expired') {
    const reason = res.json?.forwardingDetails?.failureReason ?? status
    await db.from('ub_claim_intents').update({ status: 'failed', last_error: `Gateway transfer ${reason}` }).eq('id', row.id)
    return 'failed'
  }
  return 'pending'
}

// Short inline follow-up after a transfer is submitted (see the end of the run).
const FOLLOW_MS = 40_000
const FOLLOW_POLL_MS = 2_500
// Claims waiting on their deposit, created in the last 45 min, are checked
// every 12s for the first 30s of a run.
const WAIT_FOLLOW_POLL_MS = 12_000
const WAIT_FOLLOW_MS = 30_000
const WAIT_FOLLOW_FRESH_MS = 45 * 60 * 1000

Deno.serve(async (req: Request) => {
  if (!isCronOrLegacyServiceCaller(req)) return new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 })
  const { data: rows, error } = await db.from('ub_claim_intents')
    .select('*').in('status', ['waiting', 'submitted'])
    .order('created_at', { ascending: true }).limit(50)
  if (error) return new Response(JSON.stringify({ error: error.message }), { status: 500 })

  const results: Record<string, string> = {}
  for (const row of rows ?? []) {
    try {
      results[row.id] = row.status === 'waiting' ? await processWaiting(row) : await processSubmitted(row)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      results[row.id] = `error: ${msg}`
      await db.from('ub_claim_intents').update({ last_error: msg.slice(0, 300) }).eq('id', row.id)
    }
  }

  // The forwarder mint on Arc takes seconds: follow the transfers this run
  // just submitted (or that are still minting) for a short while, instead of
  // leaving them for the next cron tick a minute later. Fresh claims still
  // waiting on their deposit are re-checked too, so a deposit that turns final
  // just after this tick is sent on within seconds rather than up to a minute
  // later. Runs in the background (the cron caller hangs up after a few
  // seconds) and ends well before the next tick, so two runs never submit
  // the same claim at once.
  const minting = (rows ?? []).filter(r => (results[r.id] === 'submitted' || results[r.id] === 'pending') && r.transfer_id)
  const fresh = Date.now() - WAIT_FOLLOW_FRESH_MS
  const waiting = (rows ?? []).filter(r => results[r.id] === 'waiting' && new Date(r.created_at).getTime() > fresh)
  if (minting.length || waiting.length) {
    const follow = (async () => {
      const until = Date.now() + FOLLOW_MS
      const waitUntil = Date.now() + WAIT_FOLLOW_MS
      const followMint = async (row: any) => {
        while (Date.now() < until) {
          await new Promise(r => setTimeout(r, FOLLOW_POLL_MS))
          try {
            if ((await processSubmitted(row)) !== 'pending') return
          } catch { /* next cron tick retries */ }
        }
      }
      await Promise.all([
        ...minting.map(followMint),
        ...waiting.map(async (row) => {
          // Last check starts by +24s, so even with slow Gateway answers it
          // is done before the next tick picks the same claim up.
          while (Date.now() + WAIT_FOLLOW_POLL_MS < waitUntil) {
            await new Promise(r => setTimeout(r, WAIT_FOLLOW_POLL_MS))
            try {
              const out = await processWaiting(row)
              if (out === 'submitted') return followMint(row)
              if (out !== 'waiting') return
            } catch { return /* next cron tick retries */ }
          }
        }),
      ])
    })().catch(e => console.error('[ub-claim-worker] follow failed:', e instanceof Error ? e.message : e))
    // @ts-ignore - EdgeRuntime is available in the Supabase Edge Functions runtime
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) EdgeRuntime.waitUntil(follow)
    else await follow
  }
  return new Response(JSON.stringify({ processed: rows?.length ?? 0, results }), { headers: { 'Content-Type': 'application/json' } })
})
