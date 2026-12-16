// src/lib/circleNetwork.ts
//
// The app's network (VITE_NETWORK_ENV: 'mainnet', anything else = testnet) and
// Circle's contracts on it (lib/circleContracts). meshport.xyz runs on testnet.
import { CIRCLE_CONTRACTS, networkEnvOf, messageTransmitterV2On, type CircleContracts, type NetworkEnv } from './circleContracts'

export const NETWORK_ENV: NetworkEnv = networkEnvOf(import.meta.env.VITE_NETWORK_ENV as string | undefined)

/** Circle's CCTP / Gateway contracts and Arc's chain id for this build. */
export const CIRCLE: CircleContracts = CIRCLE_CONTRACTS[NETWORK_ENV]

/** MessageTransmitterV2 on `chainKey` for this build. */
export const messageTransmitterV2Here = (chainKey: string) => messageTransmitterV2On(chainKey, NETWORK_ENV)
