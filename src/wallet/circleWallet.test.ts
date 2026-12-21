// The chat key of the Circle wallet: from a signature over a fixed message,
// made once per device and kept.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import type { Hex } from 'viem'

const mem = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) }, key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
})
vi.mock('@/lib/restoreWallet', () => ({ setWalletOpener: () => {} }))
vi.mock('./circleSession', () => ({ clearCircleSession: () => {} }))
vi.mock('./solana', () => ({ setSolanaWallet: () => {} }))

import { chatSeedFor, chatKeyMessage, forgetChatKeys, signOutCircleWallet } from './circleWallet'

const key = privateKeyToAccount(('0x' + '42'.repeat(32)) as Hex)
function wallet() {
  const signMessage = vi.fn((a: { message: string }) => key.signMessage(a))
  return { address: key.address, signMessage } as any
}

describe('chat key of the Circle wallet', () => {
  beforeEach(() => mem.clear())

  it('asks the wallet once, then uses the key kept on this device', async () => {
    const w = wallet()
    const a = await chatSeedFor(w)
    const b = await chatSeedFor(w)
    expect(a && b && Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    expect(w.signMessage).toHaveBeenCalledTimes(1)
    expect(w.signMessage.mock.calls[0][0].message).toBe(chatKeyMessage(key.address))
  })

  it('two screens asking at once sign once', async () => {
    const w = wallet()
    await Promise.all([chatSeedFor(w), chatSeedFor(w)])
    expect(w.signMessage).toHaveBeenCalledTimes(1)
  })

  it('signing failed: no key, and asked again next time', async () => {
    const w = { address: key.address, signMessage: vi.fn(async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }) }) } as any
    expect(await chatSeedFor(w)).toBeNull()
    expect(await chatSeedFor(w)).toBeNull()
    expect(w.signMessage).toHaveBeenCalledTimes(2)
  })

  it('sign-out keeps it: signing in again opens the chats kept on this phone', async () => {
    const before = await chatSeedFor(wallet())
    await signOutCircleWallet()
    const w = wallet()
    const after = await chatSeedFor(w)
    expect(Buffer.from(after!).equals(Buffer.from(before!))).toBe(true)
    expect(w.signMessage).not.toHaveBeenCalled()
  })

  it('forgetChatKeys still clears them when asked', async () => {
    await chatSeedFor(wallet())
    forgetChatKeys()
    expect(mem.size).toBe(0)
  })
})
