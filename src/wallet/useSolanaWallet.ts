// src/wallet/useSolanaWallet.ts
//
// This account's Solana wallet for screens (docs/SOLANA.md): its address and
// its USDC balance on Solana devnet. { address: null } while no wallet
// provider has connected one (wallet/solana.ts).

import { useCallback, useEffect, useState } from 'react'
import { getSolanaUsdcBalance } from '@/lib/solana'
import { useSolanaWalletStore } from './solana'

export function useSolanaWallet(): { address: string | null; usdc: string | null; refresh: () => void } {
  const address = useSolanaWalletStore(s => s.wallet?.address ?? null)
  const [usdc, setUsdc] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const refresh = useCallback(() => setTick(t => t + 1), [])

  useEffect(() => {
    if (!address) { setUsdc(null); return }
    let cancelled = false
    getSolanaUsdcBalance(address).then(b => { if (!cancelled) setUsdc(b) }).catch(() => { if (!cancelled) setUsdc(null) })
    return () => { cancelled = true }
  }, [address, tick])

  return { address, usdc, refresh }
}
