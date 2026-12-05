// wallet-frame/src/zeroDomain.ts
//
// USDC whose EIP-712 domain separator was never set (5 Dec 2026).
//
// Linea Sepolia's USDC (0xFEce44…d9B7, an older FiatToken V2: name "USD//C",
// version "2") stores its DOMAIN_SEPARATOR, and initializeV2 never set it: it
// reads 0x00…00. The token checks every EIP-3009 / permit signature against
// that zero separator, so a normal signTypedData signature (domain = name,
// version, chainId, token) is always "FiatTokenV2: invalid signature" - every
// gasless Bring from Linea failed that way (19-20 Nov). Checked on the chain:
// a transferWithAuthorization signed over keccak256(0x1901 ‖ 0x00…00 ‖
// structHash) is accepted; the same one signed normally is refused.
//
// So for exactly these tokens (pinned here, by chain and address - never
// taken from the app) the wallet signs the digest the token itself checks.
// What is signed is the same authorization the spend limit reads and counts
// (policy.ts classifies it by its message, as for any USDC); only the
// domain part of the hash differs. Nothing else is signed this way.
//
// The zero separator carries no chain id, so such a signature would also be
// accepted by another token with an unset separator. Bounded: it names this
// wallet as `from`, a single-use nonce, a router `to` and a short validBefore.

import { hashStruct, keccak256, concat, type Hex, type TypedDataDefinition } from 'viem'

/** `${chainId}:${token}` of USDC deployments whose DOMAIN_SEPARATOR is zero (read on the chain). */
const ZERO_DOMAIN_TOKENS = new Set([
  '59141:0xfece4462d57bd51a6a552365a011b95f0e16d9b7', // Linea Sepolia USDC
])

const AUTH_TYPES = new Set(['ReceiveWithAuthorization', 'TransferWithAuthorization', 'Permit'])
const ZERO = `0x${'00'.repeat(32)}` as Hex

/**
 * The digest such a token checks for `typedData`, or null when the request is
 * not an authorization for one of them (signed the normal way).
 */
export function zeroDomainDigest(typedData: Record<string, unknown>): Hex | null {
  const domain = (typedData.domain ?? {}) as Record<string, unknown>
  const primaryType = String(typedData.primaryType ?? '')
  if (!AUTH_TYPES.has(primaryType)) return null
  const chainId = Number(domain.chainId)
  const token = String(domain.verifyingContract ?? '').toLowerCase()
  if (!Number.isSafeInteger(chainId) || !ZERO_DOMAIN_TOKENS.has(`${chainId}:${token}`)) return null
  const types = { ...(typedData.types as Record<string, unknown>) }
  delete types.EIP712Domain
  const structHash = hashStruct({
    data: typedData.message as Record<string, unknown>,
    primaryType,
    types: types as TypedDataDefinition['types'],
  })
  return keccak256(concat(['0x1901', ZERO, structHash]))
}
