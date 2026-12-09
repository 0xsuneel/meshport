import { describe, it, expect, beforeEach, vi } from 'vitest'
import { clearOldWalletData, isOldWalletKey } from './clearLegacyData'

function memoryStorage() {
  const m = new Map<string, string>()
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, String(v)) },
    removeItem: (k: string) => { m.delete(k) },
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size },
    _keys: () => [...m.keys()],
  }
}

describe('clearOldWalletData', () => {
  let store: ReturnType<typeof memoryStorage>
  const deleted: string[] = []
  beforeEach(() => {
    store = memoryStorage()
    deleted.length = 0
    const ls = new Proxy(store, { ownKeys: () => store._keys(), getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) })
    vi.stubGlobal('window', {})
    vi.stubGlobal('localStorage', ls)
    vi.stubGlobal('indexedDB', { deleteDatabase: (n: string) => { deleted.push(n) } })
  })

  it('knows the old wallet keys and leaves MeshPort and Circle data alone', () => {
    for (const k of ['wc@2:core:0.3//pairing', '@appkit/connected_wallet_image_url', 'wagmi.store', 'W3M_CONNECTED_CONNECTOR', 'WALLETCONNECT_DEEPLINK_CHOICE'])
      expect(isOldWalletKey(k)).toBe(true)
    for (const k of ['meshport-auth-v2', 'meshport_circle_session', 'theme'])
      expect(isOldWalletKey(k)).toBe(false)
  })

  it('removes old wallet storage once and keeps everything else', () => {
    store.setItem('wc@2:client:0.3//session', 'x')
    store.setItem('@appkit/active_caip_network_id', 'eip155:1')
    store.setItem('wagmi.recentConnectorId', 'walletConnect')
    store.setItem('meshport-auth-v2', 'keep')
    clearOldWalletData()
    expect(store._keys().sort()).toEqual(['meshport-auth-v2', 'meshport_old_wallets_cleared_v1'])
    expect(deleted).toContain('WALLET_CONNECT_V2_INDEXED_DB')
    store.setItem('wc@2:later', 'y')
    clearOldWalletData()
    expect(store.getItem('wc@2:later')).toBe('y')
  })
})
