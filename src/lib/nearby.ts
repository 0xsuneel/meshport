// Nearby (7 Dec 2026): MeshPort shops on a map - by category, nearest first.
// Public data only (name, category, address, pin, rating, contact): never a
// username or wallet. The customer's own location stays on their phone - it
// is only sent as the map's centre to sort results, and never saved.
import { supabase } from '@/lib/supabase'
import { MAIN_CATEGORIES, searchCategories, mainCategory, type MainCategoryId } from '@/lib/businessCategories'
import { metersBetween } from '@/lib/shopExtras'

export type LatLng = { lat: number; lng: number }
export type Bounds = { south: number; west: number; north: number; east: number }
export type NearbyPlace = {
  id: string
  name: string
  category: string
  address: string | null
  lat: number
  lng: number
  approx: boolean
  phone: string | null
  main: boolean
  branches: number
  rating: { avg: number; count: number }
  paid: boolean
  meters: number | null
  lastPaid?: string | null
}

const num = (v: unknown) => (typeof v === 'number' ? v : v == null || v === '' ? NaN : Number(v))
export function toPlace(r: any): NearbyPlace | null {
  if (!r?.id || !Number.isFinite(num(r.lat)) || !Number.isFinite(num(r.lng))) return null
  return {
    id: String(r.id), name: String(r.name ?? 'Shop'), category: String(r.category ?? 'shop.general'),
    address: r.address ?? null, lat: num(r.lat), lng: num(r.lng), approx: !!r.approx, phone: r.phone ?? null,
    main: !!r.main, branches: Number(r.branches) || 1,
    rating: { avg: Number(r.rating?.avg) || 0, count: Number(r.rating?.count) || 0 },
    paid: !!r.paid, meters: r.meters == null ? null : Number(r.meters), lastPaid: r.lastPaid ?? null,
  }
}
const places = (data: unknown): NearbyPlace[] => (Array.isArray(data) ? data.map(toPlace).filter((p): p is NearbyPlace => !!p) : [])
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }

/** The server takes a box up to 2 degrees wide; a wider view is cut down around its centre. */
export function clampBounds(b: Bounds, max = 1.9): Bounds {
  const cLat = (b.south + b.north) / 2, cLng = (b.west + b.east) / 2
  const hLat = Math.min((b.north - b.south) / 2, max / 2), hLng = Math.min((b.east - b.west) / 2, max / 2)
  return { south: cLat - hLat, north: cLat + hLat, west: cLng - hLng, east: cLng + hLng }
}

/** Places in the map's view, nearest to `from` (the customer, else the view's centre) first. */
export async function nearbyPlaces(b: Bounds, from: LatLng | null, filter: { categories?: string[] | null; query?: string | null } = {}): Promise<NearbyPlace[]> {
  const c = clampBounds(b)
  const { data, error } = await supabase.rpc('nearby_places', {
    p_south: c.south, p_west: c.west, p_north: c.north, p_east: c.east,
    p_lat: from?.lat ?? null, p_lng: from?.lng ?? null,
    p_categories: filter.categories?.length ? filter.categories : null, p_query: filter.query?.trim() || null, p_limit: 120,
  })
  fail(error)
  return places(data)
}

/** A place and its other branches (the place first). */
export async function nearbyPlace(id: string): Promise<NearbyPlace[]> {
  const { data, error } = await supabase.rpc('nearby_place', { p_store: id })
  fail(error)
  return places(data)
}

/** Shops the signed-in customer has paid that are on the map, newest first. */
export async function paidPlaces(): Promise<NearbyPlace[]> {
  const { data, error } = await supabase.rpc('nearby_paid_places')
  fail(error)
  return places(data)
}

// ── Search & chips ──────────────────────────────────────────────────────────
export type Chip = { id: string; label: string; icon: string; categories: string[]; emergency?: boolean; /** "hospital" in "See every hospital near you". */ one?: string }
/** The quick chips over the map: help first, then everyday places, then every main category. */
export const CHIPS: Chip[] = [
  { id: 'hospital', label: 'Hospitals', icon: 'Building2', categories: ['health.hospital'], emergency: true, one: 'hospital' },
  { id: 'pharmacy', label: 'Pharmacies', icon: 'Pill', categories: ['health.pharmacy'], emergency: true, one: 'pharmacy' },
  { id: 'doctor', label: 'Doctors', icon: 'Stethoscope', categories: ['health.clinic', 'health.dentist'], emergency: true, one: 'doctor' },
  { id: 'food', label: 'Food', icon: 'UtensilsCrossed', categories: ['food'] },
  { id: 'grocery', label: 'Grocery', icon: 'ShoppingCart', categories: ['shop.grocery', 'shop.convenience', 'shop.general'] },
  ...MAIN_CATEGORIES.filter(m => m.id !== 'food').map(m => ({ id: m.id, label: m.label, icon: m.icon, categories: [m.id] })),
]

/** What a typed search looks for: the categories its words name, plus shop names. */
export function searchFilter(q: string): { categories: string[]; query: string } {
  const t = q.trim()
  const mains = MAIN_CATEGORIES.filter(m => m.label.toLowerCase().includes(t.toLowerCase())).map(m => m.id as string)
  const subs = searchCategories(t).map(s => s.id)
  return { categories: t ? [...new Set([...mains, ...subs])].slice(0, 40) : [], query: t }
}

/** Is this search about health (hospitals, pharmacies, doctors)? Then offer every one nearby in the maps app too. */
export function isHealthSearch(categories: string[]): boolean {
  return categories.length > 0 && categories.every(c => c === 'health' || c.startsWith('health.'))
}

/** Opens the phone's maps app searching around a point - places that aren't on MeshPort too. */
export function mapsSearchUrl(what: string, at: LatLng | null): string {
  const ios = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent)
  if (ios) return `https://maps.apple.com/?q=${encodeURIComponent(what)}${at ? `&sll=${at.lat},${at.lng}` : ''}`
  return `https://www.google.com/maps/search/${encodeURIComponent(what)}${at ? `/@${at.lat},${at.lng},14z` : ''}`
}

// ── Pins ────────────────────────────────────────────────────────────────────
const PIN: Partial<Record<MainCategoryId, string>> & { default: string } = {
  health: '#d9483b', food: '#c77a12', shop: '#1f7a5c', beauty: '#9b4fb8', edu: '#2f6fd6', travel: '#0f8fa0',
  transport: '#4a5a8a', vehicles: '#5a6470', default: '#1f5c52',
}
/** A place's pin colour - red for health, so help stands out. */
export const pinColor = (category: string): string => PIN[(mainCategory(category)?.id ?? 'default') as keyof typeof PIN] ?? PIN.default

/** "About 11 min walk · 4 min by road" from straight-line metres (roads add about a third). */
export function travelText(m: number): string {
  const road = m * 1.35
  const walk = Math.max(1, Math.round(road / 80)) // ~4.8 km/h
  const drive = Math.max(1, Math.round(road / 400)) // ~24 km/h in town
  return walk > 90 ? `About ${drive} min by road` : `About ${walk} min walk · ${drive} min by road`
}

/** Places sorted by distance from `me`, with metres filled in. */
export function withDistance(list: NearbyPlace[], me: LatLng | null): NearbyPlace[] {
  if (!me) return list
  return list.map(p => ({ ...p, meters: metersBetween(me, p) })).sort((a, b) => (a.meters ?? 0) - (b.meters ?? 0))
}

/** Pins too close together on screen share one bubble ("12"). `px` turns a place into screen pixels. */
export function cluster<T extends LatLng>(list: T[], px: (p: T) => { x: number; y: number }, cell = 52): { items: T[]; at: LatLng }[] {
  const groups = new Map<string, T[]>()
  for (const p of list) {
    const s = px(p)
    const k = `${Math.floor(s.x / cell)}:${Math.floor(s.y / cell)}`
    const g = groups.get(k); if (g) g.push(p); else groups.set(k, [p])
  }
  return [...groups.values()].map(items => ({
    items,
    at: { lat: items.reduce((a, p) => a + p.lat, 0) / items.length, lng: items.reduce((a, p) => a + p.lng, 0) / items.length },
  }))
}

const LAST_KEY = 'mp_nearby_last'
/** Where the map was last opened (this device only), so it can open there before the location comes in. */
export function lastCenter(): LatLng | null {
  try { const v = JSON.parse(localStorage.getItem(LAST_KEY) || 'null'); return v && Number.isFinite(v.lat) && Number.isFinite(v.lng) ? v : null } catch { return null }
}
export function saveLastCenter(c: LatLng) {
  try { localStorage.setItem(LAST_KEY, JSON.stringify({ lat: Math.round(c.lat * 100) / 100, lng: Math.round(c.lng * 100) / 100 })) } catch { /* private mode */ }
}
