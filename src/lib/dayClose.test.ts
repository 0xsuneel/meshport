import { describe, it, expect } from 'vitest'
import { closeSummary, expectedCash, cashDifference, closeText, dayKey } from './dayClose'
import { NO_TENDERS, type Sale } from './counterSales'
import type { LedgerEntry } from './businessLedger'

const at = (h: number) => new Date(2026, 11, 19, h).toISOString()
const sale = (over: Partial<Sale>): Sale => ({
  id: 's1', saleNo: 1, storeId: null, customerId: null, customerName: null,
  items: [{ itemId: 'i1', name: 'Mango', qty: 2, unit: 'kg', price: 2.4, cost: 1.7, total: 4.8 }],
  subtotal: 4.8, discountType: null, discountValue: null, discountAmount: 0, total: 4.8, costTotal: 3.4, costKnown: true,
  paid: { ...NO_TENDERS, cash: 4.8 }, cashReceived: 5, changeGiven: 0.2, usdcCode: null, note: null, status: 'completed', createdAt: at(10), ...over,
})
const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({ id: 'e1', customerId: 'c1', kind: 'payment', amount: 3, note: null, createdAt: at(12), fromPayLink: false, method: 'cash', ...over })

describe('closeSummary', () => {
  const day = dayKey(new Date(2026, 11, 19))
  const s = closeSummary({
    day,
    sales: [
      sale({}),
      sale({ id: 's2', total: 10, subtotal: 10, paid: { ...NO_TENDERS, card: 6, usdc: 4 }, usdcCode: 'ABC' }),
      sale({ id: 's3', total: 5, subtotal: 5, paid: { ...NO_TENDERS, credit: 5 } }),
      sale({ id: 's4', status: 'voided' }),
      sale({ id: 's5', createdAt: new Date(2026, 11, 18, 23).toISOString() }),
    ],
    entries: [entry({}), entry({ id: 'e2', amount: 2, method: 'usdc', fromPayLink: true })],
    usdc: [{ amount: 4, createdAt: at(11) }, { amount: 20, createdAt: at(15) }, { amount: 2, createdAt: at(16) }, { amount: 9, createdAt: new Date(2026, 11, 20, 1).toISOString() }],
  })
  it('counts the day only, voids out', () => { expect(s.count).toBe(3); expect(s.sales).toBe(19.8) })
  it('splits by method', () => { expect([s.cash, s.card, s.credit]).toEqual([4.8, 6, 5]); expect(s.usdc).toBe(26); expect(s.usdcCount).toBe(3) })
  it('counts a USDC sale and a pay-link repayment once', () => expect(s.takings).toBe(4.8 + 6 + 26 + 3))
  it('expects opening + cash sales + cash repaid in the drawer', () => {
    expect(expectedCash(50, s)).toBe(57.8)
    expect(cashDifference(57, 57.8)).toBe(-0.8)
  })
  it('writes a short summary', () => {
    const t = closeText({ business: 'Fresh Mart', dayLabel: 'Sat 19 Dec', summary: s, opening: 50, counted: 57 })
    expect(t).toContain('Money in: $39.80')
    expect(t).toContain('Cash drawer: counted $57.00, expected $57.80 (short $0.80)')
    expect(t).toContain('Sold on credit: $5.00')
  })
})
