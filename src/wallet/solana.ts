// src/wallet/solana.ts
//
// This account's Solana wallet (docs/SOLANA.md), as a provider hands it over:
// an address plus "please sign this transaction". No provider supplies one
// yet (the built-in wallet that derived it was removed), so every Solana
// feature stays hidden until setSolanaWallet is called.

import { create } from 'zustand'

export interface SolanaWallet {
  address: string
  /** Sign a Solana transaction (wire format), keeping other signatures on it. */
  signTransaction(wire: Uint8Array): Promise<Uint8Array>
}

export const useSolanaWalletStore = create<{ wallet: SolanaWallet | null }>(() => ({ wallet: null }))

/** Called by the wallet provider when it connects (or disconnects) a Solana wallet. */
export function setSolanaWallet(wallet: SolanaWallet | null): void {
  useSolanaWalletStore.setState({ wallet })
}

/** Already-known Solana address, without waiting (null when there is none). */
export function knownSolanaAddress(): string | null {
  return useSolanaWalletStore.getState().wallet?.address ?? null
}

/** This account's Solana address. */
export async function getSolanaAddress(): Promise<string> {
  const w = useSolanaWalletStore.getState().wallet
  if (!w) throw new Error('This account has no Solana wallet')
  return w.address
}

/** Sign a Solana transaction (wire format) as this account's Solana wallet. */
export async function signSolanaTransaction(wire: Uint8Array): Promise<Uint8Array> {
  const w = useSolanaWalletStore.getState().wallet
  if (!w) throw new Error('This account has no Solana wallet')
  return w.signTransaction(wire)
}

const published = new Set<string>()
/**
 * Store this account's Solana address on its users row (users.solana_address),
 * so its payment links and request QRs can offer Solana. Once per session.
 */
export async function publishSolanaAddress(userId: string): Promise<void> {
  const address = knownSolanaAddress()
  if (!address) return
  const key = `${userId}:${address}`
  if (published.has(key)) return
  const { supabase } = await import('@/lib/supabase')
  const { data } = await supabase.from('users').select('solana_address').eq('id', userId).maybeSingle()
  if ((data as { solana_address?: string | null } | null)?.solana_address !== address) {
    const { error } = await supabase.from('users').update({ solana_address: address }).eq('id', userId)
    if (error) return
  }
  published.add(key)
}
