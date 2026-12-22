// multichain-reward (18 Nov 2026): a multichain transfer that left Arc earns
// a scratch card and moves the multichain offer - but only once the server
// has checked the transfer ON-CHAIN. The app's own multichain records can be
// written by the app, so they're never trusted for rewards.
//
// POST { txHash }  (the transfer's Arc-side transaction: the CCTP burn, or
// the Gateway deposit). Checked on Arc:
//   • it succeeded and was sent by the signed-in person's wallet,
//   • it is recent (the last 6 hours),
//   • it is a real cross-chain transfer: a CCTP MessageSent from Circle's
//     MessageTransmitterV2, or a deposit into Circle's Gateway wallet,
//   • the amount = the USDC / EURC that really left Arc (amount.ts), 1 cent or more.
// Then it is recorded once (verified_transfers, unique tx hash); a trigger
// there grants the card and the offer step within the daily limits.
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { handleOptions, json } from '../_shared/cors.ts'
import { getServiceRoleKey } from '../_shared/serviceKey.ts'
import { MIN_MICRO, movedMicro } from './amount.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = getServiceRoleKey('multichain-reward')
const ARC_RPC = (Deno.env.get('ARC_RPC_URL') ?? 'https://rpc.testnet.arc.io').trim()

const MAX_AGE_S = 6 * 3600

async function rpc(method: string, params: unknown[]) {
  const r = await fetch(ARC_RPC, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const j = await r.json()
  if (j?.error) throw new Error(j.error.message ?? 'rpc error')
  return j?.result
}

Deno.serve(async (req) => {
  const pre = handleOptions(req)
  if (pre) return pre
  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405)
  let body: any
  try { body = await req.json() } catch { return json({ ok: false, error: 'Invalid JSON body' }, 400) }
  const txHash = String(body?.txHash ?? '').trim().toLowerCase()
  if (!/^0x[0-9a-f]{64}$/.test(txHash)) return json({ ok: false, error: 'txHash must be a transaction hash' }, 400)

  const supabase = createClient(SUPABASE_URL, SERVICE_KEY)
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: authData } = jwt ? await supabase.auth.getUser(jwt) : { data: { user: null } }
  const uid = authData?.user?.id
  if (!uid) return json({ ok: false, error: 'Please sign in again' }, 401)
  const { data: me } = await supabase.from('users').select('id, wallet_address, account_type').eq('auth_uid', uid).maybeSingle()
  if (!me?.id || !me.wallet_address) return json({ ok: false, error: 'Account not linked to this session' }, 403)
  if ((me.account_type ?? 'personal') === 'business') return json({ ok: true, counted: false, reason: 'business' })
  const wallet = String(me.wallet_address).toLowerCase()

  // Already recorded: nothing more to do.
  const { data: seen } = await supabase.from('verified_transfers').select('id').eq('tx_hash', txHash).maybeSingle()
  if (seen) return json({ ok: true, counted: false, reason: 'already' })

  let receipt: any
  try { receipt = await rpc('eth_getTransactionReceipt', [txHash]) } catch { return json({ ok: false, error: 'Arc could not be reached - try again' }, 503) }
  if (!receipt) return json({ ok: false, error: 'Not confirmed yet' }, 409)
  if (receipt.status !== '0x1') return json({ ok: true, counted: false, reason: 'failed' })
  if (String(receipt.from ?? '').toLowerCase() !== wallet) return json({ ok: false, error: 'Not your transaction' }, 403)

  let block: any
  try { block = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]) } catch { return json({ ok: false, error: 'Arc could not be reached - try again' }, 503) }
  if (!block?.timestamp) return json({ ok: false, error: 'Arc could not be reached - try again' }, 503)
  const age = Math.floor(Date.now() / 1000) - Number(BigInt(block.timestamp))
  if (age > MAX_AGE_S) return json({ ok: true, counted: false, reason: 'too_old' })

  const micro = movedMicro(receipt.logs ?? [], wallet)
  if (micro === null) return json({ ok: true, counted: false, reason: 'not_a_transfer' })
  if (micro < MIN_MICRO) return json({ ok: true, counted: false, reason: 'no_amount' })
  const usd = Number(micro) / 1e6

  const { error } = await supabase.from('verified_transfers').insert({
    tx_hash: txHash, user_id: String(me.id), wallet, amount_usd: usd, kind: 'multichain',
  })
  if (error && !/duplicate|unique/i.test(error.message)) {
    console.error('[multichain-reward] insert failed:', error.message)
    return json({ ok: false, error: 'Could not record the transfer - try again' }, 500)
  }
  return json({ ok: true, counted: !error, usd })
})
