// ── Status bar tint ─────────────────────────────────────────────────────────
// The browser's status bar (and the installed web app's) follows
// <meta name="theme-color">, which otherwise stays at the page's own colour.
// A screen that is all colour at its top - the success flash, the success
// page's band, Home's teal band - would otherwise sit under a white / black
// strip (19 Nov 2026). While such a screen is up it tints the bar to its own
// top colour; when it goes, the page's colour comes back. Inside the Median
// app shell the native bar is set through its bridge instead (lib/median.ts).
//
// Instant (29 Nov): the tint goes on before the screen's first paint
// (layout effect) and comes off the moment the screen goes - no hold through
// the page slide, which read as the bar lagging / animating behind the page. The theme (light / dark) goes through refreshStatusBar
// too, so it never writes over a tint that is up.
import { useLayoutEffect } from 'react'
import { setMedianStatusBarColor } from './median'

type Entry = { hex: string }
const stack: Entry[] = []

const pageColor = () => document.documentElement.getAttribute('data-theme') === 'dark' ? '#000000' : '#F5F4F0'

/** Any CSS colour (vars, color-mix…) as #rrggbb, read back from a painted pixel. */
function toHex(css: string): string | null {
  if (/^#[0-9a-f]{6}$/i.test(css)) return css.toLowerCase()
  try {
    const probe = document.createElement('span')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none'
    probe.style.color = css
    document.body.appendChild(probe)
    const resolved = getComputedStyle(probe).color
    probe.remove()
    const c = document.createElement('canvas'); c.width = c.height = 1
    const ctx = c.getContext('2d')
    if (!ctx) return null
    ctx.fillStyle = resolved
    ctx.fillRect(0, 0, 1, 1)
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
    return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`
  } catch { return null }
}

// Home's teal follows the address (29 Nov): on a phone, Home (/) and
// Business Home (/business) are teal, every other page is the page colour -
// decided the moment the address changes (pushState / replaceState /
// back-forward), before React draws anything, so the bar never lags behind
// the screen. The lock screen and sign-in have their own addresses.
const TEAL_PATHS = new Set(['/', '/business'])
function routeTint(): string | null {
  if (typeof window === 'undefined') return null
  if (window.matchMedia('(min-width: 980px)').matches) return null
  const path = window.location.pathname.replace(/\/+$/, '') || '/'
  if (!TEAL_PATHS.has(path)) return null
  return document.documentElement.getAttribute('data-theme') === 'dark' ? '#0e4f49' : '#12665f'
}
if (typeof window !== 'undefined' && !(window as unknown as { __mpBarHooked?: boolean }).__mpBarHooked) {
  (window as unknown as { __mpBarHooked?: boolean }).__mpBarHooked = true
  for (const k of ['pushState', 'replaceState'] as const) {
    const orig = history[k].bind(history)
    history[k] = ((...args: Parameters<History['pushState']>) => { orig(...args); refreshStatusBar() }) as History['pushState']
  }
  window.addEventListener('popstate', () => refreshStatusBar())
}

let shown: string | null | undefined
/** Puts the bar in the top tint, or the page's colour when none is up. Safe to call any time. */
export function refreshStatusBar(force = false) {
  if (typeof document === 'undefined') return
  const top = stack.length ? stack[stack.length - 1].hex : routeTint()
  const color = top ?? pageColor()
  const meta = document.getElementById('mp-theme-color')
  if (meta && meta.getAttribute('content') !== color) meta.setAttribute('content', color)
  if (force || shown !== top) { shown = top; setMedianStatusBarColor(top) }
}

/**
 * Tints the status bar to `css` while the calling screen is mounted (null:
 * leave it). `holdMs`: how long the tint stays after the screen goes - a
 * whole page (Home) keeps it through the page slide taking it away.
 */
export function useStatusBarTint(css: string | null, holdMs: number | (() => number) = 0) {
  useLayoutEffect(() => {
    if (!css || typeof document === 'undefined') return
    const hex = toHex(css)
    if (!hex) return
    const entry: Entry = { hex }
    stack.push(entry)
    refreshStatusBar()
    return () => {
      const drop = () => {
        const i = stack.indexOf(entry)
        if (i >= 0) stack.splice(i, 1)
        refreshStatusBar()
      }
      const ms = typeof holdMs === 'function' ? holdMs() : holdMs
      if (ms > 0) setTimeout(drop, ms); else drop()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- holdMs is read when the screen goes, not a reason to re-tint
  }, [css])
}
