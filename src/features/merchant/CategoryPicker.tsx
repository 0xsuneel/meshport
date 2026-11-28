// "Business category & sub-category" (29 Nov, like Paytm's picker, in
// MeshPort's own look): search on top, the main categories down the left,
// their sub-categories as cards on the right - and what picking one changes
// (the words MeshPort uses). Used at sign-up, in Business details and for
// each store's type.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, AirVent, Apple, BedDouble, Beef, Bike, Bone, BookOpen, Boxes, Briefcase, Bug, Building2, Bus, Calculator, Camera, Candy, Car, CarTaxiFront, ChefHat, Church, CircleDot, Clapperboard, Code, Coffee, Cog, Cpu, CreditCard, Croissant, CupSoda, Download, Droplets, Dumbbell, Eye, Factory, FerrisWheel, Flower2, Footprints, Gamepad2, Gem, Gift, Glasses, GraduationCap, Hammer, HandHeart, HeartHandshake, HeartPulse, Hexagon, Home, Hotel, IceCream, KeyRound, Landmark, Languages, Laptop, Leaf, Map, Megaphone, Mic, Microscope, Monitor, MonitorSmartphone, Music, Package, Paintbrush, Palette, ParkingCircle, PawPrint, PenTool, Pencil, Pill, Pizza, Plane, Plug, Printer, Repeat, Ruler, Sailboat, Scale, School, Scissors, Ship, Shirt, ShoppingBag, ShoppingCart, Shovel, Smartphone, Smile, Sofa, Soup, Sparkle, Sparkles, SprayCan, Stethoscope, Store, Tag, Tent, Ticket, ToyBrick, Tractor, Truck, Users, Users2, UtensilsCrossed, WashingMachine, Wheat, Wrench, Zap } from 'lucide-react'
import { SearchField } from '@/components/ui/SearchField'
import {
  MAIN_CATEGORIES, subsOf, searchCategories, subCategory, mainById, bizTerms,
  type MainCategoryId, type SubCategory,
} from '@/lib/businessCategories'

// Only the icons the category list uses (the list names them).
const ICONS: Record<string, React.ElementType> = { AirVent, Apple, BedDouble, Beef, Bike, Bone, BookOpen, Boxes, Briefcase, Bug, Building2, Bus, Calculator, Camera, Candy, Car, CarTaxiFront, ChefHat, Church, CircleDot, Clapperboard, Code, Coffee, Cog, Cpu, CreditCard, Croissant, CupSoda, Download, Droplets, Dumbbell, Eye, Factory, FerrisWheel, Flower2, Footprints, Gamepad2, Gem, Gift, Glasses, GraduationCap, Hammer, HandHeart, HeartHandshake, HeartPulse, Hexagon, Home, Hotel, IceCream, KeyRound, Landmark, Languages, Laptop, Leaf, Map, Megaphone, Mic, Microscope, Monitor, MonitorSmartphone, Music, Package, Paintbrush, Palette, ParkingCircle, PawPrint, PenTool, Pencil, Pill, Pizza, Plane, Plug, Printer, Repeat, Ruler, Sailboat, Scale, School, Scissors, Ship, Shirt, ShoppingBag, ShoppingCart, Shovel, Smartphone, Smile, Sofa, Soup, Sparkle, Sparkles, SprayCan, Stethoscope, Store, Tag, Tent, Ticket, ToyBrick, Tractor, Truck, Users, Users2, UtensilsCrossed, WashingMachine, Wheat, Wrench, Zap }
function Icon({ name, className }: { name?: string; className?: string }) {
  const C = (name && ICONS[name]) || Store
  return <C className={className} />
}

export function CategoryPicker({ value, onChange, height = 460 }: {
  /** A saved value (sub-category id, or an earlier name). */
  value: string
  onChange: (subId: string) => void
  /** The two panels' height (they scroll inside). */
  height?: number
}) {
  const current = subCategory(value)
  const [main, setMain] = useState<MainCategoryId>(current?.main ?? 'shop')
  const [q, setQ] = useState('')
  const grid = useRef<HTMLDivElement>(null)
  useEffect(() => { if (current) setMain(current.main) }, [current?.main]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { grid.current?.scrollTo({ top: 0 }) }, [main])
  const found = useMemo(() => searchCategories(q), [q])
  const list: SubCategory[] = q.trim() ? found : subsOf(main)
  const t = current ? bizTerms(current.id) : null
  const m = mainById(main)

  return (
    <div className="flex flex-col gap-3">
      <SearchField value={q} onChange={setQ} ariaLabel="Search business categories" placeholder={['Search - dentist, bakery, plumber…', 'Search categories', 'Search']} />
      <div className="flex rounded-2xl border border-border bg-card overflow-hidden" style={{ height }}>
        {/* Main categories */}
        <div role="tablist" aria-label="Main categories" aria-orientation="vertical"
          className={`w-[96px] shrink-0 overflow-y-auto border-r border-border bg-surface ${q.trim() ? 'opacity-40 pointer-events-none' : ''}`}>
          {MAIN_CATEGORIES.map(c => {
            const on = c.id === main
            return (
              <button key={c.id} type="button" role="tab" aria-selected={on} onClick={() => setMain(c.id)}
                className="relative w-full flex flex-col items-center gap-1 px-1.5 py-2.5 text-center active:opacity-80">
                {on && <span aria-hidden className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-brand" />}
                <span className="inline-flex items-center justify-center size-9 rounded-[11px]"
                  style={on ? { background: `var(--tile-${c.tint})`, color: `var(--tile-${c.tint}-ink)` } : { background: 'var(--card)', color: 'var(--text-muted)', border: '1px solid var(--border)' }}>
                  <Icon name={c.icon} className="size-[17px]" />
                </span>
                <span className={`text-[10.5px] leading-tight ${on ? 'font-bold text-text-primary' : 'font-medium text-text-secondary'}`}>{c.label}</span>
                {current?.main === c.id && !on && <span aria-label="Selected here" className="absolute top-2 right-2 size-1.5 rounded-full bg-brand" />}
              </button>
            )
          })}
        </div>
        {/* Sub-categories */}
        <div ref={grid} className="flex-1 min-w-0 overflow-y-auto p-2.5">
          <p className="text-[11.5px] font-semibold text-text-muted px-0.5 mb-2">{q.trim() ? `${found.length} found` : m.label}</p>
          {list.length === 0 ? (
            <p className="text-[13px] text-text-muted px-1 py-6 text-center">Nothing matches - try another word, or pick the closest main category.</p>
          ) : (
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={q.trim() ? 'Search results' : m.label}>
              {list.map(s => {
                const on = current?.id === s.id, tint = mainById(s.main).tint
                return (
                  <button key={s.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(s.id)}
                    className="relative flex flex-col items-center gap-1.5 rounded-2xl px-1.5 py-3 text-center border-[1.5px] active:scale-[0.98] transition-transform"
                    style={on ? { borderColor: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 10%, var(--card))' } : { borderColor: 'var(--border)', background: 'var(--card)' }}>
                    {on && <span className="absolute top-1.5 right-1.5 size-[18px] rounded-full bg-brand text-white inline-flex items-center justify-center"><Check className="size-3" strokeWidth={3} /></span>}
                    <span className="inline-flex items-center justify-center size-9 rounded-[11px]" style={{ background: `var(--tile-${tint})`, color: `var(--tile-${tint}-ink)` }}>
                      <Icon name={s.icon ?? mainById(s.main).icon} className="size-[17px]" />
                    </span>
                    <span className="text-[12px] font-semibold leading-tight text-text-primary">{s.label}</span>
                    {q.trim() && <span className="text-[10.5px] text-text-muted leading-tight">{mainById(s.main).label}</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </div>
      {current && t && (
        <p className="rounded-2xl bg-surface border border-border px-3.5 py-2.5 text-[12.5px] text-text-muted">
          <b className="text-text-primary">{mainById(current.main).label} · {current.label}</b> - customers are <b className="text-text-primary">{t.customers}</b>,
          {' '}locations are <b className="text-text-primary">{t.stores}</b>, sales are <b className="text-text-primary">{t.orders}</b>
        </p>
      )}
    </div>
  )
}

/** A business's category icon (its sub-category's, else its main category's) - chat cards, receipts. */
export function CategoryIcon({ category, className, style }: { category: string | null | undefined; className?: string; style?: React.CSSProperties }) {
  const s = subCategory(category)
  const C = (s && (ICONS[s.icon ?? ''] || ICONS[mainById(s.main).icon])) || Store
  return <C className={className} style={style} />
}
