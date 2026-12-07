import { describe, it, expect, vi, afterEach } from 'vitest'
import { getMyLocation, LocationError, locationHelp, problemOf, roughHelp } from './myLocation'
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

  it('keeps listening past the first rough guess until GPS is exact', async () => {
    const clearWatch = vi.fn()
    const watchPosition = vi.fn((ok: (p: unknown) => void) => {
      ok(pos(17.6, 73.4, 1800)) // towers first
      setTimeout(() => ok(pos(17.58, 73.41, 80)), 5)
      setTimeout(() => ok(pos(17.581, 73.412, 9)), 10) // GPS
      return 7
    })
    vi.stubGlobal('navigator', { geolocation: { watchPosition, clearWatch, getCurrentPosition: vi.fn() } })
    expect(await getMyLocation()).toEqual({ lat: 17.581, lng: 73.412, accuracy: 9 })
    expect(clearWatch).toHaveBeenCalledWith(7)
  })

  it('takes the best it got when GPS never gets exact', async () => {
    vi.useFakeTimers()
    try {
      const watchPosition = vi.fn((ok: (p: unknown) => void) => { ok(pos(1, 2, 2000)); setTimeout(() => ok(pos(1.1, 2.1, 400)), 1000); return 1 })
      vi.stubGlobal('navigator', { geolocation: { watchPosition, clearWatch: vi.fn(), getCurrentPosition: vi.fn() } })
      const p = getMyLocation()
      await vi.advanceTimersByTimeAsync(7_000)
      expect(await p).toEqual({ lat: 1.1, lng: 2.1, accuracy: 400 })
    } finally { vi.useRealTimers() }
  })

  it('says when the phone only gave a rough spot, and how to get the exact one', () => {
    expect(roughHelp(25)).toBeNull()
    expect(roughHelp(2100)).toMatch(/about 2 km off.*Use precise location/)
    expect(roughHelp(450)).toMatch(/about 500 m off/)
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
