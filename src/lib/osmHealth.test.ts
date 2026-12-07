import { describe, expect, it, vi } from 'vitest'
import { isOsm, osmAmenities, osmHealthPlaces, osmToPlace, overpassQuery, withoutMeshPort, OSM_MAX_SPAN } from './osmHealth'
import type { NearbyPlace } from './nearby'
import { parseOsmAsk, osmQuery, slim, fromNominatim, firstOk } from '../../api/_lib/osmHealth'

const ours = (over: Partial<NearbyPlace>): NearbyPlace => ({
  id: 'store-1', name: 'Shop', category: 'health.pharmacy', address: null, lat: 17.5, lng: 73.5, approx: false, phone: null,
  main: true, branches: 1, rating: { avg: 0, count: 0 }, paid: false, meters: null, ...over,
})

describe('osmHealth', () => {
  it('asks OpenStreetMap only for health searches', () => {
    expect(osmAmenities(['health.hospital'])).toEqual(['hospital'])
    expect(osmAmenities(['health.pharmacy'])).toEqual(['pharmacy'])
    expect(osmAmenities(['health.clinic', 'health.dentist'])).toEqual(['clinic', 'doctors', 'dentist'])
    expect(osmAmenities(['health'])).toHaveLength(5)
    expect(osmAmenities(['food'])).toEqual([])
    expect(osmAmenities(null)).toEqual([])
  })

  it('turns an OpenStreetMap place into a grey "not on MeshPort" place', () => {
    const p = osmToPlace({ type: 'way', id: 42, center: { lat: 17.51, lon: 73.52 },
      tags: { amenity: 'hospital', name: 'City Hospital', 'addr:street': 'MG Road', 'addr:city': 'Chiplun', phone: '+91 22 1234;+91 22 5678' } })
    expect(p).toMatchObject({ id: 'osm:way/42', name: 'City Hospital', category: 'health.hospital', lat: 17.51, lng: 73.52, address: 'MG Road, Chiplun', phone: '+91 22 1234', paid: false })
    expect(isOsm(p!)).toBe(true)
    expect(isOsm(ours({}))).toBe(false)
    // No name: what it is. No position or not health: left out.
    expect(osmToPlace({ type: 'node', id: 1, lat: 1, lon: 2, tags: { amenity: 'pharmacy' } })?.name).toBe('Pharmacy')
    expect(osmToPlace({ type: 'node', id: 2, tags: { amenity: 'pharmacy' } })).toBeNull()
    expect(osmToPlace({ type: 'node', id: 3, lat: 1, lon: 2, tags: { amenity: 'cafe' } })).toBeNull()
  })

  it('builds a small box query', () => {
    const q = overpassQuery({ south: 17.4, west: 73.4, north: 17.6, east: 73.6 }, ['hospital', 'clinic'])
    expect(q).toContain('nwr["amenity"~"^(hospital|clinic)$"](17.4000,73.4000,17.6000,73.6000)')
    expect(q).toContain('out center')
    expect(OSM_MAX_SPAN).toBeLessThanOrEqual(0.5)
  })

  it('drops OpenStreetMap places that are a MeshPort shop already', () => {
    const near = osmToPlace({ type: 'node', id: 9, lat: 17.5002, lon: 73.5002, tags: { amenity: 'pharmacy', name: 'Same shop' } })!
    const far = osmToPlace({ type: 'node', id: 10, lat: 17.52, lon: 73.5, tags: { amenity: 'pharmacy' } })!
    const otherKind = osmToPlace({ type: 'node', id: 11, lat: 17.5002, lon: 73.5002, tags: { amenity: 'hospital' } })!
    expect(withoutMeshPort([near, far, otherKind], [ours({})]).map(p => p.id)).toEqual([far.id, otherKind.id])
  })

  it('asks once per area: zooming in reuses the answer, and food never asks', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ elements: [
      { type: 'node', id: 1, lat: 10.05, lon: 20.05, tags: { amenity: 'hospital', name: 'In view' } },
      { type: 'node', id: 2, lat: 10.18, lon: 20.18, tags: { amenity: 'hospital', name: 'Further out' } },
    ] }), { headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const wide = await osmHealthPlaces({ south: 10, west: 20, north: 10.2, east: 20.2 }, ['health.hospital'])
      expect(wide.map(p => p.name)).toEqual(['In view', 'Further out'])
      const zoomed = await osmHealthPlaces({ south: 10.01, west: 20.01, north: 10.09, east: 20.09 }, ['health.hospital'])
      expect(zoomed.map(p => p.name)).toEqual(['In view'])
      expect(await osmHealthPlaces({ south: 10, west: 20, north: 10.2, east: 20.2 }, ['food'])).toEqual([])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })

  it('our server takes only a small box and the health kinds, and builds the query itself', () => {
    expect(parseOsmAsk('18.46,73.82,18.58,73.90', 'hospital,pharmacy,cafe')).toEqual({ box: [18.46, 73.82, 18.58, 73.9], kinds: ['hospital', 'pharmacy'] })
    expect(parseOsmAsk('10,20,11,21', 'hospital')).toBeNull() // too big
    expect(parseOsmAsk('10,20,10.1', 'hospital')).toBeNull()
    expect(parseOsmAsk('10,20,10.1,20.1', 'cafe')).toBeNull()
    expect(parseOsmAsk('10,20,10.1,20.1', 'hospital);out;(')).toBeNull()
    // The app's widest box (0.3, rounded out to 0.02) is accepted.
    expect(parseOsmAsk('18.36,73.70,18.70,74.04', 'hospital')).not.toBeNull()
    expect(osmQuery([1, 2, 1.1, 2.1], ['clinic', 'doctors'])).toContain('nwr["amenity"~"^(clinic|doctors)$"](1.0000,2.0000,1.1000,2.1000)')
    expect(slim([{ type: 'way', id: 5, center: { lat: 1, lon: 2 }, tags: { amenity: 'hospital', name: 'A', operator: 'x' } }, { type: 'node', id: 6 }]))
      .toEqual([{ type: 'way', id: 5, lat: 1, lon: 2, tags: { amenity: 'hospital', name: 'A' } }])
  })

  it('the place-search fallback gives the same shape, health kinds only', async () => {
    const r = { osm_type: 'node', osm_id: 77, lat: '17.53', lon: '73.51', category: 'amenity', type: 'pharmacy', name: 'Shree Medical',
      address: { road: 'Bazar Peth', town: 'Chiplun' }, extratags: { 'contact:phone': '+91 2355 1234' } }
    expect(fromNominatim(r, ['pharmacy'])).toEqual({ type: 'node', id: 77, lat: 17.53, lon: 73.51,
      tags: { amenity: 'pharmacy', name: 'Shree Medical', 'addr:street': 'Bazar Peth', 'addr:city': 'Chiplun', phone: '+91 2355 1234' } })
    expect(fromNominatim(r, ['hospital'])).toBeNull()
    expect(fromNominatim({ ...r, category: 'shop' }, ['pharmacy'])).toBeNull()
    // And it reads back as a grey place.
    expect(osmToPlace(fromNominatim(r, ['pharmacy']))).toMatchObject({ id: 'osm:node/77', name: 'Shree Medical', address: 'Bazar Peth, Chiplun', phone: '+91 2355 1234' })
    // The first source to answer wins; it fails only if all fail.
    await expect(firstOk([Promise.reject(new Error('x')), Promise.resolve(2)])).resolves.toBe(2)
    await expect(firstOk([Promise.reject(new Error('x'))])).rejects.toThrow()
  })
})
