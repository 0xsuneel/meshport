// The Circle wallet couldn't open (the Google sign-in on this device ended
// or was cleared): one bar at the top to sign in with Google again, instead
// of each screen failing on its own.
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

  if (!needed || signer || !walletAddress || source !== 'circle' || isLocked) return null

  const reconnect = async () => {
    setBusy(true); setError(null)
    try {
      const { reconnectFromBanner } = await import('@/lib/walletReconnect')
      const msg = await reconnectFromBanner() // the page goes to Google
      if (msg) { setError(msg); setBusy(false) }
    } catch { setBusy(false) }
  }

  return (
    <div role="alert" className="fixed left-3 right-3 z-[60] mx-auto max-w-md rounded-2xl bg-surface border border-border shadow-lg p-3 flex items-center gap-3"
      style={{ top: 'calc(var(--safe-top, 0px) + 8px)' }}>
      <Wallet className="w-5 h-5 text-brand-text flex-shrink-0" />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary">Sign in with Google again</p>
        <p className="text-xs text-text-secondary truncate">{error ?? `Your wallet ${shortAddress(walletAddress)} needs your Google sign-in to pay and sign.`}</p>
      </div>
      <button type="button" onClick={reconnect} disabled={busy}
        className="min-h-[40px] px-3 rounded-xl bg-brand text-white text-sm font-semibold flex items-center gap-1.5 disabled:opacity-60">
        {busy && <Loader2 className="w-4 h-4 animate-spin" />} Sign in
      </button>
    </div>
  )
}
