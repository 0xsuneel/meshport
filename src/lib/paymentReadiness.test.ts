import { describe, it, expect, vi, beforeEach } from 'vitest'

// The one way a payment gets its signer: never an address taken for a
// signer, never another account's signer, never while the app is locked.

type Listener = (s: typeof auth) => void
const listeners = new Set<Listener>()
const auth = {
  walletAddress: null as string | null, walletSource: null as string | null,
  signer: null as { address: string } | null, isAuthenticated: true, isLocked: false,
}
function setAuth(p: Partial<typeof auth>) { Object.assign(auth, p); listeners.forEach(l => l(auth)) }
vi.mock('@/store', () => ({ useAuthStore: { getState: () => auth, subscribe: (l: Listener) => { listeners.add(l); return () => listeners.delete(l) } } }))
vi.mock('./errorReport', () => ({ reportPerf: () => {} }))

const restore = vi.hoisted(() => ({ impl: null as null | ((o?: { silent?: boolean }) => Promise<boolean>) }))
const openWallet = vi.fn((o?: { silent?: boolean }) => restore.impl!(o))
vi.mock('./restoreWallet', () => ({ openWallet: (o?: { silent?: boolean }) => openWallet(o) }))

vi.mock('./arcService', () => ({ warmArcRpc: vi.fn() }))
vi.mock('./payIntentService', () => ({ warmPayIntent: vi.fn(async () => {}) }))

import { getReadySigner, prepareSigner } from './paymentReadiness'

const A = '0x1111111111111111111111111111111111111111'
const B = '0x2222222222222222222222222222222222222222'
const flush = () => new Promise(r => setTimeout(r, 0))

beforeEach(() => {
  setAuth({ walletAddress: A, walletSource: 'external', signer: null, isLocked: false })
  openWallet.mockClear()
  // Default: the wallet provider opens the wallet.
  restore.impl = async () => { setAuth({ signer: { address: A } }); return true }
})

describe('getReadySigner', () => {
  it('an open wallet is used as is - no restore', async () => {
    setAuth({ signer: { address: A } })
    expect(await getReadySigner()).toEqual({ address: A })
    expect(openWallet).not.toHaveBeenCalled()
  })

  it('a closed wallet is opened through the provider', async () => {
    expect(await getReadySigner('123456')).toEqual({ address: A })
    expect(openWallet).toHaveBeenCalledWith(undefined)
  })

  it('an address alone is not a signer: no provider open → null', async () => {
    restore.impl = async () => false
    expect(await getReadySigner()).toBeNull()
  })

  it('refuses while the app is locked', async () => {
    setAuth({ signer: { address: A }, isLocked: true })
    expect(await getReadySigner()).toBeNull()
  })

  it('another account signed in while the wallet was opening → null, never the old signer', async () => {
    restore.impl = async () => { setAuth({ signer: { address: A } }); setAuth({ walletAddress: B, signer: null }); return true }
    expect(await getReadySigner('123456')).toBeNull()
  })

  it("a signer that isn't the signed-in account's is refused", async () => {
    setAuth({ signer: { address: B } })
    expect(await getReadySigner()).toBeNull()
  })

  it('a failed open passes the silent option through and returns null without throwing', async () => {
    restore.impl = async () => { throw new Error('frame down') }
    expect(await getReadySigner('123456', { silent: true })).toBeNull()
  })
})

describe('prepareSigner', () => {
  it('starts opening the wallet silently - it must not raise the recovery banner', async () => {
    prepareSigner('123456')
    await vi.waitFor(() => expect(openWallet).toHaveBeenCalledWith({ silent: true }))
  })

  it('a later getReadySigner joins it (the shared open)', async () => {
    prepareSigner('123456')
    await vi.waitFor(() => expect(auth.signer).toEqual({ address: A }))
    expect(await getReadySigner()).toEqual({ address: A })
  })

  it('keeps preparing behind the lock screen (the app lock does not close the wallet)', async () => {
    setAuth({ isLocked: true })
    prepareSigner('123456')
    await vi.waitFor(() => expect(openWallet).toHaveBeenCalled())
  })

  it('an open wallet is not opened again', async () => {
    setAuth({ signer: { address: A } })
    prepareSigner()
    await flush(); await flush()
    expect(openWallet).not.toHaveBeenCalled()
  })
})
