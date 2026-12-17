// A manager's bill carries its tax, discount and "Bill to" to the server.
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/supabase', () => ({ supabase: {}, invokeLinked: vi.fn() }))

import { staffBillDetails } from './businessTeam'

const items = [{ name: 'Tea', qty: 2, price: 3 }]

describe('staffBillDetails', () => {
  it('sends the tax, the discount and who the bill is for', () => {
    expect(staffBillDetails({ items, taxPercent: 18, taxName: ' GST ', taxInclusive: true, discountType: 'percent', discountValue: 10, billToName: ' Ravi ', billToContact: '98765' }))
      .toEqual({ tax_percent: 18, tax_name: 'GST', tax_inclusive: true, discount_type: 'percent', discount_value: 10, bill_to_name: 'Ravi', bill_to_contact: '98765' })
  })
  it('nothing for a plain request, or a bill with none of them', () => {
    expect(staffBillDetails({ taxPercent: 18 })).toBeNull()
    expect(staffBillDetails({ items })).toBeNull()
  })
  it('a MeshPort customer is named by username, so no Bill to', () => {
    expect(staffBillDetails({ items, customer: 'ravi', billToName: 'Ravi' })).toBeNull()
  })
})
