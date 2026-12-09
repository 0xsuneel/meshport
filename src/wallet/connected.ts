// src/wallet/connected.ts
//
// The connected wallet (MetaMask, OKX, any WalletConnect wallet) plugged
// into the app's seams (docs/WALLET.md):
//   - reopening it after a reload (setWalletOpener)
//   - the chat encryption identity (setChatIdentitySource)
//   - noticing when the wallet switches to another account, or disconnects
//
// Small on purpose: the wallet kit itself (walletConnect.ts) is imported
// only when a wallet has to be opened.

import { setWalletOpener } from '@/lib/restoreWallet'
import type { ChatIdentity } from '@/lib/chatCrypto'
import type { WalletAccount } from './account'

export const EXTERNAL_SOURCE = 'external' as const

// ── Chat identity ───────────────────────────────────────────────────────────
// The wallet keeps its key, so the chat key comes from a signature over a
// fixed message: the same wallet signs it the same way on every device
// (standard wallets sign deterministically), so the same chat key comes back
// wherever you sign in. It is asked for once per device and kept here.
const CHAT_KEY_PREFIX = 'meshport_chatkey_v1_'

export function chatKeyMessage(address: string): string {
  return [
    'MeshPort chat key',
    '',
    'Sign to turn on end-to-end encrypted chat for this wallet.',
    'This is free and does not send a transaction.',
    '',
    `Wallet: ${address.toLowerCase()}`,
    'Version: 1',
  ].join('\n')
}

function readSeed(address: string): Uint8Array | null {
  try {
    const hex = localStorage.getItem(CHAT_KEY_PREFIX + address.toLowerCase())
    if (!hex || !/^[0-9a-f]{64}$/.test(hex)) return null
    return Uint8Array.from(hex.match(/../g)!.map(b => parseInt(b, 16)))
  } catch { return null }
}
function writeSeed(address: string, seed: Uint8Array) {
  try { localStorage.setItem(CHAT_KEY_PREFIX + address.toLowerCase(), Array.from(seed, b => b.toString(16).padStart(2, '0')).join('')) } catch { /* storage blocked */ }
}
/** Forget this device's chat key (sign-out). */
export function forgetChatKeys() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k?.startsWith(CHAT_KEY_PREFIX)) localStorage.removeItem(k)
    }
  } catch { /* storage blocked */ }
}

const signing = new Map<string, Promise<Uint8Array | null>>()
/** This wallet's chat seed: kept on this device, or signed for once. */
export function chatSeedFor(account: WalletAccount): Promise<Uint8Array | null> {
  const addr = account.address.toLowerCase()
  const kept = readSeed(addr)
  if (kept) return Promise.resolve(kept)
  let p = signing.get(addr)
  if (!p) {
    p = account.signMessage({ message: chatKeyMessage(addr) })
      .then(async sig => {
        const { deriveChatSeed } = await import('@/lib/chatIdentity')
        const seed = deriveChatSeed(sig); writeSeed(addr, seed); return seed
      })
      .catch(() => null)
      .finally(() => signing.delete(addr))
    signing.set(addr, p)
  }
  return p
}

async function chatIdentity(walletAddress: string): Promise<ChatIdentity | null> {
  const { useAuthStore } = await import('@/store')
  const signer = useAuthStore.getState().signer
  if (!signer || signer.address.toLowerCase() !== walletAddress.toLowerCase()) return null
  const seed = await chatSeedFor(signer)
  if (!seed) return null
  const [{ x25519 }, { localChatOps }] = await Promise.all([import('@noble/curves/ed25519'), import('@/lib/chatCrypto')])
  return { pub: x25519.getPublicKey(seed), ops: localChatOps(seed) }
}

// ── Opening after a reload; watching the wallet ─────────────────────────────
let unwatch: (() => void) | null = null

async function watch(address: string) {
  unwatch?.(); unwatch = null
  const { watchWalletAccount } = await import('./walletConnect')
  unwatch = await watchWalletAccount(async next => {
    const { useAuthStore } = await import('@/store')
    const s = useAuthStore.getState()
    if (s.walletSource !== EXTERNAL_SOURCE || s.walletAddress?.toLowerCase() !== address.toLowerCase()) return
    // Another account (or none) in the wallet: this account can't sign until
    // its own address is back. Payment screens then say so.
    if (next?.toLowerCase() !== address.toLowerCase()) {
      s.setWallet(address, null)
      const { useUIStore } = await import('@/store')
      useUIStore.getState().setWalletRecoveryNeeded(true)
    }
    else {
      const { reconnectWallet } = await import('./walletConnect')
      const account = await reconnectWallet(address, 3000)
      if (account) useAuthStore.getState().setWallet(address, account)
    }
  })
}

/** After connecting in the sign-in screen. */
export function noteWalletConnected(address: string) {
  void watch(address).catch(() => {})
}

/** Plug the connected wallet into the app. Called once at start. */
export function installConnectedWallet() {
  setWalletOpener(async address => {
    const { useAuthStore } = await import('@/store')
    if (useAuthStore.getState().walletSource !== EXTERNAL_SOURCE) return null
    const { reconnectWallet } = await import('./walletConnect')
    const account = await reconnectWallet(address)
    if (account) void watch(address).catch(() => {})
    return account
  })
  // chatCrypto stays out of the first download; it asks for the identity only once loaded.
  void import('@/lib/chatCrypto').then(m => m.setChatIdentitySource(chatIdentity)).catch(() => {})
}

/** Sign-out: disconnect the wallet and forget this device's chat key. */
export async function disconnectConnectedWallet() {
  unwatch?.(); unwatch = null
  forgetChatKeys()
  const { disconnectWallet } = await import('./walletConnect')
  await disconnectWallet()
}
