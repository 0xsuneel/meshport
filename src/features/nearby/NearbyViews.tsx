/**
 * Nearby (plan preview, 7 Dec 2026): find MeshPort shops near you by category -
 * hospitals, pharmacies, cafés… - and go there. Location only: no Pay button and
 * no usernames. Shops you've paid before come first.
 */
import { useState } from 'react'
import { ArrowLeft, ChevronRight, Copy, LocateFixed, MapPin, Navigation, Phone, Siren, Star, ExternalLink, CheckCircle2 } from 'lucide-react'
import { SearchField } from '@/components/ui/SearchField'
import { Tile } from '@/features/merchant/CategoryPicker'
import { MAIN_CATEGORIES, subCategory, mainCategory, categoryLabel } from '@/lib/businessCategories'
import { distanceText } from '@/lib/shopExtras'

export type NearbyPlace = {
  id: string
  name: string
  category: string
  address: string | null
  approx: boolean
  meters: number
  rating: { avg: number; count: number }
  paidBefore: boolean
  phone?: string | null
}

const card = 'rounded-[20px] bg-surface soft-card'
const EMERGENCY = [
  { id: 'health.hospital', label: 'Hospitals' },
  { id: 'health.pharmacy', label: 'Pharmacies' },
  { id: 'health.clinic', label: 'Doctors' },
]

function Header({ title, onBack }: { title: string; onBack?: () => void }) {
  return (
    <header className="sticky top-0 z-20 flex items-center gap-2 px-3 h-14 bg-background/90 backdrop-blur">
      {onBack && <button type="button" onClick={onBack} aria-label="Back" className="size-10 flex items-center justify-center rounded-xl text-text-primary"><ArrowLeft className="size-5" /></button>}
      <p className={`flex-1 truncate font-bold text-text-primary ${onBack ? 'text-[16px]' : 'text-[22px] px-2'}`}>{title}</p>
    </header>
  )
}

function PlaceTile({ category, size = 40 }: { category: string; size?: number }) {
  const sub = subCategory(category); const main = mainCategory(category)
  return <Tile icon={sub?.icon ?? main?.icon} tint={main?.tint ?? 'mint'} size={size} />
}

function RatingText({ r }: { r: NearbyPlace['rating'] }) {
  if (!r.count) return null
  return <span className="inline-flex items-center gap-0.5"><Star className="size-3 text-amber-500" fill="currentColor" strokeWidth={0} />{r.avg.toFixed(1)}</span>
}

/** One result row: icon, name, kind · distance, address; Directions on the right. */
export function PlaceRow({ p, onOpen }: { p: NearbyPlace; onOpen?: () => void }) {
  return (
    <li className="flex items-center gap-2 pl-4 pr-2">
      <button type="button" onClick={onOpen} className="flex-1 min-w-0 flex items-center gap-3 py-3 text-left">
        <PlaceTile category={p.category} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-semibold text-text-primary">{p.name}</span>
          <span className="flex items-center gap-1.5 text-[12.5px] text-text-muted">
            <span className="shrink-0 whitespace-nowrap font-semibold text-text-secondary">{p.approx ? '~' : ''}{distanceText(p.meters)}</span>·
            <span className="truncate">{categoryLabel(p.category)}</span>
            {p.rating.count > 0 && <>·<RatingText r={p.rating} /></>}
          </span>
          {p.paidBefore && <span className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] font-semibold text-brand-text"><CheckCircle2 className="size-3" /> You've paid here</span>}
        </span>
      </button>
      <a href="#" aria-label={`Directions to ${p.name}`} className="size-10 shrink-0 rounded-full flex items-center justify-center bg-brand/10 text-brand-text">
        <Navigation className="size-4.5" />
      </a>
    </li>
  )
}

/** Nearby home: search, emergency shortcuts, places you've paid, every category. */
export function NearbyHome({ paid, onCategory }: { paid: NearbyPlace[]; onCategory?: (id: string) => void }) {
  const [q, setQ] = useState('')
  return (
    <div className="min-h-[100dvh] bg-background pb-10">
      <Header title="Nearby" />
      <div className="px-5 flex flex-col gap-4 max-w-[560px] mx-auto">
        <SearchField value={q} onChange={setQ} placeholder={['Search hospital, pharmacy, café…', 'Search a shop or what you need']} />
        <p className="-mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-text-muted"><LocateFixed className="size-3.5" /> Using your location · only you see it</p>

        {/* Emergency */}
        <section className="rounded-[20px] p-4 flex flex-col gap-3" style={{ background: 'var(--tile-peach)' }}>
          <p className="inline-flex items-center gap-2 text-[15px] font-semibold" style={{ color: 'var(--tile-peach-ink)' }}><Siren className="size-4.5" /> Need help now?</p>
          <div className="grid grid-cols-3 gap-2">
            {EMERGENCY.map(e => (
              <button key={e.id} type="button" onClick={() => onCategory?.(e.id)} className="rounded-2xl bg-surface py-3 flex flex-col items-center gap-1.5">
                <PlaceTile category={e.id} size={36} /><span className="text-[12.5px] font-semibold text-text-primary">{e.label}</span>
              </button>
            ))}
          </div>
        </section>

        {/* Paid before */}
        {paid.length > 0 && (
          <section className={`${card} overflow-hidden`}>
            <p className="px-4 pt-4 text-[16px] font-semibold text-text-primary">Places you've paid</p>
            <ul className="divide-y divide-border">{paid.map(p => <PlaceRow key={p.id} p={{ ...p, paidBefore: false }} />)}</ul>
          </section>
        )}

        {/* Every category */}
        <section className={`${card} p-4`}>
          <p className="text-[16px] font-semibold text-text-primary mb-3">All categories</p>
          <div className="grid grid-cols-4 gap-y-4 gap-x-2">
            {MAIN_CATEGORIES.map(m => (
              <button key={m.id} type="button" onClick={() => onCategory?.(m.id)} className="flex flex-col items-center gap-1.5 text-center">
                <Tile icon={m.icon} tint={m.tint} size={44} />
                <span className="text-[11.5px] leading-tight font-medium text-text-secondary line-clamp-2">{m.label}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  )
}

/** Results for a category or search, nearest first. */
export function NearbyResults({ title, places, emergency }: { title: string; places: NearbyPlace[]; emergency?: boolean }) {
  const [sort, setSort] = useState<'near' | 'top'>('near')
  const list = [...places].sort((a, b) => sort === 'near' ? a.meters - b.meters : b.rating.avg - a.rating.avg)
  return (
    <div className="min-h-[100dvh] bg-background pb-10">
      <Header title={title} onBack={() => {}} />
      <div className="px-5 flex flex-col gap-3 max-w-[560px] mx-auto">
        <div className="flex gap-2">
          {(['near', 'top'] as const).map(s => (
            <button key={s} type="button" onClick={() => setSort(s)}
              className={`rounded-full px-3.5 py-1.5 text-[13px] font-semibold ${sort === s ? 'bg-brand text-white' : 'bg-border/40 text-text-secondary'}`}>
              {s === 'near' ? 'Nearest' : 'Top rated'}
            </button>
          ))}
          <button type="button" className="ml-auto rounded-full px-3.5 py-1.5 text-[13px] font-semibold border border-border text-text-primary inline-flex items-center gap-1.5"><MapPin className="size-3.5" /> Map</button>
        </div>
        <p className="text-[12.5px] text-text-muted">{places.length} MeshPort places within 10 km</p>
        <ul className={`${card} overflow-hidden divide-y divide-border`}>{list.map(p => <PlaceRow key={p.id} p={p} />)}</ul>
        {emergency && (
          <a href="#" className={`${card} p-4 flex items-center gap-3`}>
            <span className="size-10 rounded-full flex items-center justify-center bg-border/40 text-text-secondary shrink-0"><ExternalLink className="size-4.5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14px] font-semibold text-text-primary">See every hospital near you</span>
              <span className="block text-[12.5px] text-text-muted">Opens your maps app - includes places not on MeshPort</span>
            </span>
            <ChevronRight className="size-4 text-text-muted" />
          </a>
        )}
      </div>
    </div>
  )
}

/** One place: map, name, kind, distance, address; Directions, Call, Copy. No Pay. */
export function PlaceView({ p, others }: { p: NearbyPlace; others: NearbyPlace[] }) {
  return (
    <div className="min-h-[100dvh] bg-background pb-10">
      <Header title={p.name} onBack={() => {}} />
      <div className="px-5 flex flex-col gap-4 max-w-[560px] mx-auto">
        <div className={`${card} overflow-hidden`}>
          <div className="h-44 relative" style={{ background: 'linear-gradient(135deg,#e7efe9,#dfe8f1)' }}>
            <MapPin className="size-9 absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-full text-brand" fill="currentColor" stroke="white" />
          </div>
          <div className="p-4 flex flex-col gap-3">
            <div className="flex items-start gap-3">
              <PlaceTile category={p.category} size={44} />
              <div className="min-w-0">
                <p className="text-[18px] font-bold text-text-primary">{p.name}</p>
                <p className="text-[13px] text-text-muted inline-flex items-center gap-1.5">{categoryLabel(p.category)} · {distanceText(p.meters)} away{p.rating.count > 0 && <> · <RatingText r={p.rating} /> ({p.rating.count})</>}</p>
              </div>
            </div>
            {p.address && <p className="flex items-start gap-2 text-[14px] text-text-primary"><MapPin className="size-4 mt-0.5 shrink-0 text-text-muted" />{p.address}</p>}
            <div className="grid grid-cols-3 gap-2">
              <a href="#" className="min-h-[44px] rounded-xl bg-brand text-white text-[13.5px] font-semibold inline-flex items-center justify-center gap-1.5"><Navigation className="size-4" /> Directions</a>
              <a href="#" className="min-h-[44px] rounded-xl border border-border text-[13.5px] font-semibold text-text-primary inline-flex items-center justify-center gap-1.5"><Phone className="size-4" /> Call</a>
              <button type="button" className="min-h-[44px] rounded-xl border border-border text-[13.5px] font-semibold text-text-primary inline-flex items-center justify-center gap-1.5"><Copy className="size-4" /> Copy</button>
            </div>
          </div>
        </div>
        {others.length > 0 && (
          <section className={`${card} overflow-hidden`}>
            <p className="px-4 pt-4 text-[16px] font-semibold text-text-primary">Other branches · {others.length}</p>
            <ul className="divide-y divide-border">{others.map(o => <PlaceRow key={o.id} p={o} />)}</ul>
          </section>
        )}
      </div>
    </div>
  )
}
