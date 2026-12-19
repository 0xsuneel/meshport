// Business models (19 Dec): how a business sells, which decides its Home,
// its bottom tabs, what its catalogue is called and whether stock is on.
// Every one of the 142 sub-categories maps to one of six models; the owner
// never picks a model (it follows the category they chose, per store).
//
//   shop          things off a shelf: products with stock
//   food          made to order: a menu, dine-in / takeaway, tables, tips
//   appointments  time: services with a duration, bookings by staff
//   invoices      work: invoices with due dates, clients, part payments
//   bookings      dates and seats: rooms or tickets with capacity
//   recurring     the same people again: plans (fees, rent, memberships)
import { subCategory, type MainCategoryId } from '@/lib/businessCategories'
import { useActiveCategory } from '@/lib/businessCategories'

export type BusinessModel = 'shop' | 'food' | 'appointments' | 'invoices' | 'bookings' | 'recurring'

export type ModelInfo = {
  id: BusinessModel; label: string; emoji: string
  /** The catalogue: "Products", "Menu", "Services"… */
  catalogue: string; item: string
  /** The main sell action: "New sale", "New order", "Charge", "Invoice"… */
  sell: string
  /** Stock is on for new items. */
  stock: boolean
  /** Items have a duration (minutes): services. */
  duration: boolean
  /** Items have a capacity: rooms, tickets, seats. */
  capacity: boolean
  /** Bills with due dates are the main way to get paid. */
  invoices: boolean
  /** Dine-in / takeaway, table and tip on a sale. */
  tables: boolean
  /** Bookings (a time, a staff member, a customer). */
  bookings: boolean
  /** Plans charged again every period. */
  plans: boolean
  /** Example item names (the Add form's placeholder). */
  example: string
}

export const MODELS: Record<BusinessModel, ModelInfo> = {
  shop: { id: 'shop', label: 'Shop', emoji: '🛒', catalogue: 'Products', item: 'product', sell: 'New sale', stock: true, duration: false, capacity: false, invoices: false, tables: false, bookings: false, plans: false, example: 'e.g. Mango, Rice 5 kg, Phone case' },
  food: { id: 'food', label: 'Food', emoji: '🍽️', catalogue: 'Menu', item: 'dish', sell: 'New order', stock: false, duration: false, capacity: false, invoices: false, tables: true, bookings: false, plans: false, example: 'e.g. Cappuccino, Chicken biryani' },
  appointments: { id: 'appointments', label: 'Appointments', emoji: '📅', catalogue: 'Services', item: 'service', sell: 'Charge', stock: false, duration: true, capacity: false, invoices: false, tables: false, bookings: true, plans: false, example: 'e.g. Haircut, Teeth cleaning' },
  invoices: { id: 'invoices', label: 'Invoices', emoji: '🧾', catalogue: 'Services', item: 'service', sell: 'Invoice', stock: false, duration: false, capacity: false, invoices: true, tables: false, bookings: false, plans: false, example: 'e.g. Logo design, Consulting (1 hour)' },
  bookings: { id: 'bookings', label: 'Bookings', emoji: '🏨', catalogue: 'Rooms & tickets', item: 'room or ticket', sell: 'Book', stock: false, duration: false, capacity: true, invoices: false, tables: false, bookings: true, plans: false, example: 'e.g. Deluxe room, Concert ticket' },
  recurring: { id: 'recurring', label: 'Recurring', emoji: '🔁', catalogue: 'Plans', item: 'plan', sell: 'Bill', stock: false, duration: false, capacity: false, invoices: true, tables: false, bookings: false, plans: true, example: 'e.g. Monthly fee, Gym membership' },
}

const BY_MAIN: Record<MainCategoryId, BusinessModel> = {
  shop: 'shop', food: 'food', beauty: 'appointments', health: 'appointments', edu: 'recurring', travel: 'bookings',
  transport: 'bookings', vehicles: 'appointments', home: 'appointments', prof: 'invoices', free: 'invoices', events: 'bookings',
  digital: 'shop', b2b: 'shop', property: 'recurring', np: 'recurring',
}
/** Sub-categories that sell differently from their main category. */
const OVERRIDE: Record<string, BusinessModel> = {
  'health.pharmacy': 'shop', 'health.optician': 'shop', 'health.hospital': 'invoices', 'health.gym': 'recurring', 'health.yoga': 'recurring',
  'food.sweets': 'shop',
  'beauty.tailor': 'invoices', 'beauty.laundry': 'invoices',
  'vehicles.cardealer': 'shop', 'vehicles.bikedealer': 'shop', 'vehicles.bicycle': 'shop', 'vehicles.parts': 'shop', 'vehicles.tyres': 'shop',
  'home.builder': 'invoices',
  'transport.courier': 'invoices', 'transport.moving': 'invoices',
  'travel.agent': 'invoices',
  'edu.driving': 'appointments', 'edu.arts': 'appointments',
  'property.agent': 'invoices', 'property.developer': 'invoices',
  'digital.subscriptions': 'recurring',
}
/** Shop sub-categories that sell nothing you count (digital goods). */
const NO_STOCK = new Set(['digital.apps', 'digital.games', 'digital.giftcards', 'digital.media', 'digital.nft', 'digital.web3', 'shop.online'])
/** Shops that also bill with due dates and credit (wholesale). */
const WHOLESALE = new Set(['b2b.distributor', 'b2b.manufacturer', 'b2b.supplier', 'b2b.trade', 'b2b.produce', 'b2b.agri', 'b2b.office'])

export function modelOf(category: string | null | undefined): BusinessModel {
  const s = subCategory(category)
  if (!s) return 'shop'
  return OVERRIDE[s.id] ?? BY_MAIN[s.main]
}

/** The model's info, with the sub-category's own changes (digital: no stock; wholesale: invoices too). */
export function modelInfo(category: string | null | undefined): ModelInfo & { wholesale: boolean } {
  const s = subCategory(category)
  const m = MODELS[modelOf(category)]
  const wholesale = !!s && WHOLESALE.has(s.id)
  return { ...m, stock: m.stock && !(s && NO_STOCK.has(s.id)), invoices: m.invoices || wholesale, wholesale }
}

/** The active store's model (the Business tab follows the store picked). */
export function useBusinessModel() {
  return modelInfo(useActiveCategory())
}
