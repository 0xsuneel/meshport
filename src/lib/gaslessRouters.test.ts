import { describe, it, expect } from 'vitest'
import { NO_SIGNING_DOMAIN } from './gaslessRouters'

describe('chains with no signing domain', () => {
  it('none: Linea Sepolia is signed with its zero domain (wallet-frame/src/zeroDomain.ts)', () => {
    expect(NO_SIGNING_DOMAIN.has('Linea_Sepolia')).toBe(false)
  })
})
