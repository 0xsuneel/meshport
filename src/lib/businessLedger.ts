// Business → Credit book (28 Nov): what each customer owes
// ("Gave credit") and what they've paid ("Got paid"). A pay link sent from
// here is entered for you when it's paid (ledger_enter_payment).
import { supabase } from '@/lib/supabase'
import { pageAll } from '@/lib/pageAll'

/** A saved customer (19 Dec: the Customers list; the credit book is part of it).
 *  username: their MeshPort name, when they have one (one record per name).
 *  wallet: an address named in New payers, so its payments land here. */
export type LedgerCustomer = { id: string; name: string; contact: string | null; username: string | null; createdAt: string
  note?: string | null; wallet?: string | null }
export type PayMethod = 'cash' | 'card' | 'usdc' | 'other'
export type LedgerEntry = { id: string; customerId: string; kind: 'credit' | 'payment'; amount: number; note: string | null; createdAt: string; fromPayLink: boolean
  /** How a payment came (null on older entries). */ method?: PayMethod | null
  /** The counter sale a credit is from (not deleted by hand: void the sale). */ saleId?: string | null }

const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }

export async function listLedger(): Promise<{ customers: LedgerCustomer[]; entries: LedgerEntry[] }> {
  if (import.meta.env.VITE_E2E === '1') {
    try { if (localStorage.getItem('meshport_e2e_business') === '1') return E2E_LEDGER } catch { /* storage off */ }
  }
  // Every entry counts toward a balance, so the whole book is read (in
  // pages; it used to stop at the newest 2,000 entries and show wrong totals).
  const [c, e] = await Promise.all([
    pageAll<any>((a, b) => supabase.from('business_ledger_customers').select('*').order('created_at').order('id').range(a, b), 100_000),
    pageAll<any>((a, b) => supabase.from('business_ledger_entries').select('*').order('created_at', { ascending: false }).order('id').range(a, b), 1_000_000),
  ])
  for (const r of [c, e]) if (r.error) fail({ message: r.error.message ?? "Couldn't load the credit book" })
  return {
    customers: c.rows.map(toCustomer),
    entries: e.rows.map((r: any) => ({ id: r.id, customerId: r.customer_id, kind: r.kind, amount: Number(r.amount), note: r.note ?? null, createdAt: r.created_at, fromPayLink: !!r.intent_id, method: r.method ?? null, saleId: r.sale_id ?? null })),
  }
}

// A MeshPort customer is always shown by their MeshPort name; it can't be renamed.
const toCustomer = (r: any): LedgerCustomer => ({ id: r.id, name: r.username ? `${r.username}.arc` : r.name, contact: r.contact ?? null, username: r.username ?? null, createdAt: r.created_at,
  note: r.note ?? null, wallet: r.wallet ?? null })

/** "@Meera", "meera.arc" → "meera". */
export const cleanMeshName = (v: string | null | undefined) => (v ?? '').trim().replace(/^@/, '').replace(/\.arc$/i, '').toLowerCase().slice(0, 40) || null

/** A name typed like a MeshPort name ("ravi.arc", "@ravi"). Someone not on
 *  MeshPort is saved by their full name; a MeshPort name is only ever
 *  picked from a real account, never typed in. */
export const looksLikeMeshName = (v: string) => /\.arc$/i.test(v.trim()) || /^@/.test(v.trim())
export const FULL_NAME_HINT = 'Type their full name, e.g. John K. Someone on MeshPort: find them by their MeshPort name.'

/** Thrown when a MeshPort name or wallet is already saved as another customer. */
export class DuplicateCustomerError extends Error { constructor(public field: 'username' | 'wallet') {
  super(field === 'username' ? 'That MeshPort name is already saved as another customer' : 'That wallet is already saved as another customer') } }

export async function saveLedgerCustomer(c: { id?: string; name: string; contact?: string | null; username?: string | null; note?: string | null; wallet?: string | null }): Promise<LedgerCustomer> {
  const name = c.name.trim().slice(0, 80)
  if (!name) throw new Error('Add their name')
  if (!cleanMeshName(c.username) && looksLikeMeshName(name)) throw new Error(FULL_NAME_HINT)
  const mesh = cleanMeshName(c.username)
  const row: Record<string, string | null> = { name: mesh ? `${mesh}.arc` : name, contact: c.contact?.trim().slice(0, 120) || null, username: cleanMeshName(c.username) }
  if (c.note !== undefined) row.note = c.note?.trim().slice(0, 200) || null
  if (c.wallet !== undefined) row.wallet = c.wallet?.trim().toLowerCase() || null
  const q = c.id ? supabase.from('business_ledger_customers').update(row).eq('id', c.id) : supabase.from('business_ledger_customers').insert(row)
  const { data, error } = await q.select('*').single()
  if (error?.code === '23505') throw new DuplicateCustomerError(/wallet/.test(error.message) ? 'wallet' : 'username')
  fail(error)
  return toCustomer(data)
}

/** Saves MeshPort users who paid you or got a bill (19 Dec); returns how many were new. */
export async function autosaveCustomers(usernames: string[]): Promise<number> {
  const list = [...new Set(usernames.map(cleanMeshName).filter((u): u is string => !!u))].slice(0, 500)
  if (!list.length) return 0
  if (import.meta.env.VITE_E2E === '1') return 0
  const { data, error } = await supabase.rpc('business_customers_autosave', { p_usernames: list })
  fail(error)
  return Number(data ?? 0)
}

/** One customer saved twice: everything of `drop` (sales, bills, credit) moves to `keep`. */
export async function mergeCustomers(keep: string, drop: string): Promise<void> {
  const { error } = await supabase.rpc('business_customer_merge', { p_keep: keep, p_drop: drop })
  fail(error)
}

export async function deleteLedgerCustomer(id: string): Promise<void> {
  const { error } = await supabase.from('business_ledger_customers').delete().eq('id', id)
  fail(error)
}

export async function addLedgerEntry(customerId: string, kind: 'credit' | 'payment', amount: number, note?: string, method?: PayMethod | null): Promise<void> {
  if (!(amount > 0)) throw new Error('Enter an amount')
  const { error } = await supabase.from('business_ledger_entries').insert({ customer_id: customerId, kind, amount: Math.round(amount * 100) / 100, note: note?.trim().slice(0, 140) || null,
    ...(kind === 'payment' && method ? { method } : {}) })
  fail(error)
}

export async function deleteLedgerEntry(id: string): Promise<void> {
  const { error } = await supabase.from('business_ledger_entries').delete().eq('id', id)
  fail(error)
}

/** What a customer owes: credit given minus payments (negative = an advance you hold). */
export function ledgerBalance(entries: LedgerEntry[], customerId: string): number {
  return Math.round(entries.filter(e => e.customerId === customerId).reduce((t, e) => t + (e.kind === 'credit' ? e.amount : -e.amount), 0) * 100) / 100
}

// Test build only (VITE_E2E): a sample credit book.
const E2E_LEDGER = {
  customers: [
    { id: 'k1', name: 'Ravi Kumar', contact: '+971 50 222 1188', username: null, createdAt: '2026-11-01T00:00:00Z', note: 'Prefers delivery after 6 PM' },
    { id: 'k2', name: 'Meera', contact: null, username: 'meera', createdAt: '2026-11-02T00:00:00Z' },
    { id: 'k3', name: 'Sara', contact: null, username: null, createdAt: '2026-11-03T00:00:00Z' },
  ] as LedgerCustomer[],
  entries: [
    { id: 'x1', customerId: 'k1', kind: 'credit', amount: 42, note: 'Groceries', createdAt: new Date().toISOString(), fromPayLink: false },
    { id: 'x2', customerId: 'k1', kind: 'payment', amount: 30, note: 'Paid by MeshPort', createdAt: new Date(Date.now() - 86_400_000).toISOString(), fromPayLink: true },
    { id: 'x3', customerId: 'k1', kind: 'credit', amount: 80, note: 'Rice 10 kg, oil', createdAt: new Date(Date.now() - 4 * 86_400_000).toISOString(), fromPayLink: false },
    { id: 'x4', customerId: 'k2', kind: 'credit', amount: 54.5, note: null, createdAt: new Date().toISOString(), fromPayLink: false },
    { id: 'x5', customerId: 'k3', kind: 'payment', amount: 20, note: 'Advance for an order', createdAt: new Date().toISOString(), fromPayLink: false },
  ] as LedgerEntry[],
}

// ── Staff attendance ────────────────────────────────────────────────────────
/** autoClosed: left open past its day, so closed at the shift's end (no overtime). */
export type Shift = { id: string; staffUid: string; counterId: string | null; checkIn: string; checkOut: string | null; autoClosed?: boolean
  /** Metres from the shop's pin at check-in (6 Dec); null: unknown. */
  inDistanceM?: number | null }

/** One business's shifts: `owner`'s (a staff member's view), else the signed-in
 *  owner's own. Without it, someone who works at two businesses (or owns one
 *  and works at another) would see the other shop's shifts too. */
export async function listAttendance(days = 7, owner?: string): Promise<Shift[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const biz = owner ?? (await supabase.auth.getSession()).data.session?.user?.id ?? null
  if (!biz) return []
  const q = supabase.from('business_attendance').select('*').gte('check_in', since).eq('owner_auth_uid', biz)
  const { data, error } = await q.order('check_in', { ascending: false }).limit(1000)
  fail(error)
  return (data ?? []).map((r: any) => ({ id: r.id, staffUid: r.staff_auth_uid, counterId: r.counter_id ?? null, checkIn: r.check_in, checkOut: r.check_out ?? null, autoClosed: !!r.auto_closed, inDistanceM: r.in_distance_m == null ? null : Number(r.in_distance_m) }))
}

/** Checks in (location once, when the phone allows it - never required). */
export async function checkIn(owner: string): Promise<void> {
  const pos = await new Promise<GeolocationPosition | null>(res => {
    try { navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 6000, maximumAge: 60_000 }) } catch { res(null) }
  })
  const { error } = await supabase.rpc('staff_check_in', { p_owner: owner, p_lat: pos?.coords.latitude ?? null, p_lng: pos?.coords.longitude ?? null })
  fail(error)
}
export async function checkOut(owner: string): Promise<void> {
  const { error } = await supabase.rpc('staff_check_out', { p_owner: owner })
  fail(error)
}
export const shiftMinutes = (s: Shift, now = Date.now()) => Math.max(0, Math.round(((s.checkOut ? Date.parse(s.checkOut) : now) - Date.parse(s.checkIn)) / 60_000))
export const hm = (min: number) => `${Math.floor(min / 60)}h ${min % 60}m`

/** Payment alerts for one staff member (payments at their counter). */
export async function setStaffAlerts(staffRowId: string, on: boolean): Promise<void> {
  const { error } = await supabase.from('business_staff').update({ payment_alerts: on }).eq('id', staffRowId)
  fail(error)
}
