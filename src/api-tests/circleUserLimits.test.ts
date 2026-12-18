// api/_lib/circleUser: the rate limit stays off the signing path.
import { describe, it, expect, beforeEach, vi } from 'vitest'

const sharedAllow = vi.fn<(...a: any[]) => Promise<boolean | null>>()
vi.mock('../../api/_lib/sharedRateLimit', () => ({ sharedAllow: (...a: any[]) => sharedAllow(...a) }))

import { handleCircleWallet, resetCircleLimits } from '../../api/_lib/circleUser'

function call(body: any, ip = '1.2.3.4') {
  let status = 0, json: any
  const res: any = { setHeader() {}, status(n: number) { status = n; return res }, json(j: any) { json = j; return res } }
  return handleCircleWallet({ method: 'POST', headers: { 'x-forwarded-for': ip }, body } as any, res).then(() => ({ status, json }))
}

beforeEach(() => {
  resetCircleLimits()
  sharedAllow.mockReset()
  sharedAllow.mockResolvedValue(true)
  process.env.CIRCLE_API_KEY = 'TEST_API_KEY:x'
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: { wallets: [] } }), { status: 200 })))
})

describe('/api/circle-wallet rate limit', () => {
  it('ping and wallets never touch the shared counter', async () => {
    expect((await call({ action: 'ping' })).status).toBe(200)
    expect((await call({ action: 'wallets', userToken: 'ut' })).status).toBe(200)
    expect(sharedAllow).not.toHaveBeenCalled()
  })

  it('other actions use the shared counter with a 500 ms timeout', async () => {
    await call({ action: 'setup', userToken: 'ut' })
    expect(sharedAllow).toHaveBeenCalledWith('circle-wallet:1.2.3.4', 120, 60, 1, 500)
  })

  it('the in-memory counter refuses the 121st request in a minute', async () => {
    for (let i = 0; i < 120; i++) expect((await call({ action: 'setup', userToken: 'ut' })).status).toBe(200)
    expect((await call({ action: 'setup', userToken: 'ut' })).status).toBe(429)
    expect((await call({ action: 'setup', userToken: 'ut' }, '9.9.9.9')).status).toBe(200) // per IP
  })

  it('an unreachable shared counter fails open', async () => {
    sharedAllow.mockResolvedValue(null)
    expect((await call({ action: 'setup', userToken: 'ut' })).status).toBe(200)
    expect((await call({ action: 'setup', userToken: 'ut' })).status).toBe(200)
  })

  it('shared "no" refuses the next request only', async () => {
    sharedAllow.mockResolvedValueOnce(false)
    await call({ action: 'setup', userToken: 'ut' }) // answer may or may not be dropped
    expect((await call({ action: 'setup', userToken: 'ut' })).status).toBe(429)
    expect((await call({ action: 'setup', userToken: 'ut' })).status).toBe(200)
  })
})
