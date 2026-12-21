// src/wallet/solanaWire.ts
//
// Solana transactions in wire format, for the Circle Solana wallet
// (circle.ts): Circle signs a copy with no signatures on it, and its
// signature is checked and put into the original - so signatures already on
// it (a CCTP event account) stay, and the fee payer signs after.
//
// Wire format: compact-u16 signature count, 64 bytes per signature, then the
// message. A message starts with 0x80 | version (v0) or straight with the
// header (legacy); the header is 3 bytes (required signatures first), then a
// compact-u16 account count and 32 bytes per account. The first
// `numRequiredSignatures` accounts sign, in the order of the signatures.

import { ed25519 } from '@noble/curves/ed25519'

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function base58Decode(s: string): Uint8Array {
  const bytes: number[] = []
  for (const ch of s) {
    let carry = ALPHABET.indexOf(ch)
    if (carry < 0) throw new Error('Not base58')
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i] * 58; bytes[i] = carry & 0xff; carry >>= 8 }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8 }
  }
  for (let i = 0; i < s.length && s[i] === '1'; i++) bytes.push(0)
  return Uint8Array.from(bytes.reverse())
}

export function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), c => c.charCodeAt(0))
}

function shortVec(b: Uint8Array, at: number): { value: number; size: number } {
  let value = 0, size = 0
  for (;;) {
    if (at + size >= b.length || size > 2) throw new Error('Bad Solana transaction')
    const byte = b[at + size]
    value |= (byte & 0x7f) << (7 * size)
    size++
    if (!(byte & 0x80)) return { value, size }
  }
}

export interface SolanaWire {
  /** Byte offset of the first signature. */
  sigStart: number
  sigCount: number
  message: Uint8Array
  /** The accounts that sign, in signature order. */
  signers: Uint8Array[]
}

export function parseSolanaWire(wire: Uint8Array): SolanaWire {
  const count = shortVec(wire, 0)
  const sigStart = count.size
  const message = wire.subarray(sigStart + count.value * 64)
  if (message.length < 4) throw new Error('Bad Solana transaction')
  let at = message[0] & 0x80 ? 1 : 0
  const required = message[at]
  at += 3
  const keys = shortVec(message, at)
  at += keys.size
  if (required !== count.value || required > keys.value || at + keys.value * 32 > message.length) throw new Error('Bad Solana transaction')
  const signers: Uint8Array[] = []
  for (let i = 0; i < required; i++) signers.push(message.subarray(at + i * 32, at + i * 32 + 32))
  return { sigStart, sigCount: count.value, message, signers }
}

const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/** The same transaction with every signature blanked (what Circle is asked to sign). */
export function withoutSignatures(wire: Uint8Array): Uint8Array {
  const p = parseSolanaWire(wire)
  const out = Uint8Array.from(wire)
  out.fill(0, p.sigStart, p.sigStart + p.sigCount * 64)
  return out
}

/**
 * `original` with `owner`'s signature taken from `signed` (Circle's answer).
 * Throws unless `signed` carries exactly the same message and a valid
 * signature by `owner` - nothing else from Circle's copy is used.
 */
export function mergeOwnerSignature(original: Uint8Array, signed: Uint8Array, owner: string): Uint8Array {
  const want = parseSolanaWire(original)
  const got = parseSolanaWire(signed)
  if (!equal(want.message, got.message)) throw new Error('Circle returned a Solana transaction that doesn’t match - nothing was sent.')
  const key = base58Decode(owner)
  const index = want.signers.findIndex(s => equal(s, key))
  if (index < 0) throw new Error('This Solana wallet doesn’t sign this transaction.')
  const sig = got.sigStart + index * 64
  return withSignature(original, owner, signed.subarray(sig, sig + 64))
}

/** `original` with `signature` (64 bytes) as `owner`'s, after checking it. */
export function withSignature(original: Uint8Array, owner: string, signature: Uint8Array): Uint8Array {
  const p = parseSolanaWire(original)
  const key = base58Decode(owner)
  const index = p.signers.findIndex(s => equal(s, key))
  if (index < 0) throw new Error('This Solana wallet doesn’t sign this transaction.')
  if (signature.length !== 64 || !ed25519.verify(signature, p.message, key)) throw new Error('Circle signed with a different Solana wallet - refused.')
  const out = Uint8Array.from(original)
  out.set(signature, p.sigStart + index * 64)
  return out
}
