// Pay/Send through the server (relaySend): signed on the phone, sent and
// confirmed by /api/arc-rpc in one request; anything unclear falls back to
// sending directly, and "maybe sent" is pending - never failed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { keccak256 } from 'viem'

const SIGNED = '0x02abc0'
const HASH = keccak256(SIGNED)
const marked: string[] = []
let relay: (body: any) => any = () => ({ result: { hash: HASH, status: 'success', blockNumber: '0x2a' } })
let direct: (body: any) => any = () => ({ result: HASH })
let receipt: () => Promise<any> = async () => ({ status: 'success', blockNumber: 7n })
const calls: string[] = []

// The wallet signer (src/wallet); in the app it is the wallet provider's.
const signer = { address: '0x1111111111111111111111111111111111111111', signTransaction: async () => SIGNED } as any
vi.mock('./arc', async () => {
  const actual = await vi.importActual<typeof import('./arc')>('./arc')
  return {
    ...actual,
    arcRpcJson: async (body: any) => {
      calls.push(body.method)
      if (body.method === 'meshport_sendRawTransactionAndWait') return relay(body)
      if (body.method === 'eth_sendRawTransaction') return direct(body)
      return { result: '0x3635c9adc5dea00000' } // balance 1000
    },
  }
})
vi.mock('./payIntentService', () => ({
  createPayIntent: async () => ({ success: true, attemptId: 'a1', nonce: 3 }),
  markPayAttemptSubmitted: async (_id: string, h: string) => { marked.push(h) },
}))
vi.mock('viem', async () => {
  const actual = await vi.importActual<typeof import('viem')>('viem')
  return { ...actual, createPublicClient: () => ({ estimateGas: async () => 21000n, getTransactionReceipt: () => receipt() }) }
})

import { sendUSDC } from './arcService'
const send = (k: string) => sendUSDC({ signer, to: '0x2222222222222222222222222222222222222222', amount: 1, idempotencyKey: k })
const throwRpc = (code: number, message: string) => { throw Object.assign({ code, message }) }

describe('relaySend (send through the server)', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  beforeEach(() => {
    // Circle's Arc node, asked directly (lib/arc directSendHedge): offline here unless a test says otherwise.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline') }))
    marked.length = 0; calls.length = 0
    relay = () => ({ result: { hash: HASH, status: 'success', blockNumber: '0x2a' } })
    direct = () => ({ result: HASH })
    receipt = async () => ({ status: 'success', blockNumber: 7n })
  })

  // 5 Dec 2026, Pay "Settled in 5.02s": the relay's answer stalled, so the
  // payment only reached the chain when the hedge fired at 2.5 s.
  it('relay answer stalled: the payment is already on chain (sent to Circle\'s node at once) and settles at the hedge', async () => {
    relay = () => new Promise(() => {}) // never answers
    const sentAt: number[] = []
    const t0 = Date.now()
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => {
      const { method } = JSON.parse(init.body)
      if (method === 'eth_sendRawTransaction') sentAt.push(Date.now() - t0)
      return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: method === 'eth_sendRawTransaction' ? HASH : { blockNumber: '0x7', status: '0x1' } }) }
    }))
    const r = await send('k-stall')
    const took = Date.now() - t0
    expect(r).toMatchObject({ txHash: HASH, state: 'success' })
    expect(sentAt[0]).toBeLessThan(300)  // on its way to the chain at once, not at the hedge
    expect(took).toBeLessThan(3_000)     // was 2.5 s + the confirmation wait
  }, 10_000)

  it('one request: the server sends and confirms; the hash is recorded', async () => {
    const r = await send('k1')
    expect(r).toMatchObject({ txHash: HASH, state: 'success', blockNumber: '42' })
    expect(marked).toEqual([HASH])
    expect(calls).not.toContain('eth_sendRawTransaction')
  })

  it('server says rejected: an error, nothing recorded as sent', async () => {
    relay = () => throwRpc(-32003, 'insufficient funds for gas')
    await expect(send('k2')).rejects.toThrow(/insufficient funds/)
    expect(marked).toEqual([])
  })

  it('older server / lost answer: sends directly instead, then confirms', async () => {
    relay = () => { throw new Error('Arc RPC 502') }
    const r = await send('k3')
    expect(calls).toContain('eth_sendRawTransaction')
    expect(r.state).toBe('success')
    expect(marked).toEqual([HASH])
  })

  it('direct send says "already known" (the first one did go out): treated as sent', async () => {
    relay = () => { throw new Error('timeout') }
    direct = () => throwRpc(-32000, 'already known')
    const r = await send('k4')
    expect(r.state).toBe('success')
    expect(marked).toEqual([HASH])
  })

  it('network down on both: pending with the known hash, never failed', async () => {
    relay = () => { throw new TypeError('fetch failed') }
    direct = () => { throw new TypeError('fetch failed') }
    const r = await send('k5')
    expect(r).toMatchObject({ txHash: HASH, state: 'pending' })
  })

  it('sent but no receipt yet: pending (not failed)', async () => {
    relay = () => ({ result: { hash: HASH, status: 'pending', broadcast: 'sent' } })
    receipt = async () => { throw new Error('not found') }
    const r = await send('k6')
    expect(r.state).toBe('pending')
    expect(marked).toEqual([HASH])
  })

  it('a connected wallet (MetaMask, OKX…) sends it itself: no raw signing, no relay, the wallet\'s hash is recorded', async () => {
    const WALLET_HASH = ('0x' + 'cd'.repeat(32)) as `0x${string}`
    const sent: any[] = []
    const wallet = {
      address: signer.address,
      signTransaction: async () => { throw new Error('must not sign raw') },
      externalWallet: { send: async (tx: any) => { sent.push(tx); return WALLET_HASH } },
    } as any
    const r = await sendUSDC({ signer: wallet, to: '0x2222222222222222222222222222222222222222', amount: 1, idempotencyKey: 'ext-1' })
    expect(r.txHash).toBe(WALLET_HASH)
    expect(r.state).toBe('success')
    expect(sent).toHaveLength(1)
    expect(sent[0].chainId).toBe(5042002)
    expect(marked).toEqual([WALLET_HASH])
    expect(calls).not.toContain('meshport_sendRawTransactionAndWait')
    expect(calls).not.toContain('eth_sendRawTransaction')
  })
})
