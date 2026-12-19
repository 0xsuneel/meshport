import { describe, it, expect } from 'vitest'
import { salesTimeline, timelineTotal } from './salesTimeline'
import { NO_TENDERS, type Sale } from './counterSales'

const sale = (id: string, h: number, over: Partial<Sale> = {}): Sale => ({
  id, saleNo: 1, storeId: null, customerId: null, customerName: null, items: [], subtotal: 5, discountType: null, discountValue: null, discountAmount: 0,
  total: 5, costTotal: 0, costKnown: true, paid: { ...NO_TENDERS, cash: 5 }, cashReceived: null, changeGiven: 0, usdcCode: null, note: null,
  status: 'completed', createdAt: new Date(2026, 11, 19, h).toISOString(), ...over,
})
const pay = (id: string, h: number, intentId = 'i' + id, amount = 4) => ({ id, intentId, amount, createdAt: new Date(2026, 11, 19, h).toISOString(), from: '0xabc', customerUsername: null })
const from = new Date(2026, 11, 19), to = new Date(2026, 11, 20)

describe('salesTimeline', () => {
  const p = {
    sales: [sale('s1', 9), sale('s2', 11, { usdcCode: 'BILL1', paid: { ...NO_TENDERS, cash: 1, usdc: 4 } }), sale('s3', 12, { status: 'voided' })],
    payments: [pay('p1', 10), pay('p2', 11, 'iBill'), { ...pay('p3', 0), createdAt: new Date(2026, 11, 18, 23).toISOString() }],
    orders: [{ id: 'iBill', code: 'BILL1' }],
    from, to,
  }
  it('merges newest first and lists a USDC-paid sale once', () => {
    const rows = salesTimeline(p)
    expect(rows.map(r => r.kind === 'sale' ? r.sale.id : r.payment.id)).toEqual(['s3', 's2', 'p1', 's1'])
  })
  it('totals without voids', () => expect(timelineTotal(salesTimeline(p))).toBe(14))
  it('filters', () => {
    expect(salesTimeline({ ...p, filter: 'usdc' }).map(r => r.kind)).toEqual(['usdc'])
    expect(salesTimeline({ ...p, filter: 'counter' })).toHaveLength(3)
  })
})
