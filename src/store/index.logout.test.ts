import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/security', () => ({ forgetVerifiedPasscodes: vi.fn() }))
const consent = vi.hoisted(() => ({ closeSigning: vi.fn() }))
vi.mock('@/wallet/signingConsent', () => consent)
const sb = vi.hoisted(() => {
  const eq = vi.fn(() => Promise.resolve({ error: null }))
  return {
    resetAnonSession: vi.fn(), noteNotificationsCleared: vi.fn(),
    supabase: { auth: { signOut: vi.fn(() => Promise.resolve()) }, from: vi.fn(() => ({ update: () => ({ eq }) })) },
  }
})
vi.mock('@/lib/supabase', () => sb)

const { useAuthStore, useNotificationStore } = await import('./index')
const { useSolanaWalletStore } = await import('@/wallet/solana')

describe('clearing notifications', () => {
  it('saves the moment without touching the session', async () => {
    useAuthStore.setState({ user: { id: 'u1' } as never })
    useNotificationStore.getState().clearAll()
    await vi.waitFor(() => expect(sb.noteNotificationsCleared).toHaveBeenCalled())
    expect(sb.resetAnonSession).not.toHaveBeenCalled()
  })
})

describe('logout()', () => {
  it('drops the passcode, the signing window and the Solana wallet at once', () => {
    useAuthStore.setState({ isAuthenticated: true, walletAddress: '0x1111111111111111111111111111111111111111', passcode: 'hash' })
    useSolanaWalletStore.setState({ wallet: { address: 'So1', signTransaction: async w => w } })
    useAuthStore.getState().logout()
    // No await: a lazy import must not be what does this.
    expect(consent.closeSigning).toHaveBeenCalled()
    expect(useAuthStore.getState().passcode).toBeNull()
    expect(useAuthStore.getState().signer).toBeNull()
    expect(useSolanaWalletStore.getState().wallet).toBeNull()
  })
})
