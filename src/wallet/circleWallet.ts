// src/wallet/circleWallet.ts
//
// The Circle wallet (Google sign-in, circle.ts) plugged into the app's seams
// (docs/WALLET.md):
//   - reopening it after a reload (setWalletOpener) from the session saved
//     on this device
//   - the chat encryption identity (setChatIdentitySource)
//   - sign-out
//
// Small on purpose: the Circle SDK (circle.ts) loads only when a wallet has
// to be opened.

import { setWalletOpener } from '@/lib/restoreWallet'
import type { ChatIdentity } from '@/lib/chatCrypto'
import type { WalletAccount } from './account'
import { listenForGestures } from './signingConsent'

export const CIRCLE_SOURCE = 'circle' as const

// ── Chat identity ───────────────────────────────────────────────────────────
// The wallet keeps its key, so the chat key comes from a signature over a
// fixed message, made once per device and kept here. (Signed silently: it
// moves no money.) Circle's signatures differ every time, so signing again
// makes a DIFFERENT key - and the chats kept on this phone (lib/localChat.ts,
// sealed for the old key) would no longer open. So the key stays on this
// device after sign-out, like the chats themselves: signing back in to the
// same wallet picks the same key up again.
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
/** Forget this device's chat keys. Not done at sign-out: see above. */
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

// ── Opening after a reload; sign-out ───────────────────────────────────────
/** Plug the Circle wallet into the app. Called once at start. */
export function installCircleWallet() {
  // From the start, so the tap that opens a payment counts (signingConsent.ts).
  listenForGestures()
  setWalletOpener(async address => {
    const { useAuthStore } = await import('@/store')
    if (useAuthStore.getState().walletSource !== CIRCLE_SOURCE) return null
    const { openCircleWallet } = await import('./circle')
    return openCircleWallet(address)
  })
  // chatCrypto stays out of the first download; it asks for the identity only once loaded.
  void import('@/lib/chatCrypto').then(m => m.setChatIdentitySource(chatIdentity)).catch(() => {})
}

/** Sign-out: forget the Circle session (the chat key stays: see above). */
export async function signOutCircleWallet() {
  const [{ clearCircleSession }, { setSolanaWallet }] = await Promise.all([import('./circleSession'), import('./solana')])
  clearCircleSession()
  setSolanaWallet(null)
}
