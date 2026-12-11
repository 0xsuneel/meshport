// ── Status bar tint ─────────────────────────────────────────────────────────
// The browser's status bar (and the installed web app's) follows
// <meta name="theme-color">, which otherwise stays at the page's own colour.
// A screen that is all colour at its top - the success flash, the success
// page's band, Home's teal band - would otherwise sit under a white / black
// strip (19 Nov 2026). While such a screen is up it tints the bar to its own
// top colour; when it goes, the page's colour comes back.
//
// Instant (29 Nov): the tint goes on before the screen's first paint
// (layout effect) and comes off the moment the screen goes - no hold through
// the page slide, which read as the bar lagging / animating behind the page. The theme (light / dark) goes through refreshStatusBar
// too, so it never writes over a tint that is up.
import { useLayoutEffect } from 'react'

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

// Home's teal follows the page on screen (29 Nov): on a phone, Home (/) and
// Business Home (/business) are teal, every other page the page colour. The
// bar changes WITH the page: PageTransition switches it when the sliding page
// reaches halfway across (showPathAfter), a tab switch the moment the new
// tab is drawn (showPathNow). A screen with no page slide (sign-in, the lock
// screen…) still follows its address shortly after it changes (fallback).
const TEAL_PATHS = new Set(['/', '/business'])
// Full-screen camera: black at the top in both themes.
const BLACK_PATHS = new Set(['/scanner'])
const norm = (p: string) => p.replace(/\/+$/, '') || '/'
let shownPath = typeof window !== 'undefined' ? norm(window.location.pathname) : '/'
let pathTimer: ReturnType<typeof setTimeout> | null = null
function routeTint(): string | null {
  if (typeof window === 'undefined') return null
  if (window.matchMedia('(min-width: 980px)').matches) return null
  if (BLACK_PATHS.has(shownPath)) return '#000000'
  if (!TEAL_PATHS.has(shownPath)) return null
  const dark = document.documentElement.getAttribute('data-theme') === 'dark'
  // Home's soft style (11 Dec 2026): pale mint in light, deep teal in dark.
  if (shownPath === '/') return dark ? '#0e4f49' : '#bfe3d9'
  return dark ? '#0e4f49' : '#12665f'
}
/** The page now on screen is `path`: the bar takes its colour at once. */
export function showPathNow(path: string) {
  if (pathTimer) { clearTimeout(pathTimer); pathTimer = null }
  shownPath = norm(path)
  refreshStatusBar()
}
/** `path` will be the page on screen in `ms` (halfway through its slide). */
export function showPathAfter(path: string, ms: number) {
  if (pathTimer) clearTimeout(pathTimer)
  pathTimer = setTimeout(() => { pathTimer = null; shownPath = norm(path); refreshStatusBar() }, Math.max(0, ms))
}
/** A bottom tab tapped: the bar is asked for the tab's colour now, before the
 *  tab is drawn - the phone applies it a few frames late, so asking first
 *  lands it with the tab. */
export function tabTapped(path: string) { showPathNow(path) }

/** The bar colour a page would give (null: the page colour) - PageTransition
 *  cross-fades a tab switch only when this changes. */
export function tintForPath(path: string): string | null {
  const keep = shownPath
  shownPath = norm(path)
  const t = routeTint()
  shownPath = keep
  return t
}
const FALLBACK_MS = 350
// Pages inside a PageTransition set the bar when they're actually drawn. The
// timer below is only for screens without one (sign-in, lock): on a page
// still loading (Scan's camera code) it turned the bar black over Home for
// ~12 frames (30 Nov screen recording).
let transitionHosts = 0
/** A PageTransition is mounted: it sets the bar itself (returns the unregister). */
export function registerTransitionHost(): () => void {
  transitionHosts += 1
  return () => { transitionHosts = Math.max(0, transitionHosts - 1) }
}
if (typeof window !== 'undefined' && !(window as unknown as { __mpBarHooked?: boolean }).__mpBarHooked) {
  (window as unknown as { __mpBarHooked?: boolean }).__mpBarHooked = true
  const later = () => { if (transitionHosts === 0) showPathAfter(window.location.pathname, FALLBACK_MS) }
  for (const k of ['pushState', 'replaceState'] as const) {
    const orig = history[k].bind(history)
    history[k] = ((...args: Parameters<History['pushState']>) => { orig(...args); later() }) as History['pushState']
  }
  window.addEventListener('popstate', later)
}

/** Puts the bar in the top tint, or the page's colour when none is up. Safe to call any time. */
export function refreshStatusBar() {
  if (typeof document === 'undefined') return
  const top = stack.length ? stack[stack.length - 1].hex : routeTint()
  const color = top ?? pageColor()
  const meta = document.getElementById('mp-theme-color')
  if (meta && meta.getAttribute('content') !== color) meta.setAttribute('content', color)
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
