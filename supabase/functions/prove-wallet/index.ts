// prove-wallet - proof that this session holds a wallet, before it may create
// a MeshPort account for it (5 Dec 2026).
//
// Why: the users table let any session insert a row with ANY wallet address,
// so someone could register (squat) another person's wallet before they did;
// the unique wallet index then kept the real owner out. Now the insert rule
// (public.session_proved_wallet) needs a proof row that only this function
// writes, after checking:
//   1. the request's JWT → the session id (auth.uid),
//   2. the signed message names exactly that session and this wallet, and is
//      at most 10 minutes old,
//   3. the signature recovers that wallet.
//
// Message (signed with personal_sign / signMessage, in the wallet frame; the
// "MeshPort sign-in" prefix is one the frame signs without a payment prompt):
//   MeshPort sign-in
//   New account: <0x address>
//   Session: <auth uid>
//   Time: <ISO timestamp>
//
// A proof is good for one hour (the database checks proved_at).
import { createClient } from 'jsr:@supabase/supabase-js@2'
import { verifyMessage } from 'npm:viem@2'
import { handleOptionsFor, jsonFor } from '../_shared/cors.ts'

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

const MAX_AGE_MS = 10 * 60 * 1000
const MSG = /^MeshPort sign-in\nNew account: (0x[0-9a-fA-F]{40})\nSession: ([0-9a-f-]{36})\nTime: (\S+)$/

Deno.serve(async req => {
  const pre = handleOptionsFor(req)
  if (pre) return pre
  if (req.method !== 'POST') return jsonFor(req, { error: 'Method not allowed' }, 405)

  // 1. Who is calling (the session this request carries).
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: authData } = await db.auth.getUser(jwt).catch(() => ({ data: null as any }))
  const sessionId: string | undefined = authData?.user?.id
  if (!sessionId) return jsonFor(req, { error: 'Not signed in' }, 401)

  let body: any = {}
  try { body = await req.json() } catch { /* validated below */ }
  const message = String(body.message ?? '')
  const signature = String(body.signature ?? '')
  if (message.length > 300 || !/^0x[0-9a-f]{130}$/i.test(signature)) return jsonFor(req, { error: 'Bad request' }, 400)

  // 2. The message names this session and is fresh.
  const m = MSG.exec(message)
  if (!m || m[2].toLowerCase() !== sessionId.toLowerCase()) return jsonFor(req, { error: 'Message does not match this sign-in' }, 400)
  const at = Date.parse(m[3])
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > MAX_AGE_MS) return jsonFor(req, { error: 'Sign-in message expired' }, 400)

  // 3. The wallet signed it.
  let ok = false
  try { ok = await verifyMessage({ address: m[1] as `0x${string}`, message, signature: signature as `0x${string}` }) } catch { ok = false }
  if (!ok) return jsonFor(req, { error: 'Signature does not match this wallet' }, 403)

  const wallet = m[1].toLowerCase()
  const { error } = await db.from('wallet_ownership_proofs')
    .upsert({ auth_uid: sessionId, wallet, proved_at: new Date().toISOString() }, { onConflict: 'auth_uid,wallet' })
  if (error) return jsonFor(req, { error: 'Could not record proof' }, 500)
  return jsonFor(req, { ok: true })
})
