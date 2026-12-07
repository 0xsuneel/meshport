// Health places from OpenStreetMap (7 Dec 2026).
// When someone looks for a hospital, pharmacy or doctor, every one nearby
// matters - not only the ones on MeshPort. These come from OpenStreetMap
// (free, open data) and show as grey "Not on MeshPort" pins under ours.
// Only for health, only for the view on screen (cut to a small box), and
// each box is asked for once - the free server is shared by everyone.
import { clampBounds, type Bounds, type NearbyPlace } from '@/lib/nearby'
import { metersBetween } from '@/lib/shopExtras'

// The main free server, then a long-running mirror if it's busy.
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']
/** The widest box asked for, in degrees (about 30 km). A wider view is cut down around its centre. */
export const OSM_MAX_SPAN = 0.3
const KEEP_MS = 10 * 60_000
const LIMIT = 150

/** OpenStreetMap's amenity → our health category. */
const AMENITY: Record<string, string> = {
  hospital: 'health.hospital', pharmacy: 'health.pharmacy', clinic: 'health.clinic', doctors: 'health.clinic', dentist: 'health.dentist',
}
const NAME: Record<string, string> = {
  'health.hospital': 'Hospital', 'health.pharmacy': 'Pharmacy', 'health.clinic': 'Clinic', 'health.dentist': 'Dentist',
}

/** Which OpenStreetMap amenities a health search asks for (none if it isn't about health). */
export function osmAmenities(categories: string[] | null | undefined): string[] {
  if (!categories?.length) return []
  if (categories.includes('health')) return Object.keys(AMENITY)
  return Object.keys(AMENITY).filter(a => categories.includes(AMENITY[a]))
}

/** Grey for OpenStreetMap's places (pins and rows), so MeshPort's own stand out. */
export const OSM_GREY = '#8a9099'

/** Is this one of OpenStreetMap's places (not a MeshPort shop)? */
export const isOsm = (p: { id: string }) => p.id.startsWith('osm:')

/** One Overpass element → a place, or null if it has no position. */
export function osmToPlace(e: any): NearbyPlace | null {
  const lat = e?.lat ?? e?.center?.lat, lng = e?.lon ?? e?.center?.lon
  const t = e?.tags ?? {}
  const category = AMENITY[t.amenity]
  if (!category || typeof lat !== 'number' || typeof lng !== 'number' || !e.type || e.id == null) return null
  const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ')
  const address = t['addr:full'] || [street, t['addr:suburb'], t['addr:city']].filter(Boolean).join(', ') || null
  const phone = String(t.phone || t['contact:phone'] || '').split(';')[0].trim() || null
  return {
    id: `osm:${e.type}/${e.id}`, name: String(t.name || t['name:en'] || NAME[category]).slice(0, 80), category,
    address, lat, lng, approx: false, phone, main: true, branches: 1, rating: { avg: 0, count: 0 }, paid: false, meters: null,
  }
}

/** The Overpass question for a box (south, west, north, east). */
export function overpassQuery(b: Bounds, amenities: string[]): string {
  const box = [b.south, b.west, b.north, b.east].map(n => n.toFixed(4)).join(',')
  return `[out:json][timeout:15];nwr["amenity"~"^(${amenities.join('|')})$"](${box});out center ${LIMIT};`
}

const cache = new Map<string, { at: number; p: Promise<NearbyPlace[]>; box: Bounds; kinds: string }>()
/** Boxes are rounded outwards to 0.02° so small moves reuse the last answer. */
function roundOut(b: Bounds): Bounds {
  const s = 50
  return { south: Math.floor(b.south * s) / s, west: Math.floor(b.west * s) / s, north: Math.ceil(b.north * s) / s, east: Math.ceil(b.east * s) / s }
}

/** Health places in the view from OpenStreetMap. Empty for a search that isn't about health. */
export async function osmHealthPlaces(view: Bounds, categories: string[] | null | undefined): Promise<NearbyPlace[]> {
  const amenities = osmAmenities(categories)
  if (!amenities.length) return []
  const b = roundOut(clampBounds(view, OSM_MAX_SPAN))
  const key = `${amenities.join(',')}|${b.south},${b.west},${b.north},${b.east}`
  const kinds = amenities.join(',')
  // Zooming in, or a small move inside a box already asked for: the same answer, filtered to the view.
  for (const [k, c] of cache) {
    if (Date.now() - c.at >= KEEP_MS) { cache.delete(k); continue }
    if (c.kinds === kinds && c.box.south <= b.south && c.box.west <= b.west && c.box.north >= b.north && c.box.east >= b.east)
      return c.p.then(list => list.filter(x => x.lat >= b.south && x.lat <= b.north && x.lng >= b.west && x.lng <= b.east))
  }
  const ok = (r: Response) => { if (!r.ok) throw new Error(`OpenStreetMap ${r.status}`); return r.json() }
  const direct = (url: string) => fetch(url, { method: 'POST', body: new URLSearchParams({ data: overpassQuery(b, amenities) }), signal: AbortSignal.timeout?.(20_000) }).then(ok)
  // Our server first (it caches each area for everyone); straight to OpenStreetMap if it can't answer.
  const box = [b.south, b.west, b.north, b.east].map(n => n.toFixed(2)).join(',')
  const ours = () => fetch(`/api/osm-health?b=${box}&k=${amenities.join(',')}`, { signal: AbortSignal.timeout?.(28_000) }).then(ok)
  // Busy free servers come and go: one more go through ours after a short wait.
  const p = ours().catch(() => direct(OVERPASS[0])).catch(() => direct(OVERPASS[1]))
    .catch(() => new Promise(r => setTimeout(r, 2_500)).then(ours))
    .then(j => (Array.isArray(j?.elements) ? j.elements.map(osmToPlace).filter((x: NearbyPlace | null): x is NearbyPlace => !!x) : []))
  cache.set(key, { at: Date.now(), p, box: b, kinds })
  p.catch(() => cache.delete(key))
  return p
}

/** OpenStreetMap places, less any that are a MeshPort shop already (same kind, within 60 m). */
export function withoutMeshPort(osm: NearbyPlace[], ours: NearbyPlace[]): NearbyPlace[] {
  return osm.filter(o => !ours.some(m => m.category === o.category && metersBetween(m, o) < 60))
}
