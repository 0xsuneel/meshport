// src/lib/gatewayMintLanded.ts
//
// Did a Gateway mint already land, even though its relay request failed?
//
// Field 17 Dec 07:15 UTC: a Unified Balance transfer Arc → Ethereum Sepolia.
// The relayer's gatewayMint was mined at 07:15:24 (2 USDC to the user), but
// the relay request answered with an error a second later. The kit resumed
// with the same attestation, the relayer refused it (already used), and the
// app showed "Transfer Status Unclear" and filed the transfer as stuck,
// although the money had arrived. The relay's error reaches the kit only as
// "RPC endpoint error", so the text check (gatewaySpecAlreadyMinted) never
// saw "TransferSpecHashUsed".
//
// The chain answers it exactly: Circle's GatewayMinter emits AttestationUsed
// with the transfer spec's hash (keccak256 of the spec bytes inside the
// attestation) as its third indexed topic. Checked against that mint:
// topic 0xc28d97…56b3 = keccak256 of the attestation's 340-byte spec.

import { keccak256 } from 'ethers'

export const GATEWAY_MINT_SELECTOR = '0x9fb01cc5' // gatewayMint(bytes,bytes)
// AttestationUsed(address indexed token, address indexed recipient, bytes32 indexed transferSpecHash, uint32 sourceDomain, bytes32 sourceDepositor, bytes32 sourceSigner, uint256 value)
export const GATEWAY_ATTESTATION_USED_TOPIC0 = '0xbb312ce0cc311b2cb0746e09ccd2f91fdb9e2ac755d2f11c65300eb0d0fffd63'
const ATTESTATION_MAGIC = 'ff6fb334'

/**
 * The transfer spec hash and expiry block of a gatewayMint call's (single)
 * attestation. null for anything else, including an attestation set. Pure.
 */
export function gatewayMintSpec(calldata: string): { specHash: string; maxBlockHeight: bigint } | null {
  try {
    const hex = String(calldata ?? '').toLowerCase().replace(/^0x/, '')
    if ('0x' + hex.slice(0, 8) !== GATEWAY_MINT_SELECTOR) return null
    const args = hex.slice(8)
    // ABI: word 0 = byte offset of the attestation; there, its length, then its bytes.
    const word = (byteOffset: number) => {
      const w = args.slice(byteOffset * 2, byteOffset * 2 + 64)
      if (w.length !== 64) throw new Error('short')
      return BigInt('0x' + w)
    }
    const offset = Number(word(0))
    const length = Number(word(offset))
    const att = args.slice((offset + 32) * 2, (offset + 32 + length) * 2)
    if (att.length !== length * 2 || !att.startsWith(ATTESTATION_MAGIC)) return null
    // Attestation: magic (4) | maxBlockHeight (32) | spec length (4) | spec.
    const maxBlockHeight = BigInt('0x' + att.slice(8, 72))
    const specLength = parseInt(att.slice(72, 80), 16)
    const spec = att.slice(80, 80 + specLength * 2)
    if (!specLength || spec.length !== specLength * 2) return null
    return { specHash: keccak256('0x' + spec), maxBlockHeight }
  } catch {
    return null
  }
}

type Rpc = (method: string, params: unknown[]) => Promise<any>

/**
 * The hash of the transaction that already minted this gatewayMint call's
 * attestation on the chain `rpc` reads, or null if none is found (or it
 * can't be told). Looks back `lookback` blocks from the attestation's expiry
 * block or the head, whichever is lower - a mint can't land after expiry.
 */
export async function findLandedGatewayMint(rpc: Rpc, minter: string, calldata: string, lookback = 1000): Promise<string | null> {
  const spec = gatewayMintSpec(calldata)
  if (!spec || !/^0x[0-9a-fA-F]{40}$/.test(minter)) return null
  const head = BigInt(await rpc('eth_blockNumber', []))
  const to = head < spec.maxBlockHeight ? head : spec.maxBlockHeight
  const from = to > BigInt(lookback) ? to - BigInt(lookback) : 0n
  const logs = await rpc('eth_getLogs', [{
    address: minter,
    topics: [GATEWAY_ATTESTATION_USED_TOPIC0, null, null, spec.specHash],
    fromBlock: '0x' + from.toString(16),
    toBlock: '0x' + to.toString(16),
  }])
  const hit = Array.isArray(logs) ? logs.find((l: any) => l && !l.removed && /^0x[0-9a-fA-F]{64}$/.test(String(l.transactionHash))) : null
  return hit ? String(hit.transactionHash) : null
}
