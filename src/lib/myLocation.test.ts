import { describe, it, expect, vi, afterEach } from 'vitest'
import { getMyLocation, LocationError, locationHelp, problemOf } from './myLocation'
import { requestNear } from '../../api/_lib/geo'

const pos = (lat: number, lng: number, accuracy = 20) => ({ coords: { latitude: lat, longitude: lng, accuracy } })
function stubGeo(...answers: Array<{ ok: ReturnType<typeof pos> } | { code: number }>) {
  const calls: PositionOptions[] = []
  const getCurrentPosition = vi.fn((ok: (p: unknown) => void, bad: (e: unknown) => void, o: PositionOptions) => {
    calls.push(o); const a = answers.shift()!
    if ('ok' in a) ok(a.ok); else bad({ code: a.code })
  })
  vi.stubGlobal('navigator', { geolocation: { getCurrentPosition } })
  return calls
}

describe('my location', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('returns the precise fix', async () => {
    stubGeo({ ok: pos(18.5, 73.8, 12) })
    expect(await getMyLocation()).toEqual({ lat: 18.5, lng: 73.8, accuracy: 12 })
  })

  it('falls back to a rough fix when the precise one is slow (indoors)', async () => {
    const calls = stubGeo({ code: 3 }, { ok: pos(1, 2, 900) })
    expect(await getMyLocation()).toMatchObject({ lat: 1, lng: 2 })
    expect(calls.map(c => c.enableHighAccuracy)).toEqual([true, false])
  })

  it('says blocked, off or not found - each with steps', async () => {
    stubGeo({ code: 1 })
    await expect(getMyLocation()).rejects.toMatchObject({ kind: 'blocked' })
    stubGeo({ code: 2 }, { code: 2 })
    await expect(getMyLocation()).rejects.toMatchObject({ kind: 'off' })
    stubGeo({ code: 3 }, { code: 3 })
    await expect(getMyLocation()).rejects.toMatchObject({ kind: 'timeout' })
    vi.stubGlobal('navigator', {})
    await expect(getMyLocation()).rejects.toMatchObject({ kind: 'unsupported' })
    expect(locationHelp('blocked').steps.join(' ')).toMatch(/Location → Allow/)
    expect(problemOf(new LocationError('off'))).toBe('off')
    expect(problemOf(new Error('x'))).toBe('timeout')
  })

  it('server: rough spot from the connection, rounded to ~10 km', () => {
    expect(requestNear('18.5204', '73.8567')).toEqual({ lat: 18.5, lng: 73.9 })
    expect(requestNear(undefined, '1')).toBeNull()
    expect(requestNear('abc', '1')).toBeNull()
    expect(requestNear('95', '1')).toBeNull()
  })
})
