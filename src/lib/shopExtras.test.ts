import { describe, it, expect } from 'vitest'
import { offerState, starsBreakdown, distanceText } from './shopExtras'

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
