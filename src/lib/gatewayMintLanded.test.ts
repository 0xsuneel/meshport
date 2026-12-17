import { describe, it, expect, vi } from 'vitest'
import { gatewayMintSpec, findLandedGatewayMint, GATEWAY_ATTESTATION_USED_TOPIC0 } from './gatewayMintLanded'

// The relayer's gatewayMint of 17 Dec 07:15:24 UTC on Ethereum Sepolia
// (tx 0x5c0e61…0055): 2 USDC from Arc's Unified Balance. Its receipt's
// AttestationUsed log carries topic 0xc28d97…56b3.
const MINT_CALLDATA = '0x9fb01cc5000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000000000000000000000000000000000000000017cff6fb3340000000000000000000000000000000000000000000000000000000000bc847900000154ca85def7000000010000001a000000000000000000000000000000000077777d7eba4688bdef3e311b846f25870a19b90000000000000000000000000022222abe238cc2c7bb1f21003f0a260052475b00000000000000000000000036000000000000000000000000000000000000000000000000000000000000001c7d4b196cb0c7b01d743fbc6116a902379c72380000000000000000000000000baf9b2c44f377208b3c5f833afbab8414d69d5d0000000000000000000000000baf9b2c44f377208b3c5f833afbab8414d69d5d0000000000000000000000000baf9b2c44f377208b3c5f833afbab8414d69d5d000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001e8480e7542047e5d795ec69e1f8ea9f676a8e56da48a8a702ada83838851c4f23b08400000000000000000000000000000000000000000000000000000000000000000000000000000041710b203cbb184a9e647d66783bf3b5b8ae2225f7baf9d9633a8afd07b3eb88910037d1e1a1d07218fa077a1e10da6a8295f090e49c40a395aea151998c8e385e1c00000000000000000000000000000000000000000000000000000000000000'
const SPEC_HASH = '0xc28d9753b2dd54afeebe767fb3d1c89e797446066b0410d671a4745a8c5e56b3'
const MINTER = '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B'

describe('gatewayMintSpec', () => {
  it('reads the spec hash and expiry block of a real gatewayMint', () => {
    expect(gatewayMintSpec(MINT_CALLDATA)).toEqual({ specHash: SPEC_HASH, maxBlockHeight: 0xbc8479n })
  })
  it('anything else is null', () => {
    expect(gatewayMintSpec('0x57ecfd28' + MINT_CALLDATA.slice(10))).toBeNull() // receiveMessage
    expect(gatewayMintSpec(MINT_CALLDATA.slice(0, 300))).toBeNull()               // cut short
    expect(gatewayMintSpec('0x9fb01cc5' + '00'.repeat(4))).toBeNull()
    expect(gatewayMintSpec('')).toBeNull()
  })
})

describe('findLandedGatewayMint', () => {
  it('finds the mint by its AttestationUsed log, no later than the expiry block', async () => {
    const LANDED = '0x5c0e6143ad7589b77b8217856d24f51e1273717a057055c8497a1910c2950055'
    const rpc = vi.fn(async (method: string, params: any[]) => {
      if (method === 'eth_blockNumber') return '0xbc8500' // past expiry
      if (method === 'eth_getLogs') return [{ transactionHash: LANDED, removed: false }]
      throw new Error(method)
    })
    expect(await findLandedGatewayMint(rpc, MINTER, MINT_CALLDATA)).toBe(LANDED)
    const [, [filter]] = rpc.mock.calls[1]
    expect(filter).toEqual({
      address: MINTER, topics: [GATEWAY_ATTESTATION_USED_TOPIC0, null, null, SPEC_HASH],
      fromBlock: '0x' + (0xbc8479 - 1000).toString(16), toBlock: '0xbc8479',
    })
  })
  it('no log, a removed log, or not a gatewayMint: null', async () => {
    const none = vi.fn(async (m: string) => (m === 'eth_blockNumber' ? '0xbc8450' : []))
    expect(await findLandedGatewayMint(none, MINTER, MINT_CALLDATA)).toBeNull()
    const removed = vi.fn(async (m: string) => (m === 'eth_blockNumber' ? '0xbc8450' : [{ transactionHash: '0x' + 'a'.repeat(64), removed: true }]))
    expect(await findLandedGatewayMint(removed, MINTER, MINT_CALLDATA)).toBeNull()
    const unused = vi.fn()
    expect(await findLandedGatewayMint(unused, MINTER, '0x1234')).toBeNull()
    expect(unused).not.toHaveBeenCalled()
  })
})
