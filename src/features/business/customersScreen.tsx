// Business → Customers (19 Dec): one saved record per customer, with or
// without a MeshPort name, in three lists:
//
//   Saved       A–Z (or top spent / recent), All · On MeshPort · Not on MeshPort.
//               MeshPort users who pay you are saved for you.
//   Owes you    unpaid bills + credit, most first, with Remind.
//   New payers  wallets with no name and bridge payments: name one to save it.
//
// A customer's page: edit (name, phone, MeshPort name, note), New sale / Bill
// / Credit / Chat, what they spent (counter sales and USDC), their credit
// book, and one history. Same phone as another saved customer: Merge.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MessageCircle, X, Plus, Pencil, ShoppingCart, FileText, BookOpen, Merge, Trash2, EyeOff, Check } from 'lucide-react'
import { useUIStore } from '@/store'
import { useBizTerms } from '@/lib/businessCategories'
import { timeAgo } from '@/lib/utils'
import { appLocale } from '@/lib/appLocale'
import { errorText } from '@/lib/errorText'
import { searchTerm } from '@/lib/searchTerm'
import { contactOf } from '@/lib/shareLinks'
import { chainLogoSrc } from '@/lib/chainLogos'
import { SearchField } from '@/components/ui/SearchField'
import { searchUsersDb } from '@/lib/supabase'
import { paymentLink, orderTitle, type MerchantIntent, type MerchantPayment } from '@/lib/merchantPay'
import { dueText, canRemindAt, remindBill as remindBillApi, remindCustomer } from '@/lib/businessBills'
import { isOutstanding } from '@/lib/businessKhata'
import { logBusiness } from '@/lib/businessActivity'
import { getRegisteredBusinessName } from '@/lib/orderLabels'
import { saveLedgerCustomer, deleteLedgerCustomer, deleteLedgerEntry, mergeCustomers, DuplicateCustomerError, cleanMeshName, looksLikeMeshName, FULL_NAME_HINT,
  type LedgerCustomer, type LedgerEntry } from '@/lib/businessLedger'
import type { Sale } from '@/lib/counterSales'
import { buildCustomers, savedList, owesList, newPayers, letterOf, mergeSuggestions, customerHistory, shortWallet,
  SAVED_FILTERS, SAVED_SORTS, type CustomerRow, type SavedFilter, type SavedSort } from '@/lib/savedCustomers'
import { customerInsights, usualVisitText } from './customerInsights'
import { money, dueTone, useShare } from '@/features/merchant/RequestResult'
import { BusinessScreen, PrimaryBtn, GhostBtn, ListSkeleton } from './ui'
import { sendReminderCard } from './screens'
import { chainLabel } from './settlement'
import { LedgerPanel, AddCustomerForm, METHOD_LABEL } from './ledgerPanel'
import { card, input, fieldLabel, Primary, RED, GREEN } from './counterUi'

type Tab = 'saved' | 'owes' | 'new'
const HIDDEN_KEY = 'meshport_hidden_payers'
const readHidden = (): Set<string> => { try { const v = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]'); return new Set(Array.isArray(v) ? v.filter(x => typeof x === 'string') : []) } catch { return new Set() } }
const day = (iso: string) => new Date(iso).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })

/** A customer's last six months and when they usually come (USDC payments). */
function SpendingCard({ payments, refundedIds }: { payments: MerchantPayment[]; refundedIds: Set<string> }) {
  const ins = useMemo(() => customerInsights(payments, refundedIds, new Date(), appLocale()), [payments, refundedIds])
  const max = Math.max(...ins.months.map(m => m.total), 0)
  const usual = usualVisitText(ins, appLocale())
  return (
    <div className="rounded-2xl bg-surface soft-card p-4">
      <p className="text-sm font-semibold text-text-primary">USDC by month</p>
      <div className="flex items-end gap-2 h-[72px] mt-3" role="img" aria-label={ins.months.map(m => `${m.label} ${money(m.total)}`).join(', ')}>
        {ins.months.map((m, i) => (
          <div key={m.key} className={`flex-1 rounded-t-[5px] rounded-b-[2px] ${i === ins.months.length - 1 ? 'bg-brand' : 'bg-brand/25'}`}
            title={`${m.label}: ${money(m.total)}`} style={{ height: `${max > 0 && m.total > 0 ? Math.max(6, (m.total / max) * 100) : 3}%` }} />
        ))}
      </div>
      <div className="flex gap-2 mt-1.5">{ins.months.map(m => <span key={m.key} className="flex-1 text-center text-[12px] text-text-muted">{m.label}</span>)}</div>
      {usual && <p className="text-xs text-text-secondary mt-3">{usual}</p>}
    </div>
  )
}

/** Name, phone, MeshPort name and note. Saving a MeshPort name another
 *  saved customer has offers to merge the two. */
function EditCustomer({ row, all, onSaved, onMerged, onCancel }: {
  row: CustomerRow; all: LedgerCustomer[]
  onSaved: (c: LedgerCustomer) => void; onMerged: (keepId: string) => void; onCancel: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const s = row.saved
  const [f, setF] = useState({ name: s?.name ?? (row.username ? `${row.username}.arc` : ''), contact: s?.contact ?? '', username: s?.username ?? row.username ?? '', note: s?.note ?? '' })
  const [busy, setBusy] = useState(false)
  const [clash, setClash] = useState<LedgerCustomer | null>(null)
  const [nameErr, setNameErr] = useState<string | null>(null)
  // A MeshPort name is fixed once linked; for someone not linked yet it's
  // checked against real accounts before it's saved (never a made-up name).
  const linked = !!row.username
  const typed = cleanMeshName(f.username)
  const badName = !typed && looksLikeMeshName(f.name)
  const save = async () => {
    setBusy(true); setClash(null); setNameErr(null)
    try {
      let wallet: string | null | undefined = !s && row.wallet ? row.wallet : undefined
      if (!linked && typed) {
        const [u] = await searchUsersDb(`${typed}.arc`)
        if (!u) { setNameErr(`No one on MeshPort is called ${typed}.arc. Leave it empty if they're not on MeshPort.`); return }
        wallet = u.wallet_address || wallet
      }
      onSaved(await saveLedgerCustomer({ id: s?.id, name: linked ? `${row.username}.arc` : f.name, contact: f.contact, username: linked ? row.username : typed, note: f.note,
        ...(wallet !== undefined ? { wallet } : {}) }))
    } catch (e) {
      if (e instanceof DuplicateCustomerError && e.field === 'username') setClash(all.find(c => c.username === cleanMeshName(f.username)) ?? null)
      if (!(e instanceof DuplicateCustomerError) || !s) toast(errorText(e, 'Could not save'), 'error')
    } finally { setBusy(false) }
  }
  const merge = async () => {
    if (!clash || !s) return
    setBusy(true)
    try {
      // Keep the one with the MeshPort name; this one's sales, bills and credit move to it.
      await saveLedgerCustomer({ id: clash.id, name: f.name || clash.name, contact: f.contact || clash.contact, username: clash.username, note: f.note || clash.note || null })
      await mergeCustomers(clash.id, s.id)
      toast('Merged into one customer', 'success'); onMerged(clash.id)
    } catch (e) { toast(errorText(e, 'Could not merge'), 'error') } finally { setBusy(false) }
  }
  const field = (label: string, key: keyof typeof f, o: { placeholder?: string; max: number; hint?: string; mode?: 'email' | 'text' }) => (
    <label className="block"><span className={fieldLabel}>{label}{o.hint && <span className="font-normal text-text-muted"> {o.hint}</span>}</span>
      <input className={input} value={f[key]} maxLength={o.max} inputMode={o.mode} placeholder={o.placeholder} aria-label={label}
        onChange={e => setF(v => ({ ...v, [key]: e.target.value }))} /></label>
  )
  return (
    <div className={`${card} p-4 flex flex-col gap-3`}>
      {!linked && <div>{field('Full name', 'name', { placeholder: 'e.g. John K', max: 80 })}
        {badName && <p className="text-[12px] text-danger mt-1 px-0.5">{FULL_NAME_HINT}</p>}</div>}
      {field('Phone or email', 'contact', { placeholder: 'Phone (with country code) or email', max: 120, hint: '(for reminders)', mode: 'email' })}
      {linked
        ? <div><span className={fieldLabel}>MeshPort name</span><p className="h-12 flex items-center px-4 rounded-2xl bg-border/30 text-[15px] text-text-secondary">{row.username}.arc</p>
            <p className="text-[12px] text-text-muted mt-1 px-0.5">On MeshPort they're shown by their MeshPort name. It can't be changed.</p></div>
        : <div>{field('MeshPort name', 'username', { placeholder: 'Only if they are on MeshPort, e.g. ravi.arc', max: 44, hint: '(optional)' })}
            {nameErr && <p className="text-[12px] text-danger mt-1 px-0.5">{nameErr}</p>}</div>}
      {field('Note', 'note', { placeholder: 'e.g. Prefers delivery after 6 PM', max: 200, hint: '(only you see it)' })}
      {clash && s && (
        <div className="rounded-xl bg-warning/10 px-3.5 py-3 text-[13px] text-text-secondary">
          <b className="text-text-primary">{clash.username}.arc</b> is already saved as <b className="text-text-primary">{clash.name}</b>. Same person? Merge them: sales, bills and credit move to one customer.
          <button type="button" disabled={busy} onClick={() => void merge()} className="mt-2 flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-brand text-white text-[13px] font-semibold disabled:opacity-50"><Merge className="size-4" /> Merge into {clash.name}</button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <Primary tone="quiet" onClick={onCancel}>Cancel</Primary>
        <Primary busy={busy} disabled={!f.name.trim() || badName} onClick={() => void save()}>Save</Primary>
      </div>
    </div>
  )
}

/** New payers: name an unnamed wallet to save it (its payments land on them). */
function NamePayer({ row, onSaved, onCancel }: { row: CustomerRow; onSaved: (c: LedgerCustomer) => void; onCancel: () => void }) {
  const toast = useUIStore(s => s.showToastMessage)
  const [name, setName] = useState('')
  const [contact, setContact] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try { onSaved(await saveLedgerCustomer({ name, contact, wallet: row.wallet })) }
    catch (e) { toast(errorText(e, 'Could not save'), 'error') } finally { setBusy(false) }
  }
  return (
    <div className="flex flex-col gap-2.5 px-4 pb-3">
      <input autoFocus className={input} value={name} maxLength={80} placeholder="Their name" aria-label="Name" onChange={e => setName(e.target.value)} />
      <input className={input} value={contact} maxLength={120} inputMode="email" placeholder="Phone or email (optional)" aria-label="Phone or email" onChange={e => setContact(e.target.value)} />
      <div className="grid grid-cols-2 gap-2"><Primary tone="quiet" onClick={onCancel}>Cancel</Primary><Primary busy={busy} disabled={!name.trim()} onClick={() => void save()}>Save</Primary></div>
    </div>
  )
}

export function CustomersScreen({ open, onBack, payments, refundedIds, onPayment, onChat, orders = [], onOrdersChanged, onChats, chatsUnread = 0, detailTarget, emptyDetail, loading = false,
  ledgerCustomers = [], ledgerEntries = [], onLedgerChanged, storeName = '', owedKey = null, sales = [], onNewSale }: {
  open: boolean; onBack: () => void; payments: MerchantPayment[]
  /** Saved customers (with their credit book) and the book's entries. */
  ledgerCustomers?: LedgerCustomer[]; ledgerEntries?: LedgerEntry[]; onLedgerChanged?: () => void; storeName?: string
  /** Changes when "who owes you" is asked for (Home's Owed to you): opens Owes you. */
  owedKey?: string | null
  /** Counter sales (cash, card, credit…): part of what a customer spent. */
  sales?: Sale[]
  /** New sale or Bill for this saved customer. */
  onNewSale?: (customerId: string, method: 'sale' | 'bill') => void
  loading?: boolean
  /** Desktop: the chosen customer opens in this element (the right column); the list stays. */
  detailTarget?: HTMLElement | null
  emptyDetail?: ReactNode
  onChats?: () => void
  chatsUnread?: number
  /** Refunded payments still list the customer but don't count in totals */
  refundedIds: Set<string>
  onPayment: (p: MerchantPayment) => void; onChat: (username: string) => void
  orders?: MerchantIntent[]
  onOrdersChanged?: () => void
}) {
  const t = useBizTerms()
  const toast = useUIStore(s => s.showToastMessage)
  const { copy } = useShare()
  const [tab, setTab] = useState<Tab>('saved')
  const [filter, setFilter] = useState<SavedFilter>('all')
  const [sort, setSort] = useState<SavedSort>('az')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [adding, setAdding] = useState<false | string>(false)
  const [editing, setEditing] = useState(false)
  const [naming, setNaming] = useState<string | null>(null)
  const [hidden, setHidden] = useState(readHidden)
  const [creditKey, setCreditKey] = useState(0)
  const creditRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (!open) { setQuery(''); setSelected(null); setAdding(false); setEditing(false); setNaming(null) } }, [open])
  useEffect(() => { if (owedKey) { setQuery(''); setSelected(null); setTab('owes') } }, [owedKey])
  useEffect(() => { setEditing(false); setCreditKey(0) }, [selected])

  const rows = useMemo(() => buildCustomers({ payments, refundedIds, orders, saved: ledgerCustomers, entries: ledgerEntries, sales }),
    [payments, refundedIds, orders, ledgerCustomers, ledgerEntries, sales])
  const saved = useMemo(() => savedList(rows, filter, sort), [rows, filter, sort])
  const savedCount = useMemo(() => {
    const s = rows.filter(r => r.list === 'saved')
    return { all: s.length, mesh: s.filter(r => r.username).length, off: s.filter(r => !r.username).length }
  }, [rows])
  const owes = useMemo(() => owesList(rows), [rows])
  const fresh = useMemo(() => newPayers(rows, hidden), [rows, hidden])
  const owedTotal = Math.round(owes.reduce((s, r) => s + r.owed, 0) * 100) / 100
  const owedBills = Math.round(owes.reduce((s, r) => s + r.khata.outstanding, 0) * 100) / 100
  const q = searchTerm(query)
  const match = (r: CustomerRow) => !q || [r.name, r.username ?? '', r.wallet ?? '', r.saved?.contact ?? '', r.saved?.note ?? ''].some(v => v.toLowerCase().includes(q))
  const current = rows.find(r => r.key === selected) ?? null
  const split = !!detailTarget

  // A customer saved again (edit, name a payer, merge): follow them to their new key.
  const follow = (id: string) => { onLedgerChanged?.(); setSelected(`l:${id}`); setEditing(false); setNaming(null) }

  const remindBills = async (r: CustomerRow, quiet = false) => {
    if (!r.username) return 0
    const n = await remindCustomer(r.username)
    void logBusiness('reminder_sent', { target: r.name, amount: r.khata.outstanding, meta: { customer: r.username, bills: n } })
    if (!quiet) toast(`Reminder sent to ${r.name} for ${n} ${n === 1 ? t.order : t.orders.toLowerCase()}`, 'success')
    return n
  }
  // Remind one customer: MeshPort bills in the app; otherwise WhatsApp with what they owe.
  const remind = async (r: CustomerRow) => {
    setBusy(r.key)
    try {
      if (r.username && r.khata.open > 0) { await remindBills(r); onOrdersChanged?.() }
      else {
        const open = r.bills.find(i => isOutstanding({ ...i, dueDate: i.dueDate ?? null }))
        const link = open ? ` Pay in USDC: ${paymentLink(open.code)}` : ''
        const text = `Hi ${r.saved?.name ?? r.name}, a reminder from ${storeName || getRegisteredBusinessName() || 'us'}: ${money(r.owed)} to pay.${link}`
        window.open(`https://wa.me/${contactOf(r.saved?.contact).phone ?? ''}?text=${encodeURIComponent(text)}`, '_blank')
      }
    } catch (e) { toast(errorText(e, 'Could not send the reminder'), 'error') }
    setBusy(null)
  }
  const remindAll = async () => {
    const list = owes.filter(r => r.username && r.khata.open > 0)
    setBusy('all')
    let n = 0
    for (const r of list) { try { n += await remindBills(r, true) } catch { /* next */ } }
    toast(n ? `Reminders sent for ${n} ${n === 1 ? t.order : t.orders.toLowerCase()}` : 'Nothing to remind in the app', n ? 'success' : 'info')
    onOrdersChanged?.(); setBusy(null)
  }
  const remindBill = async (i: MerchantIntent, r: CustomerRow) => {
    setBusy(i.id)
    try {
      if (i.customerUsername) {
        await remindBillApi(i.id); sendReminderCard(i)
        void logBusiness('reminder_sent', { target: i.orderNumber ?? i.code, amount: i.amount - i.received, meta: { customer: i.customerUsername } })
        toast(`Reminder sent to ${i.customerUsername}.arc`, 'success'); onOrdersChanged?.()
      } else {
        const text = `Hi ${r.name}, a reminder from ${storeName}: ${money(i.amount - i.received)} to pay${i.dueDate ? ` by ${day(i.dueDate)}` : ''}. Pay in USDC: ${paymentLink(i.code)}`
        window.open(`https://wa.me/${contactOf(r.saved?.contact ?? i.billToContact).phone ?? ''}?text=${encodeURIComponent(text)}`, '_blank')
      }
    } catch (e) { toast(errorText(e, 'Could not send the reminder'), 'error') }
    setBusy(null)
  }
  const hide = (key: string) => {
    const next = new Set(hidden); next.add(key); setHidden(next)
    try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...next])) } catch { /* storage off */ }
  }
  // New sale / Bill / Credit need a saved record: a MeshPort payer not saved yet is saved first.
  const ensureSaved = async (r: CustomerRow): Promise<LedgerCustomer | null> => {
    if (r.saved) return r.saved
    try { const c = await saveLedgerCustomer({ name: r.name, username: r.username, ...(r.wallet ? { wallet: r.wallet } : {}) }); onLedgerChanged?.(); return c }
    catch (e) { toast(errorText(e, 'Could not save them'), 'error'); return null }
  }
  const merge = async (keep: LedgerCustomer, drop: LedgerCustomer) => {
    setBusy('merge')
    try { await mergeCustomers(keep.id, drop.id); toast(`Merged into ${keep.name}`, 'success'); follow(keep.id) }
    catch (e) { toast(errorText(e, 'Could not merge'), 'error') }
    setBusy(null)
  }

  const avatar = (r: CustomerRow, size: number) => (
    <span className="shrink-0 flex items-center justify-center rounded-full bg-brand text-white font-bold text-sm" style={{ width: size, height: size }}>
      {r.bridge ? '⇄' : r.wallet && !r.saved ? '0x' : (r.name.trim()[0] || '?').toUpperCase()}
    </span>
  )
  const badge = (r: CustomerRow) => r.username
    ? <span className="ml-1.5 align-middle inline-block rounded-full bg-brand/10 text-brand-text text-[11px] font-semibold px-2 py-0.5">{r.name.toLowerCase() === `${r.username}.arc` ? 'MeshPort' : `${r.username}.arc`}</span> : null
  const chip = (on: boolean, label: string, onClick: () => void) => (
    <button key={label} type="button" role="radio" aria-checked={on} onClick={onClick}
      className={`rounded-full px-3.5 min-h-[34px] text-xs font-semibold whitespace-nowrap transition-colors ${on ? 'bg-brand text-white' : 'bg-surface border border-border text-text-secondary'}`}>{label}</button>
  )
  const stat = (label: string, value: string, tone = 'text-text-primary') => (
    <div className="rounded-2xl bg-surface soft-card px-4 py-3 min-w-0">
      <p className="text-xs text-text-muted truncate">{label}</p>
      <p className={`text-lg font-bold tabular-nums truncate ${tone}`}>{value}</p>
    </div>
  )
  const empty = (title: string, hint: string) => (
    <div className="flex flex-col items-center text-center py-14">
      <p className="text-sm font-medium text-text-secondary">{title}</p>
      <p className="text-xs text-text-muted mt-1 max-w-[280px]">{hint}</p>
    </div>
  )
  const subOf = (r: CustomerRow) => [
    r.saved?.contact,
    r.visits ? `${r.visits} visit${r.visits === 1 ? '' : 's'}` : r.saved && !r.username ? 'Not on MeshPort' : null,
    timeAgo(r.last),
  ].filter(Boolean).join(' · ')

  // ── Lists ──
  const rowBtn = (r: CustomerRow, right: ReactNode, sub = subOf(r), tag = true) => (
    <button key={r.key} type="button" onClick={() => setSelected(r.key)} aria-current={split && r.key === selected ? 'true' : undefined}
      className={`w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20 ${split && r.key === selected ? 'bg-brand/10' : ''}`}>
      {avatar(r, 40)}
      <span className="flex-1 min-w-0">
        <span className="block text-sm font-semibold text-text-primary truncate">{r.name}{tag && badge(r)}</span>
        <span className="block text-xs text-text-muted truncate">{sub}</span>
      </span>
      {right}
    </button>
  )
  const savedRows = saved.filter(match)
  const savedView = (
    <>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0"><SearchField value={query} onChange={setQuery} ariaLabel={`Search ${t.customers.toLowerCase()}`} placeholder={['Search name, phone or MeshPort name', 'Search']} /></div>
        {onLedgerChanged && adding === false && (
          <button type="button" onClick={() => setAdding('')} aria-label={`Add ${t.customer.toLowerCase()}`}
            className="shrink-0 inline-flex items-center gap-1.5 h-11 px-3.5 rounded-full bg-brand text-white text-[13px] font-semibold active:opacity-90"><Plus className="size-4" /> Add</button>
        )}
      </div>
      {adding !== false && <AddCustomerForm key={adding} initial={adding} word={t.customer.toLowerCase()} onCancel={() => setAdding(false)} onAdded={c => { setAdding(false); setQuery(''); follow(c.id) }} />}
      <div className="flex items-center gap-2 flex-wrap" role="radiogroup" aria-label="Show">
        {SAVED_FILTERS.map(f => chip(filter === f.id, `${f.label} · ${savedCount[f.id]}`, () => setFilter(f.id)))}
      </div>
      <div className="flex justify-end -mt-2">
        <button type="button" onClick={() => setSort(SAVED_SORTS[(SAVED_SORTS.findIndex(s => s.id === sort) + 1) % SAVED_SORTS.length].id)}
          className="text-[12px] text-text-muted">Sort: <b className="text-text-primary">{SAVED_SORTS.find(s => s.id === sort)!.label}</b></button>
      </div>
      {loading && rows.length === 0 ? <ListSkeleton rows={5} /> : savedRows.length === 0
        ? q && onLedgerChanged && adding === false
          ? <div className="flex flex-col items-center text-center py-10 gap-3">
              <p className="text-sm font-medium text-text-secondary">No {t.customer.toLowerCase()} in your list matches</p>
              <p className="text-xs text-text-muted max-w-[280px]">Your list has people who paid you or you saved. Look for {query.trim()} on MeshPort to add them.</p>
              <button type="button" onClick={() => setAdding(query.trim())} className="inline-flex items-center gap-1.5 h-10 px-4 rounded-full bg-brand text-white text-[13px] font-semibold"><Plus className="size-4" /> Find on MeshPort</button>
            </div>
          : empty(q ? `No ${t.customer.toLowerCase()} matches` : `No ${t.customers.toLowerCase()} yet`, q ? 'Try a name, phone or MeshPort name.' : 'People who pay you with MeshPort are saved here. Tap Add for anyone else.')
        : (
          <div className="rounded-2xl bg-surface soft-card overflow-hidden">
            {savedRows.map((r, i) => {
              const head = sort === 'az' && !q && (i === 0 || letterOf(savedRows[i - 1].name) !== letterOf(r.name))
              return (
                <div key={r.key} className={i && !head ? 'border-t border-border' : ''}>
                  {head && <p className={`px-4 pt-2.5 pb-1 text-[12px] font-bold text-text-muted ${i ? 'border-t border-border' : ''}`}>{letterOf(r.name)}</p>}
                  {rowBtn(r, (
                    <span className="flex flex-col items-end shrink-0">
                      <span className="text-sm font-semibold tabular-nums text-text-primary">{money(r.total)}</span>
                      {r.owed > 0 && <span className={`text-[12px] font-semibold tabular-nums ${r.khata.overdue ? 'text-danger' : 'text-warning'}`}>{money(r.owed)} due</span>}
                    </span>
                  ))}
                </div>
              )
            })}
          </div>
        )}
    </>
  )
  const owesView = (
    <>
      <div className="rounded-2xl bg-surface soft-card px-4 py-3.5 flex items-center justify-between gap-3">
        <span>
          <span className="block text-xs text-text-muted">Owed to you</span>
          <span className="block text-[11px] text-text-muted">Bills {money(owedBills)} · Credit {money(Math.round((owedTotal - owedBills) * 100) / 100)}</span>
        </span>
        <span className="text-[22px] font-extrabold tabular-nums" style={{ color: owedTotal > 0 ? RED : undefined }}>{money(owedTotal)}</span>
      </div>
      {loading && rows.length === 0 ? <ListSkeleton rows={4} /> : owes.length === 0 ? empty('Nobody owes you', 'Unpaid bills and credit show up here.') : (
        <>
          <div className="rounded-2xl bg-surface soft-card overflow-hidden divide-y divide-border">
            {owes.filter(match).map(r => (
              <div key={r.key} className="flex items-center">
                <div className="flex-1 min-w-0">{rowBtn(r, (
                  <span className={`text-sm font-bold tabular-nums shrink-0 ${r.khata.overdue ? 'text-danger' : 'text-warning'}`}>{money(r.owed)}</span>
                ), [r.khata.open && `${r.khata.open} bill${r.khata.open === 1 ? '' : 's'}${r.khata.overdue ? ` · ${r.khata.overdue} overdue` : ''}`, r.book > 0 && `credit ${money(r.book)}`].filter(Boolean).join(' · '), false)}</div>
                <button type="button" disabled={!!busy} onClick={() => void remind(r)}
                  className="shrink-0 mr-3 min-h-[34px] px-3 rounded-full border border-border text-[12px] font-semibold text-text-primary active:bg-border/30 disabled:opacity-40">{busy === r.key ? '…' : 'Remind'}</button>
              </div>
            ))}
          </div>
          {owes.some(r => r.username && r.khata.open > 0) && <GhostBtn disabled={!!busy} onClick={() => void remindAll()}>{busy === 'all' ? 'Sending…' : 'Remind everyone with MeshPort bills'}</GhostBtn>}
        </>
      )}
    </>
  )
  const newView = (
    <>
      <p className="text-[13px] text-text-muted px-0.5">Paid you with no name. Name the ones you know to save them; the rest stay in Payments. MeshPort users are saved for you.</p>
      {fresh.length === 0 ? empty('No new payers', 'Wallets that pay you without a MeshPort name show up here.') : (
        <div className="rounded-2xl bg-surface soft-card overflow-hidden divide-y divide-border">
          {fresh.map(r => (
            <div key={r.key}>
              <div className="flex items-center">
                <div className="flex-1 min-w-0">{rowBtn(r, null, `Paid ${money(r.total)}${r.payments.length > 1 ? ` in ${r.payments.length} payments` : ''} · ${timeAgo(r.last)}`)}</div>
                {r.bridge
                  ? <button type="button" onClick={() => hide(r.key)} className="shrink-0 mr-3 inline-flex items-center gap-1 min-h-[34px] px-3 rounded-full border border-border text-[12px] font-semibold"><EyeOff className="size-3.5" /> Hide</button>
                  : naming !== r.key && <button type="button" onClick={() => setNaming(r.key)} className="shrink-0 mr-3 min-h-[34px] px-3 rounded-full bg-brand text-white text-[12px] font-semibold">Name &amp; save</button>}
              </div>
              {naming === r.key && <NamePayer row={r} onCancel={() => setNaming(null)} onSaved={c => { toast(`${c.name} saved`, 'success'); follow(c.id) }} />}
            </div>
          ))}
        </div>
      )}
    </>
  )
  const listView = (
    <div className="flex flex-col gap-4 px-5 pt-2 pb-6">
      <div className="grid grid-cols-3 gap-1 rounded-full bg-surface border border-border p-1" role="tablist">
        {([['saved', `Saved · ${savedCount.all}`], ['owes', `Owes you · ${owes.length}`], ['new', `New payers · ${fresh.length}`]] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => { setTab(id); setQuery('') }}
            className={`min-h-[36px] rounded-full text-[12px] font-semibold whitespace-nowrap px-1 ${tab === id ? 'bg-brand text-white' : 'text-text-secondary'}`}>{label}</button>
        ))}
      </div>
      {tab === 'saved' ? savedView : tab === 'owes' ? owesView : newView}
    </div>
  )

  // ── One customer ──
  const history = current ? customerHistory(current, ledgerEntries) : []
  const suggestions = current?.saved ? mergeSuggestions(current.saved, ledgerCustomers) : []
  const openBills = current ? current.bills.filter(i => isOutstanding({ ...i, dueDate: i.dueDate ?? null }))
    .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || Date.parse(a.createdAt) - Date.parse(b.createdAt)) : []
  const act = (label: string, icon: ReactNode, onClick: () => void) => (
    <button type="button" onClick={onClick} className="flex flex-col items-center gap-1.5 text-[12px] font-semibold text-text-primary active:opacity-70">
      <span className="size-11 rounded-full bg-brand/10 text-brand-text flex items-center justify-center">{icon}</span>{label}
    </button>
  )
  const historyRow = (h: ReturnType<typeof customerHistory>[number]) => {
    const line = (key: string, title: string, sub: string, amount: string, tone: string, extra?: ReactNode, onClick?: () => void) => {
      const inner = <>
        <span className="flex-1 min-w-0"><span className="block text-sm font-medium text-text-primary truncate">{title}</span><span className="block text-xs text-text-muted truncate">{sub}</span></span>
        <span className="text-sm font-semibold tabular-nums" style={{ color: tone }}>{amount}</span>{extra}
      </>
      return onClick
        ? <button key={key} type="button" onClick={onClick} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">{inner}</button>
        : <div key={key} className="flex items-center gap-3 px-4 py-3">{inner}</div>
    }
    if (h.kind === 'sale') {
      const s = h.sale
      const how = (['cash', 'card', 'usdc', 'other', 'credit'] as const).filter(k => s.paid[k] > 0).map(k => k === 'credit' ? 'Credit' : k === 'usdc' ? 'USDC' : METHOD_LABEL[k]).join(' + ')
      return line(h.sale.id, `Sale #${s.saleNo}${s.items.length ? ` · ${s.items.slice(0, 2).map(i => i.name).join(', ')}${s.items.length > 2 ? '…' : ''}` : ''}`, `${day(s.createdAt)} · ${how || 'Paid'}`, money(s.total), 'var(--text-primary)')
    }
    if (h.kind === 'payment') {
      const p = h.payment
      return line(p.id, p.orderKind ? orderTitle(p.orderKind, null, { short: true }) : 'USDC payment', `${day(p.createdAt)} · ${chainLabel(p.chain)}`,
        `+${money(p.amount)}`, refundedIds.has(p.id) ? 'var(--text-muted)' : GREEN, <img decoding="async" src={chainLogoSrc(p.chain)} alt="" className="size-5 rounded-full shrink-0" />, () => onPayment(p))
    }
    if (h.kind === 'bill') {
      const i = h.bill
      const open = isOutstanding({ ...i, dueDate: i.dueDate ?? null })
      const d = open ? dueText(i.dueDate, true) : null
      return line(i.id, `Bill${i.items?.length ? ` · ${i.items.length} item${i.items.length === 1 ? '' : 's'}` : i.note ? ` · ${i.note}` : ''}`,
        `${day(i.createdAt)} · ${i.status === 'paid' ? 'Paid' : open ? (d?.text ?? 'Unpaid') : i.status === 'cancelled' ? 'Cancelled' : 'Expired'}`, money(i.amount), open ? RED : 'var(--text-primary)')
    }
    const e = h.entry
    return line(e.id, e.note || (e.kind === 'credit' ? 'Gave credit' : 'Paid back credit'), `${day(e.createdAt)}${e.kind === 'payment' && e.method ? ` · ${METHOD_LABEL[e.method]}` : ''}`,
      `${e.kind === 'credit' ? '+' : '−'}${money(e.amount)}`, e.kind === 'credit' ? RED : GREEN,
      !e.fromPayLink && !e.saleId ? <button type="button" aria-label="Delete entry" onClick={() => void deleteLedgerEntry(e.id).then(onLedgerChanged).catch(err => toast(errorText(err, 'Could not delete'), 'error'))} className="text-text-muted"><Trash2 className="size-4" /></button> : undefined)
  }
  const canRemove = !!current?.saved && !current.username
  const removeGuest = async () => {
    if (!current?.saved) return
    const due = Math.max(current.owed, current.book)
    if (!window.confirm(due > 0 ? `${current.name} still owes ${money(due)}. Removing them also deletes their credit book. Past sales stay in reports. Remove?` : `Remove ${current.name}? Past sales stay in reports.`)) return
    try { await deleteLedgerCustomer(current.saved.id); onLedgerChanged?.(); setSelected(null); toast(`${current.name} removed`, 'success') }
    catch (err) { toast(errorText(err, 'Could not remove'), 'error') }
  }
  const detailView = current ? (
    <div className="flex flex-col gap-5 px-5 pt-2 pb-6">
      <div className="rounded-2xl bg-surface soft-card p-4">
        <div className="flex items-center gap-3">
          {avatar(current, 52)}
          <span className="flex-1 min-w-0">
            <span className="block text-[15px] font-bold text-text-primary truncate">{current.name}{badge(current)}</span>
            <span className="block text-xs text-text-muted truncate">{[
              current.saved?.contact,
              !current.username && (current.bridge ? 'Through a bridge' : current.wallet ? shortWallet(current.wallet) : 'Not on MeshPort'),
              `Since ${new Date(current.saved?.createdAt ?? current.first).toLocaleDateString(appLocale(), { month: 'short', year: 'numeric' })}`,
            ].filter(Boolean).join(' · ')}</span>
          </span>
          {!current.bridge && onLedgerChanged && !editing && (
            <button type="button" onClick={() => setEditing(true)} className="shrink-0 inline-flex items-center gap-1 h-9 px-3 rounded-full border border-border text-[13px] font-semibold"><Pencil className="size-3.5" /> {current.saved ? 'Edit' : 'Save'}</button>
          )}
        </div>
        {current.saved?.note && !editing && <p className="mt-3 rounded-xl bg-card px-3 py-2 text-[13px] text-text-secondary">{current.saved.note}</p>}
      </div>
      {editing && <EditCustomer row={current} all={ledgerCustomers} onCancel={() => setEditing(false)}
        onSaved={c => { toast('Saved', 'success'); follow(c.id) }} onMerged={follow} />}
      {suggestions.map(o => {
        const keep = o.username && !current.saved!.username ? o : current.saved!
        const drop = keep.id === o.id ? current.saved! : o
        return (
          <div key={o.id} className="rounded-2xl bg-warning/10 px-4 py-3 text-[13px] text-text-secondary">
            Same phone as <b className="text-text-primary">{o.name}</b>{o.username ? ` (${o.username}.arc)` : ''}. Same person?
            <button type="button" disabled={!!busy} onClick={() => void merge(keep, drop)} className="mt-2 flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-brand text-white text-[13px] font-semibold disabled:opacity-50"><Merge className="size-4" /> Merge into one</button>
          </div>
        )
      })}
      {!current.bridge && onNewSale && (
        <div className="grid grid-cols-4 gap-2">
          {act('New sale', <ShoppingCart className="size-5" />, () => void ensureSaved(current).then(c => c && onNewSale(c.id, 'sale')))}
          {act('Bill', <FileText className="size-5" />, () => void ensureSaved(current).then(c => c && onNewSale(c.id, 'bill')))}
          {act('Credit', <BookOpen className="size-5" />, () => { setCreditKey(k => k + 1); creditRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) })}
          {current.username ? act('Chat', <MessageCircle className="size-5" />, () => onChat(current.username!))
            : current.wallet ? act('Copy', <Check className="size-5" />, () => { void copy(current.wallet!); toast('Address copied', 'success') }) : <span />}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        {stat('Spent', money(current.total))}
        {stat('Visits', String(current.visits))}
        {stat('Owes you', money(current.owed), current.owed > 0 ? 'text-warning' : 'text-text-primary')}
        {stat('Last visit', timeAgo(current.last))}
      </div>
      {current.counterTotal > 0 && current.usdcTotal > 0 && <p className="-mt-3 text-[12px] text-text-muted px-0.5">{money(current.counterTotal)} at the counter · {money(current.usdcTotal)} in USDC</p>}
      {current.usdcTotal > 0 && current.payments.length > 2 && <SpendingCard payments={current.payments} refundedIds={refundedIds} />}
      {openBills.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <p className="text-base font-bold text-text-primary">Unpaid bills</p>
            {current.khata.overdue > 0 && <span className="text-xs font-semibold text-danger">{current.khata.overdue} overdue</span>}
          </div>
          <div className="rounded-2xl bg-surface soft-card overflow-hidden divide-y divide-border">
            {openBills.map(i => {
              const d = dueText(i.dueDate, true)
              const r = i.customerUsername ? canRemindAt(i.lastRemindedAt) : { ok: true, inHours: 0 }
              return (
                <div key={i.id} className="flex items-center gap-3 px-4 py-3">
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium text-text-primary truncate">{i.note || (i.kind === 'invoice' ? 'Bill' : 'Payment Request')}</span>
                    <span className={`block text-xs truncate ${d ? dueTone[d.tone] : 'text-text-muted'}`}>{[d?.text, i.received > 0 && `${money(i.received)} of ${money(i.amount)} paid`].filter(Boolean).join(' · ') || day(i.createdAt)}</span>
                  </span>
                  <span className="text-sm font-semibold tabular-nums text-text-primary">{money(i.amount - i.received)}</span>
                  <button type="button" onClick={() => void remindBill(i, current)} disabled={!!busy || !r.ok}
                    className="shrink-0 min-h-[36px] px-3 rounded-full border border-border text-[13px] font-semibold text-text-primary active:bg-border/30 disabled:opacity-40">{r.ok ? 'Remind' : `${r.inHours}h`}</button>
                </div>
              )
            })}
          </div>
        </div>
      )}
      {!current.bridge && onLedgerChanged && (current.saved || current.username) && (
        <div ref={creditRef}>
          <LedgerPanel key={current.key} customer={current.saved} create={{ name: current.name, username: current.username }} hideEntries creditKey={creditKey}
            entries={ledgerEntries} storeName={storeName} onChanged={onLedgerChanged} />
        </div>
      )}
      {history.length > 0 && (
        <div>
          <p className="text-base font-bold text-text-primary mb-3">History</p>
          <div className="rounded-2xl bg-surface border border-card-border overflow-hidden divide-y divide-border">{history.slice(0, 100).map(historyRow)}</div>
          {history.length > 100 && <p className="text-[12px] text-text-muted mt-2 px-0.5">The latest 100 shown.</p>}
        </div>
      )}
      {!current.bridge && current.wallet && !onNewSale && <GhostBtn onClick={() => { void copy(current.wallet!); toast('Address copied', 'success') }}>Copy wallet address</GhostBtn>}
      {current.username && !onNewSale && <PrimaryBtn onClick={() => onChat(current.username!)}>Chat with {current.name}</PrimaryBtn>}
      {canRemove && (
        <button type="button" onClick={() => void removeGuest()}
          className="self-start inline-flex items-center gap-1.5 text-[14px] font-semibold text-danger"><Trash2 className="size-4" /> Remove {current.name}</button>
      )}
    </div>
  ) : null

  const screen = (
    <BusinessScreen open={open} title={current && !split ? current.name : t.customers} onBack={current && !split ? () => setSelected(null) : onBack} step={split ? '' : current?.key ?? ''}
      action={onChats && (!current || split) ? (
        <button type="button" onClick={onChats} aria-label={chatsUnread ? `Chats, ${chatsUnread} unread` : 'Chats'}
          className="relative ml-auto inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-full bg-surface border border-border text-[13px] font-semibold text-text-primary active:bg-border/30">
          <MessageCircle className="size-4 text-brand-text" /> Chats
          {chatsUnread > 0 && <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-white text-[12px] font-bold inline-flex items-center justify-center">{chatsUnread > 99 ? '99+' : chatsUnread}</span>}
        </button>
      ) : undefined}>
      {current && !split ? detailView : listView}
    </BusinessScreen>
  )
  if (!split) return screen
  return <>{screen}{createPortal(current ? (
    <div className="rounded-[20px] bg-card border border-card-border min-h-full">
      <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-1">
        <p className="text-[15px] font-bold text-text-primary truncate">{current.name}</p>
        <button type="button" onClick={() => setSelected(null)} aria-label="Close" className="size-8 rounded-full flex items-center justify-center hover:bg-surface"><X className="size-4 text-text-muted" /></button>
      </div>
      {detailView}
    </div>
  ) : emptyDetail ?? null, detailTarget!)}</>
}
