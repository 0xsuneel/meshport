// A session past its renewal age is renewed in the background. Circle may stop
// accepting the old userToken once a new one exists, so a signature that is in
// flight is asked for again - once - with the new session.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import type { Hex } from 'viem'

const mem = new Map<string, string>()
vi.stubGlobal('location', { origin: 'https://meshport.xyz', hash: '', pathname: '/', search: '' })
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) }, key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
})

const key = privateKeyToAccount(('0x' + '11'.repeat(32)) as Hex)
const WALLET_ID = '3077130c-ef06-5204-aa4c-b46e1a9aeb3d'

const challenges = new Map<string, { userToken: string; message: string }>()
let invalid = new Set<string>()          // tokens Circle no longer accepts
let gate: Promise<void> = Promise.resolve() // holds the browser's run of a challenge
let failWith: Error | null = null         // a non-session failure from the SDK

vi.mock('@circle-fin/w3s-pw-web-sdk', () => ({
  W3SSdk: class {
    getDeviceId = async () => 'device-1'
    setAuthentication = vi.fn()
    updateConfigs = vi.fn()
    performLogin = vi.fn()
    execute(id: string, done: (e: any, r: any) => void) {
      void (async () => {
        await gate
        const c = challenges.get(id)!
        if (failWith) return done({ code: 1, message: failWith.message }, undefined)
        if (invalid.has(c.userToken)) return done({ code: 155104, message: 'invalid token' }, undefined)
        done(undefined, { data: { signature: await key.signMessage({ message: { raw: c.message as Hex } }) } })
      })()
    }
  },
}))

let calls: any[] = []
let refreshGate: { promise: Promise<void>; open: () => void }
const deferred = () => { let open!: () => void; const promise = new Promise<void>(r => { open = r }); return { promise, open } }
vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
  const body = JSON.parse(init.body)
  calls.push(body)
  if (body.action === 'refresh') {
    await refreshGate.promise
    return new Response(JSON.stringify({ userToken: 'ut2', encryptionKey: 'ek2', refreshToken: 'rt2' }), { status: 200 })
  }
  const id = `c${calls.length}`
  challenges.set(id, { userToken: body.userToken, message: body.message })
  return new Response(JSON.stringify({ challengeId: id }), { status: 200 })
}))

const consentSpy = vi.fn()
vi.mock('./signingConsent', async orig => {
  const m: any = await orig()
  return { ...m, assertSigningAllowed: (...a: any[]) => { consentSpy(); return m.assertSigningAllowed(...a) } }
})

import { circleAccount, CircleSessionExpiredError } from './circle'
import { saveCircleSession, loadCircleSession, RENEW_AFTER_MS } from './circleSession'
import { __test as consent, noteUserGesture } from './signingConsent'

const signs = () => calls.filter(c => c.action === 'sign-message')
const refreshes = () => calls.filter(c => c.action === 'refresh')
const saved = (userToken: string) => () => expect(loadCircleSession()?.userToken).toBe(userToken)

describe('background session renewal', () => {
  beforeEach(() => {
    mem.clear(); calls = []; challenges.clear(); invalid = new Set(); gate = Promise.resolve(); failWith = null
    refreshGate = deferred(); consentSpy.mockClear()
    consent.reset(); noteUserGesture()
    // 7 days and a second old: due for renewal, with days left.
    saveCircleSession({ deviceId: 'device-1', userToken: 'ut', encryptionKey: 'ek', refreshToken: 'rt', issuedAt: Date.now() - RENEW_AFTER_MS - 1000, address: key.address.toLowerCase(), walletId: WALLET_ID })
  })

  it('the signature that starts a renewal does not wait for it; one arriving right after does, and uses the new session', async () => {
    const a = circleAccount(key.address)
    const p1 = a.signMessage({ message: 'one' })
    await vi.waitFor(() => expect(signs()).toHaveLength(1))
    expect(signs()[0].userToken).toBe('ut')      // not held up by the renewal
    expect(refreshes()).toHaveLength(1)

    const p2 = a.signMessage({ message: 'two' })
    await new Promise(r => setTimeout(r, 30))
    expect(signs()).toHaveLength(1)              // waiting for the renewal
    refreshGate.open()
    await Promise.all([p1, p2])
    expect(signs()[1].userToken).toBe('ut2')
    expect(refreshes()).toHaveLength(1)
  })

  it('a renewal under way for over 2 s is not waited for', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const a = circleAccount(key.address)
      void a.signMessage({ message: 'one' }).catch(() => {})
      await vi.waitFor(() => expect(refreshes()).toHaveLength(1))
      vi.setSystemTime(Date.now() + 2500)
      noteUserGesture()
      const p2 = a.signMessage({ message: 'two' })
      await vi.waitFor(() => expect(signs()).toHaveLength(2))
      expect(signs()[1].userToken).toBe('ut')
      refreshGate.open()
      await p2
    } finally { vi.useRealTimers() }
  })

  it('155104 after a renewal finished meanwhile: asked for again once, and it signs', async () => {
    let release!: () => void
    gate = new Promise<void>(r => { release = r })
    const p = circleAccount(key.address).signMessage({ message: 'hello' })
    await vi.waitFor(() => expect(signs()).toHaveLength(1))
    invalid.add('ut')                            // Circle refuses the old token from now on
    refreshGate.open()
    await vi.waitFor(saved('ut2'))
    release()
    expect(await p).toBe(await key.signMessage({ message: 'hello' }))
    expect(signs().map(c => c.userToken)).toEqual(['ut', 'ut2'])
    expect(signs()[1].message).toBe(signs()[0].message) // same payload, new challenge
    expect(consentSpy).toHaveBeenCalledTimes(1)
  })

  it('155104 that fails twice surfaces as an ended session, with no third try', async () => {
    let release!: () => void
    gate = new Promise<void>(r => { release = r })
    const p = circleAccount(key.address).signMessage({ message: 'hello' })
    const settled = p.catch(e => e)
    await vi.waitFor(() => expect(signs()).toHaveLength(1))
    invalid.add('ut'); invalid.add('ut2')
    refreshGate.open()
    await vi.waitFor(saved('ut2'))
    release()
    expect(await settled).toBeInstanceOf(CircleSessionExpiredError)
    expect(signs()).toHaveLength(2)
    expect(consentSpy).toHaveBeenCalledTimes(1)
  })

  it('155104 with no renewal behind it is not retried', async () => {
    saveCircleSession({ ...loadCircleSession()!, issuedAt: Date.now() })
    invalid.add('ut')
    await expect(circleAccount(key.address).signMessage({ message: 'hello' })).rejects.toBeInstanceOf(CircleSessionExpiredError)
    expect(signs()).toHaveLength(1)
  })

  it('a failure other than 155104 is not retried, even after a renewal', async () => {
    let release!: () => void
    gate = new Promise<void>(r => { release = r })
    failWith = new Error('Circle couldn’t sign')
    const settled = circleAccount(key.address).signMessage({ message: 'hello' }).catch(e => e)
    await vi.waitFor(() => expect(signs()).toHaveLength(1))
    refreshGate.open()
    await vi.waitFor(saved('ut2'))
    release()
    expect(String(await settled)).toMatch(/couldn’t sign/)
    expect(signs()).toHaveLength(1)
  })
})
