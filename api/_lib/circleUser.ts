// Circle user-controlled wallets: the server half (/api/circle-wallet, served
// by api/circle-wallet.ts).
//
// The app signs in with Google through Circle's Web SDK. Circle's API needs
// MeshPort's API key, which must stay on the server, so every Circle call
// the app makes goes through here. Nothing here can move money on its own:
//   - every wallet call carries the user's own userToken (from their Google
//     sign-in), so Circle only acts on that user's wallets;
//   - the calls that sign only CREATE a challenge. The user's browser must
//     still run it with the userToken AND the encryptionKey, which never
//     reach this server.
//
// The wallet is one EOA of type EVM-TESTNET: the same address on every EVM
// chain, and Circle signs a raw transaction for any of them
// (POST /user/sign/transaction). MeshPort then sends the signed transaction
// itself, exactly as it did with keys it held. MeshPort's relayer wallet
// already signs on Arc this way (_lib/relayerSigner.ts).

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { randomUUID } from 'node:crypto'
import { sharedAllow } from './sharedRateLimit'

const CIRCLE_API = 'https://api.circle.com/v1/w3s'
export const WALLET_CHAIN = 'EVM-TESTNET'
/** Used only if Circle refuses EVM-TESTNET when a user is first set up. */
export const FALLBACK_CHAIN = 'ARC-TESTNET'
/** The account's Solana wallet (docs/SOLANA.md): a second Circle wallet with its own address (testnet, like WALLET_CHAIN). */
export const SOLANA_WALLET_CHAIN = 'SOL-DEVNET'

export class CircleError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) { super(message) }
}

async function circle(path: string, opts: { body?: unknown; userToken?: string; method?: string } = {}): Promise<any> {
  const apiKey = (process.env.CIRCLE_API_KEY || '').trim()
  if (!apiKey) throw new CircleError('Circle is not set up on the server', 500)
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', accept: 'application/json' }
  if (opts.userToken) headers['X-User-Token'] = opts.userToken
  const r = await fetch(CIRCLE_API + path, {
    method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'),
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(15_000),
  })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) throw new CircleError(j?.message || `Circle request failed (${r.status})`, r.status, typeof j?.code === 'number' ? j.code : undefined)
  return j?.data ?? {}
}

const str = (v: unknown, max = 20_000): string | null => (typeof v === 'string' && v.length > 0 && v.length <= max ? v : null)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Only MeshPort's own pages (and local development) may call this. */
export function originAllowed(origin: string | undefined): boolean {
  if (!origin) return true // same-origin requests from some browsers carry none
  const allowed = (process.env.ALLOWED_ORIGIN || 'https://meshport.xyz').split(',').map(s => s.trim()).filter(Boolean)
  if (allowed.includes(origin)) return true
  try {
    const u = new URL(origin)
    return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === 'meshport.xyz' || u.hostname === 'www.meshport.xyz'
  } catch { return false }
}

interface Wallet { id: string; address: string; blockchain: string; state?: string }
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const isSolanaChain = (b: unknown) => b === 'SOL' || b === 'SOL-DEVNET'
function walletsOf(d: any): Wallet[] {
  return (Array.isArray(d?.wallets) ? d.wallets : [])
    .filter((w: any) => w && typeof w.id === 'string' && w.state !== 'FROZEN'
      && (/^0x[0-9a-fA-F]{40}$/.test(w.address) || (isSolanaChain(w.blockchain) && SOLANA_ADDRESS.test(w.address))))
    // EVM addresses lowercased; Solana addresses are case-sensitive and kept as they are.
    .map((w: any) => ({ id: w.id, address: isSolanaChain(w.blockchain) ? w.address : w.address.toLowerCase(), blockchain: String(w.blockchain), state: w.state }))
}

/** The request's action, run. Exported for tests. */
export async function runCircleAction(body: any): Promise<{ status: number; json: unknown }> {
  const action = str(body?.action, 40)
  const userToken = str(body?.userToken, 4000)
  const ok = (json: unknown) => ({ status: 200, json })
  const bad = (error: string) => ({ status: 400, json: { error } })

  switch (action) {
    // Wake-up when a pay screen opens: no Circle call, nothing changes.
    case 'ping': return ok({ pong: true })
    // Before Google: Circle ties the sign-in to this browser.
    case 'device-token': {
      const deviceId = str(body?.deviceId, 200)
      if (!deviceId) return bad('deviceId is required')
      const d = await circle('/users/social/token', { body: { idempotencyKey: randomUUID(), deviceId } })
      if (!d?.deviceToken || !d?.deviceEncryptionKey) throw new CircleError('Circle returned no device token', 502)
      return ok({ deviceToken: d.deviceToken, deviceEncryptionKey: d.deviceEncryptionKey })
    }
    // The 14-day session, renewed before it runs out.
    case 'refresh': {
      const refreshToken = str(body?.refreshToken, 4000), deviceId = str(body?.deviceId, 200)
      if (!userToken || !refreshToken || !deviceId) return bad('userToken, refreshToken and deviceId are required')
      const d = await circle('/users/token/refresh', { userToken, body: { idempotencyKey: randomUUID(), refreshToken, deviceId } })
      if (!d?.userToken) throw new CircleError('Circle returned no session', 502)
      return ok({ userToken: d.userToken, encryptionKey: d.encryptionKey ?? null, refreshToken: d.refreshToken ?? refreshToken })
    }
    // After Google: the user's wallets, or the challenge that creates the first one.
    case 'setup': {
      if (!userToken) return bad('userToken is required')
      const wallets = walletsOf(await circle('/wallets', { userToken }))
      if (wallets.length > 0) {
        if (wallets.some(w => w.blockchain === WALLET_CHAIN)) return ok({ wallets })
        // An older wallet on one chain only: add the EVM-TESTNET one (same address).
        const d = await circle('/user/wallets', { userToken, body: { idempotencyKey: randomUUID(), blockchains: [WALLET_CHAIN], accountType: 'EOA' } })
        return ok({ wallets, challengeId: d?.challengeId ?? null })
      }
      try {
        const d = await circle('/user/initialize', { userToken, body: { idempotencyKey: randomUUID(), blockchains: [WALLET_CHAIN], accountType: 'EOA' } })
        return ok({ wallets: [], challengeId: d?.challengeId ?? null })
      } catch (e) {
        if (e instanceof CircleError && e.code === 155106) return ok({ wallets: [] }) // set up already; wallets still being created
        if (!(e instanceof CircleError) || e.status !== 400) throw e
        // Circle wouldn't start a user on EVM-TESTNET: start on Arc; the next
        // setup adds the EVM-TESTNET wallet with the same address.
        const d = await circle('/user/initialize', { userToken, body: { idempotencyKey: randomUUID(), blockchains: [FALLBACK_CHAIN], accountType: 'EOA' } })
        return ok({ wallets: [], challengeId: d?.challengeId ?? null })
      }
    }
    // The account's Solana wallet: the one it has, or the challenge that creates it.
    case 'setup-solana': {
      if (!userToken) return bad('userToken is required')
      const wallets = walletsOf(await circle('/wallets', { userToken }))
      const sol = wallets.find(w => w.blockchain === SOLANA_WALLET_CHAIN)
      if (sol) return ok({ wallet: sol })
      if (!wallets.some(w => w.blockchain === WALLET_CHAIN || w.blockchain === FALLBACK_CHAIN)) return bad('Set up the main wallet first')
      const d = await circle('/user/wallets', { userToken, body: { idempotencyKey: randomUUID(), blockchains: [SOLANA_WALLET_CHAIN], accountType: 'EOA' } })
      return ok({ wallet: null, challengeId: d?.challengeId ?? null })
    }
    case 'wallets': {
      if (!userToken) return bad('userToken is required')
      return ok({ wallets: walletsOf(await circle('/wallets', { userToken })) })
    }
    // Signing: each returns a challengeId the browser runs.
    case 'sign-transaction': {
      const walletId = str(body?.walletId, 64), transaction = str(body?.transaction, 200_000)
      // Solana: the transaction's wire bytes, base64 (Circle's rawTransaction).
      const rawTransaction = str(body?.rawTransaction, 4_000)
      if (!userToken || !walletId || !UUID.test(walletId) || (!transaction === !rawTransaction)) return bad('userToken, walletId and transaction (or rawTransaction) are required')
      if (rawTransaction) {
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawTransaction)) return bad('rawTransaction must be base64')
        const d = await circle('/user/sign/transaction', { userToken, body: { walletId, rawTransaction } })
        return ok({ challengeId: d?.challengeId ?? null })
      }
      try { JSON.parse(transaction!) } catch { return bad('transaction must be JSON') }
      const d = await circle('/user/sign/transaction', { userToken, body: { walletId, transaction } })
      return ok({ challengeId: d?.challengeId ?? null })
    }
    case 'sign-message': {
      const walletId = str(body?.walletId, 64), message = str(body?.message, 100_000)
      if (!userToken || !walletId || !UUID.test(walletId) || !message) return bad('userToken, walletId and message are required')
      const encodedByHex = /^0x[0-9a-fA-F]*$/.test(message)
      const d = await circle('/user/sign/message', { userToken, body: { walletId, message, encodedByHex } })
      return ok({ challengeId: d?.challengeId ?? null })
    }
    case 'sign-typed-data': {
      const walletId = str(body?.walletId, 64), data = str(body?.data, 200_000)
      if (!userToken || !walletId || !UUID.test(walletId) || !data) return bad('userToken, walletId and data are required')
      try { JSON.parse(data) } catch { return bad('data must be JSON') }
      const d = await circle('/user/sign/typedData', { userToken, body: { walletId, data } })
      return ok({ challengeId: d?.challengeId ?? null })
    }
    default:
      return bad('Unknown action')
  }
}

// Rate limiting, kept off the signing path. The in-memory counter answers at
// once; the shared (Supabase) counter runs alongside the Circle call instead of
// before it, and with a short timeout, so it never adds its round trip to a
// signature. If it says "over the limit" after the fact, that response is
// dropped (429) and the IP's next request is refused too. If it can't be
// reached (null), the in-memory counter alone decides, as before.
//
// REGION: vercel.json pins "regions" to sin1. That should match where most
// users and Circle's API are (each signature makes several round trips to
// Circle from this function). Left unchanged - that call is yours to make.
const LIMIT = 120, WINDOW_S = 60
const SHARED_TIMEOUT_MS = 500
const hits = new Map<string, { n: number; resetAt: number }>()
const sharedBlocked = new Map<string, number>() // ip -> when the mark lapses

function localAllow(ip: string, now = Date.now()): boolean {
  if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k)
  const h = hits.get(ip)
  if (!h || h.resetAt <= now) { hits.set(ip, { n: 1, resetAt: now + WINDOW_S * 1000 }); return true }
  return ++h.n <= LIMIT
}

/** Exported for tests. */
export function resetCircleLimits() { hits.clear(); sharedBlocked.clear() }

export async function handleCircleWallet(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  if (!originAllowed(req.headers.origin as string | undefined)) return res.status(403).json({ error: 'Origin not allowed' })
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  const body = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body) } catch { return null } })() : req.body
  const action = typeof body?.action === 'string' ? body.action : ''
  const tooMany = () => res.status(429).json({ error: 'Too many requests - try again in a minute' })

  // "ping" is a no-op wake-up and "wallets" is the setup poll: neither touches
  // the shared counter (Supabase).
  const shared: { v: boolean | null } = { v: null }
  if (action !== 'ping') {
    // Generous: a swap or settlement signs a few times in a row.
    if (!localAllow(ip)) return tooMany()
    if (action !== 'wallets') {
      const until = sharedBlocked.get(ip)
      if (until !== undefined) {
        sharedBlocked.delete(ip) // the next request only
        if (until > Date.now()) return tooMany()
      }
      void sharedAllow(`circle-wallet:${ip}`, LIMIT, WINDOW_S, 1, SHARED_TIMEOUT_MS).then(v => {
        shared.v = v
        if (v === false) sharedBlocked.set(ip, Date.now() + WINDOW_S * 1000)
      })
    }
  }

  try {
    const r = await runCircleAction(body)
    if (shared.v === false) return tooMany() // over the limit everywhere: drop the answer
    if (r.status >= 400) console.warn(`[circle-wallet] ${action} refused: ${JSON.stringify(r.json).slice(0, 200)}`)
    return res.status(r.status).json(r.json)
  } catch (e: any) {
    if (shared.v === false) return tooMany()
    // Circle's answer only (never tokens or the request): what failed and why.
    console.warn(`[circle-wallet] ${action} failed: ${e instanceof CircleError ? `${e.status} ${e.code ?? ''} ` : ''}${String(e?.message ?? e).slice(0, 300)}`)
    const status = e instanceof CircleError ? (e.status >= 400 && e.status < 600 ? e.status : 502) : 500
    return res.status(status).json({ error: e?.message || 'Circle request failed', code: e?.code ?? null })
  }
}
