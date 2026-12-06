import { describe, it, expect } from 'vitest'
import { offerState, starsBreakdown, distanceText, metersBetween, outletsByDistance, type ShopOutlet } from './shopExtras'

describe('shop extras helpers', () => {
  const now = Date.parse('2026-12-06T12:00:00Z')
  it('knows when an offer shows', () => {
    expect(offerState({ paused: false, startsAt: '2026-12-01T00:00:00Z', endsAt: null }, now)).toBe('live')
    expect(offerState({ paused: true, startsAt: '2026-12-01T00:00:00Z', endsAt: null }, now)).toBe('paused')
    expect(offerState({ paused: false, startsAt: '2026-12-07T00:00:00Z', endsAt: null }, now)).toBe('scheduled')
    expect(offerState({ paused: true, startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-05T00:00:00Z' }, now)).toBe('ended')
  })
  it('counts stars from 5 down to 1', () => {
    expect(starsBreakdown([{ stars: 5 }, { stars: 4 }, { stars: 5 }, { stars: 1 }])).toEqual([2, 1, 0, 0, 1])
  })
  it('writes distances', () => {
    expect(distanceText(240)).toBe('240 m')
    expect(distanceText(1250)).toBe('1.3 km')
    expect(distanceText(23000)).toBe('23 km')
  })
})

describe('outlets', () => {
  const o = (id: string, lat?: number, lng?: number): ShopOutlet =>
    ({ id, name: id, main: id === 'a', address: null, location: lat == null ? null : { lat, lng: lng!, approx: false } })
  it('measures straight-line distance', () => {
    // 0.01 degree of latitude is about 1.11 km
    expect(Math.round(metersBetween({ lat: 12, lng: 77 }, { lat: 12.01, lng: 77 }))).toBeGreaterThan(1100)
    expect(Math.round(metersBetween({ lat: 12, lng: 77 }, { lat: 12.01, lng: 77 }))).toBeLessThan(1120)
    expect(metersBetween({ lat: 1, lng: 1 }, { lat: 1, lng: 1 })).toBe(0)
  })
  it('keeps the order without a position, nearest first with one; no location goes last', () => {
    const list = [o('a', 12.05, 77), o('b'), o('c', 12.001, 77), o('d', 12.02, 77)]
    expect(outletsByDistance(list, null).map(x => x.id)).toEqual(['a', 'b', 'c', 'd'])
    expect(outletsByDistance(list, null).every(x => x.meters === null)).toBe(true)
    const near = outletsByDistance(list, { lat: 12, lng: 77 })
    expect(near.map(x => x.id)).toEqual(['c', 'd', 'a', 'b'])
    expect(near[3].meters).toBeNull()
  })
})
