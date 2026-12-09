// A connected wallet (MetaMask, OKX, WalletConnect) that didn't come back
// after a reload, or that switched to another account: one bar at the top
// with Reconnect, instead of each screen failing on its own.
import { useState } from 'react'
import { Loader2, Wallet } from 'lucide-react'
import { useAuthStore, useUIStore } from '@/store'
import { shortAddress } from '@/lib/walletReconnect'

export function WalletReconnectBanner() {
  const needed = useUIStore(s => s.walletRecoveryNeeded)
  const walletAddress = useAuthStore(s => s.walletAddress)
  const signer = useAuthStore(s => s.signer)
  const source = useAuthStore(s => s.walletSource)
  const isLocked = useAuthStore(s => s.isLocked)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!needed || signer || !walletAddress || source !== 'external' || isLocked) return null

  const reconnect = async () => {
    setBusy(true); setError(null)
    try {
      const { reconnectFromBanner } = await import('@/lib/walletReconnect')
      const msg = await reconnectFromBanner(walletAddress)
      if (msg) setError(msg)
    } finally { setBusy(false) }
  }

  return (
    <div role="alert" className="fixed left-3 right-3 z-[60] mx-auto max-w-md rounded-2xl bg-surface border border-border shadow-lg p-3 flex items-center gap-3"
      style={{ top: 'calc(var(--safe-top, 0px) + 8px)' }}>
      <Wallet className="w-5 h-5 text-brand-text flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary">Your wallet isn’t connected</p>
        <p className="text-xs text-text-secondary truncate">{error ?? `Reconnect ${shortAddress(walletAddress)} to pay and sign.`}</p>
      </div>
      <button type="button" onClick={reconnect} disabled={busy}
        className="min-h-[40px] px-3 rounded-xl bg-brand text-white text-sm font-semibold flex items-center gap-1.5 disabled:opacity-60">
        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Reconnect
      </button>
    </div>
  )
}
