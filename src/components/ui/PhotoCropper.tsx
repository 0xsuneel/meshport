// src/components/ui/PhotoCropper.tsx
//
// Crop a new profile photo before it's uploaded, as WhatsApp does: the photo
// fills a dark screen under a round frame; drag to move it, pinch (or the
// slider / mouse wheel) to zoom, Done saves exactly what's inside the frame
// as a square image. Avatars everywhere show that square, so the picture is
// framed the same on every screen.
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { clampCrop, cropRect, minScaleFor, zoomAround, type CropState } from '@/lib/cropMath'
import { useBackLayer } from '@/lib/backLayers'

const OUT = 640 // saved image: OUT x OUT px

interface Props {
  file: File
  onCancel: () => void
  /** The cropped square photo (JPEG). */
  onDone: (blob: Blob) => void
}

export function PhotoCropper({ file, onCancel, onDone }: Props) {
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [failed, setFailed] = useState(false)
  const [win, setWin] = useState(() => Math.min(320, Math.round((typeof window !== 'undefined' ? window.innerWidth : 360) - 48)))
  const [crop, setCrop] = useState<CropState>({ scale: 1, x: 0, y: 0 })
  const [busy, setBusy] = useState(false)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const stageRef = useRef<HTMLDivElement>(null)
  const cropRef = useRef(crop); cropRef.current = crop

  useBackLayer(true, onCancel)

  // Load the photo (the browser applies the camera's rotation).
  useEffect(() => {
    const url = URL.createObjectURL(file)
    const el = new Image()
    el.onload = () => {
      setImg(el)
      setCrop(clampCrop({ scale: 0, x: 0, y: 0 }, el.naturalWidth, el.naturalHeight, win))
    }
    el.onerror = () => setFailed(true)
    el.src = url
    return () => URL.revokeObjectURL(url)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file])

  useEffect(() => {
    const onResize = () => setWin(Math.min(320, window.innerWidth - 48))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const set = (next: CropState) => { if (img) setCrop(clampCrop(next, img.naturalWidth, img.naturalHeight, win)) }
  const center = () => {
    const r = stageRef.current?.getBoundingClientRect()
    return r ? { cx: r.left + r.width / 2, cy: r.top + r.height / 2 } : { cx: 0, cy: 0 }
  }

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId)
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const prev = pointers.current.get(e.pointerId)
    if (!prev || !img) return
    const pts = pointers.current
    const s = cropRef.current
    if (pts.size >= 2) {
      // Pinch: zoom by the change in finger distance, around their midpoint.
      const [a, b] = [...pts.entries()]
      const other = a[0] === e.pointerId ? b[1] : a[1]
      const before = Math.hypot(prev.x - other.x, prev.y - other.y)
      const after = Math.hypot(e.clientX - other.x, e.clientY - other.y)
      if (before > 0) {
        const { cx, cy } = center()
        const mx = (e.clientX + other.x) / 2 - cx, my = (e.clientY + other.y) / 2 - cy
        set(zoomAround(s, s.scale * (after / before), mx, my))
      }
    } else {
      set({ ...s, x: s.x + (e.clientX - prev.x), y: s.y + (e.clientY - prev.y) })
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY })
  }
  const onPointerUp = (e: React.PointerEvent) => { pointers.current.delete(e.pointerId) }
  const onWheel = (e: React.WheelEvent) => {
    if (!img) return
    const { cx, cy } = center()
    const s = cropRef.current
    set(zoomAround(s, s.scale * Math.exp(-e.deltaY * 0.0015), e.clientX - cx, e.clientY - cy))
  }

  const min = img ? minScaleFor(img.naturalWidth, img.naturalHeight, win) : 1
  const zoom = img ? crop.scale / min : 1 // 1x .. 5x

  const done = async () => {
    if (!img || busy) return
    setBusy(true)
    try {
      const { sx, sy, size } = cropRect(crop, img.naturalWidth, img.naturalHeight, win)
      const canvas = document.createElement('canvas')
      canvas.width = OUT; canvas.height = OUT
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no canvas')
      ctx.imageSmoothingQuality = 'high'
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, OUT, OUT) // a see-through PNG gets white, not black
      ctx.drawImage(img, sx, sy, size, size, 0, 0, OUT, OUT)
      const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.88))
      if (!blob) throw new Error('encode failed')
      onDone(blob)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  const imgW = img ? img.naturalWidth * crop.scale : 0
  const imgH = img ? img.naturalHeight * crop.scale : 0

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Crop photo"
      style={{ position: 'fixed', inset: 0, zIndex: 10000, background: '#000', display: 'flex', flexDirection: 'column', userSelect: 'none', touchAction: 'none' }}>
      <div style={{ paddingTop: 'calc(var(--safe-top) + 14px)', paddingBottom: 6, textAlign: 'center', color: '#fff', fontSize: 16, fontWeight: 700 }}>
        Move and scale
      </div>

      {/* The photo under the round frame */}
      <div ref={stageRef}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onWheel={onWheel}
        style={{ position: 'relative', flex: 1, overflow: 'hidden', cursor: 'grab', touchAction: 'none' }}>
        {img && (
          <img src={img.src} alt="" draggable={false}
            style={{
              position: 'absolute', left: '50%', top: '50%', width: imgW, height: imgH, maxWidth: 'none',
              transform: `translate(calc(-50% + ${crop.x}px), calc(-50% + ${crop.y}px))`, pointerEvents: 'none',
            }} />
        )}
        {/* Dim everything outside the circle; a thin white ring marks it. */}
        <div aria-hidden style={{
          position: 'absolute', left: '50%', top: '50%', width: win, height: win, transform: 'translate(-50%, -50%)',
          borderRadius: '50%', boxShadow: '0 0 0 9999px rgba(0,0,0,0.62)', border: '1.5px solid rgba(255,255,255,0.85)', pointerEvents: 'none',
        }} />
        {failed && (
          <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: '#fff', fontSize: 14, padding: 24, textAlign: 'center' }}>
            Couldn't open this photo. Try another one.
          </div>
        )}
      </div>

      {/* Zoom slider (also for a mouse / no pinch) */}
      <div style={{ padding: '14px 32px 6px', display: 'flex', alignItems: 'center', gap: 12 }}>
        <span aria-hidden style={{ color: '#fff', opacity: 0.7, fontSize: 14 }}>−</span>
        <input type="range" min={1} max={5} step={0.01} value={zoom} aria-label="Zoom" disabled={!img}
          onChange={e => { if (img) { const s = cropRef.current; set(zoomAround(s, min * Number(e.target.value), 0, 0)) } }}
          style={{ flex: 1, accentColor: '#fff' }} />
        <span aria-hidden style={{ color: '#fff', opacity: 0.7, fontSize: 18 }}>+</span>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 28px calc(var(--safe-bottom) + 18px)' }}>
        <button type="button" onClick={onCancel} style={{ background: 'none', border: 0, color: '#fff', fontSize: 16, fontWeight: 600, padding: '10px 4px', cursor: 'pointer' }}>
          Cancel
        </button>
        <button type="button" onClick={done} disabled={!img || busy || failed}
          style={{ background: 'none', border: 0, color: '#fff', fontSize: 16, fontWeight: 700, padding: '10px 4px', cursor: 'pointer', opacity: !img || busy || failed ? 0.5 : 1 }}>
          {busy ? 'Saving…' : 'Done'}
        </button>
      </div>
    </div>,
    document.body,
  )
}
