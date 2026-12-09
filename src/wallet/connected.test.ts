// The chat key of a connected wallet: from a signature over a fixed message,
// asked once per device, the same on every device.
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

import { chatSeedFor, chatKeyMessage, forgetChatKeys } from './connected'

const key = privateKeyToAccount(('0x' + '42'.repeat(32)) as Hex)
function wallet() {
  const signMessage = vi.fn((a: { message: string }) => key.signMessage(a))
  return { address: key.address, signMessage } as any
}

describe('chat key of a connected wallet', () => {
  beforeEach(() => mem.clear())

  it('asks the wallet once, then uses the key kept on this device', async () => {
    const w = wallet()
    const a = await chatSeedFor(w)
    const b = await chatSeedFor(w)
    expect(a && b && Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    expect(w.signMessage).toHaveBeenCalledTimes(1)
    expect(w.signMessage.mock.calls[0][0].message).toBe(chatKeyMessage(key.address))
  })

  it('gives the same key on a new device (same wallet, same signature)', async () => {
    const first = await chatSeedFor(wallet())
    mem.clear() // another phone
    const second = await chatSeedFor(wallet())
    expect(Buffer.from(first!).equals(Buffer.from(second!))).toBe(true)
  })

  it('two screens asking at once get one wallet prompt', async () => {
    const w = wallet()
    await Promise.all([chatSeedFor(w), chatSeedFor(w)])
    expect(w.signMessage).toHaveBeenCalledTimes(1)
  })

  it('declined in the wallet: no key, and asked again next time', async () => {
    const w = { address: key.address, signMessage: vi.fn(async () => { throw Object.assign(new Error('User rejected'), { code: 4001 }) }) } as any
    expect(await chatSeedFor(w)).toBeNull()
    expect(await chatSeedFor(w)).toBeNull()
    expect(w.signMessage).toHaveBeenCalledTimes(2)
  })

  it('sign-out forgets it', async () => {
    await chatSeedFor(wallet())
    expect(mem.size).toBe(1)
    forgetChatKeys()
    expect(mem.size).toBe(0)
  })

  it('the message is fixed (no time or nonce), so the signature repeats', () => {
    expect(chatKeyMessage(key.address)).toBe(chatKeyMessage(key.address.toUpperCase().replace('0X', '0x')))
    expect(chatKeyMessage(key.address)).not.toMatch(/time|nonce/i)
  })
})
