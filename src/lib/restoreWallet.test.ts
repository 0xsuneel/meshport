import { describe, it, expect, vi, beforeEach } from 'vitest'

// Opening the wallet goes through the wallet provider's opener.
type Listener = (s: typeof auth) => void
const listeners = new Set<Listener>()
const A = '0x1111111111111111111111111111111111111111'
const B = '0x2222222222222222222222222222222222222222'
const auth = {
  walletAddress: A as string | null,
  signer: null as unknown,
  walletSource: 'circle' as string | null,
  isAuthenticated: true,
  isLocked: false,
  setWallet: vi.fn((a: string, s: unknown) => { setAuth({ walletAddress: a, signer: s }) }),
}
function setAuth(patch: Partial<typeof auth>) { Object.assign(auth, patch); listeners.forEach(l => l(auth)) }
const ui = { setWalletRecoveryNeeded: vi.fn() }
vi.mock('@/store', () => ({
  useAuthStore: { getState: () => auth, subscribe: (l: Listener) => { listeners.add(l); return () => listeners.delete(l) } },
  useUIStore: { getState: () => ui },
}))
vi.mock('./walletEvents', () => ({ logWalletEvent: () => {} }))

import { openWallet, setWalletOpener, walletUnavailableMessage } from './restoreWallet'

describe('openWallet', () => {
  beforeEach(() => {
    setWalletOpener(null)
    setAuth({ walletAddress: A, signer: null, isLocked: false })
    auth.setWallet.mockClear(); ui.setWalletRecoveryNeeded.mockClear()
  })

  it('no wallet provider: nothing opens, and the recovery banner shows', async () => {
    expect(await openWallet()).toBe(false)
    expect(auth.setWallet).not.toHaveBeenCalled()
    expect(ui.setWalletRecoveryNeeded).toHaveBeenCalledWith(true)
  })

  it('silent: no banner', async () => {
    expect(await openWallet({ silent: true })).toBe(false)
    expect(ui.setWalletRecoveryNeeded).not.toHaveBeenCalled()
  })

  it("puts the provider's signer in the store", async () => {
    const signer = { address: A }
    setWalletOpener(async () => signer as never)
    expect(await openWallet()).toBe(true)
    expect(auth.setWallet).toHaveBeenCalledWith(A, signer)
  })

  it('callers at the same time share one open', async () => {
    const opener = vi.fn(async () => ({ address: A }) as never)
    setWalletOpener(opener)
    const [a, b] = await Promise.all([openWallet(), openWallet()])
    expect(a && b).toBe(true)
    expect(opener).toHaveBeenCalledTimes(1)
  })

  it('an account switch while opening drops the result', async () => {
    setWalletOpener(async () => { setAuth({ walletAddress: B, signer: null }); return { address: A } as never })
    expect(await openWallet({ silent: true })).toBe(false)
    expect(auth.setWallet).not.toHaveBeenCalled()
  })

  it('points the person at signing in with Google again', () => {
    expect(walletUnavailableMessage()).toMatch(/Google/)
  })
})
