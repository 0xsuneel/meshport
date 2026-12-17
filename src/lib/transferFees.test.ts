import { describe, it, expect } from 'vitest'
import { ubFeeBreakdown, ubSpendAmount, ubSpendMargin, ubQuoteFees, ubSpendCost, ubSpendForShown } from './transferFees'

// A real forwarded Base Sepolia → Arc quote (10 USDC claim, 2026-10-10): the
// signed burn intent's maxFee was 0.026389 = Gateway fee 0.0005 + Base's gas
// 0.0095 + the forwarding fee 0.016389. App Kit >= 1.19 (installed 1.20)
// reports the three apart - 'gasFee' WITHOUT the forwarding fee (before 1.19
// it was 0.025889, forwarding fee included, and listed again as 'forwarder').
const est = { fees: [
  { type: 'provider', token: 'USDC', amount: '0.0005' },
  { type: 'gasFee', token: 'USDC', amount: '0.0095' },
  { type: 'forwarder', token: 'USDC', amount: '0.016389' },
] }
const fees = ubQuoteFees(est)
const MAX_FEE = 0.026389

describe('Unified Balance fees', () => {
  it('the cost is the signed maxFee: Gateway fee + gas + forwarding fee', () => {
    expect(ubSpendCost(fees)).toBeCloseTo(MAX_FEE, 9)
  })

  it('the receiver gets the whole amount: the fees are added on top', () => {
    const b = ubFeeBreakdown(1.1, fees)
    expect(b.receiverGets).toBe(1.1)
    expect(b.deposit).toBeCloseTo(1.1 + MAX_FEE + ubSpendMargin(MAX_FEE), 5)
    // What the deposit allows to be sent is the amount itself, not less.
    expect(ubSpendForShown(ubSpendAmount(b.deposit, b.spendOverhead), b.receiverGets)).toBe(1.1)
  })

  it('every row adds up: amount + all rows = what is deposited, forwarding fee counted once', () => {
    const b = ubFeeBreakdown(10, fees)
    expect(b.forwarderFee).toBeCloseTo(0.016389, 9)
    expect(10 + fees.providerFee + b.forwarderFee + b.networkFee).toBeCloseTo(b.deposit, 5)
    expect(b.totalFee).toBeCloseTo(MAX_FEE + ubSpendMargin(MAX_FEE), 9)
  })

  it('a custom fee is covered by the deposit too', () => {
    const b = ubFeeBreakdown(10, { ...fees, kitFee: 0.05 })
    expect(b.receiverGets).toBe(10)
    expect(ubSpendAmount(b.deposit, b.spendOverhead)).toBeGreaterThanOrEqual(10.05 - 1e-9)
  })

  it('USDC fees only; a total-only quote is used as the fee', () => {
    expect(ubSpendCost(ubQuoteFees({ fees: [{ type: 'gasFee', token: 'ETH', amount: '0.4' }, { type: 'gasFee', token: 'USDC', amount: '0.001' }] }))).toBeCloseTo(0.001, 9)
    expect(ubSpendCost(ubQuoteFees({ total: '0.02' }))).toBeCloseTo(0.02, 9)
  })

  it('headroom: 3% of the fee, 0.0005 – 0.01, and dust already there stands in for it', () => {
    expect(ubSpendMargin(0)).toBe(0.0005)
    expect(ubSpendMargin(0.1)).toBeCloseTo(0.003, 9)
    expect(ubSpendMargin(5)).toBe(0.01)
    expect(ubSpendMargin(5, 0.004)).toBeCloseTo(0.006, 9)
    expect(ubSpendMargin(5, 0.02)).toBe(0)
    // With enough dust nothing is kept back: exactly deposit − maxFee is sent.
    expect(ubSpendAmount(10, MAX_FEE, 0.02)).toBeCloseTo(10 - MAX_FEE, 9)
  })

  it('never negative', () => {
    expect(ubSpendAmount(0.01, 1)).toBe(0)
  })
})

// Field 1 Nov 06:40: a 1.00 USDC Unified Balance transfer to Base deposited,
// then the spend failed "Insufficient USDC balance on Arc Testnet. Available:
// 1.012099, required: 1.052651" - the forwarding fee was left out of maxFee.
describe('a forwarded spend never asks for more than was deposited', () => {
  const base = ubQuoteFees({ fees: [
    { type: 'provider', token: 'USDC', amount: '0.00005' },
    { type: 'gasFee', token: 'USDC', amount: '0.0015' },
    { type: 'forwarder', token: 'USDC', amount: '0.052651' },
  ] })
  it('value + maxFee fits in the deposit + dust', () => {
    const dust = 0.012099
    const maxFee = 0.00005 + 0.0015 + 0.052651 // what Gateway takes besides the value
    const b = ubFeeBreakdown(1, base, dust)
    const send = ubSpendAmount(b.deposit, ubSpendCost(base), dust)
    expect(send).toBeGreaterThanOrEqual(1 - 1e-9)
    expect(send + maxFee).toBeLessThanOrEqual(b.deposit + dust + 1e-9)
  })
})

describe('the receiver gets what Review showed', () => {
  const quote = { providerFee: 0.00005, gasFee: 0.0098, kitFee: 0, forwarderFee: 0 }
  const review = ubFeeBreakdown(1, quote)
  const allowedAt = (gasFee: number) => ubSpendAmount(review.deposit, ubSpendCost({ ...quote, gasFee }))
  it('sends Review\'s figure when the fee is unchanged', () => {
    expect(ubSpendForShown(allowedAt(0.0098), review.receiverGets)).toBe(1)
  })
  it('still sends Review\'s figure when the fee fell since', () => {
    expect(allowedAt(0.005)).toBeGreaterThan(1)
    expect(ubSpendForShown(allowedAt(0.005), review.receiverGets)).toBe(1)
  })
  it('sends less only when the fee rose past what the deposit covers', () => {
    expect(allowedAt(0.02)).toBeLessThan(1)
    expect(ubSpendForShown(allowedAt(0.02), review.receiverGets)).toBe(allowedAt(0.02))
  })
  it('uses the fresh figure when Review had none', () => {
    expect(ubSpendForShown(0.98, 0)).toBe(0.98)
  })
})
