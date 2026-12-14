import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { CHAIN_LOGO_FILE, chainLogoByName, chainLogoSrc } from './chainLogos'

const file = (src: string) => resolve(__dirname, '../../public', src.replace(/^\//, ''))

describe('chain logos', () => {
  it('every mapped chain has a logo file', () => {
    for (const id of Object.keys(CHAIN_LOGO_FILE)) {
      const src = chainLogoSrc(id)
      expect(src, id).not.toContain('_fallback')
      expect(existsSync(file(src)), src).toBe(true)
    }
  })
  it('Arc ids get the Arc logo, not the fallback', () => {
    expect(chainLogoSrc('Arc_Testnet')).toBe('/logos/chains/arc.svg')
    expect(chainLogoSrc('Arc')).toBe('/logos/chains/arc.svg')
  })
  it('ids not in the table fall back to their first word', () => {
    expect(chainLogoSrc('Polygon_Amoy')).toBe('/logos/chains/polygon.svg')
    expect(chainLogoSrc('Polygon_Amoy_Testnet')).toBe('/logos/chains/polygon.svg')
    expect(chainLogoSrc('Nowhere_Testnet')).toBe('/logos/chains/_fallback.svg')
    expect(existsSync(file('/logos/chains/_fallback.svg'))).toBe(true)
  })
  it('display names resolve, short names included', () => {
    for (const n of ['Arc', 'Ethereum', 'Base Sepolia', 'OP Sepolia', 'Optimism', 'World Chain', 'HyperEVM', 'Avalanche Fuji', 'Polygon', 'XDC', 'Solana'])
      expect(chainLogoByName(n), n).toMatch(/^\/logos\/chains\/\w+\.svg$/)
    expect(chainLogoByName('3 chains')).toBeNull()
  })
})
