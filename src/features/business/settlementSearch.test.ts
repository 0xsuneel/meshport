import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/ownName', () => ({ ownAccountName: () => 'Shop' }))
vi.mock('./settlement', () => ({ chainLabel: (id: string) => id.split('_')[0] }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/lib/chatService', () => ({ subscribeWithRetry: () => () => {} }))

import { matchesHistory } from './ui/SettlementsView'
import { uniqueHashes } from './settlementDetail'

const item = {
  id: 'stl:1', amount: '$899.92', chainLabels: ['Base'], when: '2026-12-01T02:31:54Z', status: 'completed' as const,
  code: 'STL-20261201-2E25',
  searchText: 'stl-20261201-2e25 0x634020a25f87404303bfa64fc4e456b8b2c96ecdf2c1e1369017b92956606beb 0xbddda2711cbc62f55987d1ac7cb4e2295de5e1c64e163b070b3e66de9f82bc2c',
}

describe('settlement history search', () => {
  it('finds by settlement ID, any case, whole or in part', () => {
    expect(matchesHistory(item, 'STL-20261201-2E25')).toBe(true)
    expect(matchesHistory(item, 'stl-20261201-2e25')).toBe(true)
    expect(matchesHistory(item, '2E25')).toBe(true)
  })
  it('finds by a sent or received transaction hash, pasted with spaces', () => {
    expect(matchesHistory(item, '0x634020A25F87404303BFA64FC4E456B8B2C96ECDF2C1E1369017B92956606BEB')).toBe(true)
    expect(matchesHistory(item, '  0xbddda2711cbc62f5 ')).toBe(true)
  })
  it('does not match another settlement', () => {
    expect(matchesHistory(item, 'STL-20261130-AAAA')).toBe(false)
    expect(matchesHistory(item, '0xdeadbeef')).toBe(false)
  })
  it('empty search shows everything', () => {
    expect(matchesHistory(item, '   ')).toBe(true)
  })
})

describe('settlement page hashes', () => {
  it('lists each transaction once', () => {
    const list = uniqueHashes([
      { label: 'Sent on Base', hash: '0xAA' },
      { label: 'Base received on Arc', hash: '0xBB' },
      { label: 'Ethereum received on Arc', hash: '0xbb' },
    ])
    expect(list.map(h => h.label)).toEqual(['Sent on Base', 'Base received on Arc'])
  })
})
