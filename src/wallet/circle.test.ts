// The Circle wallet: every signature goes through a challenge, runs without
// any Circle screen, and is checked before use.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import { parseGwei, type Hex } from 'viem'

const mem = new Map<string, string>()
vi.stubGlobal('location', { origin: 'https://meshport.xyz', hash: '', pathname: '/', search: '' })
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) }, key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
})

// "Circle": a real key that signs whatever the challenge asks for.
const key = privateKeyToAccount(('0x' + '11'.repeat(32)) as Hex)
const other = privateKeyToAccount(('0x' + '22'.repeat(32)) as Hex)
const challenges = new Map<string, { action: string; body: any }>()
let signer = key
let tamper: ((tx: any) => any) | null = null

vi.mock('@circle-fin/w3s-pw-web-sdk', () => ({
  W3SSdk: class {
    getDeviceId = async () => 'device-1'
    setAuthentication = vi.fn()
    updateConfigs = vi.fn()
    performLogin = vi.fn()
    execute(id: string, done: (e: any, r: any) => void) {
      const c = challenges.get(id)
      if (!c) { done({ code: 155104, message: 'invalid token' }, undefined); return }
      void (async () => {
        if (c.action === 'sign-transaction') {
          const t = JSON.parse(c.body.transaction)
          const tx: any = { type: 'eip1559', chainId: t.chainId, nonce: t.nonce, to: t.to, value: BigInt(t.value), data: t.data, gas: BigInt(t.gas), maxFeePerGas: BigInt(t.maxFeePerGas), maxPriorityFeePerGas: BigInt(t.maxPriorityFeePerGas) }
          done(undefined, { data: { signedTransaction: await signer.signTransaction(tamper ? tamper(tx) : tx) } })
        } else if (c.action === 'sign-message') {
          done(undefined, { data: { signature: await signer.signMessage({ message: { raw: c.body.message } }) } })
        }
      })()
    }
  },
}))

let calls: any[] = []
let nextError: { status: number; code?: number } | null = null
vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
  const body = JSON.parse(init.body)
  calls.push(body)
  if (nextError) { const e = nextError; nextError = null; return new Response(JSON.stringify({ error: 'x', code: e.code }), { status: e.status }) }
  const id = `c${calls.length}`
  challenges.set(id, { action: body.action, body })
  return new Response(JSON.stringify({ challengeId: id }), { status: 200 })
}))

import { circleAccount, CircleSessionExpiredError, circleTxObject } from './circle'
import { saveCircleSession } from './circleSession'
import { __test as consent, noteUserGesture, SigningNotConfirmedError } from './signingConsent'

const tx = { chainId: 5042002, nonce: 3, to: '0x2222222222222222222222222222222222222222' as Hex, value: 0n, data: '0xabcd' as Hex, gas: 60_000n, maxFeePerGas: parseGwei('160'), maxPriorityFeePerGas: parseGwei('1'), type: 'eip1559' as const }

describe('Circle wallet account', () => {
  beforeEach(() => {
    mem.clear(); calls = []; challenges.clear(); signer = key; tamper = null; nextError = null
    consent.reset(); noteUserGesture()   // the person just tapped
    saveCircleSession({ deviceId: 'device-1', userToken: 'ut', encryptionKey: 'ek', refreshToken: 'rt', issuedAt: Date.now(), address: key.address.toLowerCase(), walletId: '3077130c-ef06-5204-aa4c-b46e1a9aeb3d' })
  })

  it('signs a transaction through one challenge and returns the signed bytes', async () => {
    const raw = await circleAccount(key.address).signTransaction(tx)
    expect(raw).toBe(await key.signTransaction(tx))
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ action: 'sign-transaction', userToken: 'ut', walletId: '3077130c-ef06-5204-aa4c-b46e1a9aeb3d' })
    expect(JSON.parse(calls[0].transaction)).toEqual(circleTxObject(tx))
  })

  it('refuses a signed transaction that differs from the one asked for', async () => {
    tamper = t => ({ ...t, to: '0x3333333333333333333333333333333333333333' })
    await expect(circleAccount(key.address).signTransaction(tx)).rejects.toThrow(/doesn’t match/)
  })

  it('refuses a transaction signed by another wallet', async () => {
    signer = other
    await expect(circleAccount(key.address).signTransaction(tx)).rejects.toThrow(/doesn’t match/)
  })

  it('signs a message and checks who signed it', async () => {
    const sig = await circleAccount(key.address).signMessage({ message: 'hello' })
    expect(sig).toBe(await key.signMessage({ message: 'hello' }))
    expect(calls[0]).toMatchObject({ action: 'sign-message', message: '0x68656c6c6f' })
    signer = other
    await expect(circleAccount(key.address).signMessage({ message: 'hello' })).rejects.toThrow(/different wallet/)
  })

  it('a swap (approve + swap) signs twice with no extra step in between', async () => {
    const a = circleAccount(key.address)
    await Promise.all([a.signTransaction(tx), a.signTransaction({ ...tx, nonce: 4 })])
    expect(calls.map(c => c.action)).toEqual(['sign-transaction', 'sign-transaction'])
  })

  it('an ended Google session says so (sign in again), and signs nothing', async () => {
    nextError = { status: 401, code: 155104 }
    await expect(circleAccount(key.address).signTransaction(tx)).rejects.toBeInstanceOf(CircleSessionExpiredError)
    saveCircleSession(null)
    await expect(circleAccount(key.address).signMessage({ message: 'x' })).rejects.toBeInstanceOf(CircleSessionExpiredError)
  })

  it('a legacy gas price is sent as EIP-1559 fees', () => {
    expect(circleTxObject({ chainId: 1, nonce: 0, gas: 21000n, gasPrice: 5n, to: '0x2222222222222222222222222222222222222222' }))
      .toMatchObject({ maxFeePerGas: '5', maxPriorityFeePerGas: '5', value: '0', data: '0x' })
    expect(() => circleTxObject({ chainId: 1, gas: 1n, gasPrice: 1n })).toThrow(/nonce/)
  })

  it('with no tap or passcode step, signs nothing and asks Circle for nothing', async () => {
    consent.reset()
    await expect(circleAccount(key.address).signTransaction(tx)).rejects.toBeInstanceOf(SigningNotConfirmedError)
    await expect(circleAccount(key.address).signMessage({ message: 'hello' })).rejects.toBeInstanceOf(SigningNotConfirmedError)
    expect(calls).toHaveLength(0)
  })

  it("MeshPort's own sign-in message still signs with no tap", async () => {
    consent.reset()
    await expect(circleAccount(key.address).signMessage({ message: 'MeshPort sign-in\nwallet: x' })).resolves.toMatch(/^0x/)
  })
})
