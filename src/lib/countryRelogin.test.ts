import { describe, it, expect, vi, beforeEach } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) }, clear: () => store.clear(),
})
const rpc = vi.fn()
vi.mock('./supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }))
import { accountSeesCountry, fetchMyCountry, forgetSavedCountry, savedCountry } from './country'

beforeEach(() => { rpc.mockReset(); localStorage.clear() })

describe('country after signing in again', () => {
  it('keeps the saved country when the new session sees none yet', async () => {
    rpc.mockResolvedValueOnce({ data: [{ country: 'IN' }], error: null })
    expect(await fetchMyCountry()).toBe('IN')
    rpc.mockResolvedValueOnce({ data: [], error: null })
    expect(await fetchMyCountry()).toBeNull()
    expect(savedCountry()).toBe('IN')
    forgetSavedCountry()
    expect(savedCountry()).toBeNull()
  })

  it('only trusts "no country" once the session is linked to the account', async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null })
    expect(await accountSeesCountry('u1')).toBe(false)
    rpc.mockResolvedValueOnce({ data: true, error: null })
    expect(await accountSeesCountry('u1')).toBe(true)
    expect(rpc).toHaveBeenLastCalledWith('session_owns_user', { p_user_id: 'u1' })
    expect(await accountSeesCountry('usr_123')).toBe(false)
  })
})
