// api/_lib/geo.ts - which country a request comes from (6 Dec 2026).
// Served by api/profile.ts (/api/geo rewrites to /api/profile?view=geo) -
// Vercel's 12-function limit.
//
// GET  /api/geo   → { country: 'IN' | null, near: { lat, lng } | null }
//   Vercel's IP country for this request. Prefills the country picker.
//   `near` (7 Dec): the connection's rough spot, rounded to ~10 km - only so a
//   map can open near the person when the phone won't share its location.
// POST /api/geo   (Authorization: Bearer <Supabase session>)
//   → { country } and records it as the person's sign-in country
//   (user_country.ip_country, via record_ip_country - service role only), so
//   the app itself can never write it. Later, features a country switches off
//   follow the stricter of this and the country the person chose.
//
// Nothing else is returned, and nothing but the POST's country is kept: no IP address.
import type { VercelRequest, VercelResponse } from '@vercel/node'

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '').trim()

/** The request's country (ISO 3166-1 alpha-2), or null - 'XX' / 'T1' (Tor) are unknown. */
export function requestCountry(header: string | string[] | undefined): string | null {
  const v = String(Array.isArray(header) ? header[0] : header ?? '').trim().toUpperCase()
  return /^[A-Z]{2}$/.test(v) && v !== 'XX' ? v : null
}

async function authUid(token: string): Promise<string | null> {
  if (!token || !SUPABASE_URL || !SERVICE_KEY) return null
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${token}` } }).catch(() => null)
  if (!r?.ok) return null
  const u = await r.json().catch(() => null) as { id?: string } | null
  return u?.id ?? null
}

/** The request's rough position (Vercel's IP lat/lng), rounded to 0.1° (~10 km), or null. */
export function requestNear(lat: string | string[] | undefined, lng: string | string[] | undefined): { lat: number; lng: number } | null {
  const one = (v: string | string[] | undefined) => Number(String(Array.isArray(v) ? v[0] : v ?? '').trim() || NaN)
  const a = one(lat), b = one(lng)
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180) return null
  return { lat: Math.round(a * 10) / 10, lng: Math.round(b * 10) / 10 }
}

export async function handleGeo(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'private, no-store')
  const country = requestCountry(req.headers['x-vercel-ip-country'])
  if (req.method === 'GET') return res.status(200).json({ country, near: requestNear(req.headers['x-vercel-ip-latitude'], req.headers['x-vercel-ip-longitude']) })
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' })

  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '')
  const uid = await authUid(token)
  if (!uid) return res.status(401).json({ error: 'not signed in' })
  if (country) {
    await fetch(`${SUPABASE_URL}/rest/v1/rpc/record_ip_country`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_auth_uid: uid, p_country: country }),
    }).catch(() => null)
  }
  return res.status(200).json({ country })
}
