// src/lib/photoThumb.ts
//
// A profile photo as a tiny embedded image (data: URL, ~96 px JPEG) for the
// wallet's passcode screen. That page loads nothing from the network (its
// security policy allows no image hosts), so the app hands it the picture
// itself, next to the name it already shows. One conversion per photo per
// session.
const done = new Map<string, string | null>()
const running = new Map<string, Promise<string | null>>()

const SIZE = 96
/** Wallet-side limit (wallet-frame/src/main.ts summaryParam). */
export const PHOTO_MAX_CHARS = 24_000

/** The thumbnail if it's ready now (null: none / not yet). */
export function peekThumb(url: string | null | undefined): string | null {
  const u = url ? url.split('?')[0] : ''
  return u ? done.get(u) ?? null : null
}

/** Makes (once) the thumbnail for this photo URL. Null if it can't be read. */
export function makeThumb(url: string | null | undefined): Promise<string | null> {
  const u = url ? url.split('?')[0] : ''
  if (!u || typeof document === 'undefined') return Promise.resolve(null)
  if (done.has(u)) return Promise.resolve(done.get(u) ?? null)
  const had = running.get(u)
  if (had) return had
  const run = new Promise<string | null>(resolve => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.decoding = 'async'
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = SIZE; c.height = SIZE
        const ctx = c.getContext('2d')
        if (!ctx) return resolve(null)
        // Centre square (photos saved by the crop screen are square already).
        const s = Math.min(img.naturalWidth, img.naturalHeight)
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, SIZE, SIZE)
        ctx.drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, SIZE, SIZE)
        const data = c.toDataURL('image/jpeg', 0.8)
        resolve(data.length <= PHOTO_MAX_CHARS ? data : null)
      } catch { resolve(null) } // a host without CORS taints the canvas: no photo
    }
    img.onerror = () => resolve(null)
    img.src = u
  }).then(v => { done.set(u, v); running.delete(u); return v })
  running.set(u, run)
  return run
}
