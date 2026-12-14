// ── Home (phone): Quick Actions, Recent paid, and Updates for the More sheet ─
// 12 Dec 2026 (asked for): Quick Actions is its own card again, no tabs:
// Home's four actions + More. Recent paid (the last four people you paid,
// View all on the right) sits right under it. Updates moved off Home into
// the More sheet, at its top; a small dot on More says something is new.

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import { useAuthStore } from '@/store'
import { useActivityChangedCount } from '@/lib/activityChanged'
import { useReconnectCount } from '@/lib/connectivity'
import { fetchRecentContacts, recentInitial, recentShortName, recentSendTarget, RECENT_AVATAR_COLORS, type RecentContact } from '@/lib/recentContacts'
import { fetchHomeNews, readCachedHomeNews, NEWS_SOURCE_LABEL, NEWS_SOURCE_TINT, type NewsItem } from '@/lib/news'
import { NewsArt } from '@/features/news/NewsArt'
import { ActionIcon, type ActionIconName } from '@/components/ui/ActionIcon'
import { LockBadge } from '@/components/LockedFeature'
import { Skeleton } from '@/components/ui/Skeleton'
import { timeAgo } from '@/lib/utils'

const FACE = 52
const UPDATES_SEEN_KEY = 'mp_updates_seen'
const cardStyle = { background: 'var(--glass-fill)', border: '1px solid var(--card-border)', borderRadius: 20, boxShadow: 'var(--glass-card)' } as const
const headingStyle = { fontSize: 18, fontWeight: 700, letterSpacing: '-0.3px', color: 'var(--text-primary)', marginBottom: 10 } as const

/** One of Home's actions: the icon on a soft tile of its tone, the name under it. */
export function TabAction({ icon, label, ariaLabel, tone, onClick, dot, newDot, locked }: {
  icon: ActionIconName; label: string; ariaLabel?: string; tone: 'peach' | 'mint' | 'butter'
  onClick: () => void; dot?: boolean; newDot?: boolean; locked?: boolean
}) {
  return (
    <button type="button" onClick={onClick} aria-label={ariaLabel ?? label} className="mp-press"
      style={{ minWidth: 0, background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit',
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, opacity: locked ? 0.45 : 1 }}>
      <span style={{ position: 'relative', width: 46, height: 46, borderRadius: 15, background: `var(--tile-${tone})`, display: 'grid', placeItems: 'center' }}>
        <ActionIcon name={icon} size={26} color={`var(--tile-${tone}-ink)`} />
        {dot && <span aria-label="Open P2P trade" style={{ position: 'absolute', top: -3, right: -3, width: 11, height: 11, borderRadius: '50%', background: 'var(--danger)', border: '2px solid var(--surface)' }} />}
        {/* Something new in Updates (in the More sheet): MeshPort's own colour, not the P2P red. */}
        {!dot && newDot && <span aria-label="New updates" style={{ position: 'absolute', top: -3, right: -3, width: 11, height: 11, borderRadius: '50%', background: 'var(--accent)', border: '2px solid var(--surface)' }} />}
        {locked && <LockBadge />}
      </span>
      {/* Up to two lines at large phone text, then cut - one line cut every
          label to "Mult…" (29 Nov agent test). */}
      <span style={{ maxWidth: '100%', fontSize: 'min(12px, 3.1vw)', letterSpacing: '-0.15px', fontWeight: 500, color: 'var(--text-secondary)', lineHeight: 1.15, textAlign: 'center', overflow: 'hidden', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>{label}</span>
    </button>
  )
}

function Face({ c, i }: { c: RecentContact; i: number }) {
  const [ok, setOk] = useState(true)
  const base = { width: FACE, height: FACE, borderRadius: '50%', flexShrink: 0 } as const
  if (c.avatar_url && ok) return <img decoding="async" src={c.avatar_url} alt="" draggable={false} onError={() => setOk(false)} style={{ ...base, objectFit: 'cover', display: 'block' }} />
  return (
    <span style={{ ...base, background: RECENT_AVATAR_COLORS[i % RECENT_AVATAR_COLORS.length], display: 'grid', placeItems: 'center', fontSize: 16, fontWeight: 700, color: '#fff' }}>
      {recentInitial(c)}
    </span>
  )
}

const cell = { minWidth: 0, background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7 } as const
const cellLabel = { maxWidth: '100%', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } as const

function PayAgainRow({ navigate }: { navigate: NavigateFunction }) {
  const walletAddress = useAuthStore(s => s.walletAddress)
  // Same cache key as Home's Recent box always used, so the faces are there at once.
  const cacheKey = walletAddress ? `meshport_recents_${walletAddress.toLowerCase()}_5` : ''
  const [people, setPeople] = useState<RecentContact[]>(() => {
    try { const c = cacheKey ? JSON.parse(localStorage.getItem(cacheKey) || 'null') : null; return Array.isArray(c) ? c : [] } catch { return [] }
  })
  const [loaded, setLoaded] = useState(() => { try { return !!cacheKey && localStorage.getItem(cacheKey) != null } catch { return false } })
  const reconnects = useReconnectCount()
  const changed = useActivityChangedCount()
  useEffect(() => {
    if (!walletAddress) return
    let cancelled = false
    fetchRecentContacts(walletAddress, { activityLimit: 20, maxAddresses: 10, resultLimit: 5 })
      .then(list => {
        if (cancelled) return
        setPeople(list)
        try { if (cacheKey) localStorage.setItem(cacheKey, JSON.stringify(list)) } catch { /* storage full */ }
      })
      .catch(e => console.error('Pay again load error:', e))
      .finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [walletAddress, cacheKey, reconnects, changed])

  // Pay again is for paying others: your own account (a self-payment) is left out here.
  const shown = people.filter(p => !p.isSelf)
  if (!loaded && shown.length === 0) {
    return (
      <div role="status" aria-busy="true" aria-label="Loading recent people" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', justifyItems: 'center', paddingBottom: 18 }}>
        {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="rounded-full" style={{ width: FACE, height: FACE }} />)}
      </div>
    )
  }
  // "+ New" first (14 Dec 2026, the user's reference), then the last people paid.
  const newBtn = (
    <button type="button" className="mp-press" aria-label="Pay someone new" style={cell} onClick={() => navigate('/pay', { state: { returnTo: '/' } })}>
      <span style={{ width: FACE, height: FACE, borderRadius: '50%', border: '1.5px dashed var(--brand-text)', background: 'var(--tile-mint)', boxSizing: 'border-box', display: 'grid', placeItems: 'center', color: 'var(--brand-text)' }}>
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </span>
      <span style={cellLabel}>New</span>
    </button>
  )
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}>
      {newBtn}
      {shown.slice(0, 4).map((c, i) => (
        <button key={c.wallet_address} type="button" className="mp-press" aria-label={`Pay ${recentShortName(c)}`} style={cell}
          onClick={() => navigate(`/pay?to=${encodeURIComponent(recentSendTarget(c))}`, { state: { returnTo: '/' } })}>
          <Face c={c} i={i} />
          <span style={cellLabel}>{recentShortName(c)}</span>
        </button>
      ))}
      {shown.length === 0 && (
        <span style={{ gridColumn: '2 / span 4', alignSelf: 'center', paddingLeft: 8, fontSize: 13, color: 'var(--text-secondary)' }}>People you pay show up here</span>
      )}
    </div>
  )
}

/** Home's latest updates (Arc, Circle, MeshPort), and whether one is new since the More sheet was last opened. */
export function useHomeNews() {
  const [items, setItems] = useState<NewsItem[]>(() => readCachedHomeNews())
  const [loaded, setLoaded] = useState(() => items.length > 0)
  const reconnects = useReconnectCount()
  useEffect(() => {
    let cancelled = false
    fetchHomeNews(4).then(list => { if (!cancelled) setItems(list) }).finally(() => { if (!cancelled) setLoaded(true) })
    return () => { cancelled = true }
  }, [reconnects])
  const [seen, setSeen] = useState<string | null>(() => { try { return localStorage.getItem(UPDATES_SEEN_KEY) } catch { return null } })
  const newest = items[0]?.id ?? null
  const markSeen = useCallback(() => {
    if (!newest) return
    try { localStorage.setItem(UPDATES_SEEN_KEY, newest) } catch { /* private mode: this visit only */ }
    setSeen(newest)
  }, [newest])
  return { items, loaded, reconnects, hasNew: !!newest && newest !== seen, markSeen }
}

/** One update: its cover at its own wide shape (16:9; covers carry their own title text), title, source and age. */
function UpdateCard({ it, onOpen }: { it: NewsItem; onOpen: () => void }) {
  const [broken, setBroken] = useState(false)
  // Until the cover has fully downloaded, a skeleton, not a half-drawn picture.
  const [imgLoaded, setImgLoaded] = useState(false)
  return (
    <button type="button" className="mp-press" onClick={onOpen}
      style={{ width: '100%', display: 'flex', gap: 10, alignItems: 'center', textAlign: 'left', padding: 6, borderRadius: 14,
        border: '1px solid var(--border)', cursor: 'pointer', font: 'inherit', background: 'var(--surface)' }}>
      <span style={{ position: 'relative', width: 96, height: 54, borderRadius: 9, overflow: 'hidden', flexShrink: 0, background: NEWS_SOURCE_TINT[it.source] }}>
        {it.image_url && !broken
          ? <>
              <img decoding="async" src={it.image_url} alt="" draggable={false}
                ref={el => { if (el && el.complete && el.naturalWidth > 0) setImgLoaded(true) }}
                onLoad={() => setImgLoaded(true)} onError={() => setBroken(true)}
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: imgLoaded ? 1 : 0, transition: 'opacity .25s ease' }} />
              {!imgLoaded && <Skeleton className="rounded-none" style={{ position: 'absolute', inset: 0 }} />}
            </>
          : <NewsArt item={it} variant="thumb" />}
      </span>
      <span style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <span style={{ fontSize: 13, fontWeight: 650, lineHeight: '16px', color: 'var(--text-primary)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{it.title}</span>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{NEWS_SOURCE_LABEL[it.source]} · {timeAgo(it.published_at)}</span>
      </span>
    </button>
  )
}

/** Updates at the top of the More sheet: a title with View all, then the latest two. */
export function MoreUpdates({ items, loaded, reconnects, onOpen }: {
  items: NewsItem[]; loaded: boolean; reconnects: number; onOpen: (path: string) => void
}) {
  return (
    <div style={{ marginTop: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '0 2px 8px' }}>
        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.6px', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Updates</span>
        <button type="button" onClick={() => onOpen('/news')} className="mp-hit"
          style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 650, color: 'var(--brand-text)' }}>View all ›</button>
      </div>
      {items.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Keyed by reconnect too: a cover that failed offline gets another try. */}
          {items.slice(0, 2).map(it => <UpdateCard key={`${it.id}-${reconnects}`} it={it} onOpen={() => onOpen(`/news/${it.id}`)} />)}
        </div>
      ) : loaded ? (
        <div style={{ padding: '14px 0', textAlign: 'center', fontSize: 13, color: 'var(--text-secondary)' }}>Arc, Circle and MeshPort updates show here</div>
      ) : (
        <div role="status" aria-busy="true" aria-label="Loading updates" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {[0, 1].map(i => (
            <div key={i} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: 6, borderRadius: 14, border: '1px solid var(--border)', background: 'var(--surface)' }}>
              <Skeleton className="rounded-[9px]" style={{ width: 96, height: 54, flexShrink: 0 }} />
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <Skeleton className="rounded-full" style={{ height: 10, width: '92%' }} />
                <Skeleton className="rounded-full" style={{ height: 10, width: '70%' }} />
                <Skeleton className="rounded-full" style={{ height: 8, width: '45%' }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Quick Actions: a heading, then one card with Home's actions and More. */
export function HomeQuickActions({ actions, columns = 5 }: { actions: ReactNode; columns?: number }) {
  return (
    <section aria-label="Quick Actions">
      <div style={headingStyle}>Quick Actions</div>
      <div style={{ ...cardStyle, padding: '12px 6px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: 2 }}>{actions}</div>
      </div>
    </section>
  )
}

/** Recent paid: a heading, then a card - the last four people you paid, View all on the right. */
export function RecentPaidCard({ navigate }: { navigate: NavigateFunction }) {
  // A titled card like Quick Actions (14 Dec 2026): "Pay again", View all on the right.
  return (
    <section aria-label="Pay again" style={{ background: 'var(--surface)', borderRadius: 22, border: '1px solid var(--border)',
      boxShadow: '0 1px 2px rgba(0,0,0,0.04), 0 6px 18px -10px rgba(0,0,0,0.18)', padding: '16px 6px 14px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '0 12px 14px' }}>
        <span style={{ ...headingStyle, marginBottom: 0 }}>Pay again</span>
        <button type="button" className="mp-press" onClick={() => navigate('/recent-paid', { state: { from: '/' } })}
          style={{ background: 'none', border: 'none', padding: '4px 0', cursor: 'pointer', font: 'inherit', fontSize: 14, fontWeight: 600, color: 'var(--brand-text)' }}>
          View all
        </button>
      </div>
      <PayAgainRow navigate={navigate} />
    </section>
  )
}
