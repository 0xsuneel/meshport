import { describe, it, expect } from 'vitest'
import { paymentRowNote } from './OverviewView'
import type { Payment } from './types'

const p = (o: Partial<Payment> = {}): Payment => ({
  id: '1', from: 'rahul.arc', amount: '$10.00', chainLabel: 'Arc', chainLogo: '', time: new Date().toISOString(), status: 'received', ...o,
})

describe('paymentRowNote: what shows under the amount', () => {
  it('a blocked sender comes first', () => {
    expect(paymentRowNote(p({ blocked: true, status: 'to_settle', charges: 1 }))).toEqual({ text: 'Blocked sender', tone: 'danger' })
  })
  it('refunded, then partly refunded', () => {
    expect(paymentRowNote(p({ status: 'refunded', charges: 0.06 }))?.text).toBe('Refunded')
    expect(paymentRowNote(p({ partlyRefunded: '$4.00', charges: 0.06 }))?.text).toBe('−$4.00 refunded')
  })
  it('to settle names the chain', () => {
    expect(paymentRowNote(p({ status: 'to_settle', chainLabel: 'Base' }))).toEqual({ text: 'To settle · Base', tone: 'warning' })
  })
  it('paid late', () => {
    expect(paymentRowNote(p({ late: true }))?.text).toBe('Paid late')
  })
  it('charges kept, less any returned', () => {
    expect(paymentRowNote(p({ charges: 0.06 }))?.text).toMatch(/^−\$0\.06 charges$/)
    // All of it came back: no charges line, the route instead.
    expect(paymentRowNote(p({ charges: 0.06, chargesReturned: 0.06, via: { kind: 'shop', tag: 'Shop QR' } }))?.text).toBe('Arc')
  })
  it('the route for a plain payment, nothing when there is nothing to say', () => {
    expect(paymentRowNote(p({ chainLabel: 'Base', via: { kind: 'transfer', tag: 'Direct' } }))?.text).toBe('Base → Arc')
    expect(paymentRowNote(p())).toBeNull()
  })
})
