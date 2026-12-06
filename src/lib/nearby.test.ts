import { describe, it, expect, vi } from 'vitest'
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
import { CHIPS, clampBounds, cluster, isHealthSearch, mapsSearchUrl, pinColor, searchFilter, toPlace, travelText, withDistance } from './nearby'
import { MAIN_CATEGORIES, subCategory } from './businessCategories'

describe('nearby', () => {
  it('cuts a wide view down to what the server takes, around its centre', () => {
    const b = clampBounds({ south: 10, north: 20, west: 70, east: 90 })
    expect(b.north - b.south).toBeCloseTo(1.9)
    expect(b.east - b.west).toBeCloseTo(1.9)
    expect((b.north + b.south) / 2).toBeCloseTo(15)
    expect((b.east + b.west) / 2).toBeCloseTo(80)
    const small = { south: 18.5, north: 18.6, west: 73.8, east: 73.9 }
    const c = clampBounds(small)
    for (const k of ['south', 'north', 'west', 'east'] as const) expect(c[k]).toBeCloseTo(small[k], 9)
  })

  it('finds categories from what people type', () => {
    expect(searchFilter('hospital').categories).toContain('health.hospital')
    expect(searchFilter('pharmacy').categories).toContain('health.pharmacy')
    expect(searchFilter('chemist').categories).toContain('health.pharmacy')
    expect(searchFilter('Food').categories).toContain('food')
    expect(searchFilter('  ').categories).toEqual([])
    expect(searchFilter('Sharma Store').query).toBe('Sharma Store')
  })

  it('knows a health search, for the "every hospital near you" link', () => {
    expect(isHealthSearch(['health.hospital'])).toBe(true)
    expect(isHealthSearch(['health'])).toBe(true)
    expect(isHealthSearch(['health.hospital', 'food'])).toBe(false)
    expect(isHealthSearch([])).toBe(false)
  })

  it('every chip names real categories; help comes first', () => {
    for (const c of CHIPS) for (const id of c.categories) {
      expect(id.includes('.') ? !!subCategory(id) : MAIN_CATEGORIES.some(m => m.id === id), `${c.id}: ${id}`).toBe(true)
    }
    expect(CHIPS.slice(0, 3).every(c => c.emergency)).toBe(true)
    expect(new Set(CHIPS.map(c => c.id)).size).toBe(CHIPS.length)
  })

  it('reads places safely and skips ones without a pin', () => {
    expect(toPlace({ id: 'a', lat: '18.5', lng: 73.8, name: 'X', rating: { avg: '4.5', count: 2 } })).toMatchObject({ id: 'a', lat: 18.5, rating: { avg: 4.5, count: 2 }, paid: false })
    expect(toPlace({ id: 'b', lat: null, lng: 1 })).toBeNull()
    expect(toPlace(null)).toBeNull()
  })

  it('health pins are red, others by category', () => {
    expect(pinColor('health.hospital')).toBe('#d9483b')
    expect(pinColor('food.cafe')).not.toBe(pinColor('health.hospital'))
    expect(pinColor('nonsense')).toMatch(/^#/)
  })

  it('says rough walk and road times', () => {
    expect(travelText(800)).toBe('About 14 min walk · 3 min by road')
    expect(travelText(20_000)).toBe('About 68 min by road')
  })

  it('groups pins close together on screen', () => {
    const pts = [{ lat: 0, lng: 0 }, { lat: 0, lng: 1 }, { lat: 0, lng: 100 }]
    const groups = cluster(pts, p => ({ x: p.lng * 10, y: 0 }))
    expect(groups.map(g => g.items.length).sort()).toEqual([1, 2])
  })

  it('sorts by distance from you', () => {
    const p = (id: string, lat: number) => toPlace({ id, lat, lng: 0 })!
    expect(withDistance([p('far', 1), p('near', 0.01)], { lat: 0, lng: 0 }).map(x => x.id)).toEqual(['near', 'far'])
  })

  it('opens the maps app searching near you', () => {
    expect(mapsSearchUrl('hospital', { lat: 18.5, lng: 73.8 })).toContain('hospital')
    expect(mapsSearchUrl('hospital', { lat: 18.5, lng: 73.8 })).toContain('18.5')
  })
})
