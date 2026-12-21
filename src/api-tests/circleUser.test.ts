// api/_lib/circleUser: the server half of the Circle wallet. It only creates
// challenges with the user's own token; it checks its input and falls back
// to Arc if Circle won't start a user on EVM-TESTNET.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { runCircleAction, originAllowed } from '../../api/_lib/circleUser'

const WALLET_ID = '3077130c-ef06-5204-aa4c-b46e1a9aeb3d'
let reqs: { path: string; body: any; userToken: string | null }[] = []
let reply: (path: string, body: any) => { status: number; json: any }

beforeEach(() => {
  process.env.CIRCLE_API_KEY = 'TEST_API_KEY:x'
  reqs = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    const path = url.replace('https://api.circle.com/v1/w3s', '')
    const body = init.body ? JSON.parse(init.body) : undefined
    reqs.push({ path, body, userToken: init.headers['X-User-Token'] ?? null })
    const r = reply(path, body)
    return new Response(JSON.stringify(r.json), { status: r.status })
  }))
})

describe('/api/circle-wallet', () => {
  it('new user: starts them on EVM-TESTNET (one address on every chain)', async () => {
    reply = p => (p === '/wallets' ? { status: 200, json: { data: { wallets: [] } } } : { status: 200, json: { data: { challengeId: 'ch-1' } } })
    const r = await runCircleAction({ action: 'setup', userToken: 'ut' })
    expect(r.json).toEqual({ wallets: [], challengeId: 'ch-1' })
    expect(reqs[1]).toMatchObject({ path: '/user/initialize', userToken: 'ut', body: { blockchains: ['EVM-TESTNET'], accountType: 'EOA' } })
  })

  it('Circle refuses EVM-TESTNET at start: starts on Arc instead', async () => {
    reply = (p, b) => {
      if (p === '/wallets') return { status: 200, json: { data: { wallets: [] } } }
      if (b?.blockchains?.[0] === 'EVM-TESTNET') return { status: 400, json: { code: 2, message: 'invalid blockchain' } }
      return { status: 200, json: { data: { challengeId: 'ch-arc' } } }
    }
    const r = await runCircleAction({ action: 'setup', userToken: 'ut' })
    expect(r.json).toEqual({ wallets: [], challengeId: 'ch-arc' })
    expect(reqs[reqs.length - 1].body.blockchains).toEqual(['ARC-TESTNET'])
  })

  it('a user with only an Arc wallet gets the EVM-TESTNET one added', async () => {
    reply = p => (p === '/wallets'
      ? { status: 200, json: { data: { wallets: [{ id: WALLET_ID, address: '0xAbCd000000000000000000000000000000000001', blockchain: 'ARC-TESTNET', state: 'LIVE' }] } } }
      : { status: 200, json: { data: { challengeId: 'ch-add' } } })
    const r: any = await runCircleAction({ action: 'setup', userToken: 'ut' })
    expect(r.json.challengeId).toBe('ch-add')
    expect(r.json.wallets[0].address).toBe('0xabcd000000000000000000000000000000000001')
    expect(reqs[1]).toMatchObject({ path: '/user/wallets', body: { blockchains: ['EVM-TESTNET'] } })
  })

  it('ready user: no challenge', async () => {
    reply = () => ({ status: 200, json: { data: { wallets: [{ id: WALLET_ID, address: '0xabcd000000000000000000000000000000000001', blockchain: 'EVM-TESTNET', state: 'LIVE' }] } } })
    const r: any = await runCircleAction({ action: 'setup', userToken: 'ut' })
    expect(r.json.challengeId).toBeUndefined()
    expect(reqs).toHaveLength(1)
  })

  it('sign-transaction passes the JSON transaction with the user token', async () => {
    reply = () => ({ status: 200, json: { data: { challengeId: 'ch-tx' } } })
    const transaction = JSON.stringify({ chainId: 5042002, nonce: 1 })
    const r = await runCircleAction({ action: 'sign-transaction', userToken: 'ut', walletId: WALLET_ID, transaction })
    expect(r.json).toEqual({ challengeId: 'ch-tx' })
    expect(reqs[0]).toEqual({ path: '/user/sign/transaction', userToken: 'ut', body: { walletId: WALLET_ID, transaction } })
  })

  it('a hex message is signed as bytes', async () => {
    reply = () => ({ status: 200, json: { data: { challengeId: 'ch-m' } } })
    await runCircleAction({ action: 'sign-message', userToken: 'ut', walletId: WALLET_ID, message: '0x6869' })
    expect(reqs[0].body).toEqual({ walletId: WALLET_ID, message: '0x6869', encodedByHex: true })
  })

  it('refuses bad input without calling Circle', async () => {
    for (const body of [
      { action: 'sign-transaction', userToken: 'ut', walletId: 'not-a-uuid', transaction: '{}' },
      { action: 'sign-transaction', userToken: 'ut', walletId: WALLET_ID, transaction: 'not json' },
      { action: 'sign-message', walletId: WALLET_ID, message: '0x00' },
      { action: 'device-token' },
      { action: 'delete-everything', userToken: 'ut' },
    ]) expect((await runCircleAction(body)).status).toBe(400)
    expect(reqs).toHaveLength(0)
  })

  it('only MeshPort’s own pages may call it', () => {
    delete process.env.ALLOWED_ORIGIN
    expect(originAllowed('https://meshport.xyz')).toBe(true)
    expect(originAllowed('http://localhost:5173')).toBe(true)
    expect(originAllowed(undefined)).toBe(true)
    expect(originAllowed('https://evil.example')).toBe(false)
    expect(originAllowed('https://meshport.xyz.evil.example')).toBe(false)
  })
  it('ping wakes the function without calling Circle', async () => {
    const before = (globalThis.fetch as any)?.mock?.calls?.length ?? 0
    const r = await runCircleAction({ action: 'ping' })
    expect(r).toEqual({ status: 200, json: { pong: true } })
    expect((globalThis.fetch as any)?.mock?.calls?.length ?? 0).toBe(before)
  })

  describe('Solana wallet', () => {
    const SOL_ID = '9a1b2c3d-0000-4000-8000-000000000001'
    const SOL_ADDR = 'HbUo2iE6nFYcGsuvBpPwJCzwrZxPcsXyptdk9b6yoULQ'
    it('setup-solana: a user without one gets the SOL-DEVNET challenge', async () => {
      reply = p => (p === '/wallets'
        ? { status: 200, json: { data: { wallets: [{ id: WALLET_ID, address: '0xabcd000000000000000000000000000000000001', blockchain: 'EVM-TESTNET', state: 'LIVE' }] } } }
        : { status: 200, json: { data: { challengeId: 'ch-sol' } } })
      const r: any = await runCircleAction({ action: 'setup-solana', userToken: 'ut' })
      expect(r.json).toEqual({ wallet: null, challengeId: 'ch-sol' })
      expect(reqs[1]).toMatchObject({ path: '/user/wallets', userToken: 'ut', body: { blockchains: ['SOL-DEVNET'], accountType: 'EOA' } })
    })
    it('setup-solana: the existing one, address case kept', async () => {
      reply = () => ({ status: 200, json: { data: { wallets: [
        { id: WALLET_ID, address: '0xabcd000000000000000000000000000000000001', blockchain: 'EVM-TESTNET', state: 'LIVE' },
        { id: SOL_ID, address: SOL_ADDR, blockchain: 'SOL-DEVNET', state: 'LIVE' },
      ] } } })
      const r: any = await runCircleAction({ action: 'setup-solana', userToken: 'ut' })
      expect(r.json.wallet).toEqual({ id: SOL_ID, address: SOL_ADDR, blockchain: 'SOL-DEVNET', state: 'LIVE' })
      expect(reqs).toHaveLength(1)
    })
    it('setup-solana: refused before the main wallet exists', async () => {
      reply = () => ({ status: 200, json: { data: { wallets: [] } } })
      const r = await runCircleAction({ action: 'setup-solana', userToken: 'ut' })
      expect(r.status).toBe(400)
      expect(reqs).toHaveLength(1)
    })
    it('sign-transaction passes a base64 rawTransaction', async () => {
      reply = () => ({ status: 200, json: { data: { challengeId: 'ch-sol-tx' } } })
      const r = await runCircleAction({ action: 'sign-transaction', userToken: 'ut', walletId: SOL_ID, rawTransaction: 'AQID' })
      expect(r.json).toEqual({ challengeId: 'ch-sol-tx' })
      expect(reqs[0]).toMatchObject({ path: '/user/sign/transaction', body: { walletId: SOL_ID, rawTransaction: 'AQID' } })
      expect(reqs[0].body.transaction).toBeUndefined()
    })
    it('sign-transaction refuses both or bad base64', async () => {
      reply = () => ({ status: 200, json: { data: { challengeId: 'x' } } })
      expect((await runCircleAction({ action: 'sign-transaction', userToken: 'ut', walletId: SOL_ID, rawTransaction: 'AQID', transaction: '{}' })).status).toBe(400)
      expect((await runCircleAction({ action: 'sign-transaction', userToken: 'ut', walletId: SOL_ID, rawTransaction: 'not base64!' })).status).toBe(400)
      expect(reqs).toHaveLength(0)
    })
  })
})
