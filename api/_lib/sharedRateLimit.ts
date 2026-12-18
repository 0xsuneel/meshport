// Rate limits shared by every serverless instance (5 Dec 2026).
//
// The relayers counted requests in each instance's own memory, so N warm
// instances allowed N times the limit and a cold start reset it. This asks
// public.rate_limit_hit (supabase/migrations/20261205120000_*) to count the
// request in one place for all instances.
//
// Returns true (allowed) / false (over the limit), or null when the shared
// counter can't be reached in time or isn't configured. Callers keep their
// in-memory check first and use it alone on null, so a database hiccup never
// blocks a payment.

const SUPABASE_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '').trim()
const TIMEOUT_MS = 1500

export async function sharedAllow(key: string, max: number, windowSeconds: number, n = 1, timeoutMs = TIMEOUT_MS): Promise<boolean | null> {
  if (!SUPABASE_URL || !SERVICE_KEY) return null
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/rate_limit_hit`, {
      method: 'POST',
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: key, p_max: max, p_window_seconds: windowSeconds, p_n: n }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!r.ok) return null
    const v = await r.json()
    return typeof v === 'boolean' ? v : null
  } catch {
    return null
  }
}

/** The in-memory verdict, confirmed by the shared counter when it answers. */
export async function allowEverywhere(local: boolean, key: string, max: number, windowSeconds: number, n = 1): Promise<boolean> {
  if (!local) return false
  return (await sharedAllow(key, max, windowSeconds, n)) ?? true
}
