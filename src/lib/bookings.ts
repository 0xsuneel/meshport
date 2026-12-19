// Business → Bookings (19 Dec): appointments (a service at a time, with a
// staff member) and bookings (a room or ticket for dates, with capacity).
import { supabase } from '@/lib/supabase'

export type BookingStatus = 'booked' | 'arrived' | 'done' | 'no_show' | 'cancelled'
export const BOOKING_STATUS: Record<BookingStatus, string> = { booked: 'Booked', arrived: 'Arrived', done: 'Done', no_show: 'No-show', cancelled: 'Cancelled' }

export type Booking = {
  id: string; storeId: string | null; customerId: string | null; customerName: string; contact: string | null
  itemId: string | null; itemName: string | null; startsAt: string; endsAt: string; party: number
  staffName: string | null; note: string | null; price: number | null; status: BookingStatus; saleId: string | null
}
export type BookingInput = Omit<Booking, 'id' | 'status' | 'saleId'> & { id?: string }

const mapBooking = (r: any): Booking => ({ id: r.id, storeId: r.store_id ?? null, customerId: r.customer_id ?? null, customerName: r.customer_name, contact: r.contact ?? null,
  itemId: r.item_id ?? null, itemName: r.item_name ?? null, startsAt: r.starts_at, endsAt: r.ends_at, party: Number(r.party) || 1,
  staffName: r.staff_name ?? null, note: r.note ?? null, price: r.price == null ? null : Number(r.price), status: r.status, saleId: r.sale_id ?? null })

const e2e = () => { try { return import.meta.env.VITE_E2E === '1' && (localStorage.getItem('meshport_e2e_business') === '1' || !!localStorage.getItem('meshport_e2e_staff')) } catch { return false } }
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }

export async function listBookings(from: Date, to: Date): Promise<Booking[]> {
  if (e2e()) return e2eBookings.filter(b => Date.parse(b.endsAt) > from.getTime() && Date.parse(b.startsAt) < to.getTime())
  const { data, error } = await supabase.from('business_bookings').select('*')
    .lt('starts_at', to.toISOString()).gt('ends_at', from.toISOString()).order('starts_at').limit(500)
  fail(error)
  return (data ?? []).map(mapBooking)
}

export async function saveBooking(b: BookingInput): Promise<Booking> {
  const row = { store_id: b.storeId, customer_id: b.customerId, customer_name: b.customerName.trim(), contact: b.contact?.trim() || null,
    item_id: b.itemId, item_name: b.itemName, starts_at: b.startsAt, ends_at: b.endsAt, party: b.party, staff_name: b.staffName?.trim() || null,
    note: b.note?.trim() || null, price: b.price, updated_at: new Date().toISOString() }
  if (e2e()) {
    const x: Booking = { ...mapBooking({ ...row, id: b.id ?? `b${Date.now()}`, status: 'booked' }) }
    e2eBookings = [...e2eBookings.filter(y => y.id !== x.id), x]
    return x
  }
  const q = b.id ? supabase.from('business_bookings').update(row).eq('id', b.id) : supabase.from('business_bookings').insert(row)
  const { data, error } = await q.select('*').single()
  fail(error)
  return mapBooking(data)
}

export async function setBookingStatus(id: string, status: BookingStatus, saleId?: string | null): Promise<void> {
  if (e2e()) { e2eBookings = e2eBookings.map(b => b.id === id ? { ...b, status, saleId: saleId ?? b.saleId } : b); return }
  const { error } = await supabase.from('business_bookings').update({ status, ...(saleId ? { sale_id: saleId } : {}), updated_at: new Date().toISOString() }).eq('id', id)
  fail(error)
}

export async function deleteBooking(id: string): Promise<void> {
  if (e2e()) { e2eBookings = e2eBookings.filter(b => b.id !== id); return }
  const { error } = await supabase.from('business_bookings').delete().eq('id', id)
  fail(error)
}

// ── Staff (manager or cashier): their store's bookings; mark arrived, done or no-show ──
export async function staffListBookings(owner: string, from: Date, to: Date): Promise<Booking[]> {
  if (e2e()) return listBookings(from, to)
  const { data, error } = await supabase.rpc('staff_bookings', { p_owner: owner, p_from: from.toISOString(), p_to: to.toISOString() })
  fail(error)
  return ((data ?? []) as any[]).map(mapBooking)
}
export async function staffSetBookingStatus(owner: string, id: string, status: 'arrived' | 'done' | 'no_show'): Promise<void> {
  if (e2e()) return setBookingStatus(id, status)
  const { error } = await supabase.rpc('staff_booking_status', { p_owner: owner, p_id: id, p_status: status })
  fail(error)
}

// ── Pure helpers ───────────────────────────────────────────────────────────
const live = (b: Booking) => b.status !== 'cancelled' && b.status !== 'no_show'

/** Bookings that overlap [start, end) for the same item (or staff member), not counting `except`. */
export function overlapping(list: Booking[], p: { start: Date; end: Date; itemId?: string | null; staffName?: string | null; except?: string }): Booking[] {
  return list.filter(b => live(b) && b.id !== p.except && Date.parse(b.startsAt) < p.end.getTime() && Date.parse(b.endsAt) > p.start.getTime()
    && ((p.itemId && b.itemId === p.itemId) || (p.staffName && b.staffName && b.staffName.toLowerCase() === p.staffName.trim().toLowerCase())))
}

/** How many of an item (rooms, seats) are taken over [start, end): the most at any one time. */
export function takenAt(list: Booking[], itemId: string, start: Date, end: Date, except?: string): number {
  const ov = overlapping(list, { start, end, itemId, except })
  // The peak: check at each overlapping booking's start.
  const points = [start.getTime(), ...ov.map(b => Date.parse(b.startsAt)).filter(t => t >= start.getTime() && t < end.getTime())]
  return Math.max(0, ...points.map(t => ov.filter(b => Date.parse(b.startsAt) <= t && Date.parse(b.endsAt) > t).reduce((n, b) => n + b.party, 0)))
}

/** A booking's clash, as a sentence, or null. Capacity: rooms / tickets; otherwise one booking per staff member (or service) at a time. */
export function clashOf(list: Booking[], p: { start: Date; end: Date; itemId: string | null; staffName: string | null; party: number; capacity: number | null; except?: string }): string | null {
  if (p.itemId && p.capacity) {
    const taken = takenAt(list, p.itemId, p.start, p.end, p.except)
    return taken + p.party > p.capacity ? `Only ${Math.max(0, p.capacity - taken)} of ${p.capacity} left then` : null
  }
  if (p.staffName?.trim()) {
    const o = overlapping(list, { start: p.start, end: p.end, staffName: p.staffName, except: p.except })
    return o.length ? `${o[0].staffName} already has ${o[0].customerName} then` : null
  }
  return null
}

/** Today's bookings still to come or in the chair. */
export const upcomingToday = (list: Booking[], now = new Date()) => {
  const end = new Date(now); end.setHours(24, 0, 0, 0)
  return list.filter(b => (b.status === 'booked' || b.status === 'arrived') && Date.parse(b.endsAt) > now.getTime() && Date.parse(b.startsAt) < end.getTime())
}

const at = (dayOffset: number, h: number, m = 0) => { const d = new Date(); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.toISOString() }
let e2eBookings: Booking[] = [
  { id: 'b1', storeId: null, customerId: null, customerName: 'Priya Shah', contact: '+1 415 555 0144', itemId: null, itemName: 'Haircut', startsAt: at(0, 15), endsAt: at(0, 15, 30), party: 1, staffName: 'Anita', note: null, price: 18, status: 'booked', saleId: null },
  { id: 'b2', storeId: null, customerId: null, customerName: 'Ravi Kumar', contact: null, itemId: null, itemName: 'Beard trim', startsAt: at(0, 16), endsAt: at(0, 16, 20), party: 1, staffName: 'Sam', note: 'Prefers Sam', price: 8, status: 'booked', saleId: null },
  { id: 'b3', storeId: null, customerId: null, customerName: 'Dana Lee', contact: null, itemId: null, itemName: 'Hair colour', startsAt: at(0, 11), endsAt: at(0, 12, 30), party: 1, staffName: 'Anita', note: null, price: 45, status: 'done', saleId: null },
  { id: 'b4', storeId: null, customerId: null, customerName: 'Sam Carter', contact: null, itemId: null, itemName: 'Haircut', startsAt: at(1, 10), endsAt: at(1, 10, 30), party: 1, staffName: 'Sam', note: null, price: 18, status: 'booked', saleId: null },
]
