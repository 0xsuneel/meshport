/**
 * Clears all legacy localStorage keys that may contain mock/fake data.
 * Runs once on app startup. Safe to call multiple times.
 */
const CLEARED_KEY = 'meshport_legacy_cleared_v3'

export function clearLegacyData(): void {
  if (typeof window === 'undefined') return
  if (localStorage.getItem(CLEARED_KEY)) return // Already cleared

  const keysToRemove = [
    // Old persist keys that may contain mock data
    'meshport-auth',
    'meshport-wallet',
    'meshport-notifications',
    'meshport-contacts',          // Old contacts with mock data
    'meshport-contacts-v2',       // May also have mock contacts
    'meshport-contacts-v3',       // Old global (non-wallet-scoped) contacts store
    // The generic wallet fallback key - data written here by the old async
    // rehydration race. Safe to remove: per-wallet keys are meshport-wallet-v2-<addr>
    'meshport-wallet-v2',
    // Wallet-specific transaction stores - transactions now come from ArcScan
    // These keys follow pattern meshport-wallet-v2-0x<addr> - cleared on startup
    // (dynamic keys can't be listed here; we scan and clear them below)
    // Old global notification key (replaced by per-wallet meshport-notifications-v3-<addr>)
    'meshport-notifications-v3',
    // Old global hidden chats key (replaced by meshport_hidden_chats_<addr>)
    'meshport_hidden_chats',
    // Old registry caches with demo users
    'meshport_username_registry',
    'meshport_user_cache_v1',
    'meshport_registry_v2',
    'meshport_registry_v3',
    'meshport_registry_seeded_v1',
    'meshport_registry_bin_id',
    'meshport_shared_bin_id',
    // Old passcode salt (superseded by embedded-salt format)
    'meshport_passcode_salt',
  ]

  keysToRemove.forEach(key => {
    if (localStorage.getItem(key) !== null) {
      localStorage.removeItem(key)
    }
  })

  // Clear all wallet-specific transaction slots (meshport-wallet-v2-0x...)
  // Transactions are now read from ArcScan, not localStorage
  const keysToScan = Object.keys(localStorage)
  keysToScan.forEach(key => {
    if (key.startsWith('meshport-wallet-v2-0x')) {
      localStorage.removeItem(key)
    }
  })

  localStorage.setItem(CLEARED_KEY, '1')
}

const OLD_WALLETS_CLEARED_KEY = 'meshport_old_wallets_cleared_v1'

/** Storage the removed WalletConnect / Reown AppKit / wagmi sign-in left behind. */
export function isOldWalletKey(key: string): boolean {
  return key.startsWith('wc@2:') || key.startsWith('@appkit/') || key.startsWith('@w3m/')
    || key.startsWith('wagmi.') || key.startsWith('W3M_') || key.startsWith('WCM_')
    || key.startsWith('WALLETCONNECT_') || key === 'walletconnect'
}

const OLD_WALLET_DBS = ['WALLET_CONNECT_V2_INDEXED_DB', 'appkit-indexed-db']

/**
 * Once per device: delete what the old external-wallet sign-in (WalletConnect
 * via Reown AppKit, removed 9 Dec 2026) saved in this browser - its pairing
 * sessions, chosen wallet and cached accounts. MeshPort signs with Circle now
 * and never reads them. Safe to call on every start.
 */
export function clearOldWalletData(): void {
  if (typeof window === 'undefined') return
  try {
    if (localStorage.getItem(OLD_WALLETS_CLEARED_KEY)) return
    Object.keys(localStorage).filter(isOldWalletKey).forEach(k => localStorage.removeItem(k))
    localStorage.setItem(OLD_WALLETS_CLEARED_KEY, '1')
  } catch { /* storage blocked */ }
  try {
    if (typeof indexedDB !== 'undefined') OLD_WALLET_DBS.forEach(name => { indexedDB.deleteDatabase(name) })
  } catch { /* not available */ }
}
