/**
 * StoreLocationField - Stores → Edit store → Shop location (6 Dec 2026).
 * The owner sets a pin (current location, an address search, or by dragging),
 * and picks what customers see: the exact spot, only the area (~500 m), or
 * nothing. Staff marking present far from the pin is flagged "Not at shop".
 *
 * 7 Dec: the address comes from the map, not typing - "Nearby" measures from
 * the pin, so a typo can't put a shop in the wrong place. The owner uses their
 * location or picks a real search result; the address fills in from the pin
 * (and follows it when dragged) and they can add a shop no. or landmark.
 */
import React, { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Crosshair, Loader2, MapPin, Search, X } from 'lucide-react'
import { getMyLocation, problemOf, roughLocation, type LocationProblem } from '@/lib/myLocation'
import { LocationHelp } from '@/components/ui/LocationHelp'
import { addressAt, metersBetween, searchPlaces, type FoundPlace, type LocationVisibility } from '@/lib/shopExtras'

const ShopMap = lazy(() => import('@/components/map/ShopMap'))

export type StoreLocationValue = { pin: { lat: number; lng: number } | null; visibility: LocationVisibility
  /** Listed on the Nearby map (7 Dec); on by default. */
  nearby?: boolean }

const VIS: { id: LocationVisibility; label: string; hint: string }[] = [
  { id: 'exact', label: 'Exact spot', hint: 'Customers see the pin and get directions' },
  { id: 'area', label: 'Area only', hint: 'A circle about 500 m wide - for a home business' },
  { id: 'hidden', label: 'Hidden', hint: 'Only you and staff check-in use it' },
]

type LatLng = { lat: number; lng: number }

export function StoreLocationField({ value, onChange, address, onAddress }: {
  value: StoreLocationValue; onChange: (v: StoreLocationValue) => void
  /** The street address customers see; filled from the pin. Without these the card is pin-only. */
  address?: string; onAddress?: (v: string) => void
}) {
  const [locating, setLocating] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [locErr, setLocErr] = useState<LocationProblem | null>(null)
  // No pin yet: open the map near the owner's city, not the whole world.
  const [near, setNear] = useState<LatLng | null>(null)
  useEffect(() => { if (!value.pin) roughLocation().then(setNear) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [q, setQ] = useState('')
  const [results, setResults] = useState<FoundPlace[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [lookingUp, setLookingUp] = useState(false)
  // The address the map last filled in; while the text still equals it, moving the pin replaces it.
  const auto = useRef<string | null>(null)
  // The owner changed the address by hand, then moved the pin: offer the map's address instead of overwriting.
  const [suggest, setSuggest] = useState<string | null>(null)
  const me = useRef<LatLng | null>(null)
  const lookup = useRef(0)
  const withAddr = !!onAddress
  const addr = address ?? ''
  const addrNow = useRef(addr); addrNow.current = addr // read after an async lookup

  // `chosen`: the owner picked this place from search, so it replaces what was there.
  const fill = (text: string, chosen = false) => {
    if (!onAddress || !text) return
    const cur = addrNow.current
    if (!chosen && cur.trim() && cur !== auto.current) { setSuggest(text === cur ? null : text); return }
    auto.current = text; setSuggest(null); onAddress(text)
  }
  // Pin moved by the map (tap, drag, location): look up the address there.
  const pinMoved = (pin: LatLng, known?: string) => {
    const before = value.pin
    onChange({ ...value, pin })
    if (!withAddr) return
    if (known) { fill(known, true); return }
    if (before && addr.trim() && metersBetween(before, pin) < 25) return
    const n = ++lookup.current
    setLookingUp(true)
    addressAt(pin).then(r => { if (n === lookup.current && r) fill(r.label) }).catch(() => {}).finally(() => { if (n === lookup.current) setLookingUp(false) })
  }
  useEffect(() => () => { lookup.current++ }, [])

  const useMine = async () => {
    setLocating(true); setErr(null); setLocErr(null)
    try {
      const p = await getMyLocation()
      const pin = { lat: p.lat, lng: p.lng }
      me.current = pin; pinMoved(pin)
      if (p.accuracy > 100) setErr(`Accurate to about ${Math.round(p.accuracy)} m - drag the pin onto your door`)
    } catch (e) { setLocErr(problemOf(e)) }
    setLocating(false)
  }
  const search = async (e?: React.FormEvent, text = q) => {
    e?.preventDefault()
    if (text.trim().length < 3) return
    setSearching(true); setErr(null)
    try { const r = await searchPlaces(text, me.current ?? value.pin); setResults(r); if (!r.length) setErr('No place found - try the area and city, then drag the pin') }
    catch (x) { setErr(x instanceof Error ? x.message : 'Search failed') }
    setSearching(false)
  }
  const pick = (r: FoundPlace) => { setResults(null); setQ(''); setErr(null); pinMoved({ lat: r.lat, lng: r.lng }, r.label) }
  const remove = () => { lookup.current++; setLookingUp(false); setSuggest(null); auto.current = null; onChange({ ...value, pin: null }); onAddress?.('') }
  // An older store: an address typed by hand, never put on the map.
  const legacy = withAddr && !value.pin && addr.trim().length > 0

  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-text-muted font-medium">{withAddr ? 'Address & location' : 'Shop location'} <span className="normal-case font-normal opacity-60">(optional)</span></span>
      {legacy && (
        <div className="rounded-2xl border border-warning/40 bg-warning/10 p-3 flex flex-col gap-2">
          <p className="text-[12.5px] text-text-primary"><span className="font-semibold">Put this address on the map.</span> Customers find shops by the pin, so "{addr}" doesn't show on Nearby yet.</p>
          <button type="button" onClick={() => { setQ(addr); void search(undefined, addr) }}
            className="self-start min-h-[36px] px-3 rounded-xl bg-card border border-border text-[13px] font-semibold text-text-primary inline-flex items-center gap-1.5">
            <Search className="size-4" /> Find it on the map
          </button>
        </div>
      )}
      <div className="rounded-2xl bg-card border border-card-border overflow-hidden">
        <div className="relative">
          <Suspense fallback={<div className="h-48 bg-surface animate-pulse" />}>
            <ShopMap center={value.pin} near={near} onPick={p => { setLocErr(null); pinMoved(p) }} className="h-48 w-full" label="Your shop" />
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
              <button type="button" onClick={remove} aria-label="Remove pin"
                className="min-h-[40px] px-3 rounded-xl border border-border text-[13px] font-semibold text-danger inline-flex items-center gap-1">
                <X className="size-4" /> Remove
              </button>
            )}
          </div>
          <form onSubmit={search} className="flex gap-2">
            <input value={q} onChange={e => setQ(e.target.value)} placeholder={withAddr ? 'Or search your shop, street or area' : 'Or search an address'} aria-label="Search an address"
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
                  <button type="button" onClick={() => pick(r)}
                    className="w-full text-left px-3 py-2 text-[12.5px] text-text-secondary flex gap-2 active:bg-border/20">
                    <MapPin className="size-4 shrink-0 text-text-muted mt-0.5" />
                    <span className="min-w-0"><span className="block font-semibold text-text-primary truncate">{r.label}</span><span className="block line-clamp-1 text-[11.5px] text-text-muted">{r.full}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {locErr && <LocationHelp kind={locErr} />}
          {err && <p className="text-[12px] font-semibold text-warning">{err}</p>}
          {value.pin && <p className="text-[11.5px] text-text-muted">Drag the pin to your door{withAddr ? ' - the address follows it' : ''}. Staff who mark present more than 200 m away show as "Not at shop".</p>}
          {withAddr && value.pin && (
            <label className="flex flex-col gap-1">
              <span className="text-[12px] font-semibold text-text-secondary inline-flex items-center gap-1.5">Address customers see {lookingUp && <Loader2 className="size-3.5 animate-spin text-text-muted" />}</span>
              <textarea value={addr} rows={2} maxLength={200} onChange={e => { onAddress?.(e.target.value); setSuggest(null) }}
                placeholder={lookingUp ? 'Finding the address…' : 'Shop no., floor, street, area'}
                className="px-3 py-2 rounded-xl bg-surface border border-border text-sm text-text-primary resize-none ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40" />
              <span className="text-[11px] text-text-muted">Filled from the pin. Add your shop no., floor or a landmark.</span>
              {suggest && (
                <button type="button" onClick={() => { auto.current = suggest; onAddress?.(suggest); setSuggest(null) }}
                  className="self-start text-left text-[12px] font-semibold text-brand-text">Use the pin's address: {suggest}</button>
              )}
            </label>
          )}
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

