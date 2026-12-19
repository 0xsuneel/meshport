// Business → Bookings (19 Dec). Appointments: a service at a time with a
// staff member (no double-booking). Rooms & tickets: dates and how many,
// checked against the item's capacity. Arrived → Done & charge opens New sale
// for the customer.
import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Plus, MessageCircle, Pencil, Trash2 } from 'lucide-react'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { appLocale } from '@/lib/appLocale'
import { usd } from '@/lib/counterSales'
import type { SavedItem } from '@/lib/businessItems'
import type { LedgerCustomer } from '@/lib/businessLedger'
import type { ModelInfo } from '@/lib/businessModels'
import { BOOKING_STATUS, clashOf, deleteBooking, listBookings, saveBooking, setBookingStatus, staffListBookings, staffSetBookingStatus, type Booking, type BookingStatus } from '@/lib/bookings'
import { BusinessScreen, ListSkeleton } from './ui'
import { ItemIcon } from './productsScreen'
import { card, input, fieldLabel, RED, GREEN, Primary, MoneyField, Empty, num } from './counterUi'

const pad = (n: number) => String(n).padStart(2, '0')
const dateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const timeStr = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const at = (date: string, time: string) => { const [y, m, d] = date.split('-').map(Number); const [h, mi] = time.split(':').map(Number); return new Date(y, m - 1, d, h || 0, mi || 0) }
const TONE: Record<BookingStatus, string> = { booked: 'var(--text-secondary)', arrived: 'var(--brand-text, var(--brand))', done: GREEN, no_show: RED, cancelled: 'var(--text-muted)' }

type Form = { id?: string; name: string; contact: string; customerId: string | null; itemId: string | null; date: string; time: string; nights: string; minutes: string
  party: string; staff: string; note: string; price: string }

export function BookingsScreen({ open, onBack, model, items, customers, storeId, onCharge, staff }: {
  open: boolean; onBack: () => void; model: ModelInfo; items: SavedItem[]; customers: LedgerCustomer[]; storeId: string | null
  onCharge: (customerId: string | null) => void
  /** Staff mode (19 Dec): their store's bookings; mark arrived, done or no-show. No adding, editing or deleting. */
  staff?: { owner: string }
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const rooms = model.capacity
  const [dayOffset, setDayOffset] = useState(0)
  const [list, setList] = useState<Booking[] | null>(null)
  const [view, setView] = useState<{ k: 'list' } | { k: 'edit' } | { k: 'one'; id: string }>({ k: 'list' })
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const reload = () => {
    const from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - 1)
    const to = new Date(from); to.setDate(to.getDate() + 40)
    ;(staff ? staffListBookings(staff.owner, from, to) : listBookings(from, to)).then(setList).catch(() => setList([]))
  }
  useEffect(() => { if (open) reload(); else { setView({ k: 'list' }); setDayOffset(0) } }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + i); return d }), [])
  const day = days[dayOffset]
  const dayEnd = new Date(day); dayEnd.setDate(dayEnd.getDate() + 1)
  const mine = (list ?? []).filter(b => !storeId || !b.storeId || b.storeId === storeId)
  const shown = mine.filter(b => Date.parse(b.startsAt) < dayEnd.getTime() && Date.parse(b.endsAt) > day.getTime()).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  const countOn = (d: Date) => { const e = new Date(d); e.setDate(e.getDate() + 1); return mine.filter(b => b.status !== 'cancelled' && Date.parse(b.startsAt) < e.getTime() && Date.parse(b.endsAt) > d.getTime()).length }
  const one = view.k === 'one' ? mine.find(b => b.id === view.id) ?? null : null

  const blank = (): Form => {
    const d = new Date(day); const now = new Date()
    if (dayOffset === 0) d.setHours(now.getHours() + 1, 0, 0, 0); else d.setHours(rooms ? 14 : 10, 0, 0, 0)
    return { name: '', contact: '', customerId: null, itemId: null, date: dateStr(d), time: timeStr(d), nights: '1', minutes: '30', party: '1', staff: '', note: '', price: '' }
  }
  const formOf = (b: Booking): Form => {
    const s = new Date(b.startsAt), e = new Date(b.endsAt)
    return { id: b.id, name: b.customerName, contact: b.contact ?? '', customerId: b.customerId, itemId: b.itemId, date: dateStr(s), time: timeStr(s),
      nights: String(Math.max(1, Math.round((e.getTime() - s.getTime()) / 86_400_000))), minutes: String(Math.round((e.getTime() - s.getTime()) / 60_000)),
      party: String(b.party), staff: b.staffName ?? '', note: b.note ?? '', price: b.price == null ? '' : String(b.price) }
  }
  const range = (f: Form) => {
    const start = at(f.date, f.time)
    const end = rooms ? (() => { const e = new Date(start); e.setDate(e.getDate() + Math.max(1, num(f.nights))); e.setHours(11, 0, 0, 0); return e })()
      : new Date(start.getTime() + Math.max(5, num(f.minutes)) * 60_000)
    return { start, end }
  }
  const pickItem = (it: SavedItem) => setForm(f => f && ({ ...f, itemId: f.itemId === it.id ? null : it.id, minutes: it.durationMin ? String(it.durationMin) : f.minutes, price: String(it.price) }))
  const pickName = (name: string) => setForm(f => {
    if (!f) return f
    const c = customers.find(x => x.name.toLowerCase() === name.trim().toLowerCase())
    return { ...f, name, customerId: c?.id ?? null, contact: c?.contact ?? f.contact }
  })
  const item = form?.itemId ? items.find(i => i.id === form.itemId) ?? null : null
  const clash = form && form.date && form.time ? clashOf(mine, { ...range(form), itemId: form.itemId, staffName: rooms ? null : form.staff || null, party: Math.max(1, num(form.party)),
    capacity: rooms ? item?.capacity ?? null : null, except: form.id }) : null

  const save = async () => {
    if (!form) return
    setBusy(true)
    try {
      const { start, end } = range(form)
      const nights = Math.max(1, num(form.nights))
      await saveBooking({ id: form.id, storeId, customerId: form.customerId, customerName: form.name, contact: form.contact, itemId: form.itemId, itemName: item?.name ?? null,
        startsAt: start.toISOString(), endsAt: end.toISOString(), party: Math.max(1, Math.round(num(form.party))), staffName: rooms ? null : form.staff, note: form.note,
        price: form.price.trim() ? num(form.price) * (rooms ? nights * Math.max(1, num(form.party)) : 1) : null })
      reload(); setView({ k: 'list' }); toast(form.id ? 'Booking saved' : `Booked ${form.name.trim()}`, 'success')
    } catch (e) { toast(errorText(e, 'Could not save the booking'), 'error') } finally { setBusy(false) }
  }
  const status = async (b: Booking, s: BookingStatus) => {
    try { if (staff) { if (s === 'cancelled' || s === 'booked') return; await staffSetBookingStatus(staff.owner, b.id, s) } else await setBookingStatus(b.id, s); reload(); if (s === 'done') onCharge(b.customerId) } catch (e) { toast(errorText(e, 'Could not update'), 'error') }
  }
  const remind = (b: Booking) => {
    const when = new Date(b.startsAt).toLocaleString(appLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    const text = `Hi ${b.customerName.split(' ')[0]}, a reminder of your ${b.itemName ?? 'booking'} on ${when}${b.staffName ? ` with ${b.staffName}` : ''}. See you then!`
    window.open(`https://wa.me/${(b.contact ?? '').replace(/[^\d]/g, '')}?text=${encodeURIComponent(text)}`, '_blank')
  }
  const remove = async (b: Booking) => {
    if (!window.confirm(`Delete ${b.customerName}'s booking?`)) return
    try { await deleteBooking(b.id); reload(); setView({ k: 'list' }) } catch (e) { toast(errorText(e, 'Could not delete'), 'error') }
  }
  const when = (b: Booking) => rooms
    ? `${new Date(b.startsAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })} → ${new Date(b.endsAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })}`
    : `${new Date(b.startsAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })} – ${new Date(b.endsAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })}`

  return (
    <BusinessScreen open={open} title={view.k === 'edit' ? (form?.id ? 'Edit booking' : 'New booking') : one ? one.customerName : 'Bookings'} step={view.k}
      onBack={() => view.k === 'list' ? onBack() : setView({ k: 'list' })}
      footer={view.k === 'list' && staff ? undefined : view.k === 'list' ? <Primary onClick={() => { setForm(blank()); setView({ k: 'edit' }) }}><span className="inline-flex items-center gap-1.5"><Plus className="size-4" /> New booking</span></Primary>
        : view.k === 'edit' ? <Primary busy={busy} disabled={!form?.name.trim() || !form.date || !form.time || !!(clash && rooms)} onClick={() => void save()}>{form?.id ? 'Save' : 'Book'}</Primary>
        : one && (one.status === 'booked' || one.status === 'arrived') ? (
          <div className="grid grid-cols-2 gap-2.5">
            {one.status === 'booked' ? <Primary tone="quiet" onClick={() => void status(one, 'arrived')}>{rooms ? 'Checked in' : 'Arrived'}</Primary>
              : <Primary tone="quiet" onClick={() => void status(one, 'no_show')}>No-show</Primary>}
            <Primary onClick={() => void status(one, 'done')}>{one.price ? `Done · charge ${usd(one.price)}` : 'Done & charge'}</Primary>
          </div>) : undefined}>
      {view.k === 'list' && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-5 px-5">
            {days.map((d, i) => (
              <button key={i} type="button" onClick={() => setDayOffset(i)} aria-pressed={i === dayOffset}
                className={`shrink-0 w-[58px] py-2 rounded-2xl border text-center ${i === dayOffset ? 'bg-brand text-white border-brand' : 'bg-card border-border'}`}>
                <span className="block text-[11px] font-semibold opacity-80">{i === 0 ? 'Today' : d.toLocaleDateString(appLocale(), { weekday: 'short' })}</span>
                <span className="block text-[18px] font-extrabold">{d.getDate()}</span>
                <span className="block text-[10px] font-bold opacity-80">{countOn(d) || '·'}</span>
              </button>
            ))}
          </div>
          {list === null ? <ListSkeleton rows={3} /> : shown.length === 0 ? (
            <Empty icon={<CalendarDays className="size-5" />} title="Nothing booked" hint={rooms ? 'Add who is staying or coming, and for how long' : 'Add a booking: who, what, when and with whom'} />
          ) : (
            <div className={`${card} overflow-hidden divide-y divide-border`}>
              {shown.map(b => (
                <button key={b.id} type="button" onClick={() => setView({ k: 'one', id: b.id })} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">
                  <span className="w-[64px] shrink-0 text-[13px] font-bold tabular-nums">{rooms ? `${b.party} ${b.party === 1 ? 'guest' : 'guests'}` : new Date(b.startsAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })}</span>
                  <span className="flex-1 min-w-0">
                    <span className={`block text-[15px] font-semibold truncate ${b.status === 'cancelled' ? 'line-through text-text-muted' : ''}`}>{b.customerName}</span>
                    <span className="block text-[12px] text-text-muted truncate">{[b.itemName, rooms ? when(b) : b.staffName].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="text-[12px] font-bold" style={{ color: TONE[b.status] }}>{BOOKING_STATUS[b.status]}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {one && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-3">
          <div className={`${card} p-4 flex flex-col gap-1.5`}>
            <p className="text-[13px] font-bold" style={{ color: TONE[one.status] }}>{BOOKING_STATUS[one.status]}</p>
            <p className="text-[18px] font-extrabold">{one.itemName ?? 'Booking'}{one.price ? ` · ${usd(one.price)}` : ''}</p>
            <p className="text-[14px] text-text-secondary">{new Date(one.startsAt).toLocaleDateString(appLocale(), { weekday: 'long', day: 'numeric', month: 'short' })} · {when(one)}</p>
            {(one.staffName || one.party > 1) && <p className="text-[14px] text-text-secondary">{[one.staffName && `With ${one.staffName}`, one.party > 1 && `${one.party} people`].filter(Boolean).join(' · ')}</p>}
            {one.contact && <p className="text-[14px] text-text-secondary">{one.contact}</p>}
            {one.note && <p className="text-[13px] text-text-muted">{one.note}</p>}
          </div>
          <div className={`grid ${staff ? 'grid-cols-1' : 'grid-cols-2'} gap-2`}>
            <button type="button" onClick={() => remind(one)} className="h-11 rounded-2xl border border-border bg-card inline-flex items-center justify-center gap-2 text-[14px] font-semibold"><MessageCircle className="size-4" /> Remind</button>
            {!staff && <button type="button" onClick={() => { setForm(formOf(one)); setView({ k: 'edit' }) }} className="h-11 rounded-2xl border border-border bg-card inline-flex items-center justify-center gap-2 text-[14px] font-semibold"><Pencil className="size-4" /> Edit</button>}
          </div>
          {!staff && <div className="flex gap-4 px-0.5">
            {one.status !== 'cancelled' && one.status !== 'done' && <button type="button" onClick={() => void status(one, 'cancelled')} className="text-[14px] font-semibold text-text-secondary">Cancel booking</button>}
            <button type="button" onClick={() => void remove(one)} className="inline-flex items-center gap-1 text-[14px] font-semibold text-danger"><Trash2 className="size-4" /> Delete</button>
          </div>}
        </div>
      )}

      {view.k === 'edit' && form && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div><span className={fieldLabel}>Customer</span>
            <input autoFocus={!form.id} className={input} value={form.name} maxLength={80} placeholder="Name" aria-label="Customer" list="booking-customers" onChange={e => pickName(e.target.value)} />
            <datalist id="booking-customers">{customers.map(c => <option key={c.id} value={c.name} />)}</datalist>
            {form.customerId && <p className="text-[12px] text-text-muted mt-1 px-0.5">Saved customer</p>}</div>
          <div><span className={fieldLabel}>Phone <span className="font-normal text-text-muted">(for reminders)</span></span>
            <input className={input} value={form.contact} inputMode="tel" maxLength={80} aria-label="Phone" onChange={e => setForm({ ...form, contact: e.target.value })} /></div>
          {items.length > 0 && (
            <div><span className={fieldLabel}>{model.catalogue}</span>
              <div className="flex flex-wrap gap-2">
                {items.map(it => (
                  <button key={it.id} type="button" aria-pressed={form.itemId === it.id} onClick={() => pickItem(it)}
                    className={`inline-flex items-center gap-2 h-10 pl-1.5 pr-3 rounded-full border text-[13px] font-semibold ${form.itemId === it.id ? 'border-brand border-2 bg-brand/10' : 'border-border bg-card'}`}>
                    <ItemIcon item={it} size={28} />{it.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <div><span className={fieldLabel}>{rooms ? 'Check-in' : 'Date'}</span><input type="date" className={input} value={form.date} aria-label="Date" onChange={e => setForm({ ...form, date: e.target.value })} /></div>
            {rooms ? <div><span className={fieldLabel}>Nights</span><input className={input} inputMode="numeric" value={form.nights} aria-label="Nights" onChange={e => setForm({ ...form, nights: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></div>
              : <div><span className={fieldLabel}>Time</span><input type="time" className={input} value={form.time} aria-label="Time" onChange={e => setForm({ ...form, time: e.target.value })} /></div>}
          </div>
          <div className="grid grid-cols-2 gap-3">
            {rooms ? <div><span className={fieldLabel}>How many</span><input className={input} inputMode="numeric" value={form.party} aria-label="How many" onChange={e => setForm({ ...form, party: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></div>
              : <div><span className={fieldLabel}>Minutes</span><input className={input} inputMode="numeric" value={form.minutes} aria-label="Minutes" onChange={e => setForm({ ...form, minutes: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></div>}
            <div><span className={fieldLabel}>{rooms ? 'Price per night' : 'Price'}</span><MoneyField label="Price" value={form.price} onChange={price => setForm({ ...form, price })} /></div>
          </div>
          {!rooms && <div><span className={fieldLabel}>With <span className="font-normal text-text-muted">(staff, optional)</span></span>
            <input className={input} value={form.staff} maxLength={60} placeholder="e.g. Anita" aria-label="Staff" list="booking-staff" onChange={e => setForm({ ...form, staff: e.target.value })} />
            <datalist id="booking-staff">{[...new Set(mine.map(b => b.staffName).filter(Boolean))].map(s => <option key={s!} value={s!} />)}</datalist></div>}
          {rooms && item?.capacity ? <p className="text-[12px] text-text-muted px-0.5 -mt-2">{item.capacity} × {item.name} in all</p> : null}
          {clash && <p className="text-[13px] font-semibold px-0.5" style={{ color: RED }}>{clash}</p>}
          <div><span className={fieldLabel}>Note <span className="font-normal text-text-muted">(optional)</span></span>
            <input className={input} value={form.note} maxLength={280} aria-label="Note" onChange={e => setForm({ ...form, note: e.target.value })} /></div>
        </div>
      )}
    </BusinessScreen>
  )
}
