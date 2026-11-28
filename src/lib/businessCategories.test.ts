import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import {
  MAIN_CATEGORIES, SUB_CATEGORIES, LEGACY_CATEGORY, subCategory, toCategory, categoryLabel, categoryPath, bizTerms,
  businessMcc, nameAskFor, searchCategories, businessMccSql, paidForOf,
} from './businessCategories'

describe('business categories', () => {
  it('16 main categories, each with sub-categories, terms and a name to ask', () => {
    expect(MAIN_CATEGORIES).toHaveLength(16)
    for (const m of MAIN_CATEGORIES) {
      expect(SUB_CATEGORIES.filter(s => s.main === m.id).length).toBeGreaterThan(3)
      expect(m.terms.customers && m.terms.stores && m.terms.orders).toBeTruthy()
      expect(m.nameAsk[0]).toBeTruthy()
    }
    expect(SUB_CATEGORIES.length).toBeGreaterThanOrEqual(120)
  })
  it('every sub-category: a unique id, a 4-digit merchant code, its main category', () => {
    expect(new Set(SUB_CATEGORIES.map(s => s.id)).size).toBe(SUB_CATEGORIES.length)
    for (const s of SUB_CATEGORIES) {
      expect(s.mcc).toMatch(/^\d{4}$/)
      expect(MAIN_CATEGORIES.some(m => m.id === s.main)).toBe(true)
      expect(s.id.startsWith(`${s.main}.`)).toBe(true)
    }
  })
  it('nothing USDC may not be used for', () => {
    const banned = /casino|gambl|bet(ting)?\b|lottery|liquor|alcohol|wine|beer|tobacco|vape|cigar|cannabis|weapon|firearm|adult|payday|loan|forex|exchange/i
    for (const s of SUB_CATEGORIES) expect(`${s.label} ${s.keywords ?? ''}`).not.toMatch(banned)
  })
  it('earlier names still read as their sub-category', () => {
    for (const [old, id] of Object.entries(LEGACY_CATEGORY)) {
      expect(subCategory(old)?.id).toBe(id)
      expect(toCategory(old)).toBe(id)
    }
    expect(categoryLabel('Restaurant / Café')).toBe('Restaurant')
    expect(categoryPath('health.dentist')).toBe('Health & wellness · Dentist')
    expect(toCategory('nonsense')).toBe('shop.general')
  })
  it('words follow the category, a sub-category can change them', () => {
    expect(bizTerms('health.dentist')).toMatchObject({ customers: 'Patients', stores: 'Clinics', orders: 'Bills' })
    expect(bizTerms('health.pharmacy')).toMatchObject({ customers: 'Customers', stores: 'Branches' })
    expect(bizTerms('food.cafe')).toMatchObject({ customers: 'Guests', stores: 'Outlets' })
    expect(bizTerms('shop.stall').stores).toBe('Stalls')
    expect(bizTerms(null).customers).toBe('Customers')
    expect(nameAskFor('food.bakery')).toEqual({ label: 'Bakery name', example: 'Golden Crust Bakery' })
    expect(nameAskFor('edu.language').label).toBe('Institute name')
    expect(paidForOf('health.clinic')).toBe('Visit')
  })
  it('search finds by name, main category and keywords', () => {
    expect(searchCategories('dentist')[0].id).toBe('health.dentist')
    expect(searchCategories('plumb').map(s => s.id)).toContain('home.plumber')
    expect(searchCategories('cab').map(s => s.id)).toContain('transport.taxi')
    expect(searchCategories('')).toEqual([])
  })
  it('merchant codes', () => {
    expect(businessMcc('food.restaurant')).toBe('5812')
    expect(businessMcc('Grocery / Supermarket')).toBe('5411')
    expect(businessMcc(null)).toBe('5999')
  })
  it('the database has the same list (business_mcc in the latest migration)', () => {
    const dir = 'supabase/migrations'
    const file = readdirSync(dir).filter(f => f.endsWith('_business_categories_v2.sql')).sort().pop()
    expect(file).toBeTruthy()
    expect(readFileSync(`${dir}/${file}`, 'utf8')).toContain(businessMccSql())
  })
})

describe('kind descriptions', () => {
  it('every kind has one', async () => {
    const { KIND_HINT } = await import('./businessCategories')
    for (const s of SUB_CATEGORIES) expect(KIND_HINT[s.id], s.id).toBeTruthy()
  })
})
