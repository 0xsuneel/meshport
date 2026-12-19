// Business → Customers (19 Dec): one record per customer, with or without a
// MeshPort name. Builds the three lists from everything the business has:
//
//   * Saved      - saved customers (business_ledger_customers), plus MeshPort
//                  payers not saved yet (they are saved automatically).
//   * Owes you   - anyone with an unpaid bill or a credit balance.
//   * New payers - wallets with no MeshPort name, and bridge payments.
//
// A customer's spend counts USDC payments and counter sales (cash, card,
// credit, other). A counter sale paid in USDC is counted once, as the sale.
// Pure: no React, no network.
import type { LedgerCustomer, LedgerEntry } from '@/lib/businessLedger'
import type { MerchantIntent, MerchantPayment } from '@/lib/merchantPay'
import type { Sale } from '@/lib/counterSales'
import { khataOf, type Khata } from '@/lib/businessKhata'

export type CustomerRow = {
  key: string
  /** Their saved record; null for a new payer, or a MeshPort payer about to be saved. */
  saved: LedgerCustomer | null
  name: string; username: string | null; wallet: string | null; bridge: boolean
  list: 'saved' | 'new'
  payments: MerchantPayment[]; sales: Sale[]; bills: MerchantIntent[]
  /** Spent: USDC payments (not refunded) + counter sales. */
  total: number; usdcTotal: number; counterTotal: number
  visits: number; refunded: number
  first: string; last: string
  khata: Khata
  /** Credit book balance (negative: an advance you hold). */
  book: number
  /** Unpaid bills + credit owed. */
  owed: number
}

const ZERO_WALLET = /^0x0{40}$/i
const r2 = (n: number) => Math.round(n * 100) / 100
export const shortWallet = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`
const meshName = (u: string) => u.replace(/^@/, '').replace(/\.arc$/i, '').toLowerCase()
const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a)
const earlier = (a: string, b: string) => (Date.parse(b) < Date.parse(a) ? b : a)
const toKhata = (i: MerchantIntent) => ({ customerUsername: i.customerUsername, amount: i.amount, received: i.received, status: i.status,
  expiresAt: i.expiresAt, dueDate: i.dueDate ?? null, completedByMerchant: i.completedByMerchant })

export function buildCustomers(p: {
  payments: MerchantPayment[]; refundedIds: Set<string>; orders: MerchantIntent[]
  saved: LedgerCustomer[]; entries: LedgerEntry[]; sales: Sale[]; now?: number
}): CustomerRow[] {
  const now = p.now ?? Date.now()
  const rows = new Map<string, CustomerRow>()
  const byName = new Map<string, string>()
  const byWallet = new Map<string, string>()
  const blank = (key: string, at: string, init: Partial<CustomerRow>): CustomerRow => ({
    key, saved: null, name: '', username: null, wallet: null, bridge: false, list: 'saved',
    payments: [], sales: [], bills: [], total: 0, usdcTotal: 0, counterTotal: 0, visits: 0, refunded: 0,
    first: at, last: at, khata: { billed: 0, paid: 0, outstanding: 0, open: 0, overdue: 0 }, book: 0, owed: 0, ...init,
  })
  for (const c of p.saved) {
    const key = `l:${c.id}`
    const username = c.username ? meshName(c.username) : null
    rows.set(key, blank(key, c.createdAt, { saved: c, name: username ? `${username}.arc` : c.name, username, wallet: c.wallet ?? null }))
    if (username) byName.set(username, key)
    if (c.wallet) byWallet.set(c.wallet.toLowerCase(), key)
  }
  const keyForName = (u: string, at: string) => {
    const n = meshName(u)
    const k = byName.get(n) ?? `u:${n}`
    if (!rows.has(k)) rows.set(k, blank(k, at, { name: `${n}.arc`, username: n }))
    return k
  }
  const touch = (c: CustomerRow, at: string) => { c.first = earlier(c.first, at); c.last = later(c.last, at) }

  // Counter sales paid in USDC: their payment is the sale (count it once).
  const saleCodes = new Set(p.sales.filter(s => s.status === 'completed' && s.usdcCode).map(s => s.usdcCode!))
  const saleIntents = new Set(p.orders.filter(i => saleCodes.has(i.code)).map(i => i.id))

  // A bill sent to a saved customer: whoever pays it, the payment is theirs.
  const billFor = new Map(p.orders.filter(i => i.savedCustomerId && rows.has(`l:${i.savedCustomerId}`)).map(i => [i.id, `l:${i.savedCustomerId}`]))

  for (const pay of p.payments) {
    if (saleIntents.has(pay.intentId)) continue
    let key: string
    const billed = billFor.get(pay.intentId)
    if (billed) key = billed
    else if (pay.customerUsername) key = keyForName(pay.customerUsername, pay.createdAt)
    else if (ZERO_WALLET.test(pay.from)) {
      key = 'bridge'
      if (!rows.has(key)) rows.set(key, blank(key, pay.createdAt, { name: 'Bridge payments', bridge: true, list: 'new' }))
    } else {
      const w = pay.from.toLowerCase()
      key = byWallet.get(w) ?? `w:${w}`
      if (!rows.has(key)) rows.set(key, blank(key, pay.createdAt, { name: shortWallet(pay.from), wallet: pay.from, list: 'new' }))
    }
    const c = rows.get(key)!
    c.payments.push(pay)
    if (p.refundedIds.has(pay.id)) c.refunded++
    else { c.usdcTotal += pay.amount; c.visits++ }
    touch(c, pay.createdAt)
  }
  for (const i of p.orders) {
    if (saleIntents.has(i.id)) continue
    const key = i.savedCustomerId && rows.has(`l:${i.savedCustomerId}`) ? `l:${i.savedCustomerId}`
      : i.customerUsername ? keyForName(i.customerUsername, i.createdAt) : null
    if (!key) continue
    const c = rows.get(key)!
    c.bills.push(i)
    touch(c, i.createdAt)
  }
  for (const s of p.sales) {
    if (s.status !== 'completed' || !s.customerId) continue
    const c = rows.get(`l:${s.customerId}`)
    if (!c) continue
    c.sales.push(s)
    c.counterTotal += s.total
    c.visits++
    touch(c, s.createdAt)
  }
  const book = new Map<string, number>()
  for (const e of p.entries) {
    book.set(e.customerId, (book.get(e.customerId) ?? 0) + (e.kind === 'credit' ? e.amount : -e.amount))
    const c = rows.get(`l:${e.customerId}`)
    if (c) touch(c, e.createdAt)
  }
  for (const c of rows.values()) {
    c.usdcTotal = r2(c.usdcTotal); c.counterTotal = r2(c.counterTotal)
    c.total = r2(c.usdcTotal + c.counterTotal)
    c.khata = khataOf(c.bills.map(toKhata), now)
    c.book = c.saved ? r2(book.get(c.saved.id) ?? 0) : 0
    c.owed = r2(c.khata.outstanding + Math.max(0, c.book))
    c.payments.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  }
  return [...rows.values()]
}

export type SavedFilter = 'all' | 'mesh' | 'off'
export const SAVED_FILTERS: { id: SavedFilter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'mesh', label: 'On MeshPort' }, { id: 'off', label: 'Not on MeshPort' },
]
export type SavedSort = 'az' | 'spent' | 'recent'
export const SAVED_SORTS: { id: SavedSort; label: string }[] = [
  { id: 'az', label: 'A–Z' }, { id: 'spent', label: 'Top spent' }, { id: 'recent', label: 'Recent' },
]

/** The Saved list: filtered by MeshPort name, then A–Z / top spent / recent. */
export function savedList(rows: CustomerRow[], filter: SavedFilter, sort: SavedSort): CustomerRow[] {
  const list = rows.filter(r => r.list === 'saved' && (filter === 'all' || (filter === 'mesh') === !!r.username))
  const az = (a: CustomerRow, b: CustomerRow) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.key.localeCompare(b.key)
  return list.sort(sort === 'spent' ? (a, b) => b.total - a.total || az(a, b)
    : sort === 'recent' ? (a, b) => Date.parse(b.last) - Date.parse(a.last) || az(a, b) : az)
}

/** Owes you: anyone with unpaid bills or credit, most first. */
export const owesList = (rows: CustomerRow[]) => rows.filter(r => r.owed > 0).sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name))

/** New payers: unnamed wallets and bridge payments, newest first. */
export const newPayers = (rows: CustomerRow[], hidden: Set<string> = new Set()) =>
  rows.filter(r => r.list === 'new' && !hidden.has(r.key)).sort((a, b) => Date.parse(b.last) - Date.parse(a.last))

/** The letter a saved customer is filed under (A–Z headings). */
export const letterOf = (name: string) => { const ch = name.trim()[0]?.toUpperCase() ?? '#'; return /[A-Z]/.test(ch) ? ch : '#' }

/** A phone number's last 9 digits, for "same phone" merge suggestions (null: not a phone). */
export function phoneKey(contact: string | null | undefined): string | null {
  if (!contact || /@/.test(contact)) return null
  const d = contact.replace(/\D/g, '')
  return d.length >= 7 ? d.slice(-9) : null
}

/** Other saved customers with the same phone, that could be the same person
 *  (not two different MeshPort names). */
export function mergeSuggestions(c: LedgerCustomer, all: LedgerCustomer[]): LedgerCustomer[] {
  const k = phoneKey(c.contact)
  if (!k) return []
  return all.filter(o => o.id !== c.id && phoneKey(o.contact) === k && !(o.username && c.username && meshName(o.username) !== meshName(c.username)))
}

/** MeshPort names that paid you or got a bill and aren't saved yet. */
export const unsavedMeshNames = (rows: CustomerRow[]) => rows.filter(r => !r.saved && r.username).map(r => r.username!)

/** One customer's history, newest first: counter sales, USDC payments, bills and credit. */
export type HistoryItem =
  | { kind: 'sale'; at: string; sale: Sale }
  | { kind: 'payment'; at: string; payment: MerchantPayment }
  | { kind: 'bill'; at: string; bill: MerchantIntent }
  | { kind: 'credit'; at: string; entry: LedgerEntry }
export function customerHistory(c: CustomerRow, entries: LedgerEntry[]): HistoryItem[] {
  const items: HistoryItem[] = [
    ...c.sales.map(sale => ({ kind: 'sale' as const, at: sale.createdAt, sale })),
    ...c.payments.map(payment => ({ kind: 'payment' as const, at: payment.createdAt, payment })),
    ...c.bills.map(bill => ({ kind: 'bill' as const, at: bill.createdAt, bill })),
    // A credit that came from a sale is shown by the sale.
    ...(c.saved ? entries.filter(e => e.customerId === c.saved!.id && !(e.kind === 'credit' && e.saleId)).map(entry => ({ kind: 'credit' as const, at: entry.createdAt, entry })) : []),
  ]
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
