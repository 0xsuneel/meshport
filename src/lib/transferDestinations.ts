// Every network Transfer can send to (the same list, ids and order as
// MultichainTransferPage's ALL_CHAINS - a test keeps the two in step). Small
// on purpose: the Hub's business card shows "Send to" from it without loading
// the whole Transfer page.
import { transferRoutes } from '@/lib/featureFilters'
import type { SettingsMap } from '@/lib/adminSupabase'

export const TRANSFER_DESTINATIONS: ReadonlyArray<{ id: string; name: string; sdk: string }> = [
  { id: 'eth', name: 'Ethereum', sdk: 'Ethereum_Sepolia' },
  { id: 'base', name: 'Base', sdk: 'Base_Sepolia' },
  { id: 'arb', name: 'Arbitrum', sdk: 'Arbitrum_Sepolia' },
  { id: 'pol', name: 'Polygon', sdk: 'Polygon_Amoy_Testnet' },
  { id: 'op', name: 'Optimism', sdk: 'Optimism_Sepolia' },
  { id: 'sol', name: 'Solana', sdk: 'Solana_Devnet' },
  { id: 'avax', name: 'Avalanche', sdk: 'Avalanche_Fuji' },
  { id: 'hyperevm', name: 'HyperEVM', sdk: 'HyperEVM_Testnet' },
  { id: 'sei', name: 'Sei', sdk: 'Sei_Testnet' },
  { id: 'sonic', name: 'Sonic', sdk: 'Sonic_Testnet' },
  { id: 'unichain', name: 'Unichain', sdk: 'Unichain_Sepolia' },
  { id: 'world', name: 'World Chain', sdk: 'World_Chain_Sepolia' },
  { id: 'linea', name: 'Linea', sdk: 'Linea_Sepolia' },
  { id: 'ink', name: 'Ink', sdk: 'Ink_Testnet' },
  { id: 'monad', name: 'Monad', sdk: 'Monad_Testnet' },
  { id: 'morph', name: 'Morph', sdk: 'Morph_Testnet' },
  { id: 'pharos', name: 'Pharos', sdk: 'Pharos_Testnet' },
  { id: 'plume', name: 'Plume', sdk: 'Plume_Testnet' },
  { id: 'xdc', name: 'XDC', sdk: 'XDC_Apothem' },
  { id: 'codex', name: 'Codex', sdk: 'Codex_Testnet' },
  { id: 'edge', name: 'EDGE', sdk: 'Edge_Testnet' },
  { id: 'injective', name: 'Injective', sdk: 'Injective_Testnet' },
]

/** The networks Transfer offers this kind of account right now (Admin → Chains switches). */
export function enabledTransferDestinations(settings: SettingsMap, kind: Parameters<typeof transferRoutes>[2]) {
  return TRANSFER_DESTINATIONS.filter(c => transferRoutes(settings, c.id, kind).length > 0)
}
