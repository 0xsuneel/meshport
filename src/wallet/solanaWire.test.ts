// The Circle Solana wallet's signature handling (solanaWire.ts), on a real
// v0 transaction shaped like a Bring: MeshPort's fee payer first, the account,
// and an event account that has already signed.
import { describe, it, expect } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'
import {
  address, appendTransactionMessageInstructions, compileTransaction, createKeyPairFromPrivateKeyBytes,
  createTransactionMessage, getAddressFromPublicKey, getBase58Decoder, getTransactionEncoder, partiallySignTransaction, pipe,
  setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash, AccountRole,
} from '@solana/kit'
import { parseSolanaWire, withoutSignatures, mergeOwnerSignature, withSignature, base58Decode, toBase64, fromBase64 } from './solanaWire'

const seed = (n: number) => new Uint8Array(32).fill(n)
async function keys(n: number) {
  const kp = await createKeyPairFromPrivateKeyBytes(seed(n))
  return { kp, address: await getAddressFromPublicKey(kp.publicKey), secret: seed(n) }
}

async function bringShaped() {
  const [payer, owner, event] = await Promise.all([keys(1), keys(2), keys(3)])
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayer(payer.address, m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: address('11111111111111111111111111111111') as any, lastValidBlockHeight: 1n }, m),
    m => appendTransactionMessageInstructions([{
      programAddress: address('11111111111111111111111111111111'),
      accounts: [
        { address: owner.address, role: AccountRole.WRITABLE_SIGNER },
        { address: event.address, role: AccountRole.WRITABLE_SIGNER },
      ],
      data: new Uint8Array([1, 2, 3]),
    }], m),
  )
  const tx = await partiallySignTransaction([event.kp], compileTransaction(msg))
  return { wire: new Uint8Array(getTransactionEncoder().encode(tx)), payer, owner, event }
}

/** What Circle does: signs the message as `owner`, in the copy it was sent. */
function circleSigns(copy: Uint8Array, ownerSecret: Uint8Array, ownerAddr: string) {
  const p = parseSolanaWire(copy)
  const i = p.signers.findIndex(s => toBase64(s) === toBase64(base58Decode(ownerAddr)))
  const out = Uint8Array.from(copy)
  out.set(ed25519.sign(p.message, ownerSecret), p.sigStart + i * 64)
  return out
}

describe('solanaWire', () => {
  it('reads the signers in order: fee payer, account, event account', async () => {
    const { wire, payer, owner, event } = await bringShaped()
    const p = parseSolanaWire(wire)
    expect(p.sigCount).toBe(3)
    const b58 = getBase58Decoder()
    expect(p.signers.map(s => b58.decode(s))).toEqual([payer.address, owner.address, event.address])
  })

  it('Circle is sent a copy with no signatures; its signature joins the event account\'s', async () => {
    const { wire, owner, event } = await bringShaped()
    const copy = withoutSignatures(wire)
    const p = parseSolanaWire(copy)
    expect(copy.subarray(p.sigStart, p.sigStart + 3 * 64).every(b => b === 0)).toBe(true)
    const merged = mergeOwnerSignature(wire, circleSigns(copy, owner.secret, owner.address), owner.address)
    const m = parseSolanaWire(merged)
    const sig = (i: number) => merged.subarray(m.sigStart + i * 64, m.sigStart + i * 64 + 64)
    expect(ed25519.verify(sig(1), m.message, base58Decode(owner.address))).toBe(true)
    expect(ed25519.verify(sig(2), m.message, base58Decode(event.address))).toBe(true) // kept
    expect(sig(0).every(b => b === 0)).toBe(true) // the fee payer signs after
  })

  it('refuses a different message', async () => {
    const { wire, owner } = await bringShaped()
    const tampered = circleSigns(withoutSignatures(wire), owner.secret, owner.address)
    tampered[tampered.length - 1] ^= 1
    expect(() => mergeOwnerSignature(wire, tampered, owner.address)).toThrow(/doesn’t match/)
  })

  it('refuses a signature by another key', async () => {
    const { wire, owner } = await bringShaped()
    const wrong = circleSigns(withoutSignatures(wire), seed(9), owner.address)
    expect(() => mergeOwnerSignature(wire, wrong, owner.address)).toThrow(/different Solana wallet/)
  })

  it('refuses a wallet that does not sign the transaction', async () => {
    const { wire } = await bringShaped()
    const other = await keys(7)
    expect(() => withSignature(wire, other.address, new Uint8Array(64))).toThrow(/doesn’t sign/)
  })

  it('base64 and base58 round-trip', async () => {
    const { owner } = await bringShaped()
    expect(getBase58Decoder().decode(base58Decode(owner.address))).toBe(owner.address)
    const b = Uint8Array.from({ length: 300 }, (_, i) => i & 0xff)
    expect(fromBase64(toBase64(b))).toEqual(b)
  })
})
