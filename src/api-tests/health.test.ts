// /api/health: the checks, the status (ok / degraded / down → 503), the
// 30 s cache, and that no secret ends up in the public answer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const KEY = '0x' + '11'.repeat(32)
const ANON = 'anon-key-abcdefghijklmnop'

type Opts = { blockAgeS?: number; relayerWei?: bigint; supabase?: number; frame?: number; iris?: number; rpcFails?: boolean }

function stubNetwork(o: Opts = {}) {
  const now = Math.floor(Date.now() / 1000)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any = {}) => {
    const u = String(url)
    if (u.includes('/auth/v1/health')) return new Response('{}', { status: o.supabase ?? 200 })
    if (u.includes('wallet.meshport.xyz')) return new Response('<html>', { status: o.frame ?? 200 })
    if (u.includes('iris-api')) return new Response('[]', { status: o.iris ?? 200 })
    // Arc JSON-RPC (through arc-rpc's race)
    const body = JSON.parse(init.body)
    const reply = (b: any) => ({ jsonrpc: '2.0', id: b.id, ...(o.rpcFails ? { error: { code: -32000, message: `boom https://rpc.example/${ANON}` } } : {
      result: b.method === 'eth_getBlockByNumber' ? { number: '0x10', timestamp: '0x' + (now - (o.blockAgeS ?? 2)).toString(16) }
        : b.method === 'eth_getBalance' ? '0x' + (o.relayerWei ?? 5n * 10n ** 18n).toString(16)
        : b.method === 'eth_chainId' ? '0x4cef52' : '0x10',
    }) })
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(reply) : reply(body)), { status: 200 })
  }))
}

async function load() {
  return await import('../../api/health') as typeof import('../../api/health')
}

function fakeRes() {
  const res: any = { statusCode: 0, headers: {} as Record<string, string>, body: null }
  res.setHeader = (k: string, v: string) => { res.headers[k] = v }
  res.status = (c: number) => { res.statusCode = c; return res }
  res.json = (b: unknown) => { res.body = b; return res }
  res.send = (b: unknown) => { res.body = b; return res }
  return res
}

describe('/api/health', () => {
  beforeEach(() => {
    vi.resetModules(); vi.unstubAllGlobals(); vi.restoreAllMocks()
    vi.stubEnv('SUPABASE_URL', 'https://proj.supabase.co')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', ANON)
    vi.stubEnv('BRIDGE_RELAYER_PRIVATE_KEY', KEY)
    vi.stubEnv('RELAYER_MODE', 'key')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => { vi.unstubAllEnvs() })

  it('all good → 200 ok, cached for the next call', async () => {
    stubNetwork()
    const { default: handler, getHealth } = await load()
    const res = fakeRes()
    await handler({ method: 'GET' } as any, res)
    expect(res.statusCode).toBe(200)
    expect(res.body.status).toBe('ok')
    expect(Object.values(res.body.checks).every((c: any) => c.ok)).toBe(true)
    expect(res.headers['Cache-Control']).toMatch(/s-maxage=30/)
    expect((await getHealth()).cached).toBe(true)
  })

  it('Supabase down → 503 naming it', async () => {
    stubNetwork({ supabase: 500 })
    const { default: handler } = await load()
    const res = fakeRes()
    await handler({ method: 'GET' } as any, res)
    expect(res.statusCode).toBe(503)
    expect(res.body.down).toEqual(['supabase'])
  })

  it('a stale Arc block is down', async () => {
    stubNetwork({ blockAgeS: 600 })
    const { getHealth } = await load()
    const { report } = await getHealth()
    expect(report.down).toContain('arc_rpc')
    expect(report.checks.arc_rpc.error).toMatch(/old/)
  })

  it('low relayer gas or Circle trouble is only degraded (200)', async () => {
    stubNetwork({ relayerWei: 10n ** 17n, iris: 502 })
    const { default: handler } = await load()
    const res = fakeRes()
    await handler({ method: 'GET' } as any, res)
    expect(res.statusCode).toBe(200)
    expect(res.body.status).toBe('degraded')
    expect(res.body.degraded.sort()).toEqual(['circle_iris', 'relayer_gas'])
  })

  it('never shows keys, URLs or the relayer address', async () => {
    stubNetwork({ rpcFails: true })
    const { default: handler } = await load()
    const res = fakeRes()
    await handler({ method: 'GET' } as any, res)
    const text = JSON.stringify(res.body)
    expect(text).not.toContain(ANON)
    expect(text).not.toContain('11111111')
    expect(text).not.toMatch(/0x[0-9a-fA-F]{40}/)
    expect(text).not.toContain('rpc.example/anon') // the host may show, never the path
  })

  it('refuses other methods', async () => {
    stubNetwork()
    const { default: handler } = await load()
    const res = fakeRes()
    await handler({ method: 'POST' } as any, res)
    expect(res.statusCode).toBe(405)
  })

  it('/status page: readable HTML, always 200, says what is down', async () => {
    stubNetwork({ supabase: 500 })
    const { default: handler } = await load()
    const res = fakeRes()
    await handler({ method: 'GET', query: { view: 'page' } } as any, res)
    expect(res.statusCode).toBe(200)
    expect(res.headers['Content-Type']).toMatch(/text\/html/)
    expect(res.body).toContain('Payments may not work right now')
    expect(res.body).toContain('Accounts and data')
    expect(res.body).toMatch(/Down/)
    expect(res.body).not.toContain('<script')
    expect(res.body).not.toContain(ANON)
  })

  it('/status page escapes error text', async () => {
    const { renderStatusPage } = await load()
    const html = renderStatusPage({ status: 'degraded', down: [], degraded: ['circle_iris'], checkedAt: '2026-12-05T04:00:00.000Z',
      checks: { circle_iris: { ok: false, ms: 5, error: '<img src=x onerror=alert(1)>' } } })
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
    expect(html).toContain('Working, with some delays')
    expect(html).toContain('04:00:00 UTC')
  })

  it('redact() strips secrets', async () => {
    const { redact } = await load()
    expect(redact(`failed https://x.io/v2/${ANON}?apikey=abc key=zzz ${KEY}`)).toBe('failed https://x.io/… key=[redacted] [redacted]')
  })
})
