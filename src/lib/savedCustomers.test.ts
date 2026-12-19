import { describe, it, expect } from 'vitest'
import { buildCustomers, savedList, owesList, newPayers, mergeSuggestions, phoneKey, unsavedMeshNames, customerHistory, letterOf } from './savedCustomers'
import type { LedgerCustomer, LedgerEntry } from './businessLedger'
import type { MerchantIntent, MerchantPayment } from './merchantPay'
import { NO_TENDERS, type Sale } from './counterSales'

const at = (d: number) => new Date(Date.UTC(2026, 11, d)).toISOString()
const pay = (id: string, o: Partial<MerchantPayment>): MerchantPayment => ({ id, intentId: `i-${id}`, chain: 'Arc_Testnet', txHash: id, from: '0x1111111111111111111111111111111111111111',
  amount: 10, method: 'qr', status: 'completed' as MerchantPayment['status'], customerUsername: null, createdAt: at(10), orderNumber: null, matchedBy: null, ...o })
const bill = (id: string, o: Partial<MerchantIntent>): MerchantIntent => ({ id, code: `c-${id}`, orderNumber: null, amount: 50, received: 0, note: null,
  customerUsername: null, customerWallet: null, status: 'pending', sourceChain: null, paymentMethod: null, createdAt: at(12), expiresAt: null, paidAt: null,
  kind: 'invoice', items: null, completedByMerchant: false, completedNote: null, ...o })
const sale = (id: string, o: Partial<Sale>): Sale => ({ id, saleNo: 1, storeId: null, customerId: null, customerName: null, items: [], subtotal: 20, discountType: null,
  discountValue: null, discountAmount: 0, total: 20, costTotal: 0, costKnown: false, paid: { ...NO_TENDERS, cash: 20 }, cashReceived: null, changeGiven: 0,
  usdcCode: null, note: null, status: 'completed', createdAt: at(11), ...o })
const cust = (id: string, o: Partial<LedgerCustomer>): LedgerCustomer => ({ id, name: id, contact: null, username: null, createdAt: at(1), ...o })
const entry = (id: string, customerId: string, kind: 'credit' | 'payment', amount: number, o: Partial<LedgerEntry> = {}): LedgerEntry =>
  ({ id, customerId, kind, amount, note: null, createdAt: at(5), fromPayLink: false, ...o })

const now = Date.UTC(2026, 11, 19)

describe('buildCustomers', () => {
  it('puts a MeshPort payer on their saved record, and keeps unsaved ones in Saved', () => {
    const rows = buildCustomers({ now, refundedIds: new Set(), orders: [], entries: [], sales: [],
      saved: [cust('a', { name: 'Meera Shah', username: 'meera' })],
      payments: [pay('p1', { customerUsername: 'Meera.arc', amount: 12 }), pay('p2', { customerUsername: 'leo', amount: 5 })] })
    const meera = rows.find(r => r.key === 'l:a')!
    expect(meera.total).toBe(12)
    expect(meera.name).toBe('meera.arc')
    const leo = rows.find(r => r.key === 'u:leo')!
    expect(leo.saved).toBeNull()
    expect(leo.list).toBe('saved')
    expect(unsavedMeshNames(rows)).toEqual(['leo'])
  })

  it('sends unnamed wallets and bridges to New payers, and a named wallet to its record', () => {
    const w = '0x2222222222222222222222222222222222222222'
    const rows = buildCustomers({ now, refundedIds: new Set(), orders: [], entries: [], sales: [],
      saved: [cust('b', { name: 'Dana', wallet: w })],
      payments: [pay('p1', { from: w.toUpperCase().replace('0X', '0x') }), pay('p2', {}), pay('p3', { from: '0x0000000000000000000000000000000000000000' })] })
    expect(rows.find(r => r.key === 'l:b')!.payments).toHaveLength(1)
    expect(newPayers(rows).map(r => r.key).sort()).toEqual(['bridge', 'w:0x1111111111111111111111111111111111111111'])
    expect(newPayers(rows, new Set(['bridge'])).map(r => r.key)).toEqual(['w:0x1111111111111111111111111111111111111111'])
  })

  it('counts counter sales in spent, and a sale paid in USDC once', () => {
    const rows = buildCustomers({ now, refundedIds: new Set(), entries: [],
      saved: [cust('a', { username: 'meera' })],
      orders: [bill('i1', { code: 'Q1', kind: 'request', customerUsername: 'meera', amount: 8, received: 8, status: 'paid' })],
      payments: [pay('p1', { intentId: 'i1', customerUsername: 'meera', amount: 8 }), pay('p2', { customerUsername: 'meera', amount: 4 })],
      sales: [sale('s1', { customerId: 'a', total: 20 }), sale('s2', { customerId: 'a', total: 8, paid: { ...NO_TENDERS, usdc: 8 }, usdcCode: 'Q1' }),
        sale('s3', { customerId: 'a', status: 'voided', total: 99 })] })
    const a = rows.find(r => r.key === 'l:a')!
    expect(a.counterTotal).toBe(28)
    expect(a.usdcTotal).toBe(4)
    expect(a.total).toBe(32)
    expect(a.visits).toBe(3)
    expect(a.bills).toHaveLength(0)
  })

  it('links bills by saved customer, so someone not on MeshPort owes you too', () => {
    const rows = buildCustomers({ now, refundedIds: new Set(), sales: [], payments: [pay('p1', { intentId: 'i2', amount: 10 })],
      saved: [cust('r', { name: 'Ravi', contact: '+971 50 222 1188' })],
      entries: [entry('e1', 'r', 'credit', 42), entry('e2', 'r', 'payment', 30)],
      orders: [bill('i1', { savedCustomerId: 'r', amount: 50 }), bill('i2', { savedCustomerId: 'r', amount: 10, received: 10, status: 'paid' })] })
    const r = rows.find(x => x.key === 'l:r')!
    expect(r.khata.outstanding).toBe(50)
    expect(r.book).toBe(12)
    expect(r.owed).toBe(62)
    expect(r.payments).toHaveLength(1) // paid from an unnamed wallet, still Ravi's
    expect(newPayers(rows)).toHaveLength(0)
    expect(owesList(rows).map(x => x.key)).toEqual(['l:r'])
  })

  it('an advance does not count as owed', () => {
    const rows = buildCustomers({ now, refundedIds: new Set(), sales: [], payments: [], orders: [],
      saved: [cust('s', {})], entries: [entry('e1', 's', 'payment', 20)] })
    expect(rows[0].book).toBe(-20)
    expect(rows[0].owed).toBe(0)
  })
})

describe('lists', () => {
  const rows = buildCustomers({ now, refundedIds: new Set(), orders: [], entries: [], sales: [],
    saved: [cust('1', { name: 'zoe' }), cust('2', { name: 'Arjun', username: 'arjun' }), cust('3', { name: 'mike' })],
    payments: [pay('p1', { customerUsername: 'arjun', amount: 50, createdAt: at(2) }), pay('p2', { customerUsername: 'kiran', amount: 5, createdAt: at(15) })] })
  it('A–Z, filters and sorts', () => {
    expect(savedList(rows, 'all', 'az').map(r => r.name)).toEqual(['arjun.arc', 'kiran.arc', 'mike', 'zoe'])
    expect(savedList(rows, 'mesh', 'az').map(r => r.name)).toEqual(['arjun.arc', 'kiran.arc'])
    expect(savedList(rows, 'off', 'az').map(r => r.name)).toEqual(['mike', 'zoe'])
    expect(savedList(rows, 'all', 'spent')[0].name).toBe('arjun.arc')
    expect(savedList(rows, 'all', 'recent')[0].name).toBe('kiran.arc')
  })
  it('letters', () => { expect(letterOf('ravi')).toBe('R'); expect(letterOf('3 Bros')).toBe('#') })
})

describe('merge suggestions', () => {
  it('matches phones by their last digits, not emails or different MeshPort names', () => {
    expect(phoneKey('+971 50 222 1188')).toBe('502221188')
    expect(phoneKey('050 222 1188')).toBe('502221188')
    expect(phoneKey('ravi@example.com')).toBeNull()
    const a = cust('a', { contact: '+971 50 222 1188' })
    const all = [a, cust('b', { contact: '050-222-1188', username: 'ravi' }), cust('c', { contact: '+1 212 555 0147' }), cust('d', { contact: '0502221188', username: 'x' })]
    expect(mergeSuggestions(a, all).map(c => c.id)).toEqual(['b', 'd'])
    expect(mergeSuggestions(all[1], all).map(c => c.id)).toEqual(['a'])
  })
})

describe('customerHistory', () => {
  it('lists sales, payments, bills and credit newest first, a sale\'s credit once', () => {
    const entries = [entry('e1', 'a', 'credit', 5, { saleId: 's1', createdAt: at(11) }), entry('e2', 'a', 'payment', 5, { createdAt: at(14) })]
    const [row] = buildCustomers({ now, refundedIds: new Set(), entries, saved: [cust('a', { username: 'meera' })],
      payments: [pay('p1', { customerUsername: 'meera', createdAt: at(13) })], orders: [bill('i1', { customerUsername: 'meera', createdAt: at(12) })],
      sales: [sale('s1', { customerId: 'a', createdAt: at(11) })] })
    expect(customerHistory(row, entries).map(h => h.kind)).toEqual(['credit', 'payment', 'bill', 'sale'])
  })
})
