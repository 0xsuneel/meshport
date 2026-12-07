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

export async function handleOsmHealth(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method not allowed' })
  const ask = parseOsmAsk(req.query.b, req.query.k)
  if (!ask) { res.setHeader('Cache-Control', 'public, max-age=3600'); return res.status(400).json({ error: 'bad box or kinds' }) }
  const data = new URLSearchParams({ data: osmQuery(ask.box, ask.kinds) }).toString()
  const started = Date.now()
  const tried: string[] = []
  for (const url of SERVERS) {
    const left = 24_000 - (Date.now() - started)
    if (left < 2_000) break
    try {
      const r = await fetch(url, {
        method: 'POST', body: data,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'MeshPort/1.0 (+https://meshport.xyz)', Accept: 'application/json' },
        signal: AbortSignal.timeout(Math.min(left, 15_000)),
      })
      if (!r.ok) { tried.push(`${new URL(url).host} ${r.status} ${(await r.text().catch(() => '')).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`); continue }
      const j = await r.json() as { elements?: unknown }
      res.setHeader('Cache-Control', 'public, max-age=600, s-maxage=86400, stale-while-revalidate=604800')
      return res.status(200).json({ elements: slim(j.elements) })
    } catch (e) { tried.push(`${new URL(url).host} ${e instanceof Error ? e.name + ': ' + e.message : 'failed'}`.slice(0, 200)) }
  }
  res.setHeader('Cache-Control', 'no-store')
  return res.status(502).json({ error: 'OpenStreetMap could not be reached', tried })
}
