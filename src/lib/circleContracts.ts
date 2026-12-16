// src/lib/circleContracts.ts
//
// Circle's CCTP and Gateway contracts, and Arc's chain id, for the network
// this build runs on (VITE_NETWORK_ENV: 'mainnet', anything else = testnet).
// One place for the transfer code, so a mainnet build never signs or sends to
// a testnet contract. meshport.xyz runs on testnet.
//
// Sources (checked 16 Dec 2026):
//   docs.arc.io/arc/references/contract-addresses (Arc: CCTP, Gateway)
//   developers.circle.com/cctp/references/contract-addresses
//   developers.circle.com/gateway/references/contract-addresses
//   docs.arc.io/arc/references/connect-to-arc (chain ids)
// TokenMessengerV2 / MessageTransmitterV2 have one address on every chain of a
// network, except EDGE mainnet (its own pair). Pure data, no imports and no
// import.meta: api/bridge-relay (CommonJS on Vercel) imports this file too.
// The app's own network is read in lib/circleNetwork.

export type NetworkEnv = 'testnet' | 'mainnet'

/** The network for a VITE_NETWORK_ENV value: 'mainnet', otherwise testnet. Pure. */
export function networkEnvOf(raw: string | undefined | null): NetworkEnv {
  return String(raw ?? '').trim().toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet'
}


export interface CircleContracts {
  arcChainId: number
  tokenMessengerV2: `0x${string}`
  messageTransmitterV2: `0x${string}`
  tokenMessengerWithFees: `0x${string}`
  gatewayWallet: `0x${string}`
  gatewayMinter: `0x${string}`
}

export const CIRCLE_CONTRACTS: Record<NetworkEnv, CircleContracts> = {
  testnet: {
    arcChainId: 5042002,
    tokenMessengerV2: '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA',
    messageTransmitterV2: '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275',
    tokenMessengerWithFees: '0x8745D906D67C346E5eb1aEEED38Eb87F34DF0C0A',
    gatewayWallet: '0x0077777d7EBA4688BDeF3E311b846F25870A19B9',
    gatewayMinter: '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B',
  },
  mainnet: {
    arcChainId: 5042,
    tokenMessengerV2: '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d',
    messageTransmitterV2: '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64',
    tokenMessengerWithFees: '0x71f54F818671cD0D7ea140Da213e5C8b5C92a408',
    gatewayWallet: '0x77777777Dcc4d5A8B6E418Fd04D8997ef11000eE',
    gatewayMinter: '0x2222222d7164433c4C09B0b0D809a9b52C04C205',
  },
}

/** EDGE mainnet has its own CCTP V2 pair (Circle docs: contract addresses). */
const EDGE_MAINNET = {
  tokenMessengerV2: '0x98706A006bc632Df31CAdFCBD43F38887ce2ca5c',
  messageTransmitterV2: '0x5b61381Fc9e58E70EfC13a4A97516997019198ee',
} as const

/** TokenMessengerV2 on `chainKey` (MeshPort chain id, e.g. 'Edge') on `env`. Pure. */
export function tokenMessengerV2On(chainKey: string, env: NetworkEnv): `0x${string}` {
  return env === 'mainnet' && /^edge$/i.test(chainKey) ? EDGE_MAINNET.tokenMessengerV2 : CIRCLE_CONTRACTS[env].tokenMessengerV2
}

/** MessageTransmitterV2 on `chainKey` (MeshPort chain id) for `env`. Pure. */
export function messageTransmitterV2On(chainKey: string, env: NetworkEnv): `0x${string}` {
  return env === 'mainnet' && /^edge$/i.test(chainKey) ? EDGE_MAINNET.messageTransmitterV2 : CIRCLE_CONTRACTS[env].messageTransmitterV2
}
