/// <reference lib="webworker" />
import { precache, addRoute, addPlugins, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching'
import { cacheNames } from 'workbox-core'
import { registerRoute, NavigationRoute } from 'workbox-routing'
import { CacheFirst, StaleWhileRevalidate } from 'workbox-strategies'
import { ExpirationPlugin } from 'workbox-expiration'
import { CacheableResponsePlugin } from 'workbox-cacheable-response'

declare let self: ServiceWorkerGlobalScope

// ── Precache (same role generateSW used to handle automatically) ────────────
// The files are stored now; their route is added AFTER the page route below.
// (precacheAndRoute() registered it first, and it answers "/" from the stored
// index.html - so opening the app always ran the stored old version.)
const MANIFEST = self.__WB_MANIFEST

// ── Update progress ─────────────────────────────────────────────────────────
// "Updating MeshPort…" shows how much of the new version is on the device
// (lib/swUpdate.ts): each file this install saves is reported to the open
// pages, out of the files it actually has to download - unchanged ones are
// already in the precache and aren't fetched again.
let toFetch: Promise<number> = Promise.resolve(MANIFEST.length)
let saved = 0
self.addEventListener('install', () => {
  saved = 0
  toFetch = (async () => {
    try {
      const cache = await caches.open(cacheNames.precache)
      const have = new Set((await cache.keys()).map(r => r.url))
      return MANIFEST.filter(e => {
        const entry = typeof e === 'string' ? { url: e, revision: null } : e
        const u = new URL(entry.url, self.location.href)
        if (entry.revision) u.searchParams.set('__WB_REVISION__', entry.revision)
        return !have.has(u.href)
      }).length
    } catch { return MANIFEST.length }
  })()
})
addPlugins([{
  cacheDidUpdate: async () => {
    saved++
    const total = Math.max(await toFetch, saved)
    const msg = { type: 'MP_UPDATE_PROGRESS', saved, total }
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage(msg)
  },
}])

precache(MANIFEST)
cleanupOutdatedCaches()

// ── Pages: the live version first, the installed copy when offline/slow ────
// Like other web apps (X, Gmail, Slack…): opening the app asks the server for
// the current page, so a new deploy shows on the very next open or refresh -
// it no longer waits for this service worker to download the whole new
// offline copy (~5 MB) in the background. If the network doesn't answer within
// 2s (weak connection) or there's none, the installed copy opens instead, so
// a slow network still never shows a blank screen or the browser's offline
// page. A switch to a new version (lib/swUpdate.ts) adds ?_v=… and waits
// longer for the network, since the point is to get the new page.
const appShell = createHandlerBoundToURL('/index.html')
const NAV_TIMEOUT_MS = 2000
const NAV_TIMEOUT_UPDATE_MS = 15000
registerRoute(new NavigationRoute(async (options) => {
  const { url } = options
  const wait = url.searchParams.has('_v') ? NAV_TIMEOUT_UPDATE_MS : NAV_TIMEOUT_MS
  try {
    // By URL, not the browser's navigation request: always the live page
    // (no HTTP cache) and server redirects are followed.
    const res = await Promise.race([
      fetch(url.href, { credentials: 'same-origin', cache: 'no-store', redirect: 'follow' }),
      new Promise<null>(resolve => setTimeout(() => resolve(null), wait)),
    ])
    if (res && res.ok) {
      // A followed redirect can't answer a page load as-is (browsers reject it).
      return res.redirected ? new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers }) : res
    }
  } catch { /* offline - use the installed copy */ }
  return appShell(options)
}, {
  // Server routes (incl. the pay links' preview pages, served by /api/og-pay,
  // and the /status page, served by /api/health)
  // the plain /privacy page (public/privacy.html) and files that aren’t app
  // pages always go to the network.
  denylist: [/^\/privacy\/?$/, /^\/api\//, /^\/status\/?$/, /^\/pay(link)?\//, /^\/auth\/v1\//, /\/[^/?]+\.(?!html$)[a-z0-9]+$/i],
}))

// Stored files (scripts, styles, icons) - after the page route, see above.
addRoute()

// Every other screen's files: stored the first time they're fetched (like
// m.uber), then opened from the device. On install only the core is stored
// (vite.config.ts, coreOnly), so the install finishes on the first visit even
// on 2G instead of downloading all ~290 files. File names carry a content
// hash, so a stored file never goes stale; old versions age out by count.
registerRoute(({ url, request }) => url.origin === self.location.origin && url.pathname.startsWith('/assets/') && request.method === 'GET',
  new CacheFirst({
    cacheName: 'mp-assets',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 400, maxAgeSeconds: 90 * 24 * 3600, purgeOnQuotaError: true }),
    ],
  }))
// The app's own bigger pictures (left out of the core): shown from the
// device once seen, refreshed in the background.
registerRoute(({ url, request }) => url.origin === self.location.origin && request.destination === 'image',
  new StaleWhileRevalidate({
    cacheName: 'mp-own-images',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 120, maxAgeSeconds: 30 * 24 * 3600, purgeOnQuotaError: true }),
    ],
  }))

// Inter font: the stylesheet refreshes in the background, font files are
// kept (they never change at a given URL).
registerRoute(({ url }) => url.origin === 'https://fonts.googleapis.com',
  new StaleWhileRevalidate({ cacheName: 'mp-font-css' }))
registerRoute(({ url }) => url.origin === 'https://fonts.gstatic.com',
  new CacheFirst({
    cacheName: 'mp-font-files',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 30, maxAgeSeconds: 365 * 24 * 3600 }),
    ],
  }))

// Voice-alert phrases (public/voice/): fetched the first time an amount needs
// them, then played from the device so the next alert starts at once.
registerRoute(({ url }) => url.origin === self.location.origin && url.pathname.startsWith('/voice/'),
  new CacheFirst({
    cacheName: 'mp-voice',
    plugins: [
      new CacheableResponsePlugin({ statuses: [200] }),
      new ExpirationPlugin({ maxEntries: 600, maxAgeSeconds: 365 * 24 * 3600, purgeOnQuotaError: true }),
    ],
  }))

// Pictures (profile photos, token and chain logos from other sites): shown
// from the device once seen, refreshed in the background.
registerRoute(({ request, url }) => request.destination === 'image' && url.origin !== self.location.origin,
  new StaleWhileRevalidate({
    cacheName: 'mp-images',
    plugins: [
      new CacheableResponsePlugin({ statuses: [0, 200] }),
      new ExpirationPlugin({ maxEntries: 200, maxAgeSeconds: 30 * 24 * 3600, purgeOnQuotaError: true }),
    ],
  }))

// A new offline copy waits instead of taking over the open app: switching
// mid-use removed the files the open screens still needed. The app tells it to
// take over once the page itself is on the new version (lib/swUpdate.ts) -
// then there is nothing left that needs the old files. A first install
// (nothing to replace) still activates straight away.
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

// ── Web Push ──────────────────────────────────────────────────────────────
/** Notification types that are money received by a business (see push trigger). */
const PAYMENT_KINDS = new Set(['merchant_payment_received', 'merchant_payment_partial', 'merchant_chain_payment'])

self.addEventListener('push', (event: PushEvent) => {
  if (!event.data) return

  let payload: { title?: string; body?: string; icon?: string; badge?: string; tag?: string; data?: any }
  try {
    payload = event.data.json()
  } catch {
    payload = { title: 'MeshPort', body: event.data.text() }
  }

  const title = payload.title || 'MeshPort'
  const data = payload.data || {}
  const options: NotificationOptions & { renotify?: boolean } = {
    body:  payload.body || '',
    icon:  payload.icon  || '/notification-icon.png',
    // Android draws the badge (status bar + header icon) from its alpha only,
    // so it must be a white mark on transparent - not the solid app icon.
    badge: payload.badge || '/notification-badge.png',
    tag:   payload.tag,
    data,
  }

  // Like WhatsApp (8 Nov): while MeshPort is on screen nothing goes to the
  // phone's shade - the app shows it itself. Otherwise it's shown; duplicates
  // are avoided by tag (lib/systemNotify.ts mirrors with the same tag).
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }) as WindowClient[]
    // Tell every open MeshPort window something happened (17 Nov): it reloads
    // its balance and lists from this, so "you got paid" shows even when the
    // live database connection dropped (a phone back from the background,
    // a network change). AppLayout listens for 'meshport:pushed'.
    for (const w of windows) { try { w.postMessage({ type: 'meshport:pushed', kind: typeof data.kind === 'string' ? data.kind : '' }) } catch { /* window gone */ } }
    if (windows.some(w => w.visibilityState === 'visible')) return
    // A chat: one entry per conversation, counting its new messages, and the
    // phone alerts again for each one.
    if (data.kind === 'chat' && payload.tag) {
      const prev = (await self.registration.getNotifications({ tag: payload.tag }))[0]
      const count = (Number(prev?.data?.count) || (prev ? 1 : 0)) + 1
      options.data = { ...data, count }
      if (count > 1 && options.body === 'New message') options.body = `${count} new messages`
      options.renotify = true
    }
    // A payment to the business (the server sends the notification's type
    // as kind): a longer buzz like a shop speaker, and every payment alerts
    // on its own. The voice can't play from here - browsers allow no sound
    // without a page - so opening the app from it says the amount
    // (PaymentReceivedWatcher announces recent payments it hasn't said yet).
    if (PAYMENT_KINDS.has(data.kind)) {
      (options as NotificationOptions & { vibrate?: number[] }).vibrate = [220, 110, 220, 110, 480]
      options.renotify = true
    }
    await self.registration.showNotification(title, options)
  })())
})

// The app asks to clear a chat's notifications when that chat is opened.
self.addEventListener('message', (event) => {
  const d = event.data
  if (d?.type !== 'meshport:clear-chat-notifications' || typeof d.conversationId !== 'string') return
  event.waitUntil?.(self.registration.getNotifications({ tag: `chat-${d.conversationId}` })
    .then(list => list.forEach(n => n.close())).catch(() => {}))
})

// Asks the app in `client` to open `url` in place (AppLayout listens for
// 'meshport:open'); true once it confirms, false if it doesn't within 1.5 s.
function askAppToOpen(client: WindowClient, url: string): Promise<boolean> {
  return new Promise(resolve => {
    const ch = new MessageChannel()
    const t = setTimeout(() => resolve(false), 1500)
    ch.port1.onmessage = () => { clearTimeout(t); resolve(true) }
    try { client.postMessage({ type: 'meshport:open', url }, [ch.port2]) } catch { clearTimeout(t); resolve(false) }
  })
}

// ── Tap a notification - focus an existing tab or open a new one ───────────
self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close()
  // Only pages of this app - a notification can never open another site.
  const targetUrl = (() => {
    try {
      const u = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin)
      return u.origin === self.location.origin ? u.href : '/'
    } catch { return '/' }
  })()

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      // Prefer the window the user is looking at, then any open one.
      const windows = clientList as WindowClient[]
      const client = windows.find(c => c.focused) ?? windows[0]
      if (client) {
        const focused = await client.focus()
        // The app open in that window moves to the page itself (no reload,
        // so it stays unlocked); only if it doesn't answer is the window
        // loaded at that address.
        if (await askAppToOpen(focused ?? client, targetUrl)) return
        try {
          await (focused ?? client).navigate(targetUrl)
        } catch {
          // navigate() rejects for a window this SW doesn't control yet -
          // open the target instead of silently doing nothing.
          if (self.clients.openWindow) await self.clients.openWindow(targetUrl)
        }
        return
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(targetUrl)
      }
    }),
  )
})
