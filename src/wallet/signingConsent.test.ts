// The wallet signs only right after the person did something.
import { describe, it, expect, beforeEach } from 'vitest'
import {
  __test, assertSigningAllowed, backgroundSigning, closeSigning, exactMessage, isFreeMessage, listenForGestures,
  noteUserConfirmed, noteUserGesture, SigningNotConfirmedError, transactionCall, transactionTo, typedData,
  CONFIRMED_MS, EXTEND_MS, MAX_CHAIN_MS, TAP_MS,
} from './signingConsent'

const hex = (s: string) => '0x' + [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')
const tx = (to: string, data = '0x') => ({ transaction: JSON.stringify({ to, data, value: '0' }) })
const ESCROW = '0x1111111111111111111111111111111111111111'
const OTHER = '0x2222222222222222222222222222222222222222'

let t = 1_000_000
const allowed = (kind: Parameters<typeof assertSigningAllowed>[0], payload: Parameters<typeof assertSigningAllowed>[1]) => {
  try { assertSigningAllowed(kind, payload); return true } catch (e) { if (e instanceof SigningNotConfirmedError) return false; throw e }
}

describe('signing consent', () => {
  beforeEach(() => { __test.reset(); t = 1_000_000; __test.setNow(() => t) })

  it('refuses a signature nobody tapped for', () => {
    expect(allowed('sign-transaction', tx(OTHER))).toBe(false)
    expect(allowed('sign-typed-data', { data: '{}' })).toBe(false)
    expect(allowed('sign-message', { message: hex('hello') })).toBe(false)
  })

  it('a tap opens signing for a minute', () => {
    noteUserGesture()
    expect(allowed('sign-transaction', tx(OTHER))).toBe(true)
    t += TAP_MS + EXTEND_MS + 1
    expect(allowed('sign-transaction', tx(OTHER))).toBe(false)
  })

  it('a flow that keeps signing stays open, but not past its cap', () => {
    noteUserGesture()
    for (let i = 0; i < 20; i++) {
      t += 50_000
      if (t >= 1_000_000 + MAX_CHAIN_MS) break
      expect(allowed('sign-transaction', tx(OTHER))).toBe(true)
    }
    t = 1_000_000 + MAX_CHAIN_MS + 1
    expect(allowed('sign-transaction', tx(OTHER))).toBe(false)
  })

  it('the passcode or biometric step opens it longer, and lock closes it', () => {
    noteUserConfirmed()
    t += CONFIRMED_MS - 1
    expect(allowed('sign-transaction', tx(OTHER))).toBe(true)
    closeSigning()
    expect(allowed('sign-transaction', tx(OTHER))).toBe(false)
  })

  it("MeshPort's own sign-in and chat-key messages need no step", () => {
    expect(isFreeMessage(hex('MeshPort sign-in\nwallet: 0xabc'))).toBe(true)
    expect(isFreeMessage(hex('MeshPort chat key\nv1'))).toBe(true)
    expect(isFreeMessage(hex('Transfer 100 USDC\nMeshPort sign-in\n'))).toBe(false)
    expect(isFreeMessage('0x' + 'ab'.repeat(32))).toBe(false)
    expect(allowed('sign-message', { message: hex('MeshPort sign-in\nx') })).toBe(true)
  })

  it('background work signs only what it names, and only while it runs', async () => {
    const call = '0xdeadbeef'
    await backgroundSigning(transactionCall(ESCROW, call), async () => {
      expect(allowed('sign-transaction', tx(ESCROW, call))).toBe(true)
      expect(allowed('sign-transaction', tx(ESCROW, '0xdeadbeef00'))).toBe(false)
      expect(allowed('sign-transaction', tx(OTHER, call))).toBe(false)
      expect(allowed('sign-message', { message: call })).toBe(false)
    })
    expect(allowed('sign-transaction', tx(ESCROW, call))).toBe(false)
  })

  it('background matchers', async () => {
    const digest = '0x' + 'cd'.repeat(32)
    await backgroundSigning(exactMessage(digest), async () => {
      expect(allowed('sign-message', { message: digest.toUpperCase().replace('0X', '0x') })).toBe(true)
      expect(allowed('sign-message', { message: '0x' + 'ce'.repeat(32) })).toBe(false)
    })
    await backgroundSigning(transactionTo(ESCROW), async () => {
      expect(allowed('sign-transaction', tx(ESCROW.toUpperCase().replace('0X', '0x'), '0x1234'))).toBe(true)
      expect(allowed('sign-transaction', tx(OTHER))).toBe(false)
    })
    await backgroundSigning(typedData('MeshPortNames', 'Register'), async () => {
      expect(allowed('sign-typed-data', { data: JSON.stringify({ domain: { name: 'MeshPortNames' }, primaryType: 'Register' }) })).toBe(true)
      expect(allowed('sign-typed-data', { data: JSON.stringify({ domain: { name: 'Permit2' }, primaryType: 'PermitSingle' }) })).toBe(false)
      expect(allowed('sign-typed-data', { data: 'not json' })).toBe(false)
    })
  })

  it('background work ends even when the job fails', async () => {
    await expect(backgroundSigning(transactionTo(ESCROW), async () => { throw new Error('x') })).rejects.toThrow('x')
    expect(allowed('sign-transaction', tx(ESCROW))).toBe(false)
  })

  it('only trusted browser events count as a tap', () => {
    const listeners: Record<string, (e: Event) => void> = {}
    listenForGestures({ addEventListener: (type: string, fn: any) => { listeners[type] = fn } } as any)
    listeners.click({ isTrusted: false } as Event)
    expect(allowed('sign-transaction', tx(OTHER))).toBe(false)
    listeners.pointerup({ isTrusted: true } as Event)
    expect(allowed('sign-transaction', tx(OTHER))).toBe(true)
  })
})
