import { describe, it, expect, vi, beforeEach } from 'vitest'

const store = new Map<string, string>()
;(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) }, clear: () => store.clear(),
}
const getPosition = vi.fn()
vi.mock('@circle-fin/app-kit', () => ({ AppKit: class { earn = { getPosition } } }))
vi.mock('@/wallet', () => ({ createWalletAdapter: async () => ({}) }))
vi.mock('./ubFundRecovery', () => ({ getArcProvider: async () => ({}) }))

import { getPositions, loadEarnCache, saveEarnCache, type EarnVault, type EarnPosition } from './earn'

const vault = (address: string): EarnVault => ({ address, name: address, asset: 'USDC', protocol: 'x', apy: 0.05, available: 0, active: true })
const pos = (vaultAddress: string, balance: number): EarnPosition => ({ vaultAddress, vaultName: vaultAddress, asset: 'USDC', balance, apy: 0.05, earned: null })

beforeEach(() => { localStorage.clear(); getPosition.mockReset() })

describe('Earn cache', () => {
  it('round-trips per wallet, case-insensitive', () => {
    expect(loadEarnCache('0xAbC')).toBeNull()
    saveEarnCache('0xAbC', { vaults: [vault('v1')], positions: [pos('v1', 10)] })
    expect(loadEarnCache('0xabc')?.positions[0].balance).toBe(10)
    expect(loadEarnCache(null)).toBeNull()
  })
})

describe('getPositions', () => {
  it('keeps the last known position when a vault read fails', async () => {
    getPosition.mockImplementation(async ({ vaultAddress }: any) => {
      if (vaultAddress === 'v2') throw new Error('rpc down')
      return { currentBalance: 5, currentApy: 0.04 }
    })
    const out = await getPositions({} as any, [vault('v1'), vault('v2')], [pos('v2', 7)])
    expect(out.map(p => [p.vaultAddress, p.balance])).toEqual([['v1', 5], ['v2', 7]])
  })
  it('drops a vault that answers with no balance', async () => {
    getPosition.mockResolvedValue({ currentBalance: 0 })
    expect(await getPositions({} as any, [vault('v1')], [pos('v1', 3)])).toEqual([])
  })
})
