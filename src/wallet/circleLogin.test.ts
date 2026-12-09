// Coming back from Google: the SDK checks Google's answer in its one hidden
// frame, so nothing may start a device-id request until that check answers
// (a device-id request replaces the frame and the sign-in never finishes).
import { describe, it, expect, vi } from 'vitest'

const mem = new Map<string, string>()
vi.stubGlobal('location', { origin: 'https://meshport.xyz', hash: '#state=s&id_token=t', pathname: '/auth/google', search: '' })
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) }, key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
})

const order: string[] = []
let verifying = false

vi.mock('@circle-fin/w3s-pw-web-sdk', () => ({
  W3SSdk: class {
    constructor(_c: unknown, onLoginComplete: (e: any, r: any) => void) {
      // Like the real SDK: reads the hash and checks it with Circle in the frame.
      verifying = true
      order.push('verify-token')
      setTimeout(() => {
        verifying = false
        onLoginComplete(undefined, { userToken: 'ut', encryptionKey: 'ek', refreshToken: 'rt' })
      }, 20)
    }
    getDeviceId = async () => {
      if (verifying) throw new Error('device-id replaced the verify-token frame')
      order.push('device-id')
      return 'device-1'
    }
    setAuthentication = vi.fn()
    updateConfigs = vi.fn()
    performLogin = vi.fn()
    execute = vi.fn()
  },
}))

vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
  const body = JSON.parse(init.body)
  order.push(`api:${body.action}`)
  return new Response(JSON.stringify({ wallets: [{ id: '3077130c-ef06-5204-aa4c-b46e1a9aeb3d', address: '0xAbC0000000000000000000000000000000000001', blockchain: 'EVM-TESTNET' }] }), { status: 200 })
}))

import { finishGoogleLogin } from './circle'
import { saveDeviceLogin, loadCircleSession } from './circleSession'

describe('finishing Google sign-in', () => {
  it('lets Circle check the Google answer before anything else uses the SDK', async () => {
    saveDeviceLogin({ deviceId: 'device-1', deviceToken: 'dt', deviceEncryptionKey: 'dek', startedAt: Date.now() })
    const { address } = await finishGoogleLogin()
    expect(address).toBe('0xabc0000000000000000000000000000000000001')
    expect(order[0]).toBe('verify-token')
    expect(order).not.toContain('device-id') // the wallet already existed: no challenge, no device-id needed
    expect(loadCircleSession()?.userToken).toBe('ut')
  })
})
