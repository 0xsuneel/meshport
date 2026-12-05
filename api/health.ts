// api/health.ts - is MeshPort working right now? One public URL for an
// uptime monitor.
//
// GET /api/health
//   200 { status: 'ok' | 'degraded', checks: {...} }   everything needed to pay works
//   503 { status: 'down', down: ['arc_rpc', ...], ... } a check payments depend on failed
//
// Checks, all at once, each with its own time limit:
//   arc_rpc       critical  Arc answers through the relay's RPC race, and its latest block is recent
//   supabase      critical  Supabase auth answers (sign-in, data)
//   wallet_frame  critical  wallet.meshport.xyz loads (no signing without it)
//   circle_iris   -         Circle's CCTP service answers (Transfer / Bring fees and attestations)
//   relayer_gas   -         the relayer has gas on Arc (Bring / gasless moves)
// A failing "-" check makes the status 'degraded' (still 200).
//
// - Public and read-only: no keys, addresses or balances in the answer, and
//   error text has URLs, keys and long hex strings removed (redact()).
// - The answer is cached 30 s (here and at Vercel's edge), so polling it
//   can't be used to spend the RPC budget.
// GET /status (rewrite to /api/health?view=page): the same report as a
// readable page for people - one line per check, green / amber / red,
// refreshing itself every 30 s. Plain HTML and inline styles, no script.
//
// Pattern from circlefin/arc-neobank lib/health.ts.
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { relayerAddress } from './_lib/relayerSigner'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { forward: arcForward } = require('./arc-rpc.js') as { forward: (body: unknown) => Promise<any> }

const CHECK_TIMEOUT_MS = 6000
const CACHE_MS = 30_000
const MAX_BLOCK_AGE_S = 120
const ARC_DOMAIN = 26, BASE_SEPOLIA_DOMAIN = 6
const GAS_LOW = 10n ** 18n          // 1 USDC (Arc gas has 18 decimals)
const GAS_EMPTY = 10n ** 16n        // 0.01 USDC

type Check = { ok: boolean; ms: number; detail?: string; error?: string }
type Report = { status: 'ok' | 'degraded' | 'down'; down: string[]; degraded: string[]; checks: Record<string, Check>; checkedAt: string }

const CRITICAL = ['arc_rpc', 'supabase', 'wallet_frame'] as const
const OPTIONAL = ['circle_iris', 'relayer_gas'] as const

const env = (k: string) => (process.env[k] || '').trim()
const SECRET_ENV = ['SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_SERVICE_KEY', 'SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY', 'DRPC_KEY', 'ALCHEMY_ARC_KEY', 'ARC_RPC_URL', 'CIRCLE_API_KEY', 'CIRCLE_ENTITY_SECRET', 'BRIDGE_RELAYER_PRIVATE_KEY']

/** Error text safe to show publicly: no secret values, URLs (host kept), key params or long hex. */
export function redact(text: string): string {
  let s = String(text || '')
  for (const k of SECRET_ENV) { const v = env(k); if (v.length >= 8) s = s.split(v).join('[redacted]') }
  s = s.replace(/https?:\/\/([^/\s'"]+)[^\s'"]*/gi, (_m, host) => `https://${host}/…`)
  s = s.replace(/\b(api[_-]?key|key|token|secret|apikey|authorization)\s*[=:]\s*[^\s&'",]+/gi, '$1=[redacted]')
  s = s.replace(/(0x)?[0-9a-fA-F]{32,}/g, '[redacted]')
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > 160 ? s.slice(0, 157) + '…' : s
}

function withTimeout<T>(p: Promise<T>, ms = CHECK_TIMEOUT_MS): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
    p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}

async function run(fn: () => Promise<string | undefined>): Promise<Check> {
  const start = Date.now()
  try {
    const detail = await withTimeout(fn())
    return { ok: true, ms: Date.now() - start, ...(detail ? { detail } : {}) }
  } catch (e: any) {
    return { ok: false, ms: Date.now() - start, error: redact(e?.message ?? String(e)) || 'failed' }
  }
}

async function rpc(method: string, params: unknown[]): Promise<any> {
  const r = await arcForward({ jsonrpc: '2.0', id: 1, method, params })
  if (r?.error) throw new Error(`rpc error ${r.error.code ?? ''} ${r.error.message ?? ''}`.trim())
  if (r?.result === undefined) throw new Error('rpc returned no result')
  return r.result
}

async function httpOk(url: string, init: RequestInit = {}): Promise<number> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS), redirect: 'follow' })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.status
}

const checks: Record<string, () => Promise<string | undefined>> = {
  async arc_rpc() {
    const block = await rpc('eth_getBlockByNumber', ['latest', false])
    const age = Math.round(Date.now() / 1000 - Number(BigInt(block.timestamp)))
    if (age > MAX_BLOCK_AGE_S) throw new Error(`latest block is ${age} s old`)
    return `block ${Number(BigInt(block.number))}, ${Math.max(0, age)} s old`
  },
  async supabase() {
    const url = (env('SUPABASE_URL') || env('VITE_SUPABASE_URL')).replace(/\/+$/, '')
    const key = env('SUPABASE_ANON_KEY') || env('VITE_SUPABASE_ANON_KEY') || env('SUPABASE_SERVICE_ROLE_KEY') || env('SUPABASE_SERVICE_KEY')
    if (!url || !key) throw new Error('not configured on the server')
    await httpOk(`${url}/auth/v1/health`, { headers: { apikey: key } })
    return undefined
  },
  async wallet_frame() {
    const origin = env('VITE_WALLET_ORIGIN') || 'https://wallet.meshport.xyz'
    await httpOk(new URL('/', origin).toString(), { method: 'GET' })
    return undefined
  },
  async circle_iris() {
    const iris = (env('CCTPX_IRIS') || 'https://iris-api-sandbox.circle.com').replace(/\/+$/, '')
    await httpOk(`${iris}/v2/burn/USDC/fees/${ARC_DOMAIN}/${BASE_SEPOLIA_DOMAIN}`)
    return undefined
  },
  async relayer_gas() {
    const address = await relayerAddress()
    if (!address) throw new Error('relayer not configured')
    const wei = BigInt(await rpc('eth_getBalance', [address, 'latest']))
    if (wei < GAS_EMPTY) throw new Error('relayer has no gas on Arc')
    if (wei < GAS_LOW) throw new Error('relayer gas on Arc is low')
    return 'enough gas on Arc'
  },
}

let cached: { at: number; report: Report } | null = null
let inFlight: Promise<Report> | null = null

async function buildReport(): Promise<Report> {
  const names = [...CRITICAL, ...OPTIONAL]
  const results = await Promise.all(names.map(n => run(checks[n])))
  const byName: Record<string, Check> = {}
  names.forEach((n, i) => { byName[n] = results[i] })
  const down = CRITICAL.filter(n => !byName[n].ok)
  const degraded = OPTIONAL.filter(n => !byName[n].ok)
  return {
    status: down.length ? 'down' : degraded.length ? 'degraded' : 'ok',
    down, degraded, checks: byName, checkedAt: new Date().toISOString(),
  }
}

export async function getHealth(now = Date.now()): Promise<{ report: Report; cached: boolean }> {
  if (cached && now - cached.at < CACHE_MS) return { report: cached.report, cached: true }
  inFlight ??= buildReport().finally(() => { inFlight = null })
  const report = await inFlight
  cached = { at: Date.now(), report }
  return { report, cached: false }
}

const LABELS: Record<string, { name: string; what: string; critical: boolean }> = {
  arc_rpc:      { name: 'Arc network',          what: 'Balances, Pay and every move on Arc', critical: true },
  supabase:     { name: 'Accounts and data',    what: 'Sign-in, Activity, Chats, Business', critical: true },
  wallet_frame: { name: 'Wallet',               what: 'Signing payments (wallet.meshport.xyz)', critical: true },
  circle_iris:  { name: 'Circle transfers',     what: 'Transfer and Bring between chains', critical: false },
  relayer_gas:  { name: 'Gasless moves',        what: 'Network fees MeshPort pays for Bring', critical: false },
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

/** The report as a small, readable HTML page (no script; refreshes itself). */
export function renderStatusPage(report: Report): string {
  const headline = report.status === 'ok' ? { text: 'All systems working', color: '#22c55e' }
    : report.status === 'degraded' ? { text: 'Working, with some delays', color: '#f59e0b' }
    : { text: 'Payments may not work right now', color: '#ef4444' }
  const rows = Object.entries(report.checks).map(([key, c]) => {
    const l = LABELS[key] ?? { name: key, what: '', critical: false }
    const color = c.ok ? '#22c55e' : l.critical ? '#ef4444' : '#f59e0b'
    const state = c.ok ? 'Working' : l.critical ? 'Down' : 'Degraded'
    const note = c.ok ? (c.detail ? `${c.detail} · ` : '') + `${c.ms} ms` : (c.error || 'failed')
    return `<li><span class="dot" style="background:${color}"></span><div class="txt"><div class="row"><b>${esc(l.name)}</b><span style="color:${color}">${state}</span></div><div class="what">${esc(l.what)}</div><div class="note">${esc(note)}</div></div></li>`
  }).join('')
  const checked = new Date(report.checkedAt)
  const when = isNaN(+checked) ? esc(report.checkedAt) : `${checked.toISOString().slice(11, 19)} UTC`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30"><meta name="robots" content="noindex"><title>MeshPort status</title>
<style>
:root{color-scheme:dark}*{box-sizing:border-box}body{margin:0;font:16px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#0b0f14;color:#e6edf3}
main{max-width:560px;margin:0 auto;padding:28px 18px 40px}h1{font-size:15px;font-weight:600;color:#8b949e;margin:0 0 14px;letter-spacing:.02em}
.head{display:flex;align-items:center;gap:12px;padding:18px;border-radius:14px;background:#111821;border:1px solid #1f2a36;margin-bottom:18px}
.head .dot{width:16px;height:16px}.head b{font-size:19px}
ul{list-style:none;margin:0;padding:0;border-radius:14px;overflow:hidden;border:1px solid #1f2a36}li{display:flex;gap:12px;padding:14px 16px;background:#111821}li+li{border-top:1px solid #1f2a36}
.dot{flex:none;width:12px;height:12px;border-radius:50%;margin-top:5px}.txt{flex:1;min-width:0}.row{display:flex;justify-content:space-between;gap:10px}
.what{color:#8b949e;font-size:14px}.note{color:#6e7681;font-size:13px;margin-top:2px;overflow-wrap:anywhere}
footer{color:#6e7681;font-size:13px;margin-top:16px;line-height:1.6}a{color:#58a6ff}
</style></head><body><main><h1>MESHPORT STATUS</h1>
<div class="head"><span class="dot" style="background:${headline.color}"></span><b>${headline.text}</b></div>
<ul>${rows}</ul>
<footer>Checked ${when} · refreshes every 30 s<br>For monitors: <a href="/api/health">/api/health</a> (JSON, 503 when down)</footer>
</main></body></html>`
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD')
    return res.status(405).json({ error: 'Method not allowed' })
  }
  try {
    const { report, cached: fromCache } = await getHealth()
    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=30, stale-while-revalidate=30')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (req.query?.view === 'page') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      // Always 200: the page itself says what is down.
      return res.status(200).send(renderStatusPage(report))
    }
    return res.status(report.status === 'down' ? 503 : 200).json({ ...report, cached: fromCache })
  } catch (e: any) {
    return res.status(503).json({ status: 'down', error: redact(e?.message ?? 'health check failed') })
  }
}
