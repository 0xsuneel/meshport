import { describe, it, expect } from 'vitest'
import { burnAmounts } from './moveArrived'

const word = (n: bigint) => n.toString(16).padStart(64, '0')
// A v2 message: 148-byte header, then the burn body (version, burnToken, mintRecipient, amount, sender, maxFee, feeExecuted, …).
const msg = (amount: bigint, fee: bigint) =>
  '0x' + '00'.repeat(148) + '00000001' + word(BigInt(1)) + word(BigInt(2)) + word(amount) + word(BigInt(3)) + word(BigInt(500)) + word(fee) + word(BigInt(0))

describe('burnAmounts', () => {
  it('reads the amount and the fee Circle executed', () => {
    expect(burnAmounts(msg(BigInt(1_000_000), BigInt(1_300)), 6)).toEqual({ amount: 1, fee: 0.0013 })
  })
  it('uses the token decimals', () => {
    expect(burnAmounts(msg(BigInt(100_000_000), BigInt(0)), 8)).toEqual({ amount: 1, fee: 0 })
  })
  it('refuses a short or empty message', () => {
    expect(burnAmounts('0x1234', 6)).toBeNull()
    expect(burnAmounts(null, 6)).toBeNull()
  })
  it('refuses a fee above the amount', () => {
    expect(burnAmounts(msg(BigInt(10), BigInt(11)), 6)).toBeNull()
  })
})

import { paidFromReceipt } from './moveArrived'
import { moveBreakdown } from './moveFees'

// The real $1 Transfer to Ethereum Sepolia (14 Dec 2026): the wallet paid
// 1.01 USDC to MeshPort's router; 1.00 was burned, 0.01 was MeshPort's fee.
const WALLET = '0x0baf9b2c44f377208b3c5f833afbab8414d69d5d'
const USDC = '0x3600000000000000000000000000000000000000'
const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const pad = (a: string) => '0x' + a.replace(/^0x/, '').padStart(64, '0')
const receipt = { logs: [
  // Arc's native-value mirror of the same pull (18 decimals) - not the token.
  { address: '0xfffffffffffffffffffffffffffffffffffffffe', topics: [T, pad(WALLET), pad('0x3010518f036ee1bf95da787eee3aaffad95a1794')], data: '0x0e043da617250000' },
  { address: USDC, topics: [T, pad(WALLET), pad('0x3010518f036ee1bf95da787eee3aaffad95a1794')], data: '0x0f6950' },
  // Router → MeshPort's fee wallet: not from the wallet.
  { address: USDC, topics: [T, pad('0x3010518f036ee1bf95da787eee3aaffad95a1794'), pad('0x7218ec7dd868444a7655599551520ac5bcca7c0d')], data: '0x2710' },
] }

describe('paidFromReceipt', () => {
  it('counts only the token leaving the wallet', () => {
    expect(paidFromReceipt(receipt, WALLET, USDC, 6)).toBe(1.01)
  })
  it('is null when nothing left the wallet', () => {
    expect(paidFromReceipt({ logs: [] }, WALLET, USDC, 6)).toBeNull()
  })
})

describe('transfer breakdown with MeshPort fee', () => {
  it('sent = amount + MeshPort fee; fees = Circle + MeshPort', () => {
    expect(moveBreakdown('transfer', { amount: 1, arrivedAmount: 1, meshportFee: 0.01 }))
      .toEqual({ sent: 1.01, received: 1, fees: 0.01, meshportFee: 0.01, networkFee: 0 })
  })
  it('without a MeshPort fee it is unchanged', () => {
    expect(moveBreakdown('transfer', { amount: 1, arrivedAmount: 0.9987 }))
      .toEqual({ sent: 1, received: 0.9987, fees: 0.0013, meshportFee: 0, networkFee: 0.0013 })
  })
})

import { irisAmounts } from './moveArrived'

describe('irisAmounts', () => {
  it('reads a USDC record (decodedMessageBody)', () => {
    expect(irisAmounts({ decodedMessage: { decodedMessageBody: { amount: '950000', feeExecuted: '123' } } }, 6)).toEqual({ amount: 0.95, fee: 0.000123 })
  })
  it('reads an EURC / cirBTC record (decodedCctpXMessageBody)', () => {
    expect(irisAmounts({ decodedMessage: { decodedMessageBody: null, decodedCctpXMessageBody: { amount: '1951793', feeExecuted: '0' } } }, 6)).toEqual({ amount: 1.951793, fee: 0 })
  })
  it('never reads a CCTPx raw message with the USDC layout', () => {
    expect(irisAmounts({ message: '0x' + '00'.repeat(400), decodedMessage: { decodedMessageBody: null, decodedCctpXMessageBody: null } }, 6)).toBeNull()
  })
})

import { receivedFromReceipt } from './moveArrived'

describe('receivedFromReceipt (Unified Balance delivery)', () => {
  const usdc = '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238'
  const to = '0x0baf9b2c44f377208b3c5f833afbab8414d69d5d'
  const log = (address: string, recipient: string, units: bigint) =>
    ({ address, topics: [T, pad('0x0'), pad(recipient)], data: '0x' + word(units) })
  it('reads what the mint paid the receiver', () => {
    expect(receivedFromReceipt({ logs: [log(usdc, to, BigInt(8_890_000))] }, to, usdc, 6)).toBe(8.89)
  })
  it('ignores other tokens and other receivers', () => {
    expect(receivedFromReceipt({ logs: [log(USDC, to, BigInt(5)), log(usdc, WALLET.replace('0b', '1c'), BigInt(5))] }, to, usdc, 6)).toBeNull()
  })
})
