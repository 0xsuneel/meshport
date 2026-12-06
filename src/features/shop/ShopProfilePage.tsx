/**
 * ShopProfilePage - /shop/<username> (6 Dec 2026): a business's public page.
 * Rating and reviews, offers & notices, where it is (map, Directions), all
 * its outlets (7 Dec: nearest first once the customer shares where they are), and Pay.
 * Anyone with the link can see it; customers who paid can rate it.
 */
import { Suspense, lazy, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, BadgeCheck, ChevronRight, Copy, LocateFixed, Loader2, MapPin, Navigation, Phone, Star, Store, MessageSquareReply } from 'lucide-react'
import { getShopInfo, shopSubline, shopTitle, type ShopInfo } from '@/lib/shop'
import { getShopExtras, listShopReviews, getMyShopReview, directionsUrl, starsBreakdown, distanceText, outletsByDistance, type ShopExtras, type ShopOutlet, type ShopReview, type MyReview } from '@/lib/shopExtras'
import { Avatar } from '@/components/ui/Avatar'
import { Skeleton } from '@/components/ui/Skeleton'
import { useAuthStore, useUIStore } from '@/store'
import { OfferPill, RateShopSheet, Stars } from './shopBits'

const ShopMap = lazy(() => import('@/components/map/ShopMap'))

const ago = (iso: string) => {
  const d = (Date.now() - Date.parse(iso)) / 86_400_000
  return d < 1 ? 'Today' : d < 2 ? 'Yesterday' : d < 30 ? `${Math.floor(d)} days ago` : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export default function ShopProfilePage() {
  const { username = '' } = useParams()
  const [sp] = useSearchParams()
  const store = sp.get('store')
  const navigate = useNavigate()
  const toast = useUIStore(s => s.showToastMessage)
  const signedIn = useAuthStore(s => s.isAuthenticated)
  const [shop, setShop] = useState<ShopInfo | null | undefined>(undefined)
  const [x, setX] = useState<ShopExtras | null>(null)
  const [reviews, setReviews] = useState<ShopReview[] | null>(null)
  const [more, setMore] = useState(false)
  const [mine, setMine] = useState<MyReview | null>(null)
  const [rating, setRating] = useState(false)

  const clean = username.replace(/^@/, '').replace(/\.arc$/i, '').toLowerCase()
  const loadReviews = () => listShopReviews(clean, 20, 0).then(r => { setReviews(r); setMore(r.length === 20) }).catch(() => setReviews([]))
  useEffect(() => {
    getShopInfo(clean, store).then(setShop).catch(() => setShop(null))
    getShopExtras(clean, store).then(setX).catch(() => {})
    void loadReviews()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- per shop
  }, [clean, store])
  useEffect(() => { if (signedIn && shop) getMyShopReview(clean).then(setMine).catch(() => {}) }, [signedIn, shop, clean])

  const back = () => (window.history.length > 1 ? navigate(-1) : navigate('/'))
  if (shop === null) return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 px-8 text-center">
      <Store className="size-10 text-text-muted" />
      <p className="text-lg font-bold text-text-primary">Shop not found</p>
      <p className="text-sm text-text-muted">Check the link - only approved MeshPort businesses have a shop page.</p>
      <button type="button" onClick={back} className="mt-2 min-h-[44px] px-5 rounded-2xl border border-border text-sm font-semibold">Go back</button>
    </div>
  )
  const name = shop ? shopTitle(shop) : ''
  const address = x?.address ?? shop?.address ?? null
  const loc = x?.location ?? null
  const payHref = `/paylink/${encodeURIComponent(clean)}${store ? `?store=${encodeURIComponent(store)}` : ''}`
  const bars = reviews ? starsBreakdown(reviews) : [0, 0, 0, 0, 0]
  const copy = (t: string) => navigator.clipboard?.writeText(t).then(() => toast('Address copied', 'success')).catch(() => {})
  const card = 'rounded-[20px] bg-surface soft-card'

  return (
    <div className="min-h-[100dvh] bg-background pb-28">
      <header className="sticky top-0 z-20 flex items-center gap-2 px-3 h-14 bg-background/90 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
        <button type="button" onClick={back} aria-label="Back" className="size-10 flex items-center justify-center rounded-xl text-text-primary active:bg-border/30"><ArrowLeft className="size-5" /></button>
        <p className="flex-1 truncate text-[16px] font-semibold text-text-primary">{name || 'Shop'}</p>
      </header>

      <div className="px-5 flex flex-col gap-4 max-w-[560px] mx-auto">
        {/* Who */}
        <div className="flex flex-col items-center text-center pt-2">
          {shop ? <Avatar src={shop.avatarUrl ?? undefined} name={name} size="lg" /> : <Skeleton className="size-16 rounded-full" />}
          {shop ? (
            <>
              <h1 className="mt-3 text-[22px] font-bold text-text-primary inline-flex items-center gap-1.5 max-w-full">
                <span className="truncate">{name}</span>{shop.verified && <BadgeCheck className="size-5.5 shrink-0 text-brand-text" aria-label="Verified business" />}
              </h1>
              <p className="text-[13px] text-text-muted">{[shopSubline(shop), `${shop.username || clean}.arc`].filter(Boolean).join(' · ')}</p>
            </>
          ) : <Skeleton className="mt-3 h-6 w-40 rounded-lg" />}
          {x && x.rating.count > 0 && (
            <a href="#reviews" className="mt-2 inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-text-primary">
              <Stars value={x.rating.avg} /> {x.rating.avg.toFixed(1)} <span className="font-normal text-text-muted">· {x.rating.count} review{x.rating.count === 1 ? '' : 's'}</span>
            </a>
          )}
        </div>

        {/* Offers & notices */}
        {x && x.offers.length > 0 && (
          <section aria-label="Offers and notices" className="flex flex-col gap-2">
            {x.offers.map(o => <OfferPill key={o.id} o={o} full />)}
          </section>
        )}

        {/* Where */}
        {(loc || address) && (
          <section aria-label="Location" className={`${card} overflow-hidden`}>
            {loc && (
              <Suspense fallback={<div className="h-44 bg-surface animate-pulse" />}>
                <ShopMap center={loc} approx={loc.approx} className="h-44 w-full" label={name} />
              </Suspense>
            )}
            <div className="p-4 flex flex-col gap-3">
              <div className="flex items-start gap-2.5">
                <MapPin className="size-4.5 shrink-0 mt-0.5 text-text-muted" />
                <div className="min-w-0">
                  <p className="text-[14px] text-text-primary">{address || (loc?.approx ? 'Approximate area' : 'On the map')}</p>
                  {loc?.approx && <p className="text-[12px] text-text-muted">The shop shows only its area - ask them for the exact spot.</p>}
                </div>
              </div>
              <div className="flex gap-2">
                {loc && (
                  <a href={directionsUrl(loc, name)} target="_blank" rel="noreferrer"
                    className="flex-1 min-h-[42px] rounded-xl bg-brand text-white text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5">
                    <Navigation className="size-4" /> {loc.approx ? 'Open in maps' : 'Directions'}
                  </a>
                )}
                {address && (
                  <button type="button" onClick={() => copy(address)}
                    className="flex-1 min-h-[42px] rounded-xl border border-border text-[13.5px] font-semibold text-text-primary inline-flex items-center justify-center gap-1.5">
                    <Copy className="size-4" /> Copy address
                  </button>
                )}
              </div>
            </div>
          </section>
        )}

        {x && x.outlets.length > 1 && (
          <OutletsList outlets={x.outlets} current={store ?? x.outlets.find(o => o.main)?.id ?? null} shopName={name}
            onPick={id => { navigate(`/shop/${encodeURIComponent(clean)}?store=${encodeURIComponent(id)}`, { replace: true }); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
        )}

        {shop?.contact && (
          <div className={`${card} p-4 flex items-center gap-2.5`}>
            <Phone className="size-4.5 text-text-muted shrink-0" /><p className="text-[14px] text-text-primary break-all">{shop.contact}</p>
          </div>
        )}

        {/* Reviews */}
        <section id="reviews" aria-label="Reviews" className={`${card} p-4 flex flex-col gap-3 scroll-mt-16`}>
          <div className="flex items-center justify-between gap-2">
            <p className="text-[16px] font-semibold text-text-primary">Reviews</p>
            {mine?.canReview && (
              <button type="button" onClick={() => setRating(true)} className="min-h-[34px] px-3 rounded-full bg-brand/10 text-brand-text text-[13px] font-semibold inline-flex items-center gap-1">
                <Star className="size-3.5" fill="currentColor" strokeWidth={0} /> {mine.review ? 'Edit my review' : 'Rate this shop'}
              </button>
            )}
          </div>
          {x && x.rating.count > 0 && (
            <div className="flex items-center gap-4">
              <div className="text-center shrink-0">
                <p className="text-[34px] font-bold leading-none text-text-primary tabular-nums">{x.rating.avg.toFixed(1)}</p>
                <Stars value={x.rating.avg} size={12} className="mt-1" />
                <p className="mt-0.5 text-[11.5px] text-text-muted">{x.rating.count} review{x.rating.count === 1 ? '' : 's'}</p>
              </div>
              <div className="flex-1 flex flex-col gap-1" aria-hidden>
                {bars.map((n, i) => (
                  <div key={i} className="flex items-center gap-2 text-[11px] text-text-muted tabular-nums">
                    <span className="w-2">{5 - i}</span>
                    <span className="flex-1 h-1.5 rounded-full bg-border/60 overflow-hidden"><span className="block h-full rounded-full bg-amber-500" style={{ width: `${reviews?.length ? (n / reviews.length) * 100 : 0}%` }} /></span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {signedIn && mine && !mine.canReview && !mine.review && <p className="text-[12.5px] text-text-muted">Pay here with MeshPort once to rate this shop.</p>}
          {!signedIn && <p className="text-[12.5px] text-text-muted">Customers who paid with MeshPort can rate this shop.</p>}
          {reviews === null ? <Skeleton className="h-20 w-full rounded-xl" /> : reviews.length === 0 ? (
            <p className="text-[13px] text-text-muted py-2">No reviews yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {reviews.map(r => (
                <li key={r.id} className="py-3 first:pt-1">
                  <div className="flex items-center gap-2">
                    <Avatar name={r.username} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[13.5px] font-semibold text-text-primary truncate">{r.username}.arc</p>
                      <p className="text-[11.5px] text-text-muted inline-flex items-center gap-1.5"><Stars value={r.stars} size={11} /> {ago(r.at)}</p>
                    </div>
                  </div>
                  {r.comment && <p className="mt-1.5 text-[13.5px] text-text-secondary whitespace-pre-line break-words">{r.comment}</p>}
                  {r.reply && (
                    <div className="mt-2 ml-3 pl-3 border-l-2 border-border">
                      <p className="text-[11.5px] font-semibold text-text-muted inline-flex items-center gap-1"><MessageSquareReply className="size-3.5" /> Reply from {name}</p>
                      <p className="text-[13px] text-text-secondary whitespace-pre-line break-words">{r.reply}</p>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
          {more && (
            <button type="button" onClick={() => listShopReviews(clean, 20, reviews?.length ?? 0).then(r => { setReviews(v => [...(v ?? []), ...r]); setMore(r.length === 20) }).catch(() => {})}
              className="min-h-[40px] rounded-xl border border-border text-[13px] font-semibold text-text-secondary">Show more reviews</button>
          )}
        </section>
      </div>

      {/* Pay */}
      <div className="fixed inset-x-0 bottom-0 z-20 px-5 pt-3 bg-background/95 backdrop-blur border-t border-border" style={{ paddingBottom: 'max(12px, env(safe-area-inset-bottom))' }}>
        <Link to={payHref} className="max-w-[560px] mx-auto min-h-[52px] rounded-2xl bg-brand text-white text-[16px] font-semibold flex items-center justify-center">
          Pay {name || 'this shop'}
        </Link>
      </div>

      {shop && (
        <RateShopSheet open={rating} onClose={() => setRating(false)} username={clean} shopName={name} initial={mine?.review ?? null}
          onSaved={r => {
            setMine(m => m ? { ...m, review: r ? { stars: r.stars, comment: r.comment || null, reply: m.review?.reply ?? null, at: new Date().toISOString() } : null } : m)
            getShopExtras(clean, store).then(setX).catch(() => {}); void loadReviews()
          }} />
      )}
    </div>
  )
}

/** Every outlet of the business: tap one to see its own page (map, offers, Pay); Directions straight from the row. */
function OutletsList({ outlets, current, shopName, onPick }: {
  outlets: ShopOutlet[]; current: string | null; shopName: string; onPick: (id: string) => void
}) {
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null)
  const [locating, setLocating] = useState(false)
  const [all, setAll] = useState(false)
  const toast = useUIStore(s => s.showToastMessage)
  const locate = (quiet = false) => {
    if (!navigator.geolocation) { if (!quiet) toast('Your browser cannot share location', 'error'); return }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      p => { setMe({ lat: p.coords.latitude, lng: p.coords.longitude }); setLocating(false) },
      () => { setLocating(false); if (!quiet) toast('Could not get your location - allow it in the browser to see the nearest outlet', 'error') },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 300_000 })
  }
  // Already allowed before: show distances without asking again.
  useEffect(() => {
    navigator.permissions?.query({ name: 'geolocation' as PermissionName }).then(r => { if (r.state === 'granted') locate(true) }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, [])
  const label = (o: ShopOutlet, i: number) => o.name ?? (o.main ? shopName || 'Main shop' : `Outlet ${i + 1}`)
  const named = useMemo(() => outlets.map((o, i) => ({ ...o, label: label(o, i) })), [outlets, shopName]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = outletsByDistance(named, me) as (ShopOutlet & { label: string; meters: number | null })[]
  const shown = all ? rows : rows.slice(0, 5)
  const anyLoc = outlets.some(o => o.location)

  return (
    <section aria-label="All outlets" className="rounded-[20px] bg-surface soft-card overflow-hidden">
      <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-2">
        <div className="min-w-0">
          <p className="text-[16px] font-semibold text-text-primary">All outlets <span className="font-normal text-text-muted">· {outlets.length}</span></p>
          {me && anyLoc && <p className="text-[12px] text-text-muted">Nearest to you first</p>}
        </div>
        {anyLoc && !me && (
          <button type="button" onClick={() => locate()} disabled={locating}
            className="shrink-0 min-h-[36px] px-3 rounded-full border border-border text-[12.5px] font-semibold text-text-primary inline-flex items-center gap-1.5 disabled:opacity-60">
            {locating ? <Loader2 className="size-3.5 animate-spin" /> : <LocateFixed className="size-3.5" />} Near me
          </button>
        )}
      </div>
      <ul className="divide-y divide-border">
        {shown.map(o => {
          const here = o.id === current
          const where = o.address ?? (o.location ? (o.location.approx ? 'Area only on the map' : 'On the map') : 'Location not shared')
          return (
            <li key={o.id} className={`flex items-center gap-2 pl-4 pr-2 ${here ? 'bg-brand/5' : ''}`}>
              <button type="button" onClick={() => !here && onPick(o.id)} aria-current={here ? 'page' : undefined}
                className="flex-1 min-w-0 flex items-center gap-3 py-3 text-left active:opacity-70">
                <span className={`size-9 shrink-0 rounded-full flex items-center justify-center ${here ? 'bg-brand text-white' : 'bg-border/40 text-text-secondary'}`}>
                  <Store className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[14.5px] font-semibold text-text-primary">{o.label}</span>
                    {here && <span className="shrink-0 text-[10.5px] font-semibold px-1.5 py-0.5 rounded-md bg-brand/15 text-brand-text">Viewing</span>}
                  </span>
                  <span className="block truncate text-[12.5px] text-text-muted">
                    {o.meters != null && <span className="font-semibold text-text-secondary">{o.location?.approx ? '~' : ''}{distanceText(o.meters)} · </span>}{o.main ? 'Main shop · ' : ''}{where}
                  </span>
                </span>
                {!here && <ChevronRight className="size-4 shrink-0 text-text-muted" />}
              </button>
              {o.location && (
                <a href={directionsUrl(o.location, o.label)} target="_blank" rel="noreferrer" aria-label={`Directions to ${o.label}`}
                  className="size-10 shrink-0 rounded-full flex items-center justify-center text-brand-text active:bg-border/40">
                  <Navigation className="size-4.5" />
                </a>
              )}
            </li>
          )
        })}
      </ul>
      {rows.length > 5 && (
        <button type="button" onClick={() => setAll(v => !v)} className="w-full min-h-[44px] border-t border-border text-[13px] font-semibold text-brand-text">
          {all ? 'Show fewer' : `Show all ${rows.length} outlets`}
        </button>
      )}
    </section>
  )
}
