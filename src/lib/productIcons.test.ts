import { describe, it, expect } from 'vitest'
import { guessProduct, matchesProduct, iconOf, groupOf, iconChoices } from './productIcons'
import { modelOf, modelInfo, MODELS } from './businessModels'
import { SUB_CATEGORIES } from './businessCategories'

describe('guessProduct', () => {
  it('finds the icon, group and unit from a name', () => {
    expect(guessProduct('Mango')).toEqual({ icon: '🥭', group: 'Fruits', unit: 'kg' })
    expect(guessProduct('Alphonso Mangoes 1 kg')?.icon).toBe('🥭')
    expect(guessProduct('aam')?.icon).toBe('🥭')
    expect(guessProduct('Basmati Rice 5kg')).toEqual({ icon: '🍚', group: 'Rice & grains', unit: 'kg' })
    expect(guessProduct('Full Cream Milk')?.group).toBe('Dairy & eggs')
    expect(guessProduct('Farm Eggs')?.unit).toBe('dozen')
    expect(guessProduct('Butter Chicken')?.group).toBe('Mains')
    expect(guessProduct('Haircut')?.icon).toBe('✂️')
    expect(guessProduct('Deluxe Room')?.group).toBe('Rooms')
  })
  it('stores units the catalogue knows; others are pieces', () => {
    expect(guessProduct('Paracetamol')?.unit).toBe('pc')
    expect(guessProduct('Cappuccino')?.unit).toBe('pc')
  })
  it('returns null when nothing matches', () => {
    expect(guessProduct('Xyzzy special')).toBeNull()
    expect(guessProduct('')).toBeNull()
  })
})

describe('search and display', () => {
  it('matches local names, groups and barcodes', () => {
    const mango = { name: 'Mango', barcode: '890123' }
    expect(matchesProduct(mango, 'aam')).toBe(true)
    expect(matchesProduct({ name: 'Mango', group: 'Fruits' }, 'fruit')).toBe(true)
    expect(matchesProduct(mango, '890123')).toBe(true)
    expect(matchesProduct(mango, 'rice')).toBe(false)
  })
  it("prefers the owner's icon and group", () => {
    expect(iconOf({ name: 'Mango', icon: '🌟' })).toBe('🌟')
    expect(iconOf({ name: 'Mango' })).toBe('🥭')
    expect(iconOf({ name: 'Zzz' })).toBeNull()
    expect(groupOf({ name: 'Zzz' })).toBe('Other')
    expect(groupOf({ name: 'Mango', group: 'Seasonal' })).toBe('Seasonal')
  })
  it('offers the guess first, then its group and the model', () => {
    const c = iconChoices('Mango', 'shop')
    expect(c[0]).toBe('🥭')
    expect(c).toContain('🍌')
    expect(c.length).toBeLessThanOrEqual(10)
  })
})

describe('business models', () => {
  it('maps every sub-category to a model', () => {
    for (const s of SUB_CATEGORIES) expect(MODELS[modelOf(s.id)]).toBeDefined()
  })
  it('follows how the business sells', () => {
    expect(modelOf('shop.grocery')).toBe('shop')
    expect(modelOf('health.pharmacy')).toBe('shop')
    expect(modelOf('health.dentist')).toBe('appointments')
    expect(modelOf('food.cafe')).toBe('food')
    expect(modelOf('free.freelancer')).toBe('invoices')
    expect(modelOf('travel.hotel')).toBe('bookings')
    expect(modelOf('health.gym')).toBe('recurring')
    expect(modelOf('Restaurant / Café')).toBe('food')
    expect(modelOf(null)).toBe('shop')
  })
  it('turns stock off for digital goods and invoices on for wholesale', () => {
    expect(modelInfo('shop.grocery').stock).toBe(true)
    expect(modelInfo('digital.giftcards').stock).toBe(false)
    expect(modelInfo('b2b.distributor')).toMatchObject({ stock: true, invoices: true, wholesale: true })
    expect(modelInfo('health.dentist').stock).toBe(false)
  })
})
