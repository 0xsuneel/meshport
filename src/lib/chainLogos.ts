// Logo files under public/logos/chains/ for each scanned external chain id.
export const CHAIN_LOGO_FILE: Record<string, string> = {
  Ethereum_Sepolia: 'ethereum', Base_Sepolia: 'base', Arbitrum_Sepolia: 'arbitrum',
  Optimism_Sepolia: 'optimism', Polygon_Sepolia: 'polygon', Avalanche_Fuji: 'avalanche',
  HyperEVM_Testnet: 'hyperevm', Sei_Testnet: 'sei', Sonic_Testnet: 'sonic',
  Unichain_Sepolia: 'unichain', World_Chain_Sepolia: 'world', Linea_Sepolia: 'linea',
  Ink_Testnet: 'ink', Monad_Testnet: 'monad', Morph_Testnet: 'morph',
  Pharos_Testnet: 'pharos', Plume_Testnet: 'plume', XDC_Apothem: 'xdc',
  Codex_Testnet: 'codex', Edge_Testnet: 'edge', Injective_Testnet: 'injective',
  Solana_Devnet: 'solana',
}
// Arc ('Arc_Testnet', or a mainnet 'Arc…' id) isn't a scanned chain, so it's not
// in the table above; without this, business payments on Arc showed the
// blank fallback logo.
// An id not in the table (e.g. 'Polygon_Amoy') falls back to its first word.
export const chainLogoSrc = (id: string) => {
  if (/^arc(_|$)/i.test(id || '')) return '/logos/chains/arc.svg'
  const first = String(id || '').split('_')[0].toLowerCase()
  const file = CHAIN_LOGO_FILE[id] ?? (Object.values(CHAIN_LOGO_FILE).includes(first) ? first : '_fallback')
  return `/logos/chains/${file}.svg`
}

// Logo for a chain shown by its display name ("Ethereum", "Arc", "World
// Chain", "Base Sepolia"…) - the first word, matched against the files above
// (plus Arc). Null when there's no match (e.g. "3 chains").
const LOGO_FILES = new Set([...Object.values(CHAIN_LOGO_FILE), 'arc'])
export function chainLogoByName(name: string): string | null {
  const first = String(name || '').trim().split(/\s+/)[0].toLowerCase()
  // Short names some screens use ("OP Sepolia", "AVAX").
  const key = ({ op: 'optimism', avax: 'avalanche', eth: 'ethereum', arb: 'arbitrum', matic: 'polygon', pol: 'polygon', wld: 'world' } as Record<string, string>)[first] ?? first
  return LOGO_FILES.has(key) ? `/logos/chains/${key}.svg` : null
}
