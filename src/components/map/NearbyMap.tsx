/**
 * NearbyMap (7 Dec 2026) - the Nearby screen's map: MapLibre with OpenFreeMap's
 * free vector map (no API key), loaded only when Nearby opens.
 * Pins are coloured by category; pins close together on screen share a bubble
 * with their count. The customer is a blue dot. OpenStreetMap's places (health
 * searches) are smaller grey pins that sit under MeshPort's.
 */
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type * as ML from 'maplibre-gl'
import { CategoryIcon } from '@/features/merchant/CategoryPicker'
import { cluster, pinColor, type Bounds, type LatLng, type NearbyPlace } from '@/lib/nearby'
import { isOsm, OSM_GREY } from '@/lib/osmHealth'

export const MAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty'

let mlP: Promise<typeof ML> | null = null
function loadMapLibre() {
  mlP ??= Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl.css')]).then(([m]) => ((m as any).default ?? m) as typeof ML)
  return mlP
}

export interface NearbyMapHandle {
  /** `liftPx`: show the point this far above the middle (clear of the sheet). */
  flyTo: (p: LatLng, zoom?: number, liftPx?: number) => void
  fit: (points: LatLng[]) => void
  bounds: () => Bounds | null
}

export interface NearbyMapProps {
  start: LatLng
  startZoom?: number
  me: LatLng | null
  places: NearbyPlace[]
  selected: string | null
  onSelect: (id: string | null) => void
  /** After the map stops moving; `byUser` when the person dragged or zoomed it. */
  onMoved?: (b: Bounds, center: LatLng, byUser: boolean) => void
  /** Leaves room for the sheet and the search bar when fitting pins. */
  padding?: { top: number; bottom: number }
  className?: string
}

type Marker = { m: ML.Marker; root?: Root }

export const NearbyMap = forwardRef<NearbyMapHandle, NearbyMapProps>(function NearbyMap(
  { start, startZoom = 14, me, places, selected, onSelect, onMoved, padding = { top: 120, bottom: 320 }, className = 'relative h-80' }, ref) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<ML.Map | null>(null)
  const lib = useRef<typeof ML | null>(null)
  const pins = useRef<Marker[]>([])
  const meMark = useRef<ML.Marker | null>(null)
  const userMove = useRef(false)
  // A flyTo asked for before the map has loaded (the location often comes first).
  const pendingFly = useRef<{ p: LatLng; zoom?: number } | null>(null)
  const loaded = useRef(false)
  const props = useRef({ places, selected, onSelect, onMoved, padding, me })
  props.current = { places, selected, onSelect, onMoved, padding, me }
  // The first time the customer's location is known, the map goes there (unless they've moved it already).
  const centred = useRef(false)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  const bounds = (): Bounds | null => {
    const b = map.current?.getBounds()
    return b ? { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() } : null
  }

  useImperativeHandle(ref, () => ({
    flyTo: (p, zoom, liftPx = 0) => {
      const m = map.current
      if (!m || !loaded.current) { pendingFly.current = { p, zoom }; return }
      m.flyTo({ center: [p.lng, p.lat], zoom: zoom ?? Math.max(m.getZoom(), 14), offset: [0, -liftPx], essential: true })
    },
    fit: points => {
      const m = map.current, L = lib.current
      if (!m || !L || !points.length) return
      const pad = props.current.padding
      if (points.length === 1) { m.flyTo({ center: [points[0].lng, points[0].lat], zoom: 15, offset: [0, (pad.top - pad.bottom) / 2] }); return }
      const b = new L.LngLatBounds()
      points.forEach(p => b.extend([p.lng, p.lat]))
      m.fitBounds(b, { padding: { top: pad.top, bottom: pad.bottom, left: 40, right: 40 }, maxZoom: 16, duration: 600 })
    },
    bounds,
  }))

  // Create the map once.
  useEffect(() => {
    let live = true
    loadMapLibre().then(L => {
      if (!live || !el.current) return
      lib.current = L
      const m = new L.Map({
        container: el.current, style: MAP_STYLE, center: [start.lng, start.lat], zoom: startZoom,
        attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false,
      })
      m.touchZoomRotate.disableRotation()
      map.current = m
      const startMove = (e: { originalEvent?: unknown }) => { if (e.originalEvent) { userMove.current = true; centred.current = true } }
      m.on('dragstart', startMove); m.on('zoomstart', startMove)
      m.on('moveend', () => {
        drawPins()
        const b = bounds(); const c = m.getCenter()
        if (b) props.current.onMoved?.(b, { lat: c.lat, lng: c.lng }, userMove.current)
        userMove.current = false
      })
      m.on('click', () => props.current.onSelect(null))
      m.once('load', () => {
        if (!live) return
        loaded.current = true
        setReady(true); drawPins()
        const me0 = props.current.me
        const f = pendingFly.current ?? (me0 ? { p: me0, zoom: 14 } : null); pendingFly.current = null
        if (me0) centred.current = true
        if (f) m.jumpTo({ center: [f.p.lng, f.p.lat], zoom: f.zoom ?? 14 })
        // The first look: what's in view now (jumpTo above ends with moveend too).
        if (!f) { const b = bounds(); const c = m.getCenter(); if (b) props.current.onMoved?.(b, { lat: c.lat, lng: c.lng }, false) }
      })
      m.on('error', e => { if (!m.isStyleLoaded() && /style|fetch/i.test(String((e as any)?.error?.message ?? ''))) setFailed(true) })
    }).catch(() => { if (live) setFailed(true) })
    return () => {
      live = false
      pins.current.forEach(p => { p.m.remove(); queueMicrotask(() => p.root?.unmount()) })
      pins.current = []
      meMark.current?.remove()
      map.current?.remove(); map.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, [])

  function drawPins() {
    const m = map.current, L = lib.current
    if (!m || !L) return
    const old = pins.current
    pins.current = []
    const { places: list, selected: sel } = props.current
    const groups = cluster(list, p => m.project([p.lng, p.lat]))
    for (const g of groups) {
      const node = document.createElement('div')
      if (g.items.length === 1) {
        const p = g.items[0]
        const on = p.id === sel
        node.className = 'mp-pin'
        node.style.zIndex = on ? '3' : p.paid ? '2' : isOsm(p) ? '0' : '1'
        const root = createRoot(node)
        root.render(<Pin p={p} on={on} />)
        node.addEventListener('click', e => { e.stopPropagation(); props.current.onSelect(p.id) })
        pins.current.push({ m: new L.Marker({ element: node, anchor: 'bottom' }).setLngLat([p.lng, p.lat]).addTo(m), root })
      } else {
        const allOsm = g.items.every(isOsm)
        node.className = 'mp-cluster'
        node.style.zIndex = allOsm ? '0' : '1'
        node.textContent = String(g.items.length)
        node.setAttribute('role', 'button')
        node.setAttribute('aria-label', `${g.items.length} places - zoom in`)
        Object.assign(node.style, {
          width: '40px', height: '40px', borderRadius: '999px', background: allOsm ? OSM_GREY : '#1f5c52', color: '#fff', fontWeight: '700', fontSize: '14px',
          display: 'flex', alignItems: 'center', justifyContent: 'center', border: '3px solid #fff', boxShadow: '0 2px 8px rgba(0,0,0,.25)', cursor: 'pointer',
        })
        node.addEventListener('click', e => {
          e.stopPropagation()
          const b = new L.LngLatBounds(); g.items.forEach(p => b.extend([p.lng, p.lat]))
          m.fitBounds(b, { padding: 80, maxZoom: Math.min(m.getZoom() + 3, 18), duration: 500 })
        })
        pins.current.push({ m: new L.Marker({ element: node }).setLngLat([g.at.lng, g.at.lat]).addTo(m) })
      }
    }
    old.forEach(p => { p.m.remove(); const r = p.root; if (r) queueMicrotask(() => r.unmount()) })
  }

  // Redraw when the places or the selection change.
  useEffect(() => { if (ready) drawPins() }, [ready, places, selected]) // eslint-disable-line react-hooks/exhaustive-deps

  // The customer's blue dot.
  useEffect(() => {
    const m = map.current, L = lib.current
    if (!m || !L || !ready) return
    if (!me) { meMark.current?.remove(); meMark.current = null; return }
    if (!centred.current) { centred.current = true; if (!userMove.current) m.flyTo({ center: [me.lng, me.lat], zoom: Math.max(m.getZoom(), 14), essential: true }) }
    if (!meMark.current) {
      const node = document.createElement('div')
      node.setAttribute('aria-label', 'You are here')
      node.innerHTML = '<span style="position:absolute;left:50%;top:50%;width:56px;height:56px;margin:-28px;border-radius:999px;background:rgba(47,124,246,.16)"></span><span style="position:relative;display:block;width:18px;height:18px;border-radius:999px;background:#2f7cf6;border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.3)"></span>'
      meMark.current = new L.Marker({ element: node }).setLngLat([me.lng, me.lat]).addTo(m)
    } else meMark.current.setLngLat([me.lng, me.lat])
  }, [me, ready])

  return (
    <div className={className}>
      <div ref={el} className="absolute inset-0" style={{ width: "100%", height: "100%" }} />
      {failed && (
        <div className="absolute inset-0 flex items-center justify-center bg-surface text-center px-8">
          <p className="text-[13.5px] text-text-muted">The map couldn't load - check your connection. The list below still works.</p>
        </div>
      )}
    </div>
  )
})

/** One place's pin: its category icon on its colour; bigger when picked, with "approx" shown as a soft ring. */
function Pin({ p, on }: { p: NearbyPlace; on: boolean }) {
  const osm = isOsm(p)
  const color = osm ? OSM_GREY : pinColor(p.category)
  const size = on ? 44 : osm ? 26 : 32
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: 'pointer' }} aria-label={p.name} role="button">
      <span style={{ width: size, height: size, borderRadius: 999, background: color, border: '2.5px solid #fff', boxShadow: '0 2px 6px rgba(0,0,0,.28)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', outline: p.approx ? `6px solid ${color}33` : undefined }}>
        <CategoryIcon category={p.category} style={{ width: on ? 21 : osm ? 13 : 16, height: on ? 21 : osm ? 13 : 16, strokeWidth: 2.2 }} />
      </span>
      <span style={{ width: 0, height: 0, marginTop: -2, borderLeft: '6px solid transparent', borderRight: '6px solid transparent', borderTop: `8px solid ${color}` }} />
      {!on && (
        <span style={{ marginTop: 1, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: osm ? 10 : 11, fontWeight: 600, color: osm ? '#5a6068' : '#1d1d1b', background: 'rgba(255,255,255,.85)', borderRadius: 4, padding: '0 4px' }}>{p.name}</span>
      )}
    </div>
  )
}

