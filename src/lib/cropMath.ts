// src/lib/cropMath.ts
//
// The maths behind the profile-photo crop screen (components/ui/PhotoCropper):
// the photo sits under a fixed square crop window (shown as a circle); the
// person moves it (x, y = offset of the photo's centre from the window's
// centre, in screen px) and zooms it (scale = screen px per photo px).

export interface CropState { scale: number; x: number; y: number }

/** Smallest zoom at which the photo still covers the whole window. */
export function minScaleFor(imgW: number, imgH: number, win: number): number {
  return Math.max(win / imgW, win / imgH)
}

/** Keeps the window fully covered: the scale is at least the cover size and
 *  the photo can't be moved so far that an edge shows inside the window. */
export function clampCrop(s: CropState, imgW: number, imgH: number, win: number, maxZoom = 5): CropState {
  const min = minScaleFor(imgW, imgH, win)
  const scale = Math.min(Math.max(s.scale, min), min * maxZoom)
  const maxX = Math.max(0, (imgW * scale - win) / 2)
  const maxY = Math.max(0, (imgH * scale - win) / 2)
  return { scale, x: Math.min(maxX, Math.max(-maxX, s.x)), y: Math.min(maxY, Math.max(-maxY, s.y)) }
}

/** The part of the photo (in photo pixels) inside the window. */
export function cropRect(s: CropState, imgW: number, imgH: number, win: number): { sx: number; sy: number; size: number } {
  const size = win / s.scale
  return { sx: imgW / 2 - (win / 2 + s.x) / s.scale, sy: imgH / 2 - (win / 2 + s.y) / s.scale, size }
}

/** Zoom to `next` keeping the photo point under (px, py) (relative to the
 *  window's centre) where it is - pinch and wheel zoom around the fingers. */
export function zoomAround(s: CropState, next: number, px: number, py: number): CropState {
  const k = next / s.scale
  return { scale: next, x: px - (px - s.x) * k, y: py - (py - s.y) * k }
}
