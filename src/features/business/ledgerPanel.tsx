// Business → Customers: one customer's credit book (what they took on credit
// and what they paid back). Part of their customer page - there is no
// separate Credit book screen any more (19 Dec).
import { useEffect, useState } from 'react'
import { MessageCircle, Link2, FileText, Trash2, X } from 'lucide-react'
import { useUIStore, useAuthStore } from '@/store'
import { searchPeopleDb, searchUsersDb, type DbUser } from '@/lib/supabase'
import { arcHandle, bareHandle, isFullUsername } from '@/lib/userSearch'
import { errorText } from '@/lib/errorText'
import { addLedgerEntry, deleteLedgerCustomer, deleteLedgerEntry, ledgerBalance, saveLedgerCustomer, DuplicateCustomerError, looksLikeMeshName, FULL_NAME_HINT, type LedgerCustomer, type LedgerEntry, type PayMethod } from '@/lib/businessLedger'
import { createPaymentRequest, paymentLink } from '@/lib/merchantPay'
import { contactOf } from '@/lib/shareLinks'
import { card, input, fieldLabel, RED, GREEN, Primary, MoneyField } from './counterUi'

export const usd = (n: number) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const METHOD_LABEL: Record<PayMethod, string> = { cash: 'Cash', card: 'Card', usdc: 'USDC', other: 'Other' }

/** A customer's entries, newest first, each with the balance after it. */
export function withBalance(entries: LedgerEntry[], id: string) {
  let run = 0
  return entries.filter(e => e.customerId === id).slice().reverse()
    .map(e => { run = Math.round((run + (e.kind === 'credit' ? e.amount : -e.amount)) * 100) / 100; return { e, after: run } }).reverse()
}

/** What every customer owes in the book (advances they paid don't count). */
export const ledgerOwedTotal = (customers: LedgerCustomer[], entries: LedgerEntry[]) =>
  Math.round(customers.reduce((t, c) => t + Math.max(0, ledgerBalance(entries, c.id)), 0) * 100) / 100

export function LedgerPanel({ customer, create, entries, storeName, onChanged, onRemoved, hideEntries = false, creditKey = 0 }: {
  /** The entries show in the customer's History instead (19 Dec). */
  hideEntries?: boolean
  /** Changes when "Credit" is tapped on the customer page: opens Gave credit. */
  creditKey?: number
  /** Their credit book; null if they don't have one yet. */
  customer: LedgerCustomer | null
  /** A MeshPort customer with no book yet: one is made on their first entry. */
  create?: { name: string; username: string | null }
  entries: LedgerEntry[]; storeName: string; onChanged: () => void
  /** Offer "Remove" (customers who are only in the book). */
  onRemoved?: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [kind, setKind] = useState<'credit' | 'payment' | null>(null)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [method, setMethod] = useState<PayMethod>('cash')
  const [busy, setBusy] = useState(false)
  const bal = customer ? ledgerBalance(entries, customer.id) : 0
  const rows = customer ? withBalance(entries, customer.id) : []

  const start = (k: 'credit' | 'payment') => {
    setKind(k); setNote(''); setMethod('cash')
    setAmount(k === 'payment' && bal > 0 ? String(bal) : '')
  }
  useEffect(() => { if (creditKey) start('credit') }, [creditKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!kind) return
    setBusy(true)
    try {
      const c = customer ?? await saveLedgerCustomer({ name: create?.name ?? 'Customer', username: create?.username ?? null })
      await addLedgerEntry(c.id, kind, Number(amount), note, kind === 'payment' ? method : null)
      toast(kind === 'credit' ? 'Credit saved' : 'Payment saved', 'success')
      setKind(null); onChanged()
    } catch (e) { toast(errorText(e, 'Could not save'), 'error') } finally { setBusy(false) }
  }
  // A pay link for what they owe - entered in the book when it's paid.
  const payLink = async (c: LedgerCustomer) => {
    const i = await createPaymentRequest({ amount: bal, note: `Credit book · ${c.name}`, expiresInMinutes: 14 * 24 * 60, ledgerCustomerId: c.id })
    return paymentLink(i.code)
  }
  const remind = async (c: LedgerCustomer) => {
    try {
      const url = await payLink(c)
      const text = `Hi ${c.name}, a reminder from ${storeName}: ${usd(bal)} to pay. Pay in USDC: ${url}`
      const phone = contactOf(c.contact).phone
      window.open(`https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`, '_blank')
    } catch (e) { toast(errorText(e, 'Could not make the pay link'), 'error') }
  }
  const sendLink = async (c: LedgerCustomer) => {
    try {
      const url = await payLink(c)
      const text = `${storeName}: ${usd(bal)} to pay. Pay in USDC:`
      if (navigator.share) { try { await navigator.share({ text, url }); return } catch (e: any) { if (e?.name === 'AbortError') return } }
      await navigator.clipboard.writeText(`${text} ${url}`); toast('Pay link copied', 'success')
    } catch (e) { toast(errorText(e, 'Could not make the pay link'), 'error') }
  }
  const shareStatement = async (c: LedgerCustomer) => {
    const lines = rows.slice().reverse().map(({ e, after }) => `${new Date(e.createdAt).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })} · ${e.kind === 'credit' ? 'Credit' : `Paid${e.method ? ` (${METHOD_LABEL[e.method]})` : ''}`}${e.note ? ` · ${e.note}` : ''} · ${e.kind === 'credit' ? '+' : '−'}${usd(e.amount)} · Balance ${usd(after)}`)
    const text = [`${storeName} · Statement for ${c.name}`, new Date().toLocaleDateString('en-US', { day: 'numeric', month: 'short', year: 'numeric' }), '', ...lines,
      '', bal > 0 ? `To pay: ${usd(bal)}` : bal < 0 ? `Advance held: ${usd(bal)}` : 'All settled - thank you!'].join('\n')
    const phone = contactOf(c.contact).phone
    if (phone) { window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank'); return }
    if (navigator.share) { try { await navigator.share({ text }); return } catch (e: any) { if (e?.name === 'AbortError') return } }
    try { await navigator.clipboard.writeText(text); toast('Statement copied', 'success') } catch { toast('Could not copy', 'error') }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between">
        <p className="text-base font-bold text-text-primary">Credit book</p>
        {customer && rows.length > 0 && <button type="button" onClick={() => void shareStatement(customer)} className="inline-flex items-center gap-1 text-[13px] font-bold text-brand-text"><FileText className="size-4" /> Share statement</button>}
      </div>
      <div className={`${card} px-4 py-4`}>
        <div className="flex items-center justify-between gap-3">
          <span>
            <span className="block text-[12px] text-text-muted">{bal > 0 ? "You'll get" : bal < 0 ? 'Advance you hold' : rows.length ? 'All settled' : 'Nothing on credit'}</span>
            <span className="block text-[24px] font-extrabold tabular-nums" style={{ color: bal > 0 ? RED : bal < 0 ? GREEN : 'var(--text-muted)' }}>{usd(bal)}</span>
          </span>
          {customer && bal > 0 && (
            <span className="flex flex-col gap-1.5 items-end">
              <button type="button" onClick={() => void remind(customer)} className="h-8 px-3 rounded-full border border-border bg-surface text-[12px] font-semibold inline-flex items-center gap-1.5"><MessageCircle className="size-3.5 text-brand-text" /> Remind</button>
              <button type="button" onClick={() => void sendLink(customer)} className="h-8 px-3 rounded-full border border-border bg-surface text-[12px] font-semibold inline-flex items-center gap-1.5"><Link2 className="size-3.5 text-brand-text" /> Pay link</button>
            </span>
          )}
        </div>
        {!kind && (
          <div className="grid grid-cols-2 gap-2.5 mt-3">
            <Primary tone="credit" onClick={() => start('credit')}>Gave credit</Primary>
            <Primary tone="paid" onClick={() => start('payment')}>Got paid</Primary>
          </div>
        )}
        {kind && (
          <div className="flex flex-col gap-3 mt-3">
            <div><span className={fieldLabel}>{kind === 'credit' ? 'Amount on credit' : 'Amount paid'}</span>
              <MoneyField big autoFocus value={amount} onChange={setAmount} label="Amount" /></div>
            {kind === 'payment' && (
              <div><span className={fieldLabel}>How did they pay?</span>
                <div className="grid grid-cols-4 gap-2">{(['cash', 'card', 'usdc', 'other'] as PayMethod[]).map(m => (
                  <button key={m} type="button" aria-pressed={method === m} onClick={() => setMethod(m)}
                    className={`h-10 rounded-xl border text-[14px] font-bold ${method === m ? 'border-brand bg-brand/10 text-brand-text' : 'border-border bg-card text-text-secondary'}`}>{METHOD_LABEL[m]}</button>
                ))}</div>
                <p className="text-[12px] text-text-muted mt-1.5 px-0.5">Counts as credit recovered in Reports, not as a new sale.</p></div>
            )}
            <div><span className={fieldLabel}>{kind === 'credit' ? 'What did they take?' : 'Note'} <span className="font-normal text-text-muted">(optional)</span></span>
              <input className={input} value={note} maxLength={140} placeholder={kind === 'credit' ? 'e.g. Groceries' : 'e.g. Half of what they owe'} aria-label="Note" onChange={e => setNote(e.target.value)} /></div>
            <div className="grid grid-cols-2 gap-2.5">
              <Primary tone="quiet" onClick={() => setKind(null)}>Cancel</Primary>
              <Primary busy={busy} disabled={!(Number(amount) > 0)} tone={kind === 'credit' ? 'credit' : 'paid'} onClick={() => void save()}>{kind === 'credit' ? 'Save credit' : 'Save payment'}</Primary>
            </div>
          </div>
        )}
      </div>
      {rows.length > 0 && !hideEntries && (
        <div className={`${card} overflow-hidden divide-y divide-border`}>
          {rows.map(({ e, after }) => (
            <div key={e.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex-1 min-w-0"><span className="block text-[14px] font-semibold text-text-primary truncate">{e.note || (e.kind === 'credit' ? 'Credit' : 'Payment')}{e.kind === 'payment' && e.method ? <span className="font-medium text-text-muted"> · {METHOD_LABEL[e.method]}</span> : null}</span>
                <span className="block text-[12px] text-text-muted">{new Date(e.createdAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></span>
              <span className="text-right"><span className="block text-[15px] font-extrabold tabular-nums" style={{ color: e.kind === 'credit' ? RED : GREEN }}>{e.kind === 'credit' ? '+' : '−'}{usd(e.amount)}</span>
                <span className="block text-[11px] text-text-muted tabular-nums">Bal {usd(after)}</span></span>
              {!e.fromPayLink && !e.saleId && <button type="button" aria-label="Delete entry" onClick={() => void deleteLedgerEntry(e.id).then(onChanged).catch(err => toast(errorText(err, 'Could not delete'), 'error'))} className="text-text-muted"><Trash2 className="size-4" /></button>}
            </div>
          ))}
        </div>
      )}
      {rows.length > 0 && !hideEntries && <p className="text-[12px] text-text-muted px-0.5">A payment through the pay link is entered for you. Credit from a sale comes out if you void the sale.</p>}
      {customer && onRemoved && (
        <button type="button" onClick={() => void deleteLedgerCustomer(customer.id).then(() => { onChanged(); onRemoved() }).catch(err => toast(errorText(err, 'Could not remove'), 'error'))}
          className="self-start inline-flex items-center gap-1.5 text-[14px] font-semibold text-danger"><Trash2 className="size-4" /> Remove {customer.name}</button>
      )}
    </div>
  )
}

/** Add someone who isn't on MeshPort (they buy on credit, pay later). */
/** Add a customer: type a name. MeshPort people who match show below it
 *  (2+ letters, or an exact name.arc); tap one to save them with their
 *  MeshPort name, or just save the typed name for someone not on MeshPort. */
export function AddCustomerForm({ onAdded, onCancel, initial = '', word = 'customer' }: {
  onAdded: (c: LedgerCustomer) => void; onCancel: () => void; initial?: string; word?: string
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const me = useAuthStore(s => s.user?.id)
  const [name, setName] = useState(isFullUsername(initial) ? '' : initial)
  const [find, setFind] = useState(initial)
  const [contact, setContact] = useState('')
  const [picked, setPicked] = useState<DbUser | null>(null)
  const [found, setFound] = useState<DbUser[]>([])
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const t = find.trim()
    const full = isFullUsername(t)
    if (picked || (!full && bareHandle(t).length < 2)) { setFound([]); setSearching(false); return }
    setSearching(true)
    const h = setTimeout(() => {
      (full ? searchUsersDb(t, me) : searchPeopleDb(t)).then(r => setFound(r.filter(u => u.id !== me).slice(0, 5)))
        .catch(() => setFound([])).finally(() => setSearching(false))
    }, 250)
    return () => clearTimeout(h)
  }, [find, picked, me])
  const badName = !picked && looksLikeMeshName(name)
  const pick = (u: DbUser) => { setPicked(u); setName(u.display_name || arcHandle(u.username)); setFound([]) }
  const add = async () => {
    setBusy(true)
    try { onAdded(await saveLedgerCustomer({ name, contact, ...(picked ? { username: picked.username, wallet: picked.wallet_address || null } : {}) })) }
    catch (e) { toast(e instanceof DuplicateCustomerError ? `${picked ? arcHandle(picked.username) : 'They'} are already in your list` : errorText(e, 'Could not add them'), 'error') }
    finally { setBusy(false) }
  }
  return (
    <div className={`${card} p-4 flex flex-col gap-3`}>
      {picked ? (
        <div className="flex items-center gap-3 rounded-xl bg-brand/10 px-3 py-2.5">
          <PersonDot u={picked} />
          <span className="flex-1 min-w-0"><span className="block text-[14px] font-semibold truncate">{picked.display_name || arcHandle(picked.username)}</span>
            <span className="block text-[12px] text-brand-text truncate">{arcHandle(picked.username)} · on MeshPort</span></span>
          <button type="button" aria-label="Not this person" onClick={() => { setPicked(null); setFind('') }} className="text-text-muted"><X className="size-4" /></button>
        </div>
      ) : (
        <div><span className={fieldLabel}>Find on MeshPort <span className="font-normal text-text-muted">(optional)</span></span>
          <input autoFocus className={input} value={find} maxLength={60} placeholder="Name or ravi.arc" aria-label="Find on MeshPort" autoCapitalize="none" onChange={e => setFind(e.target.value)} />
          {(found.length > 0 || searching || isFullUsername(find)) && (
            <div className="mt-1.5 rounded-xl border border-border overflow-hidden">
              {found.map((u, i) => (
                <button key={u.id} type="button" onClick={() => pick(u)} className={`w-full flex items-center gap-3 px-3 py-2.5 text-left active:bg-border/20 ${i ? 'border-t border-border' : ''}`}>
                  <PersonDot u={u} />
                  <span className="flex-1 min-w-0"><span className="block text-[14px] font-semibold truncate">{u.display_name || arcHandle(u.username)}</span>
                    <span className="block text-[12px] text-text-muted truncate">{arcHandle(u.username)}</span></span>
                </button>
              ))}
              {searching && !found.length && <p className="px-3 py-2.5 text-[12px] text-text-muted">Searching…</p>}
              {!searching && !found.length && <p className="px-3 py-2.5 text-[12px] text-text-muted">No one on MeshPort is called {find.trim()}. Not on MeshPort? Add them by their full name below.</p>}
            </div>
          )}</div>
      )}
      <div><span className={fieldLabel}>{picked ? 'Name' : 'Full name'}</span><input className={input} value={name} maxLength={80} placeholder="e.g. John K" aria-label="Name" onChange={e => setName(e.target.value)} />
        {badName && <p className="text-[12px] text-danger mt-1 px-0.5">{FULL_NAME_HINT}</p>}</div>
      <div><span className={fieldLabel}>Phone or email <span className="font-normal text-text-muted">(for reminders)</span></span>
        <input className={input} value={contact} maxLength={120} inputMode="email" placeholder="Phone (with country code) or email" aria-label="Phone or email" onChange={e => setContact(e.target.value)} /></div>
      <div className="grid grid-cols-2 gap-2.5">
        <Primary tone="quiet" onClick={onCancel}>Cancel</Primary>
        <Primary busy={busy} disabled={!name.trim() || badName} onClick={() => void add()}>Add {word}</Primary>
      </div>
    </div>
  )
}

function PersonDot({ u }: { u: DbUser }) {
  return u.avatar_url
    ? <img src={u.avatar_url} alt="" className="size-9 rounded-full object-cover shrink-0" />
    : <span className="size-9 rounded-full bg-brand/15 text-brand-text grid place-items-center text-[14px] font-bold shrink-0">{(u.display_name || u.username || '?')[0].toUpperCase()}</span>
}
