// The Circle Solana wallet (circle.ts): created once and kept with the
// session, handed to wallet/solana.ts, and signing through the signing gate
// with Circle's signature checked and merged (solanaWire.ts).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ed25519 } from '@noble/curves/ed25519'

const mem = new Map<string, string>()
vi.stubGlobal('location', { origin: 'https://meshport.xyz', hash: '', pathname: '/', search: '' })
vi.stubGlobal('localStorage', {
  getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v) },
  removeItem: (k: string) => { mem.delete(k) }, key: (i: number) => [...mem.keys()][i] ?? null,
  get length() { return mem.size },
})

const SOL_SECRET = new Uint8Array(32).fill(5)
const SOL_ID = '9a1b2c3d-0000-4000-8000-000000000001'
const EVM = '0x' + 'ab'.repeat(20)
let solAddress = ''
let created = false
let calls: any[] = []
const challenges = new Map<string, any>()

vi.mock('@circle-fin/w3s-pw-web-sdk', () => ({
  W3SSdk: class {
    getDeviceId = async () => 'device-1'
    setAuthentication = vi.fn()
    updateConfigs = vi.fn()
    performLogin = vi.fn()
    execute(id: string, done: (e: any, r: any) => void) {
      const c = challenges.get(id)
      void (async () => {
        if (c.action === 'setup-solana') { created = true; done(undefined, {}); return }
        const { parseSolanaWire, toBase64, fromBase64 } = await import('./solanaWire')
        const copy = fromBase64(c.rawTransaction)
        const p = parseSolanaWire(copy)
        const out = Uint8Array.from(copy)
        out.set(ed25519.sign(p.message, SOL_SECRET), p.sigStart + 1 * 64) // the account is signer #1
        done(undefined, { data: { signedTransaction: toBase64(out) } })
      })()
    }
  },
}))

vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
  const body = JSON.parse(init.body)
  calls.push(body)
  const json = (j: unknown) => new Response(JSON.stringify(j), { status: 200 })
  const id = `c${calls.length}`
  challenges.set(id, body)
  if (body.action === 'setup-solana') return json(created ? { wallet: { id: SOL_ID, address: solAddress, blockchain: 'SOL-DEVNET' } } : { wallet: null, challengeId: id })
  if (body.action === 'wallets') return json({ wallets: created ? [{ id: SOL_ID, address: solAddress, blockchain: 'SOL-DEVNET' }] : [] })
  return json({ challengeId: id })
}))

import { connectCircleSolana } from './circle'
import { loadCircleSession, saveCircleSession } from './circleSession'
import { useSolanaWalletStore } from './solana'
import { __test as consent, noteUserGesture, SigningNotConfirmedError } from './signingConsent'
import {
  address, appendTransactionMessageInstructions, compileTransaction, createKeyPairFromPrivateKeyBytes, createTransactionMessage,
  getAddressFromPublicKey, getTransactionEncoder, partiallySignTransaction, pipe, setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash, AccountRole,
} from '@solana/kit'
import { parseSolanaWire, base58Decode } from './solanaWire'

async function bringShaped() {
  const payer = await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(1))).publicKey)
  const event = await createKeyPairFromPrivateKeyBytes(new Uint8Array(32).fill(3))
  const eventAddr = await getAddressFromPublicKey(event.publicKey)
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    m => setTransactionMessageFeePayer(payer, m),
    m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: address('11111111111111111111111111111111') as any, lastValidBlockHeight: 1n }, m),
    m => appendTransactionMessageInstructions([{ programAddress: address('11111111111111111111111111111111'), accounts: [
      { address: address(solAddress), role: AccountRole.WRITABLE_SIGNER },
      { address: eventAddr, role: AccountRole.WRITABLE_SIGNER },
    ], data: new Uint8Array([1]) }], m),
  )
  return new Uint8Array(getTransactionEncoder().encode(await partiallySignTransaction([event], compileTransaction(msg))))
}

describe('Circle Solana wallet', () => {
  beforeEach(async () => {
    solAddress = await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(SOL_SECRET)).publicKey)
    mem.clear(); calls = []; challenges.clear(); created = false
    useSolanaWalletStore.setState({ wallet: null })
    consent.reset()
    saveCircleSession({ deviceId: 'device-1', userToken: 'ut', encryptionKey: 'ek', refreshToken: 'rt', issuedAt: Date.now(), address: EVM, walletId: '3077130c-ef06-5204-aa4c-b46e1a9aeb3d' })
  })

  it('creates it once, keeps it with the session and hands it to the app', async () => {
    await connectCircleSolana(EVM)
    expect(calls.map(c => c.action)).toEqual(['setup-solana', 'wallets'])
    expect(loadCircleSession()?.solana).toEqual({ address: solAddress, walletId: SOL_ID })
    expect(useSolanaWalletStore.getState().wallet?.address).toBe(solAddress)
    // Next time: from the session, no Circle call.
    calls = []; useSolanaWalletStore.setState({ wallet: null })
    await connectCircleSolana(EVM)
    expect(calls).toEqual([])
    expect(useSolanaWalletStore.getState().wallet?.address).toBe(solAddress)
  })

  it('signs a Bring-shaped transaction: Circle gets no signatures, the event account\'s is kept', async () => {
    await connectCircleSolana(EVM)
    const wire = await bringShaped()
    noteUserGesture()
    calls = []
    const signed = await useSolanaWalletStore.getState().wallet!.signTransaction(wire)
    expect(calls[0]).toMatchObject({ action: 'sign-transaction', walletId: SOL_ID, userToken: 'ut' })
    expect(calls[0].transaction).toBeUndefined()
    const p = parseSolanaWire(signed)
    const sig = (i: number) => signed.subarray(p.sigStart + i * 64, p.sigStart + i * 64 + 64)
    expect(ed25519.verify(sig(1), p.message, base58Decode(solAddress))).toBe(true)
    expect(sig(2)).toEqual(wire.subarray(p.sigStart + 128, p.sigStart + 192)) // the event account's, untouched
  })

  it('refuses to sign without a tap (nothing asked of Circle)', async () => {
    await connectCircleSolana(EVM)
    const wire = await bringShaped()
    calls = []
    await expect(useSolanaWalletStore.getState().wallet!.signTransaction(wire)).rejects.toBeInstanceOf(SigningNotConfirmedError)
    expect(calls).toEqual([])
  })
})
