/**
 * ShopMap - an OpenStreetMap map (Leaflet, no API key), loaded only when shown.
 * View: the shop's pin, or a circle when the shop shows only its area.
 * Pick: a draggable pin; tapping the map moves it too.
 */
import { useEffect, useRef, useState } from 'react'
import type * as L from 'leaflet'

type LatLng = { lat: number; lng: number }

export interface ShopMapProps {
  center: LatLng | null
  /** Show a ~500 m circle, not a pin. */
  approx?: boolean
  /** Owner picking the spot. */
  onPick?: (p: LatLng) => void
  className?: string
  /** Where to start when there's no pin yet. */
  fallback?: LatLng
  /** With no pin yet: open the map around here (e.g. the phone's rough city), close enough to tap the shop. */
  near?: LatLng | null
  zoom?: number
  label?: string
}

const PIN_HTML = `<svg width="34" height="44" viewBox="0 0 34 44" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
<path d="M17 43s14-14.2 14-25.5C31 8.9 24.7 3 17 3S3 8.9 3 17.5C3 28.8 17 43 17 43z" fill="#0f6b5c" stroke="#fff" stroke-width="2.5"/>
<circle cx="17" cy="17" r="5.5" fill="#fff"/></svg>`

let leafletP: Promise<typeof L> | null = null
function loadLeaflet() {
  leafletP ??= Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')]).then(([m]) => ((m as any).default ?? m) as typeof L)
  return leafletP
}

export function ShopMap({ center, approx, onPick, className = '', fallback = { lat: 20, lng: 0 }, zoom, label, near }: ShopMapProps) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const mark = useRef<L.Marker | L.Circle | null>(null)
  const lib = useRef<typeof L | null>(null)
  const pickRef = useRef(onPick); pickRef.current = onPick
  const [failed, setFailed] = useState(false)
  const [ready, setReady] = useState(false)

  // Create the map once.
  useEffect(() => {
    let dead = false
    loadLeaflet().then(Lf => {
      if (dead || !el.current || map.current) return
      lib.current = Lf
      const start = center ?? near ?? fallback
      const m = Lf.map(el.current, { zoomControl: !!onPick, attributionControl: true, scrollWheelZoom: !!onPick, dragging: true })
        .setView([start.lat, start.lng], zoom ?? (center ? (approx ? 15 : 17) : near ? 13 : 2))
      Lf.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      }).addTo(m)
      m.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noreferrer">Leaflet</a>')
      if (onPick) m.on('click', (e: L.LeafletMouseEvent) => pickRef.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }))
      map.current = m
      draw()
      setReady(true)
      setTimeout(() => m.invalidateSize(), 50)
    }).catch(() => setFailed(true))
    return () => { dead = true; map.current?.remove(); map.current = null; mark.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the map is made once; draw() follows the pin
  }, [])

  function draw() {
    const Lf = lib.current, m = map.current
    if (!Lf || !m) return
    mark.current?.remove(); mark.current = null
    if (!center) return
    if (approx && !onPick) {
      mark.current = Lf.circle([center.lat, center.lng], { radius: 500, color: '#0f6b5c', weight: 2, fillOpacity: 0.15 }).addTo(m)
    } else {
      const icon = Lf.divIcon({ html: PIN_HTML, className: 'mp-pin', iconSize: [34, 44], iconAnchor: [17, 43] })
      const mk = Lf.marker([center.lat, center.lng], { icon, draggable: !!onPick, keyboard: !!onPick, title: label ?? 'Shop', alt: label ?? 'Shop' }).addTo(m)
      if (onPick) mk.on('dragend', () => { const p = mk.getLatLng(); pickRef.current?.({ lat: p.lat, lng: p.lng }) })
      mark.current = mk
    }
  }

  // Follow the pin.
  const key = center ? `${center.lat.toFixed(6)},${center.lng.toFixed(6)},${approx}` : 'none'
  const prev = useRef<string | null>(null)
  useEffect(() => {
    if (!map.current) return
    draw()
    if (center) {
      const was = prev.current
      const z = map.current.getZoom()
      if (was === 'none' || was === null || !onPick) map.current.setView([center.lat, center.lng], Math.max(z, approx ? 15 : onPick ? 18 : 16))
      else map.current.panTo([center.lat, center.lng])
    }
    prev.current = key
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key carries the pin
  }, [key])

  // No pin yet: go near the person once we know roughly where they are.
  const nearKey = near ? `${near.lat},${near.lng}` : ''
  useEffect(() => {
    if (!map.current || !near || center) return
    map.current.setView([near.lat, near.lng], 13)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nearKey carries it
  }, [nearKey, ready])

  if (failed) return <div className={`flex items-center justify-center bg-surface text-[13px] text-text-muted ${className}`}>Map didn't load - check your connection</div>
  return <div ref={el} className={`isolate z-0 bg-surface ${className}`} role="region" aria-label={label ? `Map: ${label}` : 'Map'} />
}

export default ShopMap
