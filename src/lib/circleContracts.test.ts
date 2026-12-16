import { describe, it, expect } from 'vitest'
import { CIRCLE_CONTRACTS, networkEnvOf, tokenMessengerV2On, messageTransmitterV2On } from './circleContracts'
import { CIRCLE, NETWORK_ENV } from './circleNetwork'
import { TOKEN_MESSENGER_V2 } from './fastCctp'
import { TOKEN_MESSENGER_WITH_FEES } from './cctpUpfront'

// Addresses from docs.arc.io/arc/references/contract-addresses and Circle's
// CCTP / Gateway contract address pages (checked 16 Dec 2026).
describe('Circle contracts by network', () => {
  it('only "mainnet" selects mainnet', () => {
    expect(networkEnvOf('mainnet')).toBe('mainnet')
    expect(networkEnvOf(' MAINNET ')).toBe('mainnet')
    for (const v of [undefined, null, '', 'testnet', 'staging']) expect(networkEnvOf(v)).toBe('testnet')
  })

  it('testnet: the addresses meshport.xyz has always used', () => {
    expect(CIRCLE_CONTRACTS.testnet).toEqual({
      arcChainId: 5042002,
      tokenMessengerV2: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
      messageTransmitterV2: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
      tokenMessengerWithFees: '0x8745D906D67C346E5eb1aEEED38Eb87F34DF0C0A',
      gatewayWallet: '0x0077777d7EBA4688BDeF3E311b846F25870A19B9',
      gatewayMinter: '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B',
    })
  })

  it("mainnet: Arc's mainnet chain id and Circle's mainnet contracts", () => {
    expect(CIRCLE_CONTRACTS.mainnet).toEqual({
      arcChainId: 5042,
      tokenMessengerV2: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
      messageTransmitterV2: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64',
      tokenMessengerWithFees: '0x71f54F818671cD0D7ea140Da213e5C8b5C92a408',
      gatewayWallet: '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE',
      gatewayMinter: '0x2222222d7164433c4C09B0b0D809a9b52C04C205',
    })
  })

  it('EDGE mainnet has its own CCTP pair; every other chain shares one', () => {
    expect(tokenMessengerV2On('Edge', 'mainnet')).toBe('0x98706A006bc632Df31CAdFCBD43F38887ce2ca5c')
    expect(messageTransmitterV2On('Edge', 'mainnet')).toBe('0x5b61381Fc9e58E70EfC13a4A97516997019198ee')
    expect(tokenMessengerV2On('Edge_Testnet', 'testnet')).toBe(CIRCLE_CONTRACTS.testnet.tokenMessengerV2)
    expect(messageTransmitterV2On('Base', 'mainnet')).toBe(CIRCLE_CONTRACTS.mainnet.messageTransmitterV2)
  })

  it('this build (tests, like meshport.xyz) is on testnet and the transfer code uses its contracts', () => {
    expect(NETWORK_ENV).toBe('testnet')
    expect(CIRCLE).toBe(CIRCLE_CONTRACTS.testnet)
    expect(TOKEN_MESSENGER_V2).toBe(CIRCLE_CONTRACTS.testnet.tokenMessengerV2)
    expect(TOKEN_MESSENGER_WITH_FEES).toBe(CIRCLE_CONTRACTS.testnet.tokenMessengerWithFees)
  })
})
