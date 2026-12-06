// Shop page extras (6 Dec 2026): rating and reviews, offers & notices, and the
// shop's location - what customers see about a business beyond shop_info.
import { supabase } from '@/lib/supabase'

const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }
const clean = (u: string) => u.trim().replace(/^@/, '').replace(/\.arc$/i, '').toLowerCase()

export type ShopLocation = { lat: number; lng: number; approx: boolean }
export type OfferKind = 'offer' | 'notice' | 'wish'
export type ShopOfferPublic = { id: string; kind: OfferKind; text: string; endsAt: string | null }
/** One outlet (store) of the business, as its own location setting allows (7 Dec). */
export type ShopOutlet = { id: string; name: string | null; main: boolean; address: string | null; location: ShopLocation | null }
export type ShopExtras = { rating: { avg: number; count: number }; offers: ShopOfferPublic[]; location: ShopLocation | null; address: string | null; outlets: ShopOutlet[] }

const locOf = (l: any): ShopLocation | null =>
  l && Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lng)) ? { lat: Number(l.lat), lng: Number(l.lng), approx: !!l.approx } : null

const extrasCache = new Map<string, { at: number; v: ShopExtras | null }>()

/** Public: rating, active offers and location of a shop (anyone with its link). */
export async function getShopExtras(username: string, store?: string | null): Promise<ShopExtras | null> {
  const key = `${clean(username)}|${store ?? ''}`
  const hit = extrasCache.get(key)
  if (hit && Date.now() - hit.at < 60_000) return hit.v
  const { data, error } = await supabase.rpc('shop_extras', { p_username: clean(username), p_store: store || null })
  fail(error)
  const r = data as any
  const v: ShopExtras | null = r ? {
    rating: { avg: Number(r.rating?.avg) || 0, count: Number(r.rating?.count) || 0 },
    offers: Array.isArray(r.offers) ? r.offers.map((o: any) => ({ id: o.id, kind: o.kind, text: o.text, endsAt: o.endsAt ?? null })) : [],
    location: locOf(r.location),
    address: r.address ?? null,
    outlets: Array.isArray(r.outlets) ? r.outlets.filter((o: any) => o?.id).map((o: any) => ({
      id: String(o.id), name: o.name ?? null, main: !!o.main, address: o.address ?? null, location: locOf(o.location),
    })) : [],
  } : null
  extrasCache.set(key, { at: Date.now(), v })
  return v
}
export const forgetShopExtras = () => extrasCache.clear()

// ── Reviews ─────────────────────────────────────────────────────────────
export type ShopReview = { id: string; username: string; stars: number; comment: string | null; reply: string | null; repliedAt: string | null; at: string }
export type OwnerReview = ShopReview & { reported: boolean; hidden: boolean }
export type MyReview = { canReview: boolean; review: { stars: number; comment: string | null; reply: string | null; at: string } | null }

export async function listShopReviews(username: string, limit = 20, offset = 0): Promise<ShopReview[]> {
  const { data, error } = await supabase.rpc('shop_reviews_public', { p_username: clean(username), p_limit: limit, p_offset: offset })
  fail(error)
  return ((data ?? []) as any[]).map(r => ({ id: r.id, username: r.username, stars: Number(r.stars), comment: r.comment ?? null, reply: r.reply ?? null, repliedAt: r.replied_at ?? null, at: r.at }))
}

export async function getMyShopReview(username: string): Promise<MyReview> {
  const { data, error } = await supabase.rpc('my_shop_review', { p_username: clean(username) })
  fail(error)
  const r = (data ?? {}) as any
  return { canReview: !!r.canReview, review: r.review ? { stars: Number(r.review.stars), comment: r.review.comment ?? null, reply: r.review.reply ?? null, at: r.review.at } : null }
}

export async function submitShopReview(username: string, stars: number, comment: string): Promise<void> {
  const { error } = await supabase.rpc('submit_shop_review', { p_username: clean(username), p_stars: stars, p_comment: comment.trim() || null })
  fail(error); forgetShopExtras()
}

export async function deleteMyShopReview(username: string): Promise<void> {
  const { error } = await supabase.rpc('delete_my_shop_review', { p_username: clean(username) })
  fail(error); forgetShopExtras()
}

export async function listMyBusinessReviews(): Promise<OwnerReview[]> {
  const { data, error } = await supabase.rpc('my_business_reviews')
  fail(error)
  return ((data ?? []) as any[]).map(r => ({ id: r.id, username: r.username, stars: Number(r.stars), comment: r.comment ?? null, reply: r.reply ?? null,
    repliedAt: r.replied_at ?? null, at: r.at, reported: !!r.reported, hidden: !!r.hidden }))
}

export async function replyToReview(id: string, reply: string): Promise<void> {
  const { error } = await supabase.rpc('reply_shop_review', { p_id: id, p_reply: reply.trim() || null })
  fail(error)
}

export async function reportReview(id: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc('report_shop_review', { p_id: id, p_reason: reason.trim() || null })
  fail(error)
}

/** 4.25 → "4.3"; a count of stars per level for the bars. */
export function ratingText(avg: number): string { return avg.toFixed(1) }
export function starsBreakdown(reviews: { stars: number }[]): number[] {
  const out = [0, 0, 0, 0, 0]
  for (const r of reviews) if (r.stars >= 1 && r.stars <= 5) out[5 - r.stars]++
  return out
}

// ── Offers & notices (owner) ────────────────────────────────────────────
export type ShopOffer = { id: string; kind: OfferKind; text: string; storeId: string | null; startsAt: string; endsAt: string | null; paused: boolean; createdAt: string }
const mapOffer = (r: any): ShopOffer => ({ id: r.id, kind: r.kind, text: r.text, storeId: r.store_id ?? null, startsAt: r.starts_at, endsAt: r.ends_at ?? null, paused: !!r.paused, createdAt: r.created_at })

export async function listMyOffers(): Promise<ShopOffer[]> {
  const { data, error } = await supabase.from('shop_offers').select('*').order('created_at', { ascending: false }).limit(200)
  fail(error)
  return (data ?? []).map(mapOffer)
}

export async function saveOffer(o: { id?: string; kind: OfferKind; text: string; storeId: string | null; startsAt: string; endsAt: string | null }): Promise<ShopOffer> {
  const text = o.text.trim()
  if (text.length < 2) throw new Error('Write the message')
  if (o.endsAt && Date.parse(o.endsAt) <= Date.parse(o.startsAt)) throw new Error('The end date must be after the start')
  const row = { kind: o.kind, text: text.slice(0, 140), store_id: o.storeId, starts_at: o.startsAt, ends_at: o.endsAt }
  const q = o.id ? supabase.from('shop_offers').update(row).eq('id', o.id) : supabase.from('shop_offers').insert(row)
  const { data, error } = await q.select('*').single()
  fail(error); forgetShopExtras()
  return mapOffer(data)
}

export async function setOfferPaused(id: string, paused: boolean): Promise<void> {
  const { error } = await supabase.from('shop_offers').update({ paused }).eq('id', id)
  fail(error); forgetShopExtras()
}

export async function deleteOffer(id: string): Promise<void> {
  const { error } = await supabase.from('shop_offers').delete().eq('id', id)
  fail(error); forgetShopExtras()
}

export type OfferState = 'live' | 'scheduled' | 'ended' | 'paused'
export function offerState(o: Pick<ShopOffer, 'paused' | 'startsAt' | 'endsAt'>, now = Date.now()): OfferState {
  if (o.endsAt && Date.parse(o.endsAt) <= now) return 'ended'
  if (o.paused) return 'paused'
  if (Date.parse(o.startsAt) > now) return 'scheduled'
  return 'live'
}

// ── Store location (owner) ──────────────────────────────────────────────
export type LocationVisibility = 'exact' | 'area' | 'hidden'
export async function saveStoreLocation(storeId: string, loc: { lat: number; lng: number } | null, visibility: LocationVisibility, showInNearby = true): Promise<void> {
  const { error } = await supabase.from('business_stores')
    .update({ lat: loc ? Math.round(loc.lat * 1e6) / 1e6 : null, lng: loc ? Math.round(loc.lng * 1e6) / 1e6 : null, location_visibility: visibility, show_in_nearby: showInNearby })
    .eq('id', storeId)
  fail(error); forgetShopExtras()
}

/** A place found on the map: a short address for customers, the full one, and the point. */
export type FoundPlace = { label: string; full: string; lat: number; lng: number }

/** "12 MG Road, Shivajinagar, Pune 411005" from OpenStreetMap's address parts (falls back to the full name, shortened). */
export function shortAddress(a: Record<string, string> | null | undefined, full = ''): string {
  if (a) {
    const street = [a.house_number, a.road ?? a.pedestrian ?? a.street].filter(Boolean).join(' ')
    const near = a.neighbourhood ?? a.suburb ?? a.quarter ?? a.city_district ?? a.hamlet
    const town = a.city ?? a.town ?? a.village ?? a.municipality ?? a.county
    const place = a.shop ?? a.amenity ?? a.building ?? a.office
    const parts = [place, street, near, [town, a.postcode].filter(Boolean).join(' ')].map(x => (x ?? '').trim()).filter(Boolean)
    const uniq = parts.filter((x, i) => parts.findIndex(y => y.toLowerCase() === x.toLowerCase()) === i)
    if (uniq.length >= 2) return uniq.join(', ')
  }
  return full.split(',').map(x => x.trim()).filter(Boolean).slice(0, 4).join(', ')
}

const NOMINATIM = 'https://nominatim.openstreetmap.org'
const lang = () => (typeof navigator !== 'undefined' && navigator.language) || 'en'

/** Address search (OpenStreetMap) - only when the owner taps Search. Real places only: the owner picks one. */
export async function searchPlaces(q: string, near?: { lat: number; lng: number } | null): Promise<FoundPlace[]> {
  const query = q.trim()
  if (query.length < 3) return []
  // Near the owner first, when we know where they are (a ~50 km box, not a limit).
  const box = near ? `&viewbox=${near.lng - 0.5},${near.lat + 0.5},${near.lng + 0.5},${near.lat - 0.5}` : ''
  const url = `${NOMINATIM}/search?format=jsonv2&addressdetails=1&limit=6${box}&q=${encodeURIComponent(query)}`
  const res = await fetch(url, { headers: { 'Accept-Language': lang() } })
  if (!res.ok) throw new Error('Search is busy - try again in a moment')
  const rows = await res.json() as any[]
  return rows.map(r => ({ label: shortAddress(r.address, String(r.display_name ?? '')), full: String(r.display_name ?? ''), lat: Number(r.lat), lng: Number(r.lon) }))
    .filter(r => Number.isFinite(r.lat) && Number.isFinite(r.lng))
}

/** The address at a point (the pin) - so the address always matches where the pin is. Null when not found. */
export async function addressAt(p: { lat: number; lng: number }): Promise<FoundPlace | null> {
  const url = `${NOMINATIM}/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${p.lat.toFixed(6)}&lon=${p.lng.toFixed(6)}`
  const res = await fetch(url, { headers: { 'Accept-Language': lang() } })
  if (!res.ok) return null
  const r = await res.json() as any
  if (!r || r.error) return null
  return { label: shortAddress(r.address, String(r.display_name ?? '')), full: String(r.display_name ?? ''), lat: p.lat, lng: p.lng }
}

/** Google / Apple maps links for Directions. */
export function directionsUrl(loc: { lat: number; lng: number }, label?: string): string {
  const ios = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/.test(navigator.userAgent)
  return ios ? `https://maps.apple.com/?daddr=${loc.lat},${loc.lng}${label ? `&q=${encodeURIComponent(label)}` : ''}`
    : `https://www.google.com/maps/dir/?api=1&destination=${loc.lat},${loc.lng}`
}

/** Straight-line metres between two points. */
export function metersBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6_371_000, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Outlets with their distance from `me` (when known), nearest first; ones without a location keep their order, last. */
export function outletsByDistance(list: ShopOutlet[], me: { lat: number; lng: number } | null): (ShopOutlet & { meters: number | null })[] {
  const withM = list.map((o, i) => ({ ...o, meters: me && o.location ? metersBetween(me, o.location) : null, i }))
  if (me) withM.sort((a, b) => (a.meters ?? Infinity) - (b.meters ?? Infinity) || a.i - b.i)
  return withM.map(({ i: _i, ...o }) => o)
}

/** "350 m" / "1.2 km". */
export function distanceText(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 10_000 ? 0 : 1)} km` : `${Math.round(m)} m`
}
export const NOT_AT_SHOP_M = 200
