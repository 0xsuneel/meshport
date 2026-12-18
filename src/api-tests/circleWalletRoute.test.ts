// api/circle-wallet.ts: its own function, a thin wrapper over handleCircleWallet.
import { describe, it, expect } from 'vitest'
import handler from '../../api/circle-wallet'

describe('api/circle-wallet.ts', () => {
  it('answers a ping, and only POST', async () => {
    const run = async (method: string, body?: unknown) => {
      let status = 0, json: any
      const res: any = { setHeader() {}, status(n: number) { status = n; return res }, json(j: any) { json = j; return res } }
      await handler({ method, headers: { 'x-forwarded-for': '5.5.5.5' }, body } as any, res)
      return { status, json }
    }
    expect(await run('POST', { action: 'ping' })).toEqual({ status: 200, json: { pong: true } })
    expect((await run('GET')).status).toBe(405)
  })
})
