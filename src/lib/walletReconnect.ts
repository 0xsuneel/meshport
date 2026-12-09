// Reconnecting the account's own wallet from the Reconnect bar
// (components/layout/WalletReconnectBanner.tsx).
import { useAuthStore, useUIStore } from '@/store'

export function shortAddress(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a
}

/**
 * Opens the wallet menu; on the account's own address the wallet is back.
 * Returns a message to show, or null when it worked (or was closed).
 */
export async function reconnectFromBanner(walletAddress: string): Promise<string | null> {
  try {
    const { connectWallet, disconnectWallet } = await import('@/wallet/walletConnect')
    const got = await connectWallet()
    if (!got) return null
    if (got.address.toLowerCase() !== walletAddress.toLowerCase()) {
      // Another wallet: don't keep it connected for this account.
      await disconnectWallet()
      return `That’s a different wallet. Connect ${shortAddress(walletAddress)}, or sign out to use another.`
    }
    const s = useAuthStore.getState()
    if (s.walletAddress?.toLowerCase() !== walletAddress.toLowerCase()) return null
    s.setWallet(walletAddress, got.account)
    useUIStore.getState().setWalletRecoveryNeeded(false)
    const { noteWalletConnected } = await import('@/wallet/connected')
    noteWalletConnected(walletAddress)
    return null
  } catch (e) {
    return e instanceof Error && e.message ? e.message : 'Couldn’t connect your wallet - try again.'
  }
}
