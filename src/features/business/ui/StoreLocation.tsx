/**
 * StoreLocationField - Stores → Edit store → Shop location (6 Dec 2026).
 * The owner sets a pin (current location, an address search, or by dragging),
 * and picks what customers see: the exact spot, only the area (~500 m), or
 * nothing. Staff marking present far from the pin is flagged "Not at shop".
 */
import React, { Suspense, lazy, useState } from 'react'
import { Crosshair, Loader2, MapPin, Search, X } from 'lucide-react'
import { searchPlaces, type LocationVisibility } from '@/lib/shopExtras'

const ShopMap = lazy(() => import('@/components/map/ShopMap'))

export type StoreLocationValue = { pin: { lat: number; lng: number } | null; visibility: LocationVisibility
  /** Listed on the Nearby map (7 Dec); on by default. */
  nearby?: boolean }

const VIS: { id: LocationVisibility; label: string; hint: string }[] = [
  { id: 'exact', label: 'Exact spot', hint: 'Customers see the pin and get directions' },
  { id: 'area', label: 'Area only', hint: 'A circle about 500 m wide - for a home business' },
  { id: 'hidden', label: 'Hidden', hint: 'Only you and staff check-in use it' },
]

export function StoreLocationField({ value, onChange }: { value: StoreLocationValue; onChange: (v: StoreLocationValue) => void }) {
  const [locating, setLocating] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [results, setResults] = useState<{ label: string; lat: number; lng: number }[] | null>(null)
  const [searching, setSearching] = useState(false)
  const setPin = (pin: { lat: number; lng: number } | null) => onChange({ ...value, pin })

  const useMine = () => {
    if (!('geolocation' in navigator)) { setErr('This device can\'t share its location - search or drag the pin'); return }
    setLocating(true); setErr(null)
    navigator.geolocation.getCurrentPosition(
      p => { setLocating(false); setPin({ lat: p.coords.latitude, lng: p.coords.longitude }); if (p.coords.accuracy > 100) setErr(`Accurate to about ${Math.round(p.coords.accuracy)} m - drag the pin onto your door`) },
      e => { setLocating(false); setErr(e.code === 1 ? 'Location is blocked for MeshPort - allow it in settings, or search below' : 'Couldn\'t find you - try again, or search below') },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 })
  }
  const search = async (e?: React.FormEvent) => {
    e?.preventDefault()
    if (q.trim().length < 3) return
    setSearching(true); setErr(null)
    try { const r = await searchPlaces(q); setResults(r); if (!r.length) setErr('No place found - try a street and city') }
    catch (x) { setErr(x instanceof Error ? x.message : 'Search failed') }
    setSearching(false)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-text-muted font-medium">Shop location <span className="normal-case font-normal opacity-60">(optional)</span></span>
      <div className="rounded-2xl bg-card border border-card-border overflow-hidden">
        <div className="relative">
          <Suspense fallback={<div className="h-48 bg-surface animate-pulse" />}>
            <ShopMap center={value.pin} onPick={setPin} className="h-48 w-full" label="Your shop" />
          </Suspense>
          {!value.pin && (
            <div className="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center">
              <span className="rounded-full bg-card/95 px-3 py-1.5 text-[12px] font-semibold text-text-secondary shadow">Tap the map or use your location</span>
            </div>
          )}
        </div>
        <div className="p-3 flex flex-col gap-2.5">
          <div className="flex gap-2">
            <button type="button" onClick={useMine} disabled={locating}
              className="flex-1 min-h-[40px] rounded-xl bg-brand/10 text-brand-text text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-60">
              {locating ? <Loader2 className="size-4 animate-spin" /> : <Crosshair className="size-4" />} {value.pin ? 'Use my location again' : "I'm at the shop - use my location"}
            </button>
            {value.pin && (
              <button type="button" onClick={() => setPin(null)} aria-label="Remove pin"
                className="min-h-[40px] px-3 rounded-xl border border-border text-[13px] font-semibold text-danger inline-flex items-center gap-1">
                <X className="size-4" /> Remove
              </button>
            )}
          </div>
          <form onSubmit={search} className="flex gap-2">
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Or search an address" aria-label="Search an address"
              className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-surface border border-border text-sm text-text-primary ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40" />
            <button type="submit" disabled={searching || q.trim().length < 3} aria-label="Search"
              className="size-10 shrink-0 rounded-xl border border-border inline-flex items-center justify-center text-text-secondary disabled:opacity-40">
              {searching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
            </button>
          </form>
          {results && results.length > 0 && (
            <ul className="rounded-xl border border-border divide-y divide-border overflow-hidden">
              {results.map(r => (
                <li key={`${r.lat},${r.lng}`}>
                  <button type="button" onClick={() => { setPin({ lat: r.lat, lng: r.lng }); setResults(null) }}
                    className="w-full text-left px-3 py-2 text-[12.5px] text-text-secondary flex gap-2 active:bg-border/20">
                    <MapPin className="size-4 shrink-0 text-text-muted mt-0.5" /><span className="line-clamp-2">{r.label}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {err && <p className="text-[12px] font-semibold text-warning">{err}</p>}
          {value.pin && <p className="text-[11.5px] text-text-muted">Drag the pin to your door. Staff who mark present more than 200 m away show as "Not at shop".</p>}
        </div>
        {value.pin && (
          <div role="radiogroup" aria-label="Who sees the location" className="border-t border-border p-3 flex flex-col gap-1.5">
            <span className="text-[12px] font-semibold text-text-secondary">Customers see</span>
            {VIS.map(o => (
              <button key={o.id} type="button" role="radio" aria-checked={value.visibility === o.id} onClick={() => onChange({ ...value, visibility: o.id })}
                className={`flex items-start gap-2.5 rounded-xl px-3 py-2 text-left border ${value.visibility === o.id ? 'border-brand bg-brand/5' : 'border-transparent'}`}>
                <span className={`mt-0.5 size-4 rounded-full border-2 shrink-0 ${value.visibility === o.id ? 'border-brand bg-brand shadow-[inset_0_0_0_2px_var(--card)]' : 'border-border'}`} />
                <span><span className="block text-[13.5px] font-semibold text-text-primary">{o.label}</span><span className="block text-[11.5px] text-text-muted">{o.hint}</span></span>
              </button>
            ))}
          </div>
        )}
        {value.pin && value.visibility !== 'hidden' && (
          <button type="button" role="switch" aria-checked={value.nearby !== false} onClick={() => onChange({ ...value, nearby: value.nearby === false })}
            className="w-full border-t border-border p-3 flex items-center gap-3 text-left">
            <span className="flex-1 min-w-0">
              <span className="block text-[13.5px] font-semibold text-text-primary">Show on the Nearby map</span>
              <span className="block text-[11.5px] text-text-muted">People near you can find this shop and get directions. No username or payment details are shown.</span>
            </span>
            <span className={`relative shrink-0 h-6 w-10 rounded-full transition ${value.nearby !== false ? 'bg-brand' : 'bg-border'}`}>
              <span className={`absolute top-0.5 size-5 rounded-full bg-white shadow transition-[left] ${value.nearby !== false ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
          </button>
        )}
      </div>
    </div>
  )
}
