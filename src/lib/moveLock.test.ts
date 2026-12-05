import { describe, it, expect, afterEach, vi } from 'vitest'
import { tryMoveLock } from './moveLock'

// A tiny in-memory stand-in for navigator.locks (ifAvailable only).
function fakeLocks() {
  const held = new Set<string>()
  return {
    request: async (name: string, _opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<void>) => {
      if (held.has(name)) return cb(null)
      held.add(name)
      try { await cb({ name }) } finally { held.delete(name) }
    },
  }
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('tryMoveLock', () => {
  it('lets one move per wallet run, and the next once it is released', async () => {
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    const a = await tryMoveLock('0xAbC')
    expect(a).toBeTypeOf('function')
    expect(await tryMoveLock('0xabc')).toBeNull() // same wallet, any case
    expect(await tryMoveLock('0xdef')).toBeTypeOf('function') // another wallet is free
    a!()
    await Promise.resolve(); await Promise.resolve()
    expect(await tryMoveLock('0xabc')).toBeTypeOf('function')
  })

  it('never blocks without the Web Locks API', async () => {
    vi.stubGlobal('navigator', {})
    expect(await tryMoveLock('0xabc')).toBeTypeOf('function')
    expect(await tryMoveLock('0xabc')).toBeTypeOf('function')
  })

  it('lets go of a lock held too long', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { locks: fakeLocks() })
    expect(await tryMoveLock('0xabc', { maxHoldMs: 1000 })).toBeTypeOf('function')
    expect(await tryMoveLock('0xabc')).toBeNull()
    await vi.advanceTimersByTimeAsync(1001)
    expect(await tryMoveLock('0xabc')).toBeTypeOf('function')
  })
})
