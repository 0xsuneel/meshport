import { describe, it, expect } from 'vitest'
import { NO_SIGNING_DOMAIN } from './gaslessRouters'

describe('chains with no signing domain', () => {
  it('Linea Sepolia: its USDC checks a zero domain, which a standard wallet signer cannot sign', () => {
    expect(NO_SIGNING_DOMAIN.has('Linea_Sepolia')).toBe(true)
  })
})
