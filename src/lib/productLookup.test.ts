import { describe, it, expect } from 'vitest'
import { productNameFrom, priceForMargin } from './productLookup'

describe('productNameFrom', () => {
  it('adds the brand and size once', () => {
    expect(productNameFrom({ product_name: 'Taaza Toned Milk', brands: 'Amul,Gujarat Co-op', quantity: '500 ml' })?.name).toBe('Amul Taaza Toned Milk 500 ml')
    expect(productNameFrom({ product_name: 'Coca-Cola 330ml', brands: 'Coca-Cola', quantity: '330 ml' })?.name).toBe('Coca-Cola 330ml')
  })
  it('prefers the English name', () => expect(productNameFrom({ product_name: 'Lait', product_name_en: 'Milk' })?.name).toBe('Milk'))
  it('needs a name', () => expect(productNameFrom({ brands: 'Amul' })).toBeNull())
})

describe('priceForMargin', () => {
  it('rounds up to a tidy price', () => {
    expect(priceForMargin(1.19, 20)).toBe(1.45)
    expect(priceForMargin(10, 20)).toBe(12)
    expect(priceForMargin(0.52, 20)).toBe(0.63)
  })
  it('never goes under the margin', () => expect(priceForMargin(2.03, 10)).toBeGreaterThanOrEqual(2.03 * 1.1))
  it('needs a cost', () => expect(priceForMargin(0, 20)).toBe(0))
})
