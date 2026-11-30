import { useActivityChangedCount } from '@/lib/activityChanged'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { motion, useReducedMotion } from 'framer-motion'
import type { NavigateFunction } from 'react-router-dom'
import { useAuthStore } from '@/store'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { fetchRecentContacts, recentInitial, recentShortName, recentSendTarget, RECENT_AVATAR_COLORS, type RecentContact } from '@/lib/recentContacts'
import { NewsArt } from '@/features/news/NewsArt'
import { Skeleton } from '@/components/ui/Skeleton'
import { useReconnectCount, useSlowNetwork } from '@/lib/connectivity'
import { fetchHomeNews, readCachedHomeNews, NEWS_SOURCE_LABEL, NEWS_SOURCE_TINT, type NewsItem } from '@/lib/news'

// ── Home: Recent + News, side by side ───────────────────────────────────────
// (On the phone they share one card with the promo banner along its foot.)
// Two equal boxes under the feature banner (Home, desktop and mobile), each with a 64px
// content row.
//
// Recent: the last 5 people you paid. One sits in front on the right; the rest
// wait in a queue to its left and step forward one at a time (a countdown ring
// fills around the front avatar first). Tap the front avatar → Pay them.
// With 1–3 people the left side would be empty, so the front person's name
// shows there instead.
//
// News: the latest 4 stories, one at a time, cross-fading every 5 s: the cover
// on top, a one-line headline under it. Swipe to move, tap to open the short
// article.

// Cover (46) + gap (4) + one-line headline (14) in the News box; Recent uses
// the same height so the two boxes line up.
const CONTENT_H = 64
const NEWS_PIC_H = 46
const AVATAR = 44
const QUEUE_STEP_MS = 2600
const NEWS_STEP_MS = 5000

function Box({ title, onViewAll, flat, children }: { title: string; onViewAll?: () => void; flat?: boolean; children: ReactNode }) {
  // Desktop: the same drop shadow as Home's other desktop cards.
  const isDesktop = useMediaQuery('(min-width: 980px)')
  // The phone's shared card (flat) is drawn 5% smaller.
  const k = flat ? 0.95 : 1
  return (
    <div style={flat ? { padding: 12 * k, minWidth: 0 } : { background: 'var(--glass-fill)', border: isDesktop ? '1px solid var(--border)' : '1px solid var(--glass-edge)', borderRadius: 16, padding: 10, minWidth: 0, boxShadow: isDesktop ? 'var(--shadow-1)' : 'var(--glass-card)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginBottom: 4 * k }}>
        <span style={{ fontSize: `min(${15 * k}px, ${4.2 * k}vw)`, fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap', flexShrink: 0 }}>{title}</span>
        {onViewAll && (
          <button onClick={onViewAll}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 1, padding: '4px 0 4px 2px', margin: '-4px 0',
              background: 'none', border: 'none', cursor: 'pointer', fontSize: `min(${12.5 * k}px, ${3.3 * k}vw)`, fontWeight: 600, color: 'var(--brand-text)', whiteSpace: 'nowrap', flexShrink: 0 }}>
            View all
            <svg width={12 * k} height={12 * k} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6"/></svg>
          </button>
        )}
      </div>
      {children}
    </div>
  )
}

function Face({ c, i, size = AVATAR }: { c: RecentContact; i: number; size?: number }) {
  const [ok, setOk] = useState(true)
  const base = { width: size, height: size, borderRadius: '50%', border: '2px solid var(--surface)', boxSizing: 'border-box' as const }
  if (c.avatar_url && ok) {
    return <img decoding="async" src={c.avatar_url} alt="" draggable={false} onError={() => setOk(false)} style={{ ...base, objectFit: 'cover', display: 'block' }} />
  }
  return (
    <div style={{ ...base, background: RECENT_AVATAR_COLORS[i % RECENT_AVATAR_COLORS.length], display: 'flex', alignItems: 'center', justifyContent: 'center',
      fontSize: size * 0.36, fontWeight: 700, color: '#fff' }}>
      {recentInitial(c)}
    </div>
  )
}

const FRONT_SHADOW = '0 6px 16px -6px color-mix(in srgb, var(--brand) 60%, transparent), 0 2px 4px rgba(0,0,0,0.08)'

// Slot 0 = front (right edge, full size); the queue fans out to the left,
// each place smaller and quieter. Only the front QUEUE_VISIBLE faces are
// actually shown - on this half-width card a longer queue would fan so far
// left it crowded out the "Tap to pay" label (so with 4-5 recents the label
// used to vanish). Deeper slots sit at the last visible spot, invisible, and
// fade in as the queue rotates them forward, so the label always has room.
const QUEUE_VISIBLE = 3
function slotPose(slot: number, right: number, k = 1) {
  if (slot === 0) return { x: right, scale: 1, opacity: 1 }
  const depth = Math.min(slot, QUEUE_VISIBLE - 1)
  return {
    x: right - 24 * k - (depth - 1) * 12 * k,
    scale: 0.76 - (depth - 1) * 0.07,
    opacity: slot < QUEUE_VISIBLE ? 0.95 - (slot - 1) * 0.18 : 0,
  }
}

/** Left edge of the queue as drawn (avatars shrink around their centre). */
function queueLeftEdge(n: number, right: number, k = 1) {
  const back = slotPose(Math.min(n - 1, QUEUE_VISIBLE - 1), right, k)
  return back.x + (AVATAR * k * (1 - back.scale)) / 2
}

function RecentBox({ navigate, flat }: { navigate: NavigateFunction; flat?: boolean }) {
  const walletAddress = useAuthStore(s => s.walletAddress)
  const reduce = useReducedMotion()
  // The phone's shared card (flat) is drawn 5% smaller.
  const k = flat ? 0.95 : 1
  const ch = CONTENT_H * k, av = AVATAR * k, ring = 54 * k
  // Same cache key as the Home Recent row used, so the list is there instantly.
  const cacheKey = walletAddress ? `meshport_recents_${walletAddress.toLowerCase()}_5` : ''
  const [people, setPeople] = useState<RecentContact[]>(() => {
    try { const c = cacheKey ? JSON.parse(localStorage.getItem(cacheKey) || 'null') : null; return Array.isArray(c) ? c : [] } catch { return [] }
  })
  const [loaded, setLoaded] = useState(() => { try { return !!cacheKey && localStorage.getItem(cacheKey) != null } catch { return false } })
  const reconnects = useReconnectCount() // back online → load again
  const changed = useActivityChangedCount() // paid someone → load again (lib/activityChanged)

  useEffect(() => {
    if (!walletAddress) return
    let cancelled = false
    fetchRecentContacts(walletAddress, { activityLimit: 20, maxAddresses: 10, resultLimit: 5 })
      .then(list => {
        if (cancelled) return
        setPeople(list)
        try { if (cacheKey) localStorage.setItem(cacheKey, JSON.stringify(list)) } catch { /* storage full */ }
      })
      .catch(e => console.error('RecentBox load error:', e))
      .finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [walletAddress, cacheKey, reconnects, changed])

  const n = people.length
  // order[slot] = index into people; order[0] is in front.
  const [order, setOrder] = useState<number[]>([])
  const [step, setStep] = useState(0)
  const [paused, setPaused] = useState(false)
  // Bumped on every release after a press, so the timer and the ring restart together.
  const [resumes, setResumes] = useState(0)
  const pausedRef = useRef(false)
  const hold = () => { pausedRef.current = true; setPaused(true) }
  const release = () => { if (!pausedRef.current) return; pausedRef.current = false; setPaused(false); setResumes(r => r + 1) }
  const peopleKey = people.map(p => p.wallet_address).join(',')
  useEffect(() => { setOrder(people.map((_, i) => i)); setStep(0) }, [peopleKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const rotating = n >= 2 && !reduce
  useEffect(() => {
    if (!rotating || paused) return
    const t = setTimeout(() => {
      if (document.visibilityState !== 'visible') { setStep(s => s + 1); return }
      setOrder(o => o.length > 1 ? [...o.slice(1), o[0]] : o)
      setStep(s => s + 1)
    }, QUEUE_STEP_MS)
    return () => clearTimeout(t)
  }, [rotating, paused, step, resumes])

  const areaRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = areaRef.current
    if (!el) return
    setWidth(el.clientWidth)
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [loaded, n])

  const front = order.length ? people[order[0]] : people[0]
  const pay = (c: RecentContact | undefined) => {
    if (c) navigate(`/pay?to=${encodeURIComponent(recentSendTarget(c))}`, { state: { returnTo: '/' } })
  }

  let content: ReactNode
  if (!loaded && n === 0) {
    // Loading: the loaded row's shape (name + "Tap to pay", avatar on the right).
    content = (
      <div role="status" aria-busy="true" aria-label="Loading recent people" style={{ height: ch, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingRight: 6 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
          <Skeleton className="h-3 w-3/5 rounded-full" />
          <Skeleton className="h-2.5 w-2/5 rounded-full" />
        </div>
        <Skeleton className="rounded-full flex-shrink-0" style={{ width: av, height: av }} />
      </div>
    )
  } else if (n === 0) {
    content = (
      <button onClick={() => navigate('/pay')}
        style={{ height: ch, width: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'flex-start', gap: 2,
          background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' }}>
        <span style={{ fontSize: 13 * k, fontWeight: 600, color: 'var(--text-secondary)' }}>No one yet</span>
        <span style={{ fontSize: 13 * k, fontWeight: 700, color: 'var(--brand-text)' }}>Pay someone ›</span>
      </button>
    )
  } else {
    const right = Math.max(0, width - 50 * k)
    const leftmost = queueLeftEdge(n, right, k)
    content = (
      <div ref={areaRef} role="button" tabIndex={0} aria-label={front ? `Pay ${recentShortName(front)}` : 'Pay'}
        onClick={() => pay(front)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pay(front) } }}
        onPointerDown={hold} onPointerUp={release} onPointerLeave={release} onPointerCancel={release}
        style={{ position: 'relative', height: ch, cursor: 'pointer', WebkitTapHighlightColor: 'transparent', touchAction: 'pan-y',
          // Its avatars and ring stack only inside this card (never over Home's search list).
          isolation: 'isolate' }}>
        {front && width > 0 && (
          // Who is in front. Re-keyed per person so it fades between names.
          <motion.div key={front.wallet_address} initial={reduce ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}
            style={{ position: 'absolute', left: 0, top: 0, bottom: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center',
              maxWidth: Math.max(0, leftmost - 4), minWidth: 0 }}>
            <span style={{ fontSize: 13 * k, fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{recentShortName(front)}</span>
            <span style={{ fontSize: 11 * k, fontWeight: 600, color: 'var(--brand-text)', whiteSpace: 'nowrap' }}>Tap to pay</span>
          </motion.div>
        )}
        {width > 0 && people.map((c, i) => {
          const slot = Math.max(0, order.indexOf(i))
          const pose = slotPose(slot, right, k)
          const justLeftFront = rotating && step > 0 && slot === n - 1
          return (
            <motion.div key={c.wallet_address}
              initial={false}
              animate={justLeftFront
                // Lifts off the front, then reappears quietly at the back of the queue.
                ? { x: [right, right + 6, pose.x, pose.x], y: [0, -10, 0, 0], scale: [1, 0.6, pose.scale * 0.8, pose.scale], opacity: [1, 0, 0, pose.opacity] }
                : { ...pose, y: 0 }}
              transition={justLeftFront
                ? { duration: 0.8, times: [0, 0.45, 0.47, 1], ease: 'easeOut' }
                : { type: 'spring', stiffness: 260, damping: 22, delay: reduce ? 0 : slot * 0.045 }}
              style={{ position: 'absolute', left: 0, top: (ch - av) / 2, width: av, height: av, zIndex: 10 - slot,
                // Depth from size and opacity only (the pose): a colour filter
                // on each photo was redrawn on every step of the queue.
                borderRadius: '50%', boxShadow: slot === 0 ? FRONT_SHADOW : 'none',
                transition: 'box-shadow .6s ease', transformOrigin: 'center' }}>
              <Face c={c} i={i} size={av} />
            </motion.div>
          )
        })}
        {rotating && width > 0 && (
          // Countdown ring: fills around the front avatar, then the next person steps forward.
          <svg key={`${step}-${resumes}`} viewBox="0 0 54 54" aria-hidden
            style={{ position: 'absolute', left: right - 5 * k, top: (ch - ring) / 2, width: ring, height: ring, zIndex: 20, pointerEvents: 'none', transform: 'rotate(-90deg)' }}>
            <circle cx="27" cy="27" r="25" fill="none" strokeWidth="2.2" stroke="color-mix(in srgb, var(--brand) 14%, transparent)" />
            <circle cx="27" cy="27" r="25" fill="none" strokeWidth="2.2" strokeLinecap="round" stroke="var(--brand)"
              strokeDasharray="157" strokeDashoffset="157"
              style={{ animation: `mpRingFill ${QUEUE_STEP_MS}ms linear forwards`, animationPlayState: paused ? 'paused' : 'running' }} />
          </svg>
        )}
      </div>
    )
  }

  return <Box title="Recent" flat={flat} onViewAll={n > 0 ? () => navigate('/recent-paid', { state: { from: '/' } }) : undefined}>{content}</Box>
}

function NewsBox({ navigate, flat }: { navigate: NavigateFunction; flat?: boolean }) {
  const reduce = useReducedMotion()
  // The phone's shared card (flat) is drawn 5% smaller.
  const sc = flat ? 0.95 : 1
  const ch = CONTENT_H * sc, pic = NEWS_PIC_H * sc
  const [items, setItems] = useState<NewsItem[]>(() => readCachedHomeNews())
  const [loaded, setLoaded] = useState(() => items.length > 0)
  const [cur, setCur] = useState(0)
  const [paused, setPaused] = useState(false)
  const [broken, setBroken] = useState<Record<string, true>>({})
  // Cover pictures that have fully downloaded (keyed by URL). Until a cover is
  // in, its slot keeps showing the skeleton instead of a half-drawn image.
  const [imgLoaded, setImgLoaded] = useState<Record<string, true>>({})
  const markLoaded = (url: string) => setImgLoaded(m => (m[url] ? m : { ...m, [url]: true }))
  const reconnects = useReconnectCount() // back online → load again

  useEffect(() => {
    let cancelled = false
    if (reconnects) setBroken({}) // covers that failed offline get another try
    fetchHomeNews(4).then(list => { if (!cancelled) { setItems(list); setCur(0) } }).finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [reconnects])

  const n = items.length
  useEffect(() => {
    if (n < 2 || reduce || paused) return
    const t = setTimeout(() => { if (document.visibilityState === 'visible') setCur(c => (c + 1) % n) }, NEWS_STEP_MS)
    return () => clearTimeout(t)
  }, [n, reduce, paused, cur])

  const x0 = useRef<number | null>(null)
  const item = items[cur] ?? items[0]
  // A story has nothing left to wait for when it has no picture (a drawn cover
  // is used), its picture failed, or the picture has fully loaded.
  const slowNet = useSlowNetwork()
  const coverReady = (it: NewsItem | undefined) => !it || !it.image_url || !!broken[it.id] || !!imgLoaded[it.image_url]
  const curReady = coverReady(item)

  let content: ReactNode
  if (!n && !loaded) {
    content = <Skeleton className="rounded-[10px]" style={{ height: ch }} />
  } else if (!n) {
    content = (
      <div style={{ height: ch, borderRadius: 10, display: 'flex', alignItems: 'center', padding: '0 8px',
        background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.3 }}>Arc, Circle and MeshPort updates show here</span>
      </div>
    )
  } else {
    content = (
      <div role="link" tabIndex={0} aria-label={item?.title}
        onPointerDown={e => { x0.current = e.clientX; setPaused(true) }}
        onPointerUp={e => {
          const dx = e.clientX - (x0.current ?? e.clientX)
          x0.current = null; setPaused(false)
          if (Math.abs(dx) > 30 && n > 1) { setCur(c => (c + (dx < 0 ? 1 : -1) + n) % n); return }
          if (item) navigate(`/news/${item.id}`)
        }}
        onPointerLeave={() => { x0.current = null; setPaused(false) }}
        onPointerCancel={() => { x0.current = null; setPaused(false) }}
        onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && item) { e.preventDefault(); navigate(`/news/${item.id}`) } }}
        style={{ position: 'relative', height: ch, cursor: 'pointer',
          touchAction: 'pan-y', userSelect: 'none', WebkitTapHighlightColor: 'transparent' }}>
        {items.map((it, k) => {
          const on = k === cur
          return (
            <div key={it.id} aria-hidden={!on}
              style={{ position: 'absolute', inset: 0, opacity: on ? 1 : 0, transition: reduce ? 'none' : 'opacity .7s ease' }}>
              {/* The cover is shown as is: Arc's covers carry their own title text
                  and Circle's are white, so nothing is drawn over it but the label. */}
              <div style={{ position: 'relative', height: pic, borderRadius: 10, overflow: 'hidden', background: NEWS_SOURCE_TINT[it.source] }}>
                {it.image_url && !broken[it.id] ? (
                  <>
                    {/* All four covers load up front (not lazily), so the next one is
                        usually in before its turn. Hidden until fully downloaded.
                        On a slow connection only the story on screen loads its
                        picture (the others wait for their turn), so pictures
                        don't take the bandwidth the balance and payments need. */}
                    {(!slowNet || on || imgLoaded[it.image_url]) && <img decoding="async" src={it.image_url} alt="" draggable={false} loading="eager"
                      ref={el => { if (el && el.complete && el.naturalWidth > 0) markLoaded(it.image_url!) }}
                      onLoad={() => markLoaded(it.image_url!)}
                      onError={() => setBroken(b => ({ ...b, [it.id]: true }))}
                      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover',
                        opacity: imgLoaded[it.image_url] ? 1 : 0,
                        transform: on || reduce ? 'scale(1)' : 'scale(1.08)',
                        transition: reduce ? 'none' : 'transform 5.5s cubic-bezier(.2,.6,.3,1), opacity .3s ease' }} />}
                    {!imgLoaded[it.image_url] && (
                      // Stays until the picture has fully loaded.
                      <Skeleton className="rounded-none" style={{ position: 'absolute', inset: 0 }} />
                    )}
                    {imgLoaded[it.image_url] && (
                      <span style={{ position: 'absolute', top: 4, left: 4, background: 'rgba(0,0,0,0.45)', borderRadius: 999, padding: '1px 7px',
                        color: '#fff', fontSize: 11 * sc, fontWeight: 700, lineHeight: `${15 * sc}px` }}>{NEWS_SOURCE_LABEL[it.source]}</span>
                    )}
                  </>
                ) : (
                  // No picture: a drawn cover (icon + label) instead of an empty block.
                  <NewsArt item={it} variant="row" />
                )}
              </div>
              <div style={{ marginTop: 4 * sc, fontSize: 12 * sc, fontWeight: 650, lineHeight: `${14 * sc}px`, color: 'var(--text-primary)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {coverReady(it) ? it.title : <Skeleton className="rounded-full" style={{ height: 9, width: '70%', marginTop: 2 }} />}
              </div>
            </div>
          )
        })}
        {n > 1 && curReady && (
          // A soft dark band along the cover's foot, so the dots read on a
          // cover with its own text printed on it (Arc's).
          <div aria-hidden style={{ position: 'absolute', left: 0, right: 0, top: pic - 20, height: 20, borderRadius: '0 0 10px 10px', pointerEvents: 'none',
            background: 'linear-gradient(transparent, rgba(0,0,0,0.5))' }} />
        )}
        {n > 1 && curReady && (
          // Bottom-right of the cover, clear of the source label and of a drawn cover's text.
          <div aria-hidden style={{ position: 'absolute', top: pic - 11, right: 6, display: 'flex', gap: 3 }}>
            {items.map((it, k) => (
              <i key={it.id} style={{ display: 'block', height: 4, width: k === cur ? 10 : 4, borderRadius: 2,
                background: k === cur ? '#fff' : 'rgba(255,255,255,0.5)', transition: 'width .35s ease, background .35s' }} />
            ))}
          </div>
        )}
      </div>
    )
  }

  return <Box title="Updates" flat={flat} onViewAll={() => navigate('/news')}>{content}</Box>
}

/**
 * `footer`: the two share one card, split by a thin line, with the footer
 * (Home's promo banner, on the phone) along its bottom edge.
 */
export function RecentNewsRow({ navigate, footer }: { navigate: NavigateFunction; footer?: ReactNode }) {
  const ring = <style>{'@keyframes mpRingFill { to { stroke-dashoffset: 0 } }'}</style>
  if (footer) {
    return (
      // A real border (the light theme's glass edge is transparent): a white
      // card on the warm page lost its sides. Corners as the balance card's.
      <div style={{ background: 'var(--glass-fill)', border: '1px solid var(--card-border)', borderRadius: 21, boxShadow: 'var(--glass-card)', overflow: 'hidden' }}>
        {ring}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 1px minmax(0, 1fr)' }}>
          <RecentBox navigate={navigate} flat />
          <div aria-hidden style={{ background: 'var(--border)', margin: '11.4px 0' }} />
          <NewsBox navigate={navigate} flat />
        </div>
        {footer}
      </div>
    )
  }
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
      {ring}
      <RecentBox navigate={navigate} />
      <NewsBox navigate={navigate} />
    </div>
  )
}

