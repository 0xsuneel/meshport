// The phone's location (7 Dec 2026), with plain help when it can't be had.
// One place for every "Use my location" (Nearby, shop location, Near me), so
// they all say what to do: a browser that blocked the site, the phone's
// Location switched off, or no fix indoors.

export type LatLngAcc = { lat: number; lng: number; accuracy: number }
export type LocationProblem = 'blocked' | 'off' | 'timeout' | 'unsupported'

export class LocationError extends Error {
  constructor(public kind: LocationProblem) { super(locationHelp(kind).title) }
}

/** What went wrong and how to fix it, in plain words. */
export function locationHelp(kind: LocationProblem): { title: string; steps: string[] } {
  switch (kind) {
    case 'blocked': return {
      title: 'Location is blocked for MeshPort on this phone',
      steps: [
        'Tap the icon at the left of the web address (a lock, ⓘ or shield) → Permissions or Site settings → Location → Allow.',
        'Also check phone Settings → Apps → your browser → Permissions → Location → Allow.',
        'Then come back here and tap "Try again".',
      ],
    }
    case 'off': return { title: "Your phone's Location is off", steps: ['Turn on Location from the quick settings (swipe down from the top), then try again.'] }
    case 'timeout': return { title: "Couldn't find you yet", steps: ['Step near a window or outside and try again.'] }
    default: return { title: "This browser can't share location", steps: ['Search for the place instead, or open MeshPort in Chrome.'] }
  }
}

function once(opts: PositionOptions): Promise<GeolocationPosition> {
  return new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, opts))
}

/** The phone's location. A precise fix first; if that's slow (indoors), a rougher one. Rejects with LocationError. */
export async function getMyLocation({ precise = true, maxAgeMs = 0 }: { precise?: boolean; maxAgeMs?: number } = {}): Promise<LatLngAcc> {
  if (typeof navigator === 'undefined' || !('geolocation' in navigator)) throw new LocationError('unsupported')
  const done = (p: GeolocationPosition) => ({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy })
  try {
    return done(await once({ enableHighAccuracy: precise, timeout: precise ? 12_000 : 10_000, maximumAge: maxAgeMs }))
  } catch (e) {
    const code = (e as GeolocationPositionError)?.code
    if (code === 1) throw new LocationError('blocked')
    if (precise) {
      try { return done(await once({ enableHighAccuracy: false, timeout: 10_000, maximumAge: 120_000 })) }
      catch (e2) { if ((e2 as GeolocationPositionError)?.code === 1) throw new LocationError('blocked') }
    }
    throw new LocationError(code === 2 ? 'off' : 'timeout')
  }
}

export const problemOf = (e: unknown): LocationProblem => (e instanceof LocationError ? e.kind : 'timeout')

let rough: Promise<{ lat: number; lng: number } | null> | null = null
/** Roughly where this phone is (city level, from its internet connection) - only to open a map nearby. */
export function roughLocation(): Promise<{ lat: number; lng: number } | null> {
  rough ??= fetch('/api/geo', { cache: 'no-store' })
    .then(r => r.json())
    .then((j: { near?: { lat?: unknown; lng?: unknown } | null }) => {
      const lat = Number(j?.near?.lat), lng = Number(j?.near?.lng)
      return j?.near && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null
    })
    .catch(() => null)
  return rough
}

/** A one-line check of where a "no" comes from, for a screenshot to support: the site's rule, the browser's answer, the browser. */
export async function locationDiagnostics(): Promise<string> {
  const parts: string[] = []
  try {
    const d = document as Document & { featurePolicy?: { allowsFeature(f: string): boolean }; permissionsPolicy?: { allowsFeature(f: string): boolean } }
    const pol = d.permissionsPolicy ?? d.featurePolicy
    parts.push(`site ${pol ? (pol.allowsFeature('geolocation') ? 'allows' : 'blocks') : '?'}`)
  } catch { parts.push('site ?') }
  try {
    const st = await navigator.permissions?.query({ name: 'geolocation' as PermissionName })
    parts.push(`browser ${st?.state ?? '?'}`)
  } catch { parts.push('browser ?') }
  parts.push(window.isSecureContext ? 'secure' : 'not secure')
  if (navigator.serviceWorker?.controller) parts.push('sw')
  const ua = navigator.userAgent
  parts.push(/; wv\)/.test(ua) ? 'in-app webview' : /Chrome\/(\d+)/.test(ua) ? `Chrome ${RegExp.$1}` : /Safari/.test(ua) ? 'Safari' : 'other')
  return parts.join(' · ')
}
