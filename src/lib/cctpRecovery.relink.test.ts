// Recover failed with "Invalid or expired session" after signing in again
// (9 Dec): its server calls didn't relink a replaced login like payments do.
import { describe, it, expect, vi } from 'vitest'

const invokeLinked = vi.fn(async (_name: string, _body: Record<string, unknown>) => ({ data: { claims: [], transfers: [{ id: 't1' }] }, error: null }))
const select = () => ({ in: () => ({ eq: async () => ({ data: [] }) }) })
vi.mock('./supabase', () => ({ supabase: { from: () => ({ select }) }, invokeLinked, authApiHeaders: async () => ({}) }))

const { listRecoverable } = await import('./cctpRecovery')

describe('Recover server calls', () => {
  it('go through invokeLinked, which relinks a replaced login and retries', async () => {
    const r = await listRecoverable()
    expect(invokeLinked).toHaveBeenCalledWith('cctp-recovery', { action: 'list' })
    expect(r.transfers).toEqual([{ id: 't1' }])
  })
})
