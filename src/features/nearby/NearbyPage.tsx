/**
 * NearbyPage - /nearby (7 Dec 2026): MeshPort shops near you on a map, like a
 * maps app. Search or tap a chip (Hospitals, Pharmacies, Food…), see pins and a
 * list nearest first, tap one for Directions / Call / Share. Location only:
 * no Pay button and no usernames. Shops you've paid come first.
 * Health searches also show every hospital / pharmacy / doctor from
 * OpenStreetMap as grey "Not on MeshPort" pins, under ours.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as RPointerEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ChevronDown, ChevronUp, Copy, ExternalLink, Loader2, LocateFixed, MapPin, Navigation, Phone, Search, Share2, Star, X, CheckCircle2, RotateCw } from 'lucide-react'
import { CategoryIcon } from '@/features/merchant/CategoryPicker'
import { categoryLabel } from '@/lib/businessCategories'
import { directionsUrl, distanceText, metersBetween } from '@/lib/shopExtras'
import {
  CHIPS, isHealthSearch, lastCenter, mapsSearchUrl, nearbyPlace, nearbyPlaces, paidPlaces, pinColor, saveLastCenter, searchFilter,
  travelText, withDistance, type Bounds, type LatLng, type NearbyPlace,
} from '@/lib/nearby'
import { useAuthStore, useUIStore } from '@/store'
import type { NearbyMapHandle } from '@/components/map/NearbyMap'
import { getMyLocation, roughHelp, roughLocation } from '@/lib/myLocation'
import { useLocationAsk } from '@/components/ui/LocationAsk'
import { isOsm, OSM_GREY, osmHealthPlaces, withoutMeshPort } from '@/lib/osmHealth'

const NearbyMap = lazy(() => import('@/components/map/NearbyMap').then(m => ({ default: m.NearbyMap })))

// 'min': hidden away - only a "Show list" bar, the map is free (like maps apps).
type Sheet = 'min' | 'peek' | 'half' | 'full'
const SHEET_H: Record<Sheet, string> = { min: '60px', peek: '172px', half: '46dvh', full: 'calc(100dvh - 128px)' }
// No location yet and nothing to go on: a wide view the customer can move or search from.
const WORLD = { lat: 20.6, lng: 78.9 }

export default function NearbyPage() {
  const navigate = useNavigate()
  const [sp, setSp] = useSearchParams()
  const signedIn = useAuthStore(s => s.isAuthenticated)
  const toast = useUIStore(s => s.showToastMessage)
  const mapRef = useRef<NearbyMapHandle>(null)

  const [me, setMe] = useState<LatLng | null>(null)
  const [locState, setLocState] = useState<'idle' | 'asking' | 'denied' | 'ok'>('idle')
  const [start] = useState<{ at: LatLng; zoom: number }>(() => { const c = lastCenter(); return c ? { at: c, zoom: 13 } : { at: WORLD, zoom: 4 } })
  const [chip, setChip] = useState<string | null>(sp.get('c'))
  const [text, setText] = useState(sp.get('q') ?? '')
  const [query, setQuery] = useState(sp.get('q') ?? '')
  const [list, setList] = useState<NearbyPlace[] | null>(null)
  const [loading, setLoading] = useState(false)
  // Health only: OpenStreetMap's places in view (grey pins). null = not looked / not health.
  const [osm, setOsm] = useState<NearbyPlace[] | null>(null)
  const [osmState, setOsmState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const [paid, setPaid] = useState<NearbyPlace[]>([])
  const [moved, setMoved] = useState(false)
  const [selected, setSelected] = useState<string | null>(sp.get('place'))
  const [detail, setDetail] = useState<NearbyPlace[] | null>(null)
  const [sheet, setSheet] = useState<Sheet>('peek')
  const viewRef = useRef<Bounds | null>(null)
  const seq = useRef(0)

  const filter = useMemo(() => {
    const c = CHIPS.find(x => x.id === chip)
    if (c) return { categories: c.categories, query: null as string | null, label: c.label, one: c.one ?? c.label.toLowerCase(), emergency: !!c.emergency }
    if (query.trim()) { const f = searchFilter(query); return { ...f, label: query.trim(), one: query.trim(), emergency: isHealthSearch(f.categories) } }
    return { categories: null as string[] | null, query: null as string | null, label: null as string | null, one: 'place', emergency: false }
  }, [chip, query])

  // Keep what's open in the address, so Back and shared links work.
  useEffect(() => {
    const next = new URLSearchParams()
    if (chip) next.set('c', chip); else if (query) next.set('q', query)
    if (selected) next.set('place', selected)
    setSp(next, { replace: true })
  }, [chip, query, selected, setSp])

  // ── Location ──
  const loc = useLocationAsk()
  const nearCity = () => { if (!lastCenter()) roughLocation().then(r => { if (r) mapRef.current?.flyTo(r, 12) }) }
  // The phone gave only a rough spot (towers, or "approximate" allowed): say so and how to fix it.
  const [rough, setRough] = useState<string | null>(null)
  const found = useCallback((p: LatLng & { accuracy?: number }) => {
    const at = { lat: p.lat, lng: p.lng }
    setMe(at); setLocState('ok'); saveLastCenter(at); setRough(roughHelp(p.accuracy ?? 0))
    mapRef.current?.flyTo(at, 14)
  }, [])
  // Tapped: MeshPort's "Allow location?" screen, then the phone's own pop-up (or how to turn it back on).
  const locate = useCallback(async () => {
    setLocState('asking')
    const p = await loc.ask({ why: 'To show MeshPort shops, hospitals and pharmacies nearest to you, with directions.', maxAgeMs: 60_000 })
    if (p) found(p); else { setLocState('denied'); nearCity() }
  }, [loc.ask, found]) // eslint-disable-line react-hooks/exhaustive-deps
  // Opening Nearby: already allowed → straight to you. Never asked → the ask screen once (like apps
  // opening a map). Said no before → the "Use my location" card, no nagging.
  useEffect(() => {
    let live = true
    ;(async () => {
      let st: string = 'unknown'
      try { st = (await navigator.permissions?.query({ name: 'geolocation' as PermissionName }))?.state ?? 'unknown' } catch { /* old browser */ }
      if (!live) return
      if (st === 'granted') { setLocState('asking'); getMyLocation({ maxAgeMs: 60_000 }).then(found).catch(() => { setLocState('denied'); nearCity() }); return }
      let asked = false
      try { asked = localStorage.getItem('mp_loc_asked') === '1'; localStorage.setItem('mp_loc_asked', '1') } catch { /* private */ }
      if (st !== 'denied' && !asked) void locate()
      else { setLocState('denied'); nearCity() }
    })()
    return () => { live = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (signedIn) paidPlaces().then(setPaid).catch(() => {}) }, [signedIn])

  // ── Places in view ──
  const load = useCallback((b: Bounds | null) => {
    if (!b) return
    const n = ++seq.current
    setLoading(true); setMoved(false)
    nearbyPlaces(b, me, { categories: filter.categories, query: filter.query })
      .then(r => { if (n === seq.current) setList(r) })
      .catch(() => { if (n === seq.current) { setList(l => l ?? []); toast('Could not load places - check your connection', 'error') } })
      .finally(() => { if (n === seq.current) setLoading(false) })
    // Health: every one nearby from OpenStreetMap too. Quietly nothing if it can't be reached.
    if (filter.emergency) {
      if (n === seq.current) { setOsm(o => o ?? []); setOsmState('loading') }
      osmHealthPlaces(b, filter.categories)
        .then(r => { if (n === seq.current) { setOsm(r); setOsmState('idle') } })
        .catch(() => { if (n === seq.current) setOsmState('failed') })
    } else { setOsm(null); setOsmState('idle') }
  }, [me, filter, toast])

  const onMoved = useCallback((b: Bounds, _c: LatLng, byUser: boolean) => {
    viewRef.current = b
    if (byUser && list !== null) setMoved(true)
    else load(b)
  }, [list, load])

  // A new search or chip: look again where the map is, and fit what's found.
  const fitNext = useRef(!!(sp.get('c') || sp.get('q')))
  useEffect(() => { if (viewRef.current) { fitNext.current = true; load(viewRef.current) } }, [filter]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!fitNext.current || !list) return
    fitNext.current = false
    if (list.length && (filter.categories || filter.query)) mapRef.current?.fit(list.slice(0, 12).map(p => p))
  }, [list, filter])

  // ── One place ──
  useEffect(() => {
    if (!selected || isOsm({ id: selected })) { setDetail(null); return }
    let live = true
    nearbyPlace(selected).then(r => { if (live) setDetail(r) }).catch(() => { if (live) setDetail([]) })
    return () => { live = false }
  }, [selected])
  const picked: NearbyPlace | null = useMemo(() => {
    const p = detail?.[0] ?? list?.find(x => x.id === selected) ?? paid.find(x => x.id === selected) ?? osm?.find(x => x.id === selected) ?? null
    return p && p.id === selected ? p : null
  }, [detail, list, paid, osm, selected])
  useEffect(() => { if (picked) setSheet(s => (s === 'full' || s === 'peek' || s === 'min' ? 'half' : s)) }, [picked?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // The place's card covers the lower half: show its pin in the upper part.
  const select = (p: NearbyPlace) => { setSelected(p.id); mapRef.current?.flyTo(p, 16, Math.round(window.innerHeight * 0.2)) }
  const clearSearch = () => { setChip(null); setQuery(''); setText(''); setSelected(null) }
  const submit = (e: FormEvent) => { e.preventDefault(); setChip(null); setSelected(null); setQuery(text.trim()) }

  const from = me ?? null
  const shown = useMemo(() => withDistance(list ?? [], from), [list, from])
  // OpenStreetMap's health places that aren't a MeshPort shop already, nearest first.
  const others = useMemo(() => (osm ? withDistance(withoutMeshPort(osm, list ?? []), from) : []), [osm, list, from])
  const mapPlaces = useMemo(() => {
    const seen = new Set(shown.map(p => p.id))
    const extra = [...(detail ?? []), ...(filter.categories || filter.query ? [] : paid)].filter(p => !seen.has(p.id) && (seen.add(p.id), true))
    return [...shown, ...extra, ...others]
  }, [shown, detail, paid, filter, others])
  const paidNear = useMemo(() => withDistance(paid, from).slice(0, 5), [paid, from])
  const filtering = !!(filter.categories || filter.query)

  return (
    <div className="absolute inset-0 overflow-hidden bg-background">
      {loc.sheet}
      <Suspense fallback={<div className="absolute inset-0 bg-[#eef0ea]" />}>
        <NearbyMap ref={mapRef} className="absolute inset-0" start={start.at} startZoom={start.zoom} me={me}
          places={mapPlaces} selected={selected} onSelect={id => { const p = id ? mapPlaces.find(x => x.id === id) : null; if (p) select(p); else setSelected(null) }} onMoved={onMoved}
          padding={{ top: 130, bottom: sheet === 'min' ? 90 : sheet === 'peek' ? 200 : Math.round(window.innerHeight * 0.48) }} />
      </Suspense>

      {/* Search + chips */}
      <div className="absolute top-0 inset-x-0 z-10 px-3 flex flex-col gap-2" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 10px)' }}>
        <form onSubmit={submit} className="h-12 rounded-full bg-surface shadow-lg flex items-center gap-1 pl-1 pr-1.5">
          <button type="button" onClick={() => (filtering || selected ? clearSearch() : window.history.length > 1 ? navigate(-1) : navigate('/'))} aria-label={filtering || selected ? 'Clear search' : 'Back'}
            className="size-10 rounded-full flex items-center justify-center text-text-primary active:bg-border/40"><ArrowLeft className="size-5" /></button>
          <input value={text} onChange={e => setText(e.target.value)} onFocus={() => setChip(null)} enterKeyHint="search" maxLength={60}
            placeholder="Search hospital, pharmacy, café…" aria-label="Search places"
            className="flex-1 min-w-0 bg-transparent outline-none text-[15px] text-text-primary placeholder:text-text-muted" />
          {text
            ? <button type="button" onClick={clearSearch} aria-label="Clear" className="size-9 rounded-full flex items-center justify-center text-text-muted"><X className="size-5" /></button>
            : <span className="size-9 flex items-center justify-center text-text-muted"><Search className="size-5" /></span>}
        </form>
        <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-3 px-3 pb-1">
          {CHIPS.map(c => {
            const on = chip === c.id
            return (
              <button key={c.id} type="button" onClick={() => { setSelected(null); setQuery(''); setText(on ? '' : c.label); setChip(on ? null : c.id) }} aria-pressed={on}
                className={`shrink-0 h-9 px-3 rounded-full shadow flex items-center gap-1.5 text-[13px] font-semibold whitespace-nowrap ${on ? 'bg-brand text-white' : 'bg-surface text-text-primary'}`}>
                <span style={{ color: on ? '#fff' : c.emergency ? '#d9483b' : undefined }} className="inline-flex"><CategoryIcon category={c.categories[0]} className="size-4" /></span>
                {c.label}
              </button>
            )
          })}
        </div>
        {moved && (
          <button type="button" onClick={() => load(viewRef.current)}
            className="self-center h-9 px-4 rounded-full bg-surface shadow-lg text-[13px] font-semibold text-brand-text inline-flex items-center gap-1.5">
            <RotateCw className="size-3.5" /> Search this area
          </button>
        )}
      </div>

      {/* Locate me */}
      <button type="button" onClick={() => (me ? mapRef.current?.flyTo(me, 15) : void locate())} aria-label="Show my location"
        className="absolute right-3 z-10 size-12 rounded-full bg-surface shadow-lg flex items-center justify-center text-[#2f7cf6] transition-[bottom] duration-300"
        style={{ bottom: `calc(${SHEET_H[sheet]} + 12px)`, display: sheet === 'full' ? 'none' : undefined }}>
        {locState === 'asking' ? <Loader2 className="size-5 animate-spin" /> : <LocateFixed className="size-5" />}
      </button>

      {/* Sheet */}
      <BottomSheet state={sheet} onState={setSheet}
        minLabel={picked ? picked.name : list === null ? 'Finding places…' : `${shown.length} MeshPort place${shown.length === 1 ? '' : 's'}${others.length ? ` · ${others.length} more` : ''} · Show list`}>
        {picked ? (
          <PlaceCard p={picked} me={me} branches={(detail ?? []).filter(b => b.id !== picked.id)} onClose={() => setSelected(null)} onPick={select} />
        ) : (
          <div className="px-4 pb-6">
            <div className="flex items-baseline justify-between gap-2">
              <p className="text-[16px] font-semibold text-text-primary truncate">{filter.label ? `${filter.label} near you` : 'Near you'}</p>
              {loading && <Loader2 className="size-4 animate-spin text-text-muted shrink-0" />}
            </div>
            <p className="text-[12.5px] text-text-muted">
              {list === null ? 'Finding MeshPort places…' : `${shown.length} MeshPort place${shown.length === 1 ? '' : 's'}${others.length ? ` · ${others.length} not on MeshPort` : ' on the map'}${sheet === 'peek' && shown.length + others.length > 1 ? ' · drag up for all' : ''}`}
            </p>

            {rough && (
              <div className="mt-3 rounded-2xl bg-warning/10 p-3 text-[12.5px] text-text-secondary flex gap-2.5">
                <LocateFixed className="size-4 mt-0.5 shrink-0 text-warning" />
                <span className="flex-1 min-w-0">{rough}
                  <span className="mt-1.5 flex gap-4">
                    <button type="button" onClick={() => void locate()} className="font-semibold text-brand-text">Try again</button>
                    <button type="button" onClick={() => setRough(null)} className="font-semibold text-text-muted">Dismiss</button>
                  </span>
                </span>
              </div>
            )}

            {locState === 'denied' && !me && (
              <button type="button" onClick={() => void locate()} className="mt-3 w-full rounded-2xl border border-border p-3 flex items-center gap-3 text-left">
                <span className="size-10 rounded-full bg-[#2f7cf6]/10 text-[#2f7cf6] flex items-center justify-center shrink-0"><LocateFixed className="size-5" /></span>
                <span className="min-w-0"><span className="block text-[14px] font-semibold text-text-primary">Use my location</span>
                  <span className="block text-[12.5px] text-text-muted">To find places nearest you. It stays on your phone.</span></span>
              </button>
            )}

            {!filtering && paidNear.length > 0 && (
              <>
                <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-text-muted">Places you've paid</p>
                <ul className="divide-y divide-border">{paidNear.map(p => <PlaceRow key={`paid-${p.id}`} p={p} onOpen={() => select(p)} />)}</ul>
              </>
            )}

            {shown.length > 0 && (
              <>
                {!filtering && paidNear.length > 0 && <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-text-muted">All nearby</p>}
                <ul className="divide-y divide-border">{shown.map(p => <PlaceRow key={p.id} p={p} onOpen={() => select(p)} />)}</ul>
              </>
            )}

            {list !== null && !loading && shown.length === 0 && (
              <div className="py-6 text-center">
                <MapPin className="size-7 mx-auto text-text-muted" />
                <p className="mt-2 text-[14px] font-semibold text-text-primary">{filtering ? `No MeshPort ${filter.label?.toLowerCase()} here yet` : 'No MeshPort places here yet'}</p>
                <p className="text-[12.5px] text-text-muted">{others.length ? `Other ${filter.label?.toLowerCase()} nearby are below.` : 'Move the map or zoom out, then tap Search this area.'}</p>
              </div>
            )}

            {filter.emergency && osmState === 'loading' && others.length === 0 && (
              <p className="mt-4 flex items-center gap-2 text-[12.5px] text-text-muted"><Loader2 className="size-3.5 animate-spin" /> Looking for other {filter.label?.toLowerCase()} nearby…</p>
            )}
            {filter.emergency && osmState === 'failed' && others.length === 0 && (
              <button type="button" onClick={() => load(viewRef.current)} className="mt-4 w-full text-left text-[12.5px] text-text-muted">
                Couldn't load other {filter.label?.toLowerCase()} nearby. <span className="font-semibold text-brand-text">Try again</span>
              </button>
            )}

            {others.length > 0 && (
              <>
                <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-text-muted">Not on MeshPort · {others.length}</p>
                <ul className="divide-y divide-border">{others.slice(0, 60).map(p => <PlaceRow key={p.id} p={p} onOpen={() => select(p)} />)}</ul>
                <p className="mt-2 text-[11.5px] text-text-muted">These are from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap</a> - check before you go, details may be out of date.</p>
              </>
            )}

            {(filter.emergency || (filtering && shown.length === 0)) && (
              <a href={mapsSearchUrl(filter.one, me ?? null)} target="_blank" rel="noreferrer"
                className="mt-3 rounded-2xl border border-border p-3 flex items-center gap-3">
                <span className="size-10 rounded-full bg-border/40 text-text-secondary flex items-center justify-center shrink-0"><ExternalLink className="size-4.5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-semibold text-text-primary">See every {filter.one} near you</span>
                  <span className="block text-[12.5px] text-text-muted">Opens your maps app - includes places not on MeshPort</span>
                </span>
              </a>
            )}
          </div>
        )}
      </BottomSheet>
    </div>
  )
}

/** The small green dot before "Accepts MeshPort". */
const MeshMark = () => <span aria-hidden className="size-1.5 rounded-full bg-brand" />

/** One row of the list: icon, name, distance · kind · rating, "Paid here"; Directions on the right. */
function PlaceRow({ p, onOpen }: { p: NearbyPlace; onOpen: () => void }) {
  return (
    <li className="flex items-center gap-2">
      <button type="button" onClick={onOpen} className="flex-1 min-w-0 flex items-center gap-3 py-3 text-left active:opacity-70">
        <span className="size-10 rounded-full flex items-center justify-center text-white shrink-0" style={{ background: isOsm(p) ? OSM_GREY : pinColor(p.category) }}>
          <CategoryIcon category={p.category} className="size-[18px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-semibold text-text-primary">{p.name}</span>
          <span className="flex items-center gap-1 text-[12.5px] text-text-muted min-w-0">
            {p.meters != null && <span className="shrink-0 whitespace-nowrap font-semibold text-text-secondary">{p.approx ? '~' : ''}{distanceText(p.meters)} ·</span>}
            <span className="truncate">{categoryLabel(p.category)}</span>
            {p.rating.count > 0 && <span className="shrink-0 inline-flex items-center gap-0.5">· <Star className="size-3 text-amber-500" fill="currentColor" strokeWidth={0} />{p.rating.avg.toFixed(1)}</span>}
            {p.paid && <span className="shrink-0 font-semibold text-brand-text">· Paid here</span>}
          </span>
          {isOsm(p)
            ? <span className="block text-[11.5px] text-text-muted">Not on MeshPort</span>
            : <span className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-brand-text"><MeshMark /> Accepts MeshPort</span>}
        </span>
      </button>
      <a href={directionsUrl(p, p.name)} target="_blank" rel="noreferrer" aria-label={`Directions to ${p.name}`}
        className="size-10 shrink-0 rounded-full flex items-center justify-center bg-brand/10 text-brand-text active:bg-brand/20">
        <Navigation className="size-4.5" />
      </a>
    </li>
  )
}

/** A picked place: name, rating, kind, distance and time; Directions / Call / Share / Copy; address; branches. No Pay. */
function PlaceCard({ p, me, branches, onClose, onPick }: { p: NearbyPlace; me: LatLng | null; branches: NearbyPlace[]; onClose: () => void; onPick: (p: NearbyPlace) => void }) {
  const toast = useUIStore(s => s.showToastMessage)
  const m = me ? metersBetween(me, p) : null
  const mapLink = `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`
  const share = () => {
    const text = `${p.name}${p.address ? ` - ${p.address}` : ''}`
    if (navigator.share) navigator.share({ title: p.name, text, url: mapLink }).catch(() => {})
    else navigator.clipboard?.writeText(`${text}\n${mapLink}`).then(() => toast('Location copied', 'success')).catch(() => {})
  }
  const copy = () => navigator.clipboard?.writeText(p.address ?? `${p.lat}, ${p.lng}`).then(() => toast(p.address ? 'Address copied' : 'Location copied', 'success')).catch(() => {})
  const near = withDistance(branches, me).slice(0, 6)
  return (
    <div className="px-4 pb-6">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <p className="text-[20px] font-bold text-text-primary leading-tight">{p.name}</p>
          <p className="mt-0.5 text-[13px] text-text-muted flex flex-wrap items-center gap-x-1">
            {p.rating.count > 0 && <span className="inline-flex items-center gap-0.5"><b className="text-text-primary">{p.rating.avg.toFixed(1)}</b><Star className="size-3.5 text-amber-500" fill="currentColor" strokeWidth={0} />({p.rating.count}) ·</span>}
            <span>{categoryLabel(p.category)}</span>
            {m != null && <span>· {p.approx ? '~' : ''}{distanceText(m)}</span>}
          </p>
          {m != null && m < 60_000 && <p className="text-[13px] text-text-muted">{travelText(m)}</p>}
          {isOsm(p)
            ? <p className="mt-1.5 inline-flex items-center rounded-full bg-border/50 px-2 py-0.5 text-[12px] font-semibold text-text-secondary">Not on MeshPort</p>
            : <p className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[12px] font-semibold text-brand-text"><MeshMark /> Accepts MeshPort</p>}
          {p.paid && <p className="mt-1 text-[12.5px] font-semibold text-brand-text flex items-center gap-1"><CheckCircle2 className="size-3.5" /> You've paid here before</p>}
        </div>
        <button type="button" onClick={onClose} aria-label="Close" className="size-9 shrink-0 rounded-full bg-border/40 flex items-center justify-center text-text-secondary"><X className="size-4.5" /></button>
      </div>

      <div className="mt-3 flex gap-2">
        <a href={directionsUrl(p, p.name)} target="_blank" rel="noreferrer"
          className="flex-1 h-11 rounded-full bg-brand text-white text-[14px] font-semibold flex items-center justify-center gap-1.5"><Navigation className="size-4" /> Directions</a>
        {p.phone && (
          <a href={`tel:${p.phone.replace(/[^\d+]/g, '')}`} className="h-11 px-4 rounded-full border border-border text-[14px] font-semibold text-text-primary flex items-center gap-1.5"><Phone className="size-4" /> Call</a>
        )}
        <button type="button" onClick={share} aria-label="Share location" className="size-11 shrink-0 rounded-full border border-border flex items-center justify-center text-text-primary"><Share2 className="size-4" /></button>
        <button type="button" onClick={copy} aria-label="Copy address" className="size-11 shrink-0 rounded-full border border-border flex items-center justify-center text-text-primary"><Copy className="size-4" /></button>
      </div>

      <p className="mt-3 text-[13.5px] text-text-primary flex items-start gap-2">
        <MapPin className="size-4 mt-0.5 shrink-0 text-text-muted" />
        <span>{p.address ?? (p.approx ? 'Shows its area only - ask them for the exact spot' : 'On the map')}</span>
      </p>

      {isOsm(p) && (
        <p className="mt-3 text-[11.5px] text-text-muted">From <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">OpenStreetMap</a> - check before you go, details may be out of date. Ask them if they take MeshPort.</p>
      )}

      {near.length > 0 && (
        <>
          <p className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-text-muted">Other branches · {branches.length}</p>
          <ul className="divide-y divide-border">{near.map(b => <PlaceRow key={b.id} p={b} onOpen={() => onPick(b)} />)}</ul>
        </>
      )}
    </div>
  )
}

/** A sheet over the map. Drag its top (or tap the handle) between peek, half and full;
 *  drag it down or tap the arrow to hide it to a "Show list" bar, like maps apps. */
function BottomSheet({ state, onState, minLabel, children }: { state: Sheet; onState: (s: Sheet) => void; minLabel: string; children: React.ReactNode }) {
  const drag = useRef<{ y: number; h: number } | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const [dragH, setDragH] = useState<number | null>(null)
  const down = (e: RPointerEvent) => {
    if ((e.target as Element).closest('[data-no-drag]')) return
    drag.current = { y: e.clientY, h: box.current?.getBoundingClientRect().height ?? 0 }
    ;(e.currentTarget as Element).setPointerCapture?.(e.pointerId)
  }
  const move = (e: RPointerEvent) => { if (drag.current) setDragH(Math.max(48, drag.current.h + (drag.current.y - e.clientY))) }
  const up = (e: RPointerEvent) => {
    const d = drag.current; drag.current = null
    if (!d) return
    const dy = d.y - e.clientY
    setDragH(null)
    if (Math.abs(dy) < 6) { onState(state === 'min' ? 'peek' : state === 'peek' ? 'half' : state === 'half' ? 'full' : 'half'); return }
    const h = d.h + dy, vh = window.innerHeight
    onState(h > vh * 0.68 ? 'full' : h > vh * 0.3 ? 'half' : h > 120 ? 'peek' : 'min')
  }
  const hidden = state === 'min' && dragH == null
  return (
    <div ref={box} className="absolute inset-x-0 bottom-0 z-20 rounded-t-[24px] bg-surface shadow-[0_-6px_24px_rgba(0,0,0,.14)] flex flex-col overflow-hidden"
      style={{ height: dragH != null ? `${dragH}px` : SHEET_H[state], transition: dragH != null ? 'none' : 'height .28s ease', paddingBottom: hidden ? undefined : 'env(safe-area-inset-bottom)' }}>
      {/* The grab area: the whole top strip, with the hide / show arrow at its right */}
      <div onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        className="relative shrink-0 h-7 cursor-grab touch-none flex justify-center items-start pt-2">
        <span className="h-1.5 w-10 rounded-full bg-border" />
        {!hidden && (
          <button type="button" data-no-drag onClick={() => onState('min')} aria-label="Hide list"
            className="absolute right-2 top-1 size-9 rounded-full flex items-center justify-center text-text-muted active:bg-border/40">
            <ChevronDown className="size-5" />
          </button>
        )}
      </div>
      {hidden ? (
        <button type="button" onClick={() => onState('peek')}
          className="-mt-3 flex-1 flex items-center justify-center gap-1.5 px-4 text-[14px] font-semibold text-text-primary">
          <ChevronUp className="size-4 text-text-muted" /> <span className="truncate">{minLabel}</span>
        </button>
      ) : (
        <div className="flex-1 overflow-y-auto overscroll-contain">{children}</div>
      )}
    </div>
  )
}
