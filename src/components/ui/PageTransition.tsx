import { PUSH_OPEN_MS, PUSH_BACK_MS, PUSH_EASE_CSS, PUSH_PARALLAX, DESKTOP_FADE_KEYFRAMES, DESKTOP_FADE_MS, FRAME_ENTRY_PX, FRAME_ENTRY_MS } from '@/lib/motion'
import { medianSeeThroughBar } from '@/lib/median'
import { showPathNow, showPathAfter, tintForPath } from '@/lib/statusBarTint'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useNavigationType } from 'react-router-dom'
import { pushLook } from '@/lib/pushLook'
import { replaceClonedFrames, replaceClonedImages, renameSvgRefs, isSvgRefTarget } from '@/lib/snapshotFrames'
import { useReducedMotion } from 'framer-motion'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useNavDirection } from '@/hooks/useNavDirection'
import { browserAnimatedBack } from '@/lib/uaBackTransition'

interface PageTransitionProps {
  children: ReactNode
  /** Usually the route pathname - a new key = a new page. */
  locationKey: string
}

// ── Native page push (like PhonePe / Google Pay on a phone) ────────────────
// Open:  the new page slides in from the right edge while the old page shifts
//        left and dims behind it.
// Back:  the current page slides off to the right while the previous page
//        comes back from the left and brightens.
// Tabs:  an instant switch.     First load / reload: no animation at all.
//
// The old page is shown as a frozen PICTURE (a DOM copy, taken just before
// React swaps the pages) - never a second live copy - so no page logic,
// subscription or effect ever runs twice. Everything moves with the
// browser's own animation engine (Web Animations on transform/opacity), on
// the compositor, and the first frame is set before paint: no flicker.
const OPEN_MS = PUSH_OPEN_MS
/** A tab switch that changes the bar's colour: a cross-fade this long (off - see willFade). */
const TAB_FADE = false as boolean
const TAB_FADE_MS = 200
/** When the slide (EASE_OUT) has covered half the screen, as a share of its time. */
const BAR_AT = 0.12
const BACK_MS = PUSH_BACK_MS
const EASE = PUSH_EASE_CSS
const PARALLAX = PUSH_PARALLAX

type Snapshot = {
  key: string; node: HTMLElement; scrolls: Array<[number, number, number]>
  /** Where the old page sat inside the app shell. */
  top: number; height: number
  /** Picture of the bottom tab bar, if it was showing. */
  nav: HTMLElement | null
}

const shellOf = (el: HTMLElement) => (el.closest('[data-page-shell]') as HTMLElement | null) ?? el.parentElement ?? el

/** A frozen, non-interactive copy of the page as it looks right now. */
function takeSnapshot(page: HTMLElement, key: string): Snapshot {
  const node = page.cloneNode(true) as HTMLElement
  // Wallet frames (recovery phrase, private key, passkey) must not load again in the copy.
  replaceClonedFrames(page, node)
  // Avatars / token logos paint at once in the picture instead of blinking out.
  replaceClonedImages(page, node)
  // Icons that paint through an SVG mask keep it (renamed): ids are dropped below.
  renameSvgRefs(node)
  const orig = page.querySelectorAll<HTMLElement>('*')
  const copy = node.querySelectorAll<HTMLElement>('*')
  const scrolls: Array<[number, number, number]> = []
  if (page.scrollTop || page.scrollLeft) scrolls.push([-1, page.scrollTop, page.scrollLeft])
  for (let i = 0; i < orig.length && i < copy.length; i++) {
    const o = orig[i], c = copy[i]
    if (o.scrollTop || o.scrollLeft) scrolls.push([i, o.scrollTop, o.scrollLeft])
    if (o instanceof HTMLCanvasElement && c instanceof HTMLCanvasElement) {
      try { c.getContext('2d')?.drawImage(o, 0, 0) } catch { /* tainted - leave blank */ }
    } else if ((o instanceof HTMLInputElement || o instanceof HTMLTextAreaElement) && (c instanceof HTMLInputElement || c instanceof HTMLTextAreaElement)) {
      c.value = o.value
    }
    // No duplicate ids / test hooks while the copy is on screen.
    if (c.id && !isSvgRefTarget(c)) c.removeAttribute('id')
    // The picture slides away under the new page: a frosted header in it
    // would be re-blurred every frame of the slide (costly on iPhone) for
    // no visible gain.
    if (c.style.backdropFilter) { c.style.backdropFilter = ''; c.style.setProperty('-webkit-backdrop-filter', '') }
    if (c.hasAttribute('data-amount-keypad-sheet')) c.removeAttribute('data-amount-keypad-sheet')
  }
  node.removeAttribute('id')
  const shell = shellOf(page)
  const sr = shell.getBoundingClientRect(), pr = page.getBoundingClientRect()
  const liveNav = shell.querySelector<HTMLElement>('[data-bottom-nav]')
  const nav = liveNav ? (liveNav.cloneNode(true) as HTMLElement) : null
  if (nav) renameSvgRefs(nav)
  nav?.querySelectorAll('[id]').forEach(e => { if (!isSvgRefTarget(e)) e.removeAttribute('id') })
  nav?.querySelectorAll<HTMLElement>('*').forEach(e => { if (e.style.backdropFilter) { e.style.backdropFilter = ''; e.style.setProperty('-webkit-backdrop-filter', '') } })
  return { key, node, scrolls, top: pr.top - sr.top, height: pr.height, nav }
}

export function PageTransition({ children, locationKey }: PageTransitionProps) {
  const reduceMotion = useReducedMotion()
  const nav = useNavDirection()
  const navType = useNavigationType()
  // Desktop keeps a light fade (no sliding in a sidebar layout) and must not
  // clip: AppLayout's own scroller reaches a tall page's tail.
  const isDesktop = useMediaQuery('(min-width: 980px)')

  const hostRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  const shownKey = useRef(locationKey)
  const snap = useRef<Snapshot | null>(null)
  const cleanup = useRef<(() => void) | null>(null)

  // A back the browser already animated (iOS edge swipe, Android predictive
  // back): its own slide is the transition - ours on top showed it twice.
  const uaBack = navType === 'POP' && browserAnimatedBack()
  const willSlide = !isDesktop && !reduceMotion && !uaBack && (nav === 'forward' || nav === 'back')
  // A tab switch that changes the status bar's colour (Home ↔ the others,
  // Scan): a short cross-fade, the bar switching halfway - as a slide does.
  const prevPath = useRef(typeof window !== 'undefined' ? window.location.pathname : '/')
  // Not inside the app with a see-through bar: there the page shows through
  // it, and tabs switch instantly like a native app (PhonePe).
  // Off (29 Nov): measured on a phone, the fade put the page's top a few
  // frames ahead of the bar. Tabs cut instantly, like PhonePe; the bar is
  // asked for at the tap (BottomNav) to be ready with the tab.
  const willFade = TAB_FADE && !isDesktop && !reduceMotion && nav === 'tab' && !medianSeeThroughBar()
    && typeof window !== 'undefined' && tintForPath(prevPath.current) !== tintForPath(window.location.pathname)

  // The page is about to change: picture the old one while it's still on
  // screen (render runs before React touches the DOM).
  if ((willSlide || willFade) && shownKey.current !== locationKey && snap.current?.key !== locationKey && pageRef.current) {
    try { snap.current = takeSnapshot(pageRef.current, locationKey) } catch { snap.current = null }
  }

  useLayoutEffect(() => {
    if (shownKey.current === locationKey) return
    shownKey.current = locationKey
    // A new navigation mid-animation: finish the previous one at once.
    cleanup.current?.()
    cleanup.current = null
    // The status bar follows this page (lib/statusBarTint): at once, unless
    // it slides in - then when it's halfway across (below).
    const path = window.location.pathname
    prevPath.current = path
    let barSet = false
    const barNow = () => { if (!barSet) { barSet = true; showPathNow(path) } }

    const page = pageRef.current
    const host = hostRef.current
    const s = snap.current
    snap.current = null
    if (!page || !host || reduceMotion) { barNow(); return }

    if (isDesktop) {
      // A new page opens at its top: the desktop content column is one
      // shared scroller, so it kept the previous page's scroll position.
      const scroller = host.closest<HTMLElement>('[data-desktop-content]')
      if (scroller) scroller.scrollTop = 0
      // Content area only (sidebar and header stay): a quick cross-fade,
      // like desktop apps - no sliding.
      page.animate(DESKTOP_FADE_KEYFRAMES, { duration: DESKTOP_FADE_MS, easing: EASE })
      barNow()
      return
    }
    // Tabs switch instantly, like a native tab bar. A fade from opacity 0
    // showed an empty screen for as long as the new tab's first render took.
    if (nav === 'tab') {
      if (!willFade || !s || s.key !== locationKey) { barNow(); return }
      // The old tab's picture fades out over the new one; the bar switches
      // when it's half gone (TAB_FADE_MS, symmetrical easing → halfway).
      const shell = shellOf(host)
      const liveNav = shell.querySelector<HTMLElement>('[data-bottom-nav]')
      const navZ = liveNav ? (parseInt(getComputedStyle(liveNav).zIndex, 10) || 30) : 30
      const layer = document.createElement('div')
      layer.setAttribute('aria-hidden', 'true')
      layer.className = 'mp-page-snapshot'
      Object.assign(layer.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden', zIndex: String(navZ - 1) })
      Object.assign(s.node.style, { position: 'absolute', left: '0', right: '0', top: `${s.top}px`, height: `${s.height}px`, flex: 'none', background: 'var(--bg)' })
      layer.appendChild(s.node)
      shell.appendChild(layer)
      const copies = s.node.querySelectorAll<HTMLElement>('*')
      for (const [i, t, l] of s.scrolls) { const el = i === -1 ? s.node : copies[i]; if (el) { el.scrollTop = t; el.scrollLeft = l } }
      const fade = layer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: TAB_FADE_MS, easing: 'ease-in-out', fill: 'both' })
      barSet = true
      // Its timer fires a frame late: 40% lands on halfway.
      void fade.ready.then(() => showPathAfter(path, TAB_FADE_MS * 0.4), () => showPathNow(path))
      let gone = false
      const end = () => { if (gone) return; gone = true; try { fade.cancel() } catch { /* */ } layer.remove(); if (cleanup.current === end) cleanup.current = null }
      cleanup.current = end
      fade.finished.then(end, end)
      return
    }
    if (!willSlide || !s || s.key !== locationKey) { barNow(); return }

    const back = nav === 'back'
    const duration = back ? BACK_MS : OPEN_MS
    const opts: KeyframeAnimationOptions = { duration, easing: EASE, fill: 'both' }

    // The whole app shell (page + bottom tab bar) is the stage.
    const shell = shellOf(host)
    const liveNav = shell.querySelector<HTMLElement>('[data-bottom-nav]')
    const navZ = liveNav ? (parseInt(getComputedStyle(liveNav).zIndex, 10) || 30) : 30
    const navBoth = !!(liveNav && s.nav)          // tab bar on both pages: it stays put
    const navArrives = !!(liveNav && !s.nav)      // it belongs to the new page: moves with it

    // Old page picture (with its tab bar, if the new page has none).
    const layer = document.createElement('div')
    layer.setAttribute('aria-hidden', 'true')
    // The picture must not replay CSS entrance animations (they restart on a
    // cloned node, blinking parts of the old page out and back in).
    layer.className = 'mp-page-snapshot'
    Object.assign(layer.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden', willChange: 'transform' })
    Object.assign(s.node.style, { position: 'absolute', left: '0', right: '0', top: `${s.top}px`, height: `${s.height}px`, flex: 'none', background: 'var(--bg)' })
    layer.appendChild(s.node)
    if (s.nav && !liveNav) layer.appendChild(s.nav)
    // A dim veil over whichever page sits underneath.
    const look = pushLook()
    const veil = document.createElement('div')
    Object.assign(veil.style, { position: 'absolute', inset: '0', background: '#000', pointerEvents: 'none', opacity: '0' })

    // Stacking: the page in front is on top; the tab bar stays on top when
    // both pages have it; when it arrives with the page underneath (back),
    // it goes under the veil and the sliding picture.
    const zBelow = 1, zVeil = back && navArrives ? navZ + 1 : 2, zFront = back && navArrives ? navZ + 2 : 3
    const prevPage = { position: page.style.position, zIndex: page.style.zIndex, background: page.style.background, boxShadow: page.style.boxShadow, willChange: page.style.willChange }
    Object.assign(page.style, { position: 'relative', zIndex: String(back ? zBelow : zFront), background: 'var(--bg)', willChange: 'transform' })
    layer.style.zIndex = String(back ? zFront : zBelow)
    veil.style.zIndex = String(zVeil)
    if (navBoth) { layer.style.zIndex = String(Math.min(Number(layer.style.zIndex), navZ - 1)); veil.style.zIndex = String(Math.min(zVeil, navZ - 1)) }
    shell.appendChild(layer)
    shell.appendChild(veil)
    const copies = s.node.querySelectorAll<HTMLElement>('*')
    for (const [i, t, l] of s.scrolls) {
      const el = i === -1 ? s.node : copies[i]
      if (el) { el.scrollTop = t; el.scrollLeft = l }
    }
    (back ? layer : page).style.boxShadow = look.shadow

    const anims: Animation[] = back
      ? [
          layer.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], opts),
          page.animate([{ transform: `translateX(${PARALLAX})` }, { transform: 'translateX(0)' }], opts),
          veil.animate([{ opacity: look.dim }, { opacity: 0 }], opts),
        ]
      : [
          page.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], opts),
          layer.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${PARALLAX})` }], opts),
          veil.animate([{ opacity: 0 }, { opacity: look.dim }], opts),
        ]
    // A tab bar that belongs to the new page travels with it.
    if (navArrives && liveNav) {
      anims.push(liveNav.animate(back
        ? [{ transform: `translateX(${PARALLAX})` }, { transform: 'translateX(0)' }]
        : [{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], opts))
    }

    // The bar changes as the page crosses halfway: with this ease-out curve
    // that is 16% of the slide time; the timer fires a frame late, so 12%.
    barSet = true
    void anims[0].ready.then(() => showPathAfter(path, duration * BAR_AT), () => showPathNow(path))

    let done = false
    const finish = () => {
      if (done) return
      done = true
      anims.forEach(a => { try { a.cancel() } catch { /* already gone */ } })
      layer.remove()
      veil.remove()
      Object.assign(page.style, prevPage)
      if (cleanup.current === finish) cleanup.current = null
    }
    cleanup.current = finish
    Promise.all(anims.map(a => a.finished)).then(finish, finish)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [locationKey])

  // First page of a new frame reached by a navigation (landing → sign-in,
  // the last sign-up step → Home): there's no old page in this frame to
  // slide over, so the page glides in a short way and fades up instead of
  // cutting in. A first load / reload (nav 'none') still shows at once.
  useLayoutEffect(() => {
    const page = pageRef.current
    // Entering a new frame is moving on (landing → sign-in, sign-up → Home),
    // unless it came from the browser's back button. A first load / reload
    // (a POP with nothing before it) shows at once.
    const dir = navType === 'POP' ? (nav === 'none' ? null : 'back') : 'forward'
    if (!page || reduceMotion || isDesktop || !dir || (navType === 'POP' && browserAnimatedBack())) return
    const a = page.animate([
      { opacity: 0, transform: `translateX(${dir === 'back' ? -FRAME_ENTRY_PX : FRAME_ENTRY_PX}px)` },
      { opacity: 1, transform: 'none' },
    ], { duration: FRAME_ENTRY_MS, easing: EASE })
    return () => a.cancel()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Never leave a picture behind if the shell unmounts mid-animation.
  useLayoutEffect(() => () => cleanup.current?.(), [])

  return (
    <div ref={hostRef} data-no-scroll=""
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: isDesktop ? 'visible' : 'hidden' }}>
      <div key={locationKey} ref={pageRef} data-no-scroll=""
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: isDesktop ? 'visible' : 'hidden' }}>
        {children}
      </div>
    </div>
  )
}
