import { describe, it, expect, vi } from 'vitest'
import { TRANSFER_DESTINATIONS } from './transferDestinations'

// The Transfer page is a large module; only its chain list is compared here.
vi.mock('@/lib/supabase', () => ({ supabase: {} }))

describe('Transfer destinations stay in step with the Transfer page', () => {
  it('same ids, names, chain keys and order as ALL_CHAINS', async () => {
    const { ALL_CHAINS } = await import('@/features/multichain/MultichainTransferPage')
    expect(TRANSFER_DESTINATIONS.map(c => [c.id, c.name, c.sdk])).toEqual(ALL_CHAINS.map(c => [c.id, c.name, c.sdk]))
  })
})
