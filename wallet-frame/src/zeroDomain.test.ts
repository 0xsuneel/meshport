// Linea Sepolia's USDC checks EIP-3009 signatures against a zero domain
// separator (checked on the chain, 5 Dec 2026). The wallet signs that digest
// for it - and only for it.
import { describe, it, expect } from 'vitest'
import { concat, hashStruct, keccak256, recoverAddress, hashTypedData } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { zeroDomainDigest } from './zeroDomain'

const LINEA_USDC = '0xFEce4462D57bD51A6A552365A011b95f0E16d9B7'
const types = { ReceiveWithAuthorization: [
  { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
  { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
] }
const acct = privateKeyToAccount(generatePrivateKey())
const message = { from: acct.address, to: '0x3010518f036ee1bf95da787eee3aaffad95a1794', value: 1_000_000n, validAfter: 0n, validBefore: 2_000_000_000n, nonce: keccak256('0x01') }
const typed = (domain: Record<string, unknown>, primaryType = 'ReceiveWithAuthorization') => ({ domain, types, primaryType, message })

describe('zeroDomainDigest', () => {
  it('Linea Sepolia USDC: the digest with a zero separator, which the signature recovers to the wallet', async () => {
    const td = typed({ name: 'USD//C', version: '2', chainId: 59141, verifyingContract: LINEA_USDC })
    const digest = zeroDomainDigest(td)!
    const struct = hashStruct({ data: message, primaryType: 'ReceiveWithAuthorization', types })
    expect(digest).toBe(keccak256(concat(['0x1901', `0x${'00'.repeat(32)}`, struct])))
    // Not the normal EIP-712 digest (which this token always refuses).
    expect(digest).not.toBe(hashTypedData(td as any))
    const sig = await acct.sign({ hash: digest })
    expect(await recoverAddress({ hash: digest, signature: sig })).toBe(acct.address)
  })
  it('a lowercased address and a string chain id still match', () => {
    expect(zeroDomainDigest(typed({ chainId: '59141', verifyingContract: LINEA_USDC.toLowerCase() }))).not.toBeNull()
  })
  it('everything else is signed the normal way', () => {
    expect(zeroDomainDigest(typed({ chainId: 1, verifyingContract: LINEA_USDC }))).toBeNull() // same address, another chain
    expect(zeroDomainDigest(typed({ chainId: 59141, verifyingContract: '0x0000000000000000000000000000000000000001' }))).toBeNull()
    expect(zeroDomainDigest(typed({ chainId: 59141, verifyingContract: LINEA_USDC }, 'BurnIntent'))).toBeNull()
    expect(zeroDomainDigest(typed({ chainId: 59141, verifyingContract: LINEA_USDC }, 'Anything'))).toBeNull()
  })
})
