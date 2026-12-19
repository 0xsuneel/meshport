import { describe, it, expect } from 'vitest'
import { saleTotals, changeFor, shortBy, changeBreakdown, tappedTotal, fillRest, splitProblem, tendersLeft, counterSummary, offChainSales, receiptText, NO_TENDERS, type Sale } from './counterSales'
import type { LedgerEntry } from './businessLedger'

const sale = (over: Partial<Sale> = {}): Sale => ({
  id: 's1', saleNo: 1, storeId: null, customerId: null, customerName: null,
  items: [{ itemId: 'i1', name: 'Rice', qty: 1, unit: 'kg', price: 1.49, cost: 1.19, total: 1.49 }],
  subtotal: 1.49, discountType: null, discountValue: null, discountAmount: 0, total: 1.49, costTotal: 1.19, costKnown: true,
  paid: { ...NO_TENDERS, cash: 1.49 }, cashReceived: null, changeGiven: 0, usdcCode: null, note: null, status: 'completed',
  createdAt: '2026-12-18T10:00:00Z', ...over,
})
const from = new Date('2026-12-18T00:00:00Z'), to = new Date('2026-12-19T00:00:00Z')

describe('saleTotals', () => {
  const lines = [{ itemId: null, name: 'Rice', qty: 1, price: 1.49 }, { itemId: null, name: 'Milk', qty: 2, price: 0.65 }, { itemId: null, name: 'Eggs', qty: 1, price: 0.88 }]
  it('adds lines to the cent', () => expect(saleTotals(lines)).toEqual({ subtotal: 3.67, discount: 0, total: 3.67 }))
  it('takes a percent discount', () => expect(saleTotals([{ itemId: null, name: 'Coffee', qty: 2, price: 2.78 }], { type: 'percent', value: 10 })).toEqual({ subtotal: 5.56, discount: 0.56, total: 5 }))
  it('caps an amount discount at the subtotal', () => expect(saleTotals(lines, { type: 'amount', value: 10 }).total).toBe(0))
  it('handles weights', () => expect(saleTotals([{ itemId: null, name: 'Rice', qty: 0.75, price: 1.49 }]).total).toBe(1.12))
})

describe('cash and change', () => {
  it('gives $1.33 back on $5.00 for $3.67', () => {
    expect(changeFor(5, 3.67)).toBe(1.33)
    expect(changeBreakdown(1.33)).toEqual([{ cents: 100, count: 1 }, { cents: 25, count: 1 }, { cents: 5, count: 1 }, { cents: 1, count: 3 }])
  })
  it('uses notes for large change', () => expect(changeBreakdown(87.5)).toEqual([{ cents: 5000, count: 1 }, { cents: 2000, count: 1 }, { cents: 1000, count: 1 }, { cents: 500, count: 1 }, { cents: 200, count: 1 }, { cents: 25, count: 2 }]))
  it('is short until covered', () => { expect(shortBy(2, 3.67)).toBe(1.67); expect(changeFor(2, 3.67)).toBe(0) })
  it('adds tapped notes and coins', () => expect(tappedTotal({ 500: 1, 100: 2, 25: 3 })).toBe(7.75))
})

describe('split payments', () => {
  it('fills the rest on one method', () => {
    const t = fillRest({ ...NO_TENDERS, cash: 3 }, 'credit', 5)
    expect(t.credit).toBe(2); expect(tendersLeft(t, 5)).toBe(0)
  })
  it('flags what is left, too much, and credit without a customer', () => {
    expect(splitProblem({ ...NO_TENDERS, cash: 3 }, 5, true)).toBe('$2.00 still to split')
    expect(splitProblem({ ...NO_TENDERS, cash: 6 }, 5, true)).toBe('$1.00 more than the total')
    expect(splitProblem({ ...NO_TENDERS, cash: 3, credit: 2 }, 5, false)).toMatch(/customer/)
    expect(splitProblem({ ...NO_TENDERS, cash: 3, credit: 2 }, 5, true)).toBeNull()
  })
  it('has no float drift', () => expect(splitProblem({ ...NO_TENDERS, cash: 0.1, card: 0.2 }, 0.3, false)).toBeNull())
})

describe('counterSummary', () => {
  it('counts sales, profit, methods and the cash drawer', () => {
    const s = counterSummary([
      sale(),
      sale({ id: 's2', saleNo: 2, total: 5, subtotal: 5, items: [{ itemId: null, name: 'Coffee', qty: 2, unit: 'pack', price: 2.5, cost: 2, total: 5 }], paid: { ...NO_TENDERS, cash: 3, credit: 2 } }),
      sale({ id: 's3', saleNo: 3, status: 'voided', total: 99, paid: { ...NO_TENDERS, cash: 99 } }),
      sale({ id: 's4', saleNo: 4, createdAt: '2026-12-17T10:00:00Z' }),
    ], [], from, to)
    expect(s.sales).toBe(6.49); expect(s.count).toBe(2); expect(s.avg).toBe(3.25)
    expect(s.profit).toBe(1.3); expect(s.profitPartial).toBe(false)
    expect(s.byMethod.cash).toBe(4.49); expect(s.byMethod.credit).toBe(2)
    expect(s.cashInDrawer).toBe(4.49)
  })
  it('keeps credit recovered apart from sales', () => {
    const entries: LedgerEntry[] = [
      { id: 'e1', customerId: 'c', kind: 'payment', amount: 2, note: null, createdAt: '2026-12-18T12:00:00Z', fromPayLink: false, method: 'cash' },
      { id: 'e2', customerId: 'c', kind: 'payment', amount: 1, note: null, createdAt: '2026-12-18T12:00:00Z', fromPayLink: true },
      { id: 'e3', customerId: 'c', kind: 'credit', amount: 9, note: null, createdAt: '2026-12-18T12:00:00Z', fromPayLink: false },
    ]
    const s = counterSummary([], entries, from, to)
    expect(s.sales).toBe(0); expect(s.recovered).toBe(3)
    expect(s.recoveredByMethod).toEqual({ cash: 2, card: 0, usdc: 1, other: 0 })
    expect(s.cashInDrawer).toBe(2)
  })
  it('takes the discount off profit and marks items with no cost', () => {
    const s = counterSummary([sale({ subtotal: 2.49, discountAmount: 0.49, total: 2, items: [
      { itemId: null, name: 'Rice', qty: 1, unit: 'kg', price: 1.49, cost: 1.19, total: 1.49 },
      { itemId: null, name: 'Eggs', qty: 1, unit: 'pc', price: 1, cost: null, total: 1 }] })], [], from, to)
    expect(s.profitPartial).toBe(true)
    expect(s.profit).toBe(0.01) // 1.49 - 0.49 * (1.49 / 2.49) - 1.19
  })
})

describe('receiptText', () => {
  it('lists items, payments and change in dollars', () => {
    const t = receiptText(sale({ cashReceived: 5, changeGiven: 3.51 }), 'Corner Mart')
    expect(t).toContain('Corner Mart · Receipt #1')
    expect(t).toContain('Rice · 1 kg × $1.49 = $1.49')
    expect(t).toContain('Paid by cash $1.49')
    expect(t).toContain('Cash received $5.00 · Change $3.51')
  })
})

describe('offChainSales', () => {
  it('counts what was not paid in USDC, and only all-off-chain sales as new sales', () => {
    const list = [
      sale({ id: 'a', total: 10, paid: { ...NO_TENDERS, cash: 10 } }),
      sale({ id: 'b', total: 8, paid: { ...NO_TENDERS, usdc: 5, credit: 3 } }),
      sale({ id: 'c', total: 4, paid: { ...NO_TENDERS, usdc: 4 } }),
      sale({ id: 'd', total: 6, paid: { ...NO_TENDERS, card: 6 }, status: 'voided' }),
      sale({ id: 'e', total: 2, paid: { ...NO_TENDERS, cash: 2 }, storeId: 'other' }),
    ]
    expect(offChainSales(list, s => s.storeId !== 'other')).toEqual({ amount: 13, count: 1 })
  })
})
