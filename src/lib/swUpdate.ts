// ── App updates: switch versions only when it's safe ───────────────────────
// How it works now (like X, Gmail, Slack and other web apps):
//   • Opening or refreshing the app loads the live page from the server
//     (sw.ts), so it is already the newest version - nothing to wait for.
//   • Every deploy publishes /version.json (vite.config.ts). The open app
//     compares it with its own build (__MP_BUILD__) on load, when it comes
//     back to the screen and every minute - a ~50-byte check - and switches
//     with one quick reload as soon as it's safe (watchForUpdates below).
//   • The service worker's new offline copy downloads in the background and
//     takes over quietly once the page is on the new version (no reload).
//     While the app is in use that download is only a thin bar at the top.
// Never in the middle of something, so an update can't break it - and the
// "Updating MeshPort…" screen only on the opening screen or after the person
// taps "Update ready", never over the app being used.

import { meshLoaderSvgMarkup } from '@/components/ui/MeshLoader'
import { BACKGROUND_LOCK_MS } from './autoLock'

const GUARD_KEY = 'mp_sw_update_at'
const TARGET_KEY = 'mp_sw_update_to' // the version an update reload was meant to land on
const MY_BUILD: string = typeof __MP_BUILD__ === 'string' ? __MP_BUILD__ : ''
let newerBuild: string | null = null
let upToDate = false // the server confirmed this page is the live version

// Has the person started using this page (a tap, key, scroll)? From then on
// a newly found version waits (watchForUpdates) - it is never switched to
// under their hands. A switch that landed ~20 s after opening, mid-payment,
// made that payment run during the new version's whole start-up (16 s).
let used = false
if (typeof window !== 'undefined') {
  const mark = () => { used = true; for (const e of USE_EVENTS) window.removeEventListener(e, mark, true) }
  const USE_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
  for (const e of USE_EVENTS) window.addEventListener(e, mark, { capture: true, passive: true })
}

// Typing (a key or text input) in the last moments: a switch now would
// throw away what's being typed.
let lastTypedAt = 0
if (typeof window !== 'undefined') {
  const typed = () => { lastTypedAt = Date.now() }
  window.addEventListener('keydown', typed, { capture: true, passive: true })
  window.addEventListener('input', typed, { capture: true, passive: true })
}
const typingRecently = () => Date.now() - lastTypedAt < 8_000

// ── Before there is a wallet ───────────────────────────────────────────────
// Someone who hasn't made (or brought) a wallet yet has nothing to lose to a
// reload: the landing page, sign-in / sign-up and the wallet choice. There a
// newer version is switched to at once - even after a tap - so a new user
// never signs up on the old version and gets "Updating MeshPort…" after
// registering (field, 12 Nov). From creating / importing a wallet on, the
// usual rules hold (a switch never lands in the middle of it).
const BEFORE_WALLET = [/^\/$/, /^\/auth\/?$/, /^\/auth\/wallet-setup\/?$/]
export function isBeforeWallet(pathname: string, hasWallet: boolean): boolean {
  return !hasWallet && BEFORE_WALLET.some(r => r.test(pathname))
}
function hasWalletNow(): boolean {
  try {
    const st = JSON.parse(localStorage.getItem('meshport-auth-v4') || 'null')?.state
    return !!st?.walletAddress
  } catch { return true } // unknown: treat as signed in (the careful rules)
}
const beforeWalletNow = () => typeof window !== 'undefined' && isBeforeWallet(window.location.pathname, hasWalletNow())

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined
  try { return await navigator.serviceWorker.getRegistration() } catch { return undefined }
}

/** The build that is live on the server, or null when it can't be read (offline). */
async function liveBuild(timeoutMs = 5000): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    const j = await res.json()
    return typeof j?.build === 'string' && j.build ? j.build : null
  } catch { return null }
}

/** Ask the server whether a newer version is live (and let the offline copy update). */
export async function checkForUpdate(timeoutMs?: number): Promise<boolean> {
  void registration().then(reg => reg?.update().catch(() => undefined))
  const live = await liveBuild(timeoutMs)
  if (live && MY_BUILD) {
    if (live !== MY_BUILD) newerBuild = live
    else upToDate = true
  }
  return !!newerBuild
}

/** This page is the live version: let a waiting offline copy take over, quietly. */
async function adoptWaitingCopy(): Promise<void> {
  if (!upToDate || newerBuild) return // an older page still needs the old copy's files
  const reg = await registration()
  try { reg?.waiting?.postMessage({ type: 'SKIP_WAITING' }) } catch { /* next time */ }
}

// ── Download progress of the new version (sw.ts reports each file saved) ───
let progress = { saved: 0, total: 0, at: 0 }
let listening = false
function listenForProgress(): void {
  if (listening || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  listening = true
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { type?: string; saved?: number; total?: number } | null
    if (d?.type !== 'MP_UPDATE_PROGRESS' || !d.total) return
    progress = { saved: d.saved ?? 0, total: d.total, at: Date.now() }
    renderProgress(progress.saved / progress.total)
  })
}

/** Resolves once a new offline copy is waiting - while it's still downloading
 *  (files keep arriving) it keeps waiting, up to 90 s; after `ms` with no
 *  progress it stops. */
async function untilWaiting(reg: ServiceWorkerRegistration, ms: number): Promise<void> {
  const started = Date.now()
  const end = started + ms
  const downloading = () => Date.now() - progress.at < 5_000 && Date.now() - started < 90_000
  while (!reg.waiting && (Date.now() < end || downloading())) {
    if (!reg.installing) { try { await reg.update() } catch { /* offline */ } }
    await new Promise(r => setTimeout(r, 250))
  }
}

/**
 * The app is in the background on a resting screen: switch without any
 * screen of its own - only once the new version is fully on the device (the
 * thin bar showed its download while the app was in use), and only while the
 * app is still in the background. Coming back first: no switch now (next
 * time, or the next open). Nothing is ever shown over the app being used.
 */
async function switchQuietly(): Promise<boolean> {
  if (document.visibilityState !== 'hidden') return false
  try { if (Date.now() - Number(sessionStorage.getItem(GUARD_KEY) || 0) < 30_000) return false } catch { /* private mode */ }
  const reg = await registration()
  if (reg && navigator.serviceWorker.controller) {
    if (!reg.waiting) { void reg.update().catch(() => undefined); return false } // still downloading
    if (document.visibilityState !== 'hidden') return false
    const waiting = reg.waiting
    await new Promise<void>(resolve => {
      navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
      waiting.postMessage({ type: 'SKIP_WAITING' })
      setTimeout(resolve, 3000)
    })
    // The new copy is in charge now: this (old) page's files are gone from
    // it, so it reloads even if the person came back in this moment.
  } else if (document.visibilityState !== 'hidden') return false
  try {
    sessionStorage.setItem(GUARD_KEY, String(Date.now()))
    if (newerBuild) sessionStorage.setItem(TARGET_KEY, newerBuild)
  } catch { /* private mode */ }
  removeUpdateBar()
  const url = new URL(window.location.href)
  url.searchParams.set('_v', String(Date.now()))
  window.location.replace(url.toString())
  return true
}

/** Reload onto the live version, with "Updating MeshPort…" on screen (app opening, or the person tapped "Update ready"). */
async function switchToNewVersion(): Promise<boolean> {
  // Never loop: at most one update reload every 30s.
  try {
    if (Date.now() - Number(sessionStorage.getItem(GUARD_KEY) || 0) < 30_000) return false
    sessionStorage.setItem(GUARD_KEY, String(Date.now()))
  } catch { /* private mode */ }
  listenForProgress()
  showUpdating()
  if (progress.total) renderProgress(progress.saved / progress.total) // it may have started downloading already
  // Keep the message up through the reload too (boot.js puts it back on
  // the new page's opening screen), and on screen long enough to read.
  try {
    sessionStorage.setItem('mp_updating', '1')
    if (newerBuild) sessionStorage.setItem(TARGET_KEY, newerBuild) // checked after the reload
  } catch { /* private mode */ }
  const shownAt = Date.now()
  const reg = await registration()
  if (reg && navigator.serviceWorker.controller) {
    // The offline copy in charge answers the reload. An older one (from before
    // pages were loaded live) answers with the OLD page - which is how
    // "Update ready" kept coming back after every tap. So: let the new copy
    // finish installing and take over first; if it can't in time, remove the
    // old copy so the reload has to come from the server (it re-installs).
    await untilWaiting(reg, 10_000)
    const waiting = reg.waiting
    if (waiting) renderProgress(1) // the whole new version is on the device
    if (waiting) {
      await new Promise<void>(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true })
        waiting.postMessage({ type: 'SKIP_WAITING' })
        setTimeout(resolve, 3000) // never hang on it
      })
    } else {
      try { await reg.unregister() } catch { /* reload anyway */ }
    }
  }
  await new Promise(r => setTimeout(r, Math.max(0, 700 - (Date.now() - shownAt))))
  // ?_v tells the service worker to wait for the live page rather than open
  // the installed copy after 2s (sw.ts); markBuildHealthy() tidies it away.
  const url = new URL(window.location.href)
  url.searchParams.set('_v', String(Date.now()))
  window.location.replace(url.toString())
  return true
}

/**
 * Page load, or about to reload anyway: if a newer version is live, switch
 * to it now and resolve true. Otherwise (already the newest, or offline)
 * resolve false - and a waiting offline copy takes over quietly.
 *
 * On page load only while it's still the opening moment: found within
 * `checkMs` of the page starting and before the person has touched it.
 * Later than that (a slow connection, the app already in use) the new
 * version waits - the "Update ready" pill, the next trip to the background
 * on a resting screen, or the next open (watchForUpdates).
 */
export function decideLoadSwitch(found: boolean, sincePageStartMs: number, checkMs: number, usedAlready: boolean): boolean {
  return found && !usedAlready && sincePageStartMs <= checkMs
}

export async function applyWaitingUpdate(opts: { checkMs?: number } = {}): Promise<boolean> {
  let target: string | null = null
  try { target = sessionStorage.getItem(TARGET_KEY); sessionStorage.removeItem(TARGET_KEY) } catch { /* private mode */ }
  // Before there's a wallet the opening check gets longer (a slow connection
  // still switches) and taps don't hold it back - only typing does.
  const fresh = beforeWalletNow()
  const checkMs = opts.checkMs === undefined ? undefined : fresh ? Math.max(opts.checkMs, 10_000) : opts.checkMs
  if (await checkForUpdate(checkMs)) {
    if (checkMs !== undefined && !decideLoadSwitch(true, performance.now(), checkMs, fresh ? (beforeWalletNow() ? typingRecently() : true) : used)) return false
    // We just reloaded for this very version and still came back on the old
    // one: the device's offline copy keeps answering with the old page. Clear
    // it completely and load from the server (lib/lazyRetry - it stops after
    // two tries, so this can't loop).
    if (target && target === newerBuild) {
      const { recoverFromStaleBuild } = await import('./lazyRetry')
      if (await recoverFromStaleBuild()) return true
    }
    return switchToNewVersion()
  }
  void adoptWaitingCopy()
  return false
}

// ── Updates while the app is open ──────────────────────────────────────────
// A new deploy is noticed within a minute (/version.json, ~50 bytes). The app
// never reloads while it's on screen:
//   • it switches quietly while the app is in the background on a "resting"
//     screen (Home, Chats list, Activity, News, P2P lists, Profile, lock
//     screen…) once the new version is fully downloaded - no screen of its
//     own, and not if the person comes back first (switchQuietly) - or on the
//     next open (applyWaitingUpdate);
//   • meanwhile a small "Update ready" pill lets the person update right away.
// Never on screens where money can be moving (Pay, Swap, Bulk, Transfer /
// Bring, Receive request, Rewards claim, a chat, a P2P trade).
const CHECK_OPEN_MS = 60 * 1000
const RESTING = [
  /^\/$/, /^\/chat\/?$/, /^\/activity\/?$/, /^\/insights\/?$/, /^\/news(\/.*)?$/, /^\/notifications\/?$/,
  /^\/recent-paid\/?$/, /^\/p2p\/?$/, /^\/p2p\/my-(offers|trades)\/?$/, /^\/profile\/?$/, /^\/contacts\/?$/,
  /^\/auth\/lock\/?$/,
]

function onRestingScreen(): boolean {
  return RESTING.some(r => r.test(window.location.pathname))
}

function showReadyPill(): void {
  try {
    if (document.getElementById('mp-update-ready')) return
    const el = document.createElement('button')
    el.id = 'mp-update-ready'
    el.type = 'button'
    el.textContent = 'Update ready · Tap to update'
    Object.assign(el.style, {
      position: 'fixed', left: '50%', transform: 'translateX(-50%)', zIndex: '10000',
      top: 'calc(var(--safe-top) + 10px)', padding: '8px 14px', borderRadius: '999px',
      border: 'none', background: 'var(--brand, #12665F)', color: '#fff', cursor: 'pointer',
      font: '600 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', boxShadow: '0 6px 20px rgba(0,0,0,0.25)',
    })
    el.addEventListener('click', () => { el.remove(); void switchToNewVersion() })
    document.body.appendChild(el)
  } catch { /* cosmetic only */ }
}

/**
 * A new version is switched to in the background once the app has been away
 * this long: the same 5 minutes after which coming back locks the app anyway
 * (lib/autoLock), so the wallet opens once, on the new version, after the
 * unlock.
 *
 * It used to be 1 minute (5 Dec 2026). Switching reloads the page, and a
 * reload closes the open wallet: someone back after 1-5 minutes, mid-task,
 * found the app restarting and the wallet opening again ("Opening your
 * wallet..." at the next payment). Waiting until the app would lock anyway
 * means the reload never costs an extra wallet open.
 */
export const QUIET_SWITCH_AFTER_HIDDEN_MS = BACKGROUND_LOCK_MS

/**
 * When a found new version is applied. Never while the app is being used:
 *   - in the background for QUIET_SWITCH_AFTER_HIDDEN_MS on a screen where no
 *     money is moving: 'quiet' (no screen of its own);
 *   - on the lock screen before anything was typed there: 'now' (the unlock
 *     that follows opens the new version, the wallet loads once);
 *   - anywhere else on screen: 'pill' ("Update ready" - only if they tap it);
 *   - otherwise 'wait'. Pure - unit tested.
 */
export function decideApply(p: { visible: boolean; hiddenForMs: number; resting: boolean; onLock: boolean; lockTouched: boolean; beforeWallet?: boolean; typing?: boolean }): 'quiet' | 'now' | 'pill' | 'wait' {
  // No wallet yet (landing, sign-in / sign-up, the wallet choice): nothing
  // to lose - switch now, unless something is being typed this moment.
  if (p.beforeWallet) return p.typing ? 'wait' : 'now'
  if (!p.visible) return p.hiddenForMs >= QUIET_SWITCH_AFTER_HIDDEN_MS && p.resting ? 'quiet' : 'wait'
  if (p.onLock && !p.lockTouched) return 'now'
  return 'pill'
}

/** Keep looking for new versions while the app stays open / in memory, and switch as soon as it's safe. */
export function watchForUpdates(): () => void {
  if (typeof document === 'undefined' || !('serviceWorker' in navigator)) return () => {}
  listenForProgress() // a background download already reports how far it got
  let last = Date.now()
  const maybeCheck = () => {
    if (Date.now() - last < 30_000) return
    last = Date.now()
    void checkForUpdate().then(found => { if (found) void tryApply() })
  }
  // The new offline copy finished downloading after this (live) page loaded.
  void registration().then(reg => reg?.addEventListener('updatefound', () => {
    const sw = reg.installing
    sw?.addEventListener('statechange', () => { if (sw.state === 'installed') void adoptWaitingCopy() })
  }))
  // Never reload while the person is looking at the app: switch only once it
  // goes to the background on a resting screen (or on the next open, see
  // applyWaitingUpdate). While it's on screen, the "Update ready" pill lets
  // them update right away if they want to.
  // Only after a LONG time away (field 31 Oct: with several deploys a day the
  // app reloaded every time the person switched to another app for a moment
  // - a screenshot, a message - and came back to a cold wallet each time).
  // Away this long, the phone has usually frozen the page and the wallet's session
  // anyway; a short trip away keeps the warm wallet.
  let hiddenSince = document.visibilityState === 'hidden' ? Date.now() : 0
  // The lock screen as it is now: has anything been typed / tapped on it?
  // (A switch then would throw away a passcode being entered.)
  const onLock = () => window.location.pathname === '/auth/lock'
  let lockPath = onLock()
  let lockTouched = false
  const touch = () => { if (onLock()) lockTouched = true }
  for (const e of ['pointerdown', 'keydown', 'touchstart'] as const) window.addEventListener(e, touch, { capture: true, passive: true })
  let applying = false
  const tryApply = async () => {
    const nowLock = onLock()
    if (nowLock !== lockPath) { lockPath = nowLock; lockTouched = false } // a new lock screen: untouched
    if (!newerBuild || applying) return
    const visible = document.visibilityState === 'visible'
    const action = decideApply({
      visible, hiddenForMs: hiddenSince ? Date.now() - hiddenSince : 0,
      resting: onRestingScreen(), onLock: nowLock, lockTouched,
      beforeWallet: beforeWalletNow(), typing: typingRecently(),
    })
    if (action === 'quiet') void switchQuietly()
    else if (action === 'now') { applying = true; void switchToNewVersion().finally(() => { applying = false }) }
    else if (action === 'pill') showReadyPill()
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      hiddenSince = 0
      // Back on screen: ask at once (not after the 30 s throttle) - the lock
      // screen that may be up is the moment to switch.
      last = 0
      maybeCheck()
    } else { hiddenSince = Date.now(); void tryApply() }
  }
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', maybeCheck)
  const checkTimer = setInterval(() => { if (document.visibilityState === 'visible') { last = 0; maybeCheck() } }, CHECK_OPEN_MS)
  const applyTimer = setInterval(() => { void tryApply() }, 2000)
  return () => {
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('online', maybeCheck)
    for (const e of ['pointerdown', 'keydown', 'touchstart'] as const) window.removeEventListener(e, touch, { capture: true })
    clearInterval(checkTimer); clearInterval(applyTimer)
  }
}

/**
 * "Updating MeshPort…" while the new version takes over: on the opening
 * screen when it's still up, otherwise a plain screen in the page colour.
 */
export function showUpdating(): void {
  try {
    const text = 'Updating MeshPort…'
    // The animated logo: on the opening screen its logo starts pulsing (index.html).
    document.documentElement.classList.add('mp-updating')
    // On the opening screen the class is enough: the logo pulses and the line
    // shows under it (index.html, #splash::after) - the same as after the reload.
    const splash = document.getElementById('splash')
    if (splash && !splash.classList.contains('splash-hide')) return
    if (document.getElementById('mp-updating')) return
    // Exactly the screen the reload opens on (index.html: the quiet "refresh"
    // splash - page colour, 56 px logo dead centre, the line 84 px below
    // centre), so the update reads as ONE screen. It used to be a different
    // layout (64 px logo with the text under it, other colours), and after
    // the reload the logo vanished and the text jumped: two screens.
    const dark = document.documentElement.getAttribute('data-theme') === 'dark'
    const ink = dark ? '#24A193' : '#0F5C57'
    const el = document.createElement('div')
    el.id = 'mp-updating'
    el.setAttribute('role', 'status')
    Object.assign(el.style, {
      position: 'fixed', inset: '0', zIndex: '10001', display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: dark ? '#000000' : '#F5F4F0', color: ink, fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    })
    const logo = document.createElement('div')
    Object.assign(logo.style, { width: '56px', height: '56px' })
    const label = document.createElement('div')
    label.setAttribute('data-role', 'label')
    label.textContent = text
    Object.assign(label.style, { position: 'absolute', left: '0', right: '0', top: 'calc(50% + 60px + 24px)', textAlign: 'center', fontSize: '13px', fontWeight: '600' })
    el.append(logo, label)
    document.body.appendChild(el)
    // Same animated MeshPort logo as the opening screen and the app's loaders.
    logo.innerHTML = meshLoaderSvgMarkup(56, ink)
  } catch { /* cosmetic only */ }
}

/**
 * The real download progress under "Updating MeshPort…": a bar and the
 * percentage (sw.ts counts the files saved). Same place on the opening
 * screen and the update screen, and after the reload (index.html draws the
 * finished bar there).
 */
function renderProgress(fraction: number): void {
  try {
    // In use (no opening screen, no update screen): nothing at all - a new
    // version downloads quietly. Update bars belong to the update screen only.
    if (!onUpdateScreen()) { clearUpdateLeftovers(); return }
    const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)))
    const splash = document.getElementById('splash')
    if (splash && !splash.classList.contains('splash-hide')) splash.setAttribute('data-update-pct', ` ${pct}%`)
    const label = document.querySelector('#mp-updating [data-role="label"]')
    if (label) label.textContent = `Updating MeshPort… ${pct}%`
    let bar = document.getElementById('mp-update-progress')
    if (!bar) {
      if (!document.documentElement.classList.contains('mp-updating')) return // not on an update screen
      const opening = !!splash && !splash.classList.contains('splash-hide') && !document.documentElement.classList.contains('mp-refresh')
      const dark = document.documentElement.getAttribute('data-theme') === 'dark'
      const ink = opening ? '#A9D9CF' : dark ? '#24A193' : '#0F5C57'
      bar = document.createElement('div')
      bar.id = 'mp-update-progress'
      bar.setAttribute('role', 'progressbar')
      bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100')
      Object.assign(bar.style, {
        position: 'fixed', left: '50%', top: 'calc(50% + 60px + 24px + 28px)', transform: 'translateX(-50%)', zIndex: '10002',
        width: '160px', height: '4px', borderRadius: '2px', overflow: 'hidden', background: `color-mix(in srgb, ${ink} 25%, transparent)`,
      })
      const fill = document.createElement('div')
      Object.assign(fill.style, { height: '100%', width: '0%', borderRadius: '2px', background: ink, transition: 'width .2s ease' })
      bar.appendChild(fill)
      document.body.appendChild(bar)
    }
    bar.setAttribute('aria-valuenow', String(pct))
    ;(bar.firstElementChild as HTMLElement).style.width = `${pct}%`
  } catch { /* cosmetic only */ }
}

/** The opening screen, or the "Updating MeshPort…" screen, is on screen. */
function onUpdateScreen(): boolean {
  const sp = document.getElementById('splash')
  return (!!sp && !sp.classList.contains('splash-hide')) || !!document.getElementById('mp-updating')
}

/**
 * Anything an update screen left behind once the app is in use: the progress
 * bar, the thin bar, the mp-updating flag. The opening screen can close
 * while a download is still reporting (after an update reload it carries the
 * "Updating" line), and the bar it drew used to stay over the app.
 */
function clearUpdateLeftovers(): void {
  try {
    document.getElementById('mp-update-progress')?.remove()
    removeUpdateBar()
    if (!document.getElementById('mp-updating')) document.documentElement.classList.remove('mp-updating')
  } catch { /* cosmetic only */ }
}

// The moment the opening screen closes, clear what it left.
try {
  const sp = typeof document !== 'undefined' ? document.getElementById('splash') : null
  if (sp && typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver(() => {
      if (sp.classList.contains('splash-hide') && !document.getElementById('mp-updating')) { clearUpdateLeftovers(); mo.disconnect() }
    })
    mo.observe(sp, { attributes: true, attributeFilter: ['class'] })
    if (sp.classList.contains('splash-hide')) clearUpdateLeftovers()
  } else if (typeof document !== 'undefined' && !sp) clearUpdateLeftovers()
} catch { /* cosmetic only */ }

// ── The thin bar: kept only so an old one can be removed ─────────────────────
// It used to show a new version downloading while the app was in use; update
// bars now show on the update screen only (renderProgress).
// 3 px across the very top, over everything but taking no space and no taps;
// gone when the download is done. The switch itself happens later, never
// over the app being used (switchQuietly / the next open).
function removeUpdateBar(): void {
  try { document.getElementById('mp-update-bar')?.remove() } catch { /* cosmetic only */ }
}
