// Continue with Google was slow: the SDK, the device id and the device token
// were all fetched after the tap. The sign-in screen now gets them ready.
import { describe, it, expect, vi } from 'vitest'

const mem = new Map<string, string>()
vi.stubGlobal('location', { origin: 'https://meshport.xyz', hash: '', pathname: '/auth', search: '' })
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) }, key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
})

const calls: string[] = []
const performLogin = vi.fn(async () => { calls.push('performLogin') })
vi.mock('@circle-fin/w3s-pw-web-sdk', () => ({
  W3SSdk: class {
    getDeviceId = async () => { calls.push('device-id'); return 'device-1' }
    setAuthentication = vi.fn()
    updateConfigs = vi.fn()
    performLogin = performLogin
    execute = vi.fn()
  },
}))
vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
  calls.push(`api:${JSON.parse(init.body).action}`)
  return new Response(JSON.stringify({ deviceToken: 'dt', deviceEncryptionKey: 'dek' }), { status: 200 })
}))

const { prepareGoogleLogin, startGoogleLogin } = await import('./circle')
const { loadDeviceLogin } = await import('./circleSession')

describe('starting Google sign-in', () => {
  it('the screen gets the device token ready; the tap only leaves for Google', async () => {
    prepareGoogleLogin()
    await vi.waitFor(() => expect(calls).toContain('api:device-token'))
    const before = calls.length
    await startGoogleLogin()
    expect(calls.slice(before)).toEqual(['performLogin'])
    expect(loadDeviceLogin()?.deviceToken).toBe('dt')
  })
  it('a second try gets a fresh device token', async () => {
    const before = calls.length
    await startGoogleLogin()
    expect(calls.slice(before)).toEqual(['device-id', 'api:device-token', 'performLogin'])
  })
})
