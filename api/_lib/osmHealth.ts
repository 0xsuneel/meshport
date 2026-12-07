// api/_lib/osmHealth.ts - hospitals, pharmacies and doctors from OpenStreetMap (7 Dec 2026).
// Served by api/profile.ts (/api/osm-health rewrites to /api/profile?view=osm) -
// Vercel's 12-function limit.
//
// GET /api/osm-health?b=<south>,<west>,<north>,<east>&k=hospital,pharmacy
//   → { elements: [{ type, id, lat, lon, tags }] }
//
// The app's Nearby asks here first (phones calling OpenStreetMap's free
// servers directly were refused or timed out on some networks). Only a small
// box and the five health kinds are accepted, and the query is built here -
// this is not an open relay. Answers are cached on Vercel's edge for a day,
// so a busy area asks OpenStreetMap once for everybody.
import type { VercelRequest, VercelResponse } from '@vercel/node'

const SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]
export const OSM_KINDS = ['hospital', 'pharmacy', 'clinic', 'doctors', 'dentist'] as const
const MAX_SPAN = 0.36
const KEEP_TAGS = ['amenity', 'name', 'name:en', 'addr:full', 'addr:housenumber', 'addr:street', 'addr:suburb', 'addr:city', 'phone', 'contact:phone']

/** The box and kinds asked for, or null if they aren't acceptable. */
export function parseOsmAsk(b: unknown, k: unknown): { box: [number, number, number, number]; kinds: string[] } | null {
  const nums = String(Array.isArray(b) ? b[0] : b ?? '').split(',').map(Number)
  if (nums.length !== 4 || nums.some(n => !Number.isFinite(n))) return null
  const [s, w, n, e] = nums
  if (s < -90 || n > 90 || w < -180 || e > 180 || n <= s || e <= w || n - s > MAX_SPAN || e - w > MAX_SPAN) return null
  const kinds = [...new Set(String(Array.isArray(k) ? k[0] : k ?? '').split(',').filter(x => (OSM_KINDS as readonly string[]).includes(x)))]
  if (!kinds.length) return null
  return { box: [s, w, n, e], kinds }
}

export function osmQuery(box: [number, number, number, number], kinds: string[]): string {
  return `[out:json][timeout:20];nwr["amenity"~"^(${kinds.join('|')})$"](${box.map(x => x.toFixed(4)).join(',')});out center 150;`
}

/** Only what the app shows: position and a few tags. */
export function slim(elements: unknown): { type: string; id: number; lat: number; lon: number; tags: Record<string, string> }[] {
  if (!Array.isArray(elements)) return []
  return elements.flatMap((e: any) => {
    const lat = e?.lat ?? e?.center?.lat, lon = e?.lon ?? e?.center?.lon
    if (typeof lat !== 'number' || typeof lon !== 'number' || typeof e?.type !== 'string' || typeof e?.id !== 'number') return []
    const tags: Record<string, string> = {}
    for (const t of KEEP_TAGS) if (typeof e.tags?.[t] === 'string') tags[t] = e.tags[t].slice(0, 200)
    return [{ type: e.type, id: e.id, lat, lon, tags }]
  })
}

/** The first promise that succeeds; fails only when all fail. */
export function firstOk<T>(ps: Promise<T>[]): Promise<T> {
  return new Promise((resolve, reject) => {
    let left = ps.length
    if (!left) reject(new Error('none'))
    ps.forEach(p => p.then(resolve, () => { if (--left === 0) reject(new Error('all failed')) }))
  })
}

// Nominatim (OpenStreetMap's place search) - the steadier fallback when the
// Overpass servers are busy. One search per kind ("pharmacy" finds every
// amenity=pharmacy in the box), a second apart as its usage policy asks.
const NOMINATIM = 'https://nominatim.openstreetmap.org/search'
const PHRASE: Record<string, string> = { hospital: 'hospital', pharmacy: 'pharmacy', clinic: 'clinic', doctors: 'doctor', dentist: 'dentist' }
const UA = 'MeshPort/1.0 (+https://meshport.xyz)'

/** A Nominatim result → the same shape as an Overpass element, or null if it isn't one of the kinds. */
export function fromNominatim(r: any, kinds: string[]): { type: string; id: number; lat: number; lon: number; tags: Record<string, string> } | null {
  const lat = Number(r?.lat), lon = Number(r?.lon)
  if ((r?.category ?? r?.class) !== 'amenity' || !kinds.includes(r?.type) || !Number.isFinite(lat) || !Number.isFinite(lon) || typeof r?.osm_type !== 'string' || r?.osm_id == null) return null
  const a = r.address ?? {}, x = r.extratags ?? {}
  const tags: Record<string, string> = { amenity: r.type }
  const put = (k: string, v: unknown) => { if (typeof v === 'string' && v.trim()) tags[k] = v.trim().slice(0, 200) }
  put('name', r.name || r.namedetails?.name)
  put('addr:housenumber', a.house_number); put('addr:street', a.road); put('addr:suburb', a.suburb || a.neighbourhood)
  put('addr:city', a.city || a.town || a.village); put('phone', x.phone || x['contact:phone'])
  return { type: r.osm_type, id: Number(r.osm_id), lat, lon, tags }
}

async function viaNominatim(box: [number, number, number, number], kinds: string[], stop: AbortSignal) {
  const [s, w, n, e] = box
  const phrases = [...new Set(kinds.map(k => PHRASE[k]))]
  const out = new Map<string, NonNullable<ReturnType<typeof fromNominatim>>>()
  let ok = 0
  for (const [i, q] of phrases.entries()) {
    if (stop.aborted) throw new Error('not needed')
    if (i) await new Promise(r => setTimeout(r, 1_100))
    const u = `${NOMINATIM}?${new URLSearchParams({ q, format: 'jsonv2', viewbox: `${w},${n},${e},${s}`, bounded: '1', limit: '50', addressdetails: '1', extratags: '1' })}`
    const r = await fetch(u, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'en' }, signal: AbortSignal.any([stop, AbortSignal.timeout(6_000)]) }).catch(() => null)
    if (!r?.ok) continue
    ok++
    for (const x of (await r.json().catch(() => [])) as unknown[]) { const el = fromNominatim(x, kinds); if (el) out.set(`${el.type}/${el.id}`, el) }
  }
  if (!ok) throw new Error('nominatim failed')
  return [...out.values()]
}

export async function handleOsmHealth(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method not allowed' })
  const ask = parseOsmAsk(req.query.b, req.query.k)
  if (!ask) { res.setHeader('Cache-Control', 'public, max-age=3600'); return res.status(400).json({ error: 'bad box or kinds' }) }
  const data = new URLSearchParams({ data: osmQuery(ask.box, ask.kinds) }).toString()
  // The main server first; if it hasn't answered in 4 s, a mirror too, then the third at 8 s.
  // The first good answer wins and the rest are stopped.
  const tried: string[] = []
  const stop = new AbortController()
  const one = async (url: string, delay: number): Promise<unknown> => {
    if (delay) await new Promise(r => setTimeout(r, delay))
    if (stop.signal.aborted) throw new Error('not needed')
    const host = new URL(url).host
    try {
      const r = await fetch(url, {
        method: 'POST', body: data,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(20_000 - delay)]),
      })
      if (!r.ok) throw new Error(`${r.status} ${(await r.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`)
      const j = await r.json() as { elements?: unknown; remark?: unknown }
      if (!Array.isArray(j?.elements)) throw new Error('no elements')
      // A busy server can answer 200 with nothing and a note saying it gave up - not a real "none here".
      if (!j.elements.length && /error|timed out|out of memory/i.test(String(j.remark ?? ''))) throw new Error(`gave up: ${String(j.remark).slice(0, 120)}`)
      return j.elements
    } catch (e) { tried.push(`${host} ${e instanceof Error ? e.message : 'failed'}`.slice(0, 200)); throw e }
  }
  try {
    // ?src=search: Nominatim only (to check it works).
    const search = () => new Promise(r => setTimeout(r, req.query.src === 'search' ? 0 : 9_000))
      .then(() => viaNominatim(ask.box, ask.kinds, stop.signal))
      .catch(e => { tried.push(`nominatim ${e instanceof Error ? e.message : 'failed'}`); throw e })
    const elements = await firstOk(req.query.src === 'search' ? [search()] : [...SERVERS.map((u, i) => one(u, i * 4_000)), search()])
    stop.abort()
    res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=86400, stale-while-revalidate=604800')
    return res.status(200).json({ elements: slim(elements) })
  } catch { /* all failed */ }
  res.setHeader('Cache-Control', 'no-store')
  return res.status(502).json({ error: 'OpenStreetMap could not be reached', tried })
}
