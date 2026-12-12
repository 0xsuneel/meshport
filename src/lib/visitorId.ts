// Device check for rewards (12 Dec 2026).
//
// FingerprintJS (open source, MIT) hashes this browser's settings into a
// visitor ID that usually survives clearing site data and private tabs. The
// app sends it to the server once a day while signed in
// (supabase/migrations/20261212090000_user_devices.sql, note_device), and the
// server keeps only a scrambled copy for 90 days. Rewards use it as ONE soft
// signal: accounts seen on the same device share one weekly USDC prize limit,
// so a person can't farm scratch-card USDC with several accounts on one
// phone. It never blocks a sign-in or a payment - the ID is made in the
// browser, so it can be spoofed, and two people's devices can share one.
//
// The library is loaded on demand (it isn't in the main bundle) and with
// monitoring off, so it sends nothing anywhere itself.

type Agent = { get: () => Promise<{ visitorId: string }> }

let agent: Promise<Agent> | null = null

function loadAgent(): Promise<Agent> {
  if (!agent) {
    agent = import('@fingerprintjs/fingerprintjs')
      .then(m => m.default.load({ monitoring: false }))
      .catch(err => { agent = null; throw err })
  }
  return agent
}

const VISITOR_ID = /^[0-9a-f]{32}$/

/** This browser's visitor ID, or null when it can't be made (old browser, server render). */
export async function getVisitorId(): Promise<string | null> {
  if (typeof window === 'undefined') return null
  try {
    const { visitorId } = await (await loadAgent()).get()
    return VISITOR_ID.test(visitorId) ? visitorId : null
  } catch {
    return null
  }
}

const DAY_MS = 24 * 60 * 60 * 1000
const stampKey = (userId: string) => `meshport:device-noted:${userId}`

/**
 * Tells the server this account is used on this device, at most once a day
 * per account. Quiet on every failure (it is retried on the next app open):
 * nothing in the app waits on it.
 */
export async function noteDevice(userId: string, now: number = Date.now()): Promise<boolean> {
  if (!userId) return false
  try {
    const last = Number(localStorage.getItem(stampKey(userId)) || 0)
    if (last && now - last < DAY_MS) return false
  } catch { /* storage blocked: still send */ }
  const visitorId = await getVisitorId()
  if (!visitorId) return false
  try {
    const { supabase } = await import('./supabase')
    const { error } = await supabase.rpc('note_device', { p_visitor: visitorId })
    if (error) return false
    try { localStorage.setItem(stampKey(userId), String(now)) } catch { /* fine */ }
    return true
  } catch {
    return false
  }
}
