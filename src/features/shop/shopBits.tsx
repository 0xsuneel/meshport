// Shop page pieces (6 Dec 2026): stars, the rating sheet, offer pills and the
// strip pay screens show under a business's name.
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight, Gift, Megaphone, PartyPopper, Star, X, Loader2 } from 'lucide-react'
import { ActionSheet } from '@/components/ui/ActionSheet'
import { getShopExtras, getMyShopReview, submitShopReview, deleteMyShopReview, type ShopExtras, type OfferKind, type ShopOfferPublic } from '@/lib/shopExtras'
import { errorText } from '@/lib/errorText'
import { useUIStore } from '@/store'

export function Stars({ value, size = 14, className = '' }: { value: number; size?: number; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-0.5 ${className}`} aria-label={`${value.toFixed(1)} out of 5 stars`} role="img">
      {[1, 2, 3, 4, 5].map(i => {
        const fill = Math.max(0, Math.min(1, value - i + 1))
        return (
          <span key={i} className="relative inline-block" style={{ width: size, height: size }} aria-hidden>
            <Star className="absolute inset-0 text-border" style={{ width: size, height: size }} fill="currentColor" strokeWidth={0} />
            {fill > 0 && <span className="absolute inset-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
              <Star className="text-amber-500" style={{ width: size, height: size }} fill="currentColor" strokeWidth={0} /></span>}
          </span>
        )
      })}
    </span>
  )
}

const KIND: Record<OfferKind, { icon: typeof Gift; label: string; tint: string }> = {
  offer: { icon: Gift, label: 'Offer', tint: 'mint' },
  notice: { icon: Megaphone, label: 'Notice', tint: 'butter' },
  wish: { icon: PartyPopper, label: 'Wishes', tint: 'peach' },
}
export const offerKindLabel = (k: OfferKind) => KIND[k].label

export function OfferPill({ o, full = false }: { o: ShopOfferPublic; full?: boolean }) {
  const K = KIND[o.kind] ?? KIND.offer
  const Icon = K.icon
  return (
    <span className={`inline-flex items-start gap-1.5 rounded-xl px-2.5 py-1.5 text-[12.5px] font-semibold ${full ? 'w-full' : 'max-w-full'}`}
      style={{ background: `var(--tile-${K.tint})`, color: `var(--tile-${K.tint}-ink)` }}>
      <Icon className="size-3.5 shrink-0 mt-0.5" aria-label={K.label} />
      <span className={full ? '' : 'truncate'}>{o.text}{full && o.endsAt ? <span className="font-normal opacity-75"> · till {new Date(o.endsAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span> : null}</span>
    </span>
  )
}

/** Under a business's name on pay screens: ★ rating, the newest offer, View shop. Nothing when the shop has none of these. */
export function ShopStrip({ username, storeId, className = '', align = 'center' }: { username: string; storeId?: string | null; className?: string; align?: 'center' | 'start' }) {
  const [x, setX] = useState<ShopExtras | null>(null)
  useEffect(() => { let live = true; getShopExtras(username, storeId).then(v => { if (live) setX(v) }).catch(() => {}); return () => { live = false } }, [username, storeId])
  if (!x || (!x.rating.count && !x.offers.length && !x.location)) return null
  const href = `/shop/${encodeURIComponent(username)}${storeId ? `?store=${encodeURIComponent(storeId)}` : ''}`
  return (
    <div className={`flex flex-col ${align === 'start' ? 'items-start' : 'items-center'} gap-1.5 ${className}`}>
      <Link to={href} className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-text-secondary active:opacity-70">
        {x.rating.count > 0 && <><Star className="size-3.5 text-amber-500" fill="currentColor" strokeWidth={0} aria-hidden />{x.rating.avg.toFixed(1)} <span className="font-normal text-text-muted">({x.rating.count})</span><span className="text-text-muted">·</span></>}
        <span className="text-brand-text">View shop</span><ChevronRight className="size-3.5 text-brand-text" />
      </Link>
      {x.offers[0] && <OfferPill o={x.offers[0]} />}
    </div>
  )
}

/** Rate a shop: 1-5 stars and a short comment; editing replaces the old one. */
export function RateShopSheet({ open, onClose, username, shopName, initial, onSaved, justPaid, startStars }: {
  open: boolean; onClose: () => void; username: string; shopName: string
  initial?: { stars: number; comment: string | null } | null
  onSaved?: (r: { stars: number; comment: string } | null) => void
  /** Right after paying: the payment may take a few seconds to land, so a "paid here" refusal is tried again. */
  justPaid?: boolean
  /** Stars already tapped before the sheet opened. */
  startStars?: number
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [stars, setStars] = useState(0)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setStars(startStars || initial?.stars || 0); setComment(initial?.comment ?? '') } }, [open, initial, startStars])
  const words = ['', 'Poor', 'Not great', 'Okay', 'Good', 'Excellent']
  const save = async () => {
    setBusy(true)
    try {
      for (let i = 0; ; i++) {
        try { await submitShopReview(username, stars, comment); break }
        catch (e) { if (!justPaid || i >= 5 || !/paid here/i.test(String((e as Error)?.message))) throw e; await new Promise(r => setTimeout(r, 3000)) }
      }
      toast(initial ? 'Review updated' : 'Thanks for rating!', 'success'); onSaved?.({ stars, comment: comment.trim() }); onClose() }
    catch (e) { toast(errorText(e, 'Could not save'), 'error') }
    setBusy(false)
  }
  const remove = async () => {
    setBusy(true)
    try { await deleteMyShopReview(username); toast('Review removed', 'success'); onSaved?.(null); onClose() }
    catch (e) { toast(errorText(e, 'Could not remove'), 'error') }
    setBusy(false)
  }
  return (
    <ActionSheet open={open} onClose={onClose} id="rate-shop" fixed>
      <div className="flex flex-col px-5 pb-8 pt-2">
        <div className="flex items-center justify-between">
          <p className="text-[19px] font-bold text-text-primary truncate">Rate {shopName}</p>
          <button type="button" aria-label="Close" onClick={onClose} className="size-9 flex items-center justify-center rounded-xl text-text-muted"><X className="size-4.5" /></button>
        </div>
        <p className="text-[12.5px] text-text-muted">Your username and stars show on the shop's page.</p>
        <div role="radiogroup" aria-label="Stars" className="mt-4 flex justify-center gap-2">
          {[1, 2, 3, 4, 5].map(i => (
            <button key={i} type="button" role="radio" aria-checked={stars === i} aria-label={`${i} star${i === 1 ? '' : 's'}`} onClick={() => setStars(i)}
              className="size-12 flex items-center justify-center rounded-xl active:scale-95 transition-transform">
              <Star className={`size-9 ${i <= stars ? 'text-amber-500' : 'text-border'}`} fill="currentColor" strokeWidth={0} />
            </button>
          ))}
        </div>
        <p className="mt-1 h-5 text-center text-[13px] font-semibold text-text-secondary">{words[stars]}</p>
        <textarea value={comment} onChange={e => setComment(e.target.value.slice(0, 280))} rows={3} placeholder="What was good, or what could be better? (optional)"
          aria-label="Comment" className="mt-3 w-full rounded-2xl bg-card border border-border px-4 py-3 text-sm text-text-primary ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40 resize-none" />
        <p className="mt-1 text-right text-[11px] text-text-muted tabular-nums">{comment.length}/280</p>
        <button type="button" disabled={!stars || busy} onClick={save}
          className="mt-3 min-h-[48px] rounded-2xl bg-brand text-white text-[15px] font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-2">
          {busy && <Loader2 className="size-4 animate-spin" />}{initial ? 'Update review' : 'Post review'}
        </button>
        {initial && <button type="button" disabled={busy} onClick={remove} className="mt-2 min-h-[44px] rounded-2xl text-[14px] font-semibold text-danger disabled:opacity-40">Remove my review</button>}
      </div>
    </ActionSheet>
  )
}

/** After paying a business: tap a star to rate it (Payment successful screen). */
// ── Asking for a rating after paying (7 Dec 2026) ──────────────────────────
// Like other apps: ask once. Already rated → a small "You rated 4★ · Change"
// line. Passed by without rating → not asked on every payment again: again
// after 3 more payments or 30 days, whichever comes first.
const RATE_KEY = (u: string) => `mp_rate_ask_${u.toLowerCase()}`
export const RATE_AGAIN_AFTER = { payments: 3, days: 30 }
export type RateAsk = { last: number; pays: number }
/** Should this payment's success screen ask for a rating? And what to remember. */
export function rateAskDecision(prev: RateAsk | null, now = Date.now()): { ask: boolean; next: RateAsk } {
  if (!prev) return { ask: true, next: { last: now, pays: 0 } }
  const pays = prev.pays + 1
  if (pays >= RATE_AGAIN_AFTER.payments || now - prev.last >= RATE_AGAIN_AFTER.days * 86_400_000) return { ask: true, next: { last: now, pays: 0 } }
  return { ask: false, next: { last: prev.last, pays } }
}
function readAsk(u: string): RateAsk | null {
  try { const v = JSON.parse(localStorage.getItem(RATE_KEY(u)) || 'null'); return v && Number.isFinite(v.last) && Number.isFinite(v.pays) ? v : null } catch { return null }
}
function writeAsk(u: string, v: RateAsk) { try { localStorage.setItem(RATE_KEY(u), JSON.stringify(v)) } catch { /* private mode */ } }
// One decision per success screen: a re-render or React's dev double-run reuses it instead of counting twice.
const decided = new Map<string, { ask: boolean; at: number }>()
function decideOnce(u: string): boolean {
  const k = u.toLowerCase(), was = decided.get(k)
  if (was && Date.now() - was.at < 10_000) return was.ask
  const d = rateAskDecision(readAsk(u))
  writeAsk(u, d.next)
  decided.set(k, { ask: d.ask, at: Date.now() })
  return d.ask
}

export function RateAfterPay({ username, shopName }: { username: string; shopName: string }) {
  const [open, setOpen] = useState(false)
  const [done, setDone] = useState<{ stars: number; comment: string } | null>(null)
  const [pick, setPick] = useState(0)
  // null: still checking (show nothing, no flash); 'rated': their review; 'ask' / 'skip'.
  const [mode, setMode] = useState<'ask' | 'rated' | 'skip' | null>(null)
  const [mine, setMine] = useState<{ stars: number; comment: string | null } | null>(null)
  useEffect(() => {
    let live = true
    getMyShopReview(username).then(r => r.review, () => null).then(review => {
      if (!live) return
      if (review) { setMine({ stars: review.stars, comment: review.comment }); setMode('rated'); return }
      setMode(decideOnce(username) ? 'ask' : 'skip')
    })
    return () => { live = false }
  }, [username])

  const sheet = (
    <RateShopSheet open={open} onClose={() => setOpen(false)} username={username} shopName={shopName} justPaid
      initial={done ?? mine} startStars={pick} onSaved={v => { setDone(v); setMine(v) }} />
  )
  if (mode === null || mode === 'skip') return null
  if (mode === 'rated' && !done) {
    return (
      <div className="mt-3 flex items-center justify-center gap-1.5 text-[12.5px] text-text-muted">
        You rated {shopName} <Stars value={mine?.stars ?? 0} size={12} />
        <button type="button" onClick={() => { setPick(0); setOpen(true) }} className="font-semibold text-brand-text px-1 py-1">Change</button>
        {sheet}
      </div>
    )
  }
  return (
    <div className="rounded-2xl p-4 mt-3" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
      <p className="text-[14px] font-semibold text-text-primary">{done ? 'Thanks for rating!' : `How was ${shopName}?`}</p>
      <p className="text-[12px] text-text-muted">{done ? 'It shows on their shop page. Tap to change it.' : 'Your rating helps other customers.'}</p>
      <div className="mt-2 flex gap-1" role="group" aria-label={`Rate ${shopName}`}>
        {[1, 2, 3, 4, 5].map(i => (
          <button key={i} type="button" aria-label={`${i} star${i === 1 ? '' : 's'}`} onClick={() => { setPick(i); setOpen(true) }}
            className="size-10 flex items-center justify-center rounded-lg active:scale-95 transition-transform">
            <Star className={`size-7 ${i <= (done?.stars ?? 0) ? 'text-amber-500' : 'text-border'}`} fill="currentColor" strokeWidth={0} />
          </button>
        ))}
      </div>
      {sheet}
    </div>
  )
}
