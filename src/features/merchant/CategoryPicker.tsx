// Business category & sub-category (29 Nov, MeshPort's own look - the
// Account screen's rows): search; Popular in Home's four-tile card; the 16
// categories as rows (icon, name, examples, chevron). A category opens its
// kinds as rows with a tick. Used at sign-up (step 1), in Business details
// and for each store's category.
import { useMemo, useState } from 'react'
import { ArrowLeft, Check, ChevronRight, AirVent, Apple, BedDouble, Beef, Bike, Bone, BookOpen, Boxes, Briefcase, Bug, Building2, Bus, Calculator, Camera, Candy, Car, CarTaxiFront, ChefHat, Church, CircleDot, Clapperboard, Code, Coffee, Cog, Cpu, CreditCard, Croissant, CupSoda, Download, Droplets, Dumbbell, Eye, Factory, FerrisWheel, Flower2, Footprints, Gamepad2, Gem, Gift, Glasses, GraduationCap, Hammer, HandHeart, HeartHandshake, HeartPulse, Hexagon, Home, Hotel, IceCream, KeyRound, Landmark, Languages, Laptop, Leaf, Map, Megaphone, Mic, Microscope, Monitor, MonitorSmartphone, Music, Package, Paintbrush, Palette, ParkingCircle, PawPrint, PenTool, Pencil, Pill, Pizza, Plane, Plug, Printer, Repeat, Ruler, Sailboat, Scale, School, Scissors, Ship, Shirt, ShoppingBag, ShoppingCart, Shovel, Smartphone, Smile, Sofa, Soup, Sparkle, Sparkles, SprayCan, Stethoscope, Store, Tag, Tent, Ticket, ToyBrick, Tractor, Truck, Users, Users2, UtensilsCrossed, WashingMachine, Wheat, Wrench, Zap } from 'lucide-react'
import { SearchField } from '@/components/ui/SearchField'
import {
  MAIN_CATEGORIES, KIND_HINT, subsOf, searchCategories, subCategory, mainById,
  type MainCategory, type MainCategoryId, type SubCategory,
} from '@/lib/businessCategories'

// Only the icons the category list uses (the list names them).
const ICONS: Record<string, React.ElementType> = { AirVent, Apple, BedDouble, Beef, Bike, Bone, BookOpen, Boxes, Briefcase, Bug, Building2, Bus, Calculator, Camera, Candy, Car, CarTaxiFront, ChefHat, Church, CircleDot, Clapperboard, Code, Coffee, Cog, Cpu, CreditCard, Croissant, CupSoda, Download, Droplets, Dumbbell, Eye, Factory, FerrisWheel, Flower2, Footprints, Gamepad2, Gem, Gift, Glasses, GraduationCap, Hammer, HandHeart, HeartHandshake, HeartPulse, Hexagon, Home, Hotel, IceCream, KeyRound, Landmark, Languages, Laptop, Leaf, Map, Megaphone, Mic, Microscope, Monitor, MonitorSmartphone, Music, Package, Paintbrush, Palette, ParkingCircle, PawPrint, PenTool, Pencil, Pill, Pizza, Plane, Plug, Printer, Repeat, Ruler, Sailboat, Scale, School, Scissors, Ship, Shirt, ShoppingBag, ShoppingCart, Shovel, Smartphone, Smile, Sofa, Soup, Sparkle, Sparkles, SprayCan, Stethoscope, Store, Tag, Tent, Ticket, ToyBrick, Tractor, Truck, Users, Users2, UtensilsCrossed, WashingMachine, Wheat, Wrench, Zap }

/** A category's or kind's icon in its tinted square - like the Account rows. */
export function Tile({ icon, tint, size = 36 }: { icon?: string; tint: MainCategory['tint']; size?: number }) {
  const C = (icon && ICONS[icon]) || Store
  return (
    <span className="inline-flex items-center justify-center shrink-0" style={{ width: size, height: size, borderRadius: size >= 44 ? 14 : 11, background: `var(--tile-${tint})`, color: `var(--tile-${tint}-ink)` }}>
      <C className={size >= 44 ? 'size-[21px]' : 'size-[19px]'} strokeWidth={1.9} />
    </span>
  )
}

/** "Cakes, bread, pastry" - a kind's short description from its keywords. */
export function kindHint(s: SubCategory): string {
  if (KIND_HINT[s.id]) return KIND_HINT[s.id]
  const w = (s.keywords ?? '').split(/\s+/).filter(x => x && !/^(and|or|of|the|a|24|hours)$/i.test(x)).slice(0, 3)
  const t = w.join(', ')
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : mainById(s.main).label
}
/** "Grocery, clothing, electronics, florist" - a category's first kinds. */
const mainHint = (m: MainCategory) => subsOf(m.id).slice(0, 4).map((s, i) => i ? s.label.split(/ [&,]/)[0].toLowerCase() : s.label.split(/ [&,]/)[0]).join(', ')

const POPULAR = ['food.restaurant', 'shop.grocery', 'beauty.salon', 'health.clinic']
const SHORT: Record<string, string> = { 'food.restaurant': 'Restaurant', 'shop.grocery': 'Grocery', 'beauty.salon': 'Salon', 'health.clinic': 'Clinic' }

const card = 'rounded-[20px] bg-card soft-card overflow-hidden'

export function CategoryPicker({ value, onChange }: {
  /** A saved value (sub-category id, or an earlier name). */
  value: string
  onChange: (subId: string) => void
  /** Kept for callers; the picker sizes itself. */
  height?: number
}) {
  const current = subCategory(value)
  const [open, setOpen] = useState<MainCategoryId | null>(null)
  const [q, setQ] = useState('')
  const found = useMemo(() => searchCategories(q), [q])
  const searching = !!q.trim()

  const kindRow = (s: SubCategory, showMain = false) => {
    const on = current?.id === s.id, m = mainById(s.main)
    return (
      <button key={s.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(s.id)}
        className="w-full flex items-center gap-3.5 px-4 py-3 text-left border-t border-border first:border-t-0 active:bg-border/20"
        style={on ? { background: 'color-mix(in srgb, var(--brand) 6%, var(--card))' } : undefined}>
        <Tile icon={s.icon ?? m.icon} tint={m.tint} />
        <span className="flex-1 min-w-0">
          <span className="block text-[15px] font-semibold text-text-primary truncate">{s.label}</span>
          <span className="block text-[12.5px] text-text-muted truncate">{showMain ? m.label : kindHint(s)}</span>
        </span>
        <span className="size-[22px] rounded-full inline-flex items-center justify-center shrink-0"
          style={on ? { background: 'var(--brand)' } : { border: '2px solid var(--border)' }}>
          {on && <Check className="size-3.5 text-white" strokeWidth={3} />}
        </span>
      </button>
    )
  }

  // A category's kinds.
  if (open && !searching) {
    const m = mainById(open)
    return (
      <div className="flex flex-col gap-3">
        <button type="button" onClick={() => setOpen(null)} className="self-start inline-flex items-center gap-1.5 min-h-[36px] text-[13.5px] font-semibold text-brand-text">
          <ArrowLeft className="size-4" /> All categories
        </button>
        <div className="flex items-center gap-3 px-0.5">
          <Tile icon={m.icon} tint={m.tint} size={44} />
          <span>
            <span className="block text-[17px] font-bold text-text-primary">{m.label}</span>
            <span className="block text-[12.5px] text-text-muted">{m.terms.customers} · {m.terms.stores} · {m.terms.orders}</span>
          </span>
        </div>
        <div className={card} role="radiogroup" aria-label={m.label}>{subsOf(open).map(s => kindRow(s))}</div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <SearchField value={q} onChange={setQ} ariaLabel="Search business categories" placeholder={['Search - dentist, bakery, plumber…', 'Search categories', 'Search']} />
      {searching ? (
        found.length
          ? <div className={card} role="radiogroup" aria-label="Search results">{found.slice(0, 30).map(s => kindRow(s, true))}</div>
          : <p className="text-[13px] text-text-muted px-1 py-4 text-center">Nothing matches - try another word, or pick the closest category below.</p>
      ) : (<>
        <p className="text-[16px] font-bold text-text-primary px-0.5 mt-1">Popular</p>
        <div className={`${card} grid grid-cols-4 px-2 py-3.5`}>
          {POPULAR.map(id => {
            const s = subCategory(id)!, m = mainById(s.main), on = current?.id === id
            return (
              <button key={id} type="button" onClick={() => onChange(id)} className="flex flex-col items-center gap-2 active:opacity-80">
                <span className="rounded-[14px]" style={on ? { boxShadow: '0 0 0 2px var(--card), 0 0 0 4px var(--brand)' } : undefined}><Tile icon={s.icon} tint={m.tint} size={46} /></span>
                <span className={`text-[12.5px] leading-tight ${on ? 'font-bold text-text-primary' : 'font-medium text-text-secondary'}`}>{SHORT[id]}</span>
              </button>
            )
          })}
        </div>
        <p className="text-[16px] font-bold text-text-primary px-0.5 mt-1">All categories</p>
        <div className={card}>
          {MAIN_CATEGORIES.map(m => {
            const here = current?.main === m.id
            return (
              <button key={m.id} type="button" onClick={() => setOpen(m.id)}
                className="w-full flex items-center gap-3.5 px-4 py-3 text-left border-t border-border first:border-t-0 active:bg-border/20">
                <Tile icon={m.icon} tint={m.tint} />
                <span className="flex-1 min-w-0">
                  <span className="block text-[15px] font-semibold text-text-primary truncate">{m.label}</span>
                  <span className={`block text-[12.5px] truncate ${here ? 'text-brand-text font-semibold' : 'text-text-muted'}`}>{here ? `Selected: ${current!.label}` : mainHint(m)}</span>
                </span>
                <ChevronRight className="size-4 text-text-muted shrink-0" />
              </button>
            )
          })}
        </div>
      </>)}
    </div>
  )
}

/** A business's category icon (its kind's, else its category's) - chat cards, receipts. */
export function CategoryIcon({ category, className, style }: { category: string | null | undefined; className?: string; style?: React.CSSProperties }) {
  const s = subCategory(category)
  // A main category's id on its own ("health") shows that category's icon (Nearby's chips).
  const m = s ? mainById(s.main) : MAIN_CATEGORIES.find(x => x.id === category)
  const C = (s && ICONS[s.icon ?? '']) || (m && ICONS[m.icon]) || Store
  return <C className={className} style={style} />
}
