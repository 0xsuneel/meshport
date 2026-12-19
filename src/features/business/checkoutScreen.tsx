// Business → New sale (19 Dec): the counter checkout. Customer → Products →
// Review → Payment, then the receipt.
//
//   * Customer: someone in the credit book, a new one (name + phone), or a
//     walk-in with no name.
//   * Products: tap to add, +/- for quantity, stock on every card; scan a
//     barcode; or add an item that isn't saved.
//   * Review: change quantities and prices, remove items, discount in $ or %.
//   * Payment: Cash (tap the notes and coins received; the change and which
//     notes to give back are worked out), Card, USDC (a QR for the exact
//     amount; the sale is recorded once it's paid), Credit (into the credit
//     book), Split across them, or Bill · pay later (a MeshPort bill with the
//     items, discount and store tax, paid in USDC by link - it replaces the
//     separate Bill screen, 19 Dec; with no customer it's a link to share). Recording the sale takes the items out
//     of stock; a bill doesn't (nothing has been recorded as sold yet).
import { useEffect, useMemo, useState } from 'react'
import { UserPlus, Footprints, ChevronRight, ScanBarcode, Plus, Trash2, Banknote, CreditCard, QrCode, BookOpen, Split, CheckCircle2, Share2, MessageCircle, Search, FileText } from 'lucide-react'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { isOutOfStock, saveBarcodeItem, type SavedItem } from '@/lib/businessItems'
import { searchUsersDb } from '@/lib/supabase'
import { ledgerBalance, saveLedgerCustomer, type LedgerCustomer, type LedgerEntry } from '@/lib/businessLedger'
import { createPaymentRequest, cancelPayment, paymentLink, type MerchantIntent } from '@/lib/merchantPay'
import type { StoreTax } from '@/lib/businessTeam'
import { contactOf } from '@/lib/shareLinks'
import {
  saleTotals, changeFor, shortBy, changeBreakdown, tappedTotal, fillRest, splitProblem, tendersLeft, recordSale, receiptText, usd, qtyText, cents,
  NOTES, COINS, denomLabel, NO_TENDERS, TENDERS, UNIT_LABEL, type Sale, type Tenders, type TenderId, type CartLine,
} from '@/lib/counterSales'
import { useQr, useLiveRequest, Live } from '@/features/merchant/RequestResult'
import { BarcodeScanner } from '@/features/merchant/BarcodeScanner'
import { BusinessScreen, QrCard } from './ui'
import { StockBadge, ItemIcon } from './productsScreen'
import { useBusinessModel } from '@/lib/businessModels'
import { matchesProduct, groupOf } from '@/lib/productIcons'
import { card, input, fieldLabel, tint, RED, GREEN, Primary, Chips, MoneyField, Stepper, Empty, decimalText, num } from './counterUi'

type Step = 'customer' | 'newcustomer' | 'products' | 'custom' | 'review' | 'pay' | 'usdc' | 'done' | 'billsent'
type Line = CartLine & { key: string; unit: string }
type OrderType = 'dine' | 'takeaway' | 'delivery'
const ORDER_TYPES: { id: OrderType; label: string }[] = [{ id: 'dine', label: 'Dine-in' }, { id: 'takeaway', label: 'Takeaway' }, { id: 'delivery', label: 'Delivery' }]
type Method = 'cash' | 'card' | 'usdc' | 'credit' | 'split' | 'bill'
const STEPS: Step[] = ['customer', 'products', 'review', 'pay']
const stepNo = (s: Step) => s === 'newcustomer' ? 1 : s === 'custom' ? 2 : s === 'usdc' ? 4 : STEPS.indexOf(s) + 1

function Progress({ step }: { step: Step }) {
  const n = stepNo(step)
  return (
    <div className="flex items-center gap-1.5 px-5 pt-1 pb-3" aria-label={`Step ${n} of 4`}>
      {['Customer', 'Products', 'Review', 'Payment'].map((l, i) => (
        <div key={l} className="flex-1 min-w-0">
          <div className="h-1.5 rounded-full" style={{ background: i < n ? 'var(--brand)' : 'var(--border)' }} />
          <p className={`mt-1 text-[11px] font-semibold truncate ${i + 1 === n ? 'text-text-primary' : 'text-text-muted'}`}>{l}</p>
        </div>
      ))}
    </div>
  )
}

export function CheckoutScreen({ open, onBack, items, customers, entries, storeName, storeId, onItemsChanged, onLedgerChanged, onRecorded, storeTax = null, onBillSent, start = null }: {
  open: boolean; onBack: () => void
  /** Opened from a customer's page (New sale / Bill): starts with them picked. */
  start?: { customerId: string; method: 'sale' | 'bill'; key: number } | null
  /** The store's tax, put on a bill (Bill · pay later). */
  storeTax?: StoreTax | null
  /** A bill was sent (refresh the orders). */
  onBillSent?: () => void
  items: SavedItem[]; customers: LedgerCustomer[]; entries: LedgerEntry[]
  storeName: string; storeId: string | null
  onItemsChanged: () => void; onLedgerChanged: () => void
  onRecorded: (s: Sale) => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [step, setStep] = useState<Step>('customer')
  const [customer, setCustomer] = useState<LedgerCustomer | null>(null)
  const [lines, setLines] = useState<Line[]>([])
  const [find, setFind] = useState('')
  const [newCust, setNewCust] = useState({ name: '', contact: '' })
  const [custom, setCustom] = useState({ name: '', price: '', qty: '1' })
  const [discType, setDiscType] = useState<'amount' | 'percent'>('amount')
  const [discValue, setDiscValue] = useState('')
  const [method, setMethod] = useState<Method>('cash')
  const [tapped, setTapped] = useState<Record<number, number>>({})
  const [typedCash, setTypedCash] = useState('')
  const [split, setSplit] = useState<Record<TenderId, string>>({ cash: '', card: '', usdc: '', other: '', credit: '' })
  const [usdcCode, setUsdcCode] = useState<string | null>(null)
  const [pendingTenders, setPendingTenders] = useState<Tenders | null>(null)
  const [scan, setScan] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sale, setSale] = useState<Sale | null>(null)
  const [billDue, setBillDue] = useState('')
  const [bill, setBill] = useState<MerchantIntent | null>(null)

  const model = useBusinessModel()
  const [orderType, setOrderType] = useState<OrderType>('dine')
  const [table, setTable] = useState('')
  const [tipPct, setTipPct] = useState<'0' | '10' | '15' | '20'>('0')
  const reset = () => {
    setStep('customer'); setCustomer(null); setLines([]); setFind(''); setNewCust({ name: '', contact: '' }); setCustom({ name: '', price: '', qty: '1' })
    setDiscType('amount'); setDiscValue(''); setMethod('cash'); setTapped({}); setTypedCash(''); setSplit({ cash: '', card: '', usdc: '', other: '', credit: '' })
    setUsdcCode(null); setPendingTenders(null); setSale(null); setBillDue(''); setBill(null); setOrderType('dine'); setTable(''); setTipPct('0')
  }
  // A finished sale doesn't greet the next one.
  useEffect(() => { if (open && (step === 'done' || step === 'billsent')) reset() }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  // From a customer's page: that customer, straight to Products (Bill: paid later).
  useEffect(() => {
    if (!open || !start) return
    const c = customers.find(x => x.id === start.customerId)
    if (!c) return
    reset(); setCustomer(c); setStep('products')
    if (start.method === 'bill') setMethod('bill')
  }, [open, start?.key]) // eslint-disable-line react-hooks/exhaustive-deps

  const userDiscount = num(discValue) > 0 ? { type: discType, value: num(discValue) } : null
  // Food (19 Dec): dine-in / takeaway / delivery, the table, and a tip on
  // what's left after the discount - a "Tip" line, so the discount stays
  // the same dollars (taken as an amount once a tip is added).
  const base = saleTotals(lines, userDiscount)
  const tip = model.tables ? cents(base.total * num(tipPct) / 100) : 0
  const saleLines: Line[] = tip > 0 ? [...lines, { key: 'tip', itemId: null, name: 'Tip', qty: 1, price: tip, unit: 'pc' }] : lines
  const discount = tip > 0 && base.discount > 0 ? { type: 'amount' as const, value: base.discount } : userDiscount
  const totals = saleTotals(saleLines, discount)
  const orderNote = model.tables ? [ORDER_TYPES.find(o => o.id === orderType)!.label, orderType === 'dine' && table.trim() ? `Table ${table.trim()}` : null].filter(Boolean).join(' · ') : undefined
  const due = totals.total

  // ── Cart ──
  const qtyOf = (id: string) => lines.find(l => l.itemId === id)?.qty ?? 0
  const setQty = (it: SavedItem, qty: number) => setLines(ls => {
    const has = ls.find(l => l.itemId === it.id)
    if (qty <= 0) return ls.filter(l => l.itemId !== it.id)
    if (has) return ls.map(l => l.itemId === it.id ? { ...l, qty } : l)
    return [...ls, { key: it.id, itemId: it.id, name: it.name, qty, price: it.price, unit: it.unit ?? 'pc' }]
  })
  const addOne = (it: SavedItem) => {
    if (isOutOfStock(it)) toast(`${it.name} shows out of stock - added anyway`, 'info')
    setQty(it, qtyOf(it.id) + 1)
  }
  const editLine = (key: string, p: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...p } : l).filter(l => l.qty > 0))
  const shownItems = useMemo(() => {
    // By name, group, other names (aam → Mango) or barcode.
    return find.trim() ? items.filter(i => matchesProduct({ ...i, group: groupOf(i) }, find)) : items
  }, [items, find])
  const shownCustomers = useMemo(() => {
    const q = find.trim().toLowerCase()
    return (q ? customers.filter(c => c.name.toLowerCase().includes(q) || (c.contact ?? '').toLowerCase().includes(q)) : customers).slice(0, 50)
  }, [customers, find])

  // ── Payment ──
  const received = typedCash.trim() ? num(typedCash) : tappedTotal(tapped)
  const change = changeFor(received, due)
  const short = shortBy(received, due)
  const splitT: Tenders = { cash: num(split.cash), card: num(split.card), usdc: num(split.usdc), other: num(split.other), credit: num(split.credit) }
  const splitIssue = splitProblem(splitT, due, !!customer)
  const owed = customer ? ledgerBalance(entries, customer.id) : 0

  const finish = async (paid: Tenders, opts: { cashReceived?: number | null; usdcCode?: string | null } = {}) => {
    setBusy(true)
    try {
      const s = await recordSale({ lines: saleLines, discount, note: orderNote, customerId: customer?.id ?? null, customerName: customer?.name ?? null, storeId,
        paid, cashReceived: opts.cashReceived ?? null, usdcCode: opts.usdcCode ?? null })
      setSale(s); setStep('done'); onRecorded(s); onItemsChanged(); if (paid.credit > 0) onLedgerChanged()
    } catch (e) { toast(errorText(e, 'Could not record the sale'), 'error') } finally { setBusy(false) }
  }
  // USDC: a MeshPort bill for that part; the sale is recorded once it's paid.
  const startUsdc = async (paid: Tenders) => {
    setBusy(true)
    try {
      const i = await createPaymentRequest({ amount: paid.usdc, note: `Counter sale · ${storeName}`, expiresInMinutes: 30, storeId })
      setUsdcCode(i.code); setPendingTenders(paid); setStep('usdc')
    } catch (e) { toast(errorText(e, 'Could not make the QR'), 'error') } finally { setBusy(false) }
  }
  // Bill · pay later: a MeshPort bill (items, discount, store tax) paid by link.
  const tax = storeTax?.enabled && storeTax.rate > 0 ? storeTax : null
  // No customer (walk-in): a bill link anyone can pay, to share.
  const sendBill = async () => {
    setBusy(true)
    try {
      const username = customer?.username?.replace(/\.arc$/i, '') || null
      const i = await createPaymentRequest({ amount: due, items: saleLines.map(l => ({ name: l.name, qty: l.qty, price: l.price })), storeId,
        discountType: discount?.type ?? null, discountValue: discount?.value,
        ...(tax ? { taxPercent: tax.rate, taxName: tax.name, taxInclusive: tax.inclusive } : {}),
        note: `Bill · ${storeName}`, customer: username ?? undefined, savedCustomerId: customer?.id ?? null,
        billToName: username || !customer ? null : customer.name, billToContact: username || !customer ? null : customer.contact,
        dueDate: billDue || null, expiresInMinutes: billDue ? null : 7 * 24 * 60 })
      setBill(i); setStep('billsent'); onBillSent?.()
    } catch (e) { toast(errorText(e, 'Could not send the bill'), 'error') } finally { setBusy(false) }
  }
  const shareBill = async (whatsapp: boolean) => {
    if (!bill) return
    const url = paymentLink(bill.code)
    const text = `${customer ? `Hi ${customer.name}, your` : 'Your'} bill from ${storeName}: ${usd(bill.amount)}${bill.dueDate ? ` · pay by ${new Date(bill.dueDate).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}` : ''}. Pay in USDC:`
    if (whatsapp) { window.open(`https://wa.me/${contactOf(customer?.contact).phone ?? ''}?text=${encodeURIComponent(`${text} ${url}`)}`, '_blank'); return }
    if (navigator.share) { try { await navigator.share({ text, url }); return } catch (e: any) { if (e?.name === 'AbortError') return } }
    try { await navigator.clipboard.writeText(`${text} ${url}`); toast('Pay link copied', 'success') } catch { toast('Could not copy', 'error') }
  }
  const take = () => {
    if (method === 'cash') return void finish({ ...NO_TENDERS, cash: due }, { cashReceived: received > 0 ? received : due })
    if (method === 'card') return void finish({ ...NO_TENDERS, card: due })
    if (method === 'credit') return void finish({ ...NO_TENDERS, credit: due })
    if (method === 'usdc') return void startUsdc({ ...NO_TENDERS, usdc: due })
    if (splitT.usdc > 0) return void startUsdc(splitT)
    void finish(splitT, { cashReceived: splitT.cash > 0 ? splitT.cash : null })
  }
  const live = useLiveRequest(step === 'usdc' ? usdcCode : null)
  const qr = useQr(step === 'usdc' && usdcCode ? paymentLink(usdcCode) : null)
  useEffect(() => {
    if (step === 'usdc' && live?.status === 'paid' && pendingTenders && usdcCode && !busy)
      void finish(pendingTenders, { usdcCode, cashReceived: pendingTenders.cash > 0 ? pendingTenders.cash : null })
  }, [live?.status]) // eslint-disable-line react-hooks/exhaustive-deps
  const cancelUsdc = () => {
    if (usdcCode) void cancelPayment(usdcCode).catch(() => {})
    setUsdcCode(null); setPendingTenders(null); setStep('pay')
  }

  const addCustomer = async () => {
    setBusy(true)
    // "meera.arc" or "@meera": a MeshPort customer (a bill reaches them in the app).
    const handle = /^@?([a-z0-9_]{3,30})(\.arc)?$/i.exec(newCust.name.trim())
    const username = handle && (newCust.name.trim().startsWith('@') || handle[2]) ? handle[1].toLowerCase() : null
    try {
      // Only a real MeshPort account becomes a MeshPort customer; a made-up name.arc is refused.
      let wallet: string | null = null
      if (username) {
        const [u] = await searchUsersDb(`${username}.arc`)
        if (!u) throw new Error(`No one on MeshPort is called ${username}.arc. Not on MeshPort? Type their full name, e.g. John K.`)
        wallet = u.wallet_address || null
      }
      const c = await saveLedgerCustomer({ name: username ? `${username}.arc` : newCust.name, contact: newCust.contact, username, ...(wallet ? { wallet } : {}) })
      onLedgerChanged(); setCustomer(c); setFind(''); setStep('products')
    }
    catch (e) { toast(errorText(e, 'Could not add them'), 'error') } finally { setBusy(false) }
  }
  const addCustom = () => {
    const qty = num(custom.qty) || 1
    setLines(ls => [...ls, { key: `x${Date.now()}`, itemId: null, name: custom.name.trim(), qty, price: num(custom.price), unit: 'pc' }])
    setCustom({ name: '', price: '', qty: '1' }); setStep('products')
  }
  const shareReceipt = async (whatsapp: boolean) => {
    if (!sale) return
    const text = receiptText(sale, storeName)
    if (whatsapp) {
      const phone = contactOf(customer?.contact).phone
      window.open(`https://wa.me/${phone ?? ''}?text=${encodeURIComponent(text)}`, '_blank'); return
    }
    if (navigator.share) { try { await navigator.share({ text }); return } catch (e: any) { if (e?.name === 'AbortError') return } }
    try { await navigator.clipboard.writeText(text); toast('Receipt copied', 'success') } catch { toast('Could not copy', 'error') }
  }

  const back = () => {
    if (step === 'customer' || step === 'done' || step === 'billsent') { if (step !== 'customer') reset(); onBack(); return }
    if (step === 'newcustomer') return setStep('customer')
    if (step === 'products') { setFind(''); return setStep('customer') }
    if (step === 'custom') return setStep('products')
    if (step === 'review') return setStep('products')
    if (step === 'pay') return setStep('review')
    if (step === 'usdc') return cancelUsdc()
  }
  const who = customer ? customer.name : 'Walk-in'
  const title = step === 'done' ? 'Sale recorded' : step === 'billsent' ? (customer ? 'Bill sent' : 'Bill link') : step === 'newcustomer' ? 'New customer' : step === 'custom' ? 'Add an item' : step === 'usdc' ? 'Pay with USDC' : model.sell

  const methodChips: { id: Method; label: string; icon: React.ElementType }[] = [
    { id: 'cash', label: 'Cash', icon: Banknote }, { id: 'card', label: 'Card', icon: CreditCard }, { id: 'usdc', label: 'USDC', icon: QrCode },
    { id: 'credit', label: 'Credit', icon: BookOpen }, { id: 'split', label: 'Split', icon: Split }, { id: 'bill', label: 'Bill · later', icon: FileText },
  ]

  const footer = step === 'newcustomer' ? <Primary busy={busy} disabled={!newCust.name.trim()} onClick={() => void addCustomer()}>Add and continue</Primary>
    : step === 'products' ? (
      <button type="button" disabled={!lines.length} onClick={() => setStep('review')}
        className="w-full h-14 rounded-2xl bg-brand text-white px-4 flex items-center gap-3 disabled:opacity-50">
        <span className="text-left flex-1"><span className="block text-[17px] font-extrabold tabular-nums">{usd(totals.subtotal)}</span>
          <span className="block text-[12px] opacity-85">{lines.length ? `${lines.length} item${lines.length === 1 ? '' : 's'} picked` : 'Pick items'}</span></span>
        <span className="h-9 px-4 rounded-full bg-white text-brand-text text-[14px] font-bold inline-flex items-center">Next <ChevronRight className="size-4" /></span>
      </button>
    )
    : step === 'custom' ? <Primary disabled={!custom.name.trim() || !(num(custom.price) > 0)} onClick={addCustom}>Add to sale</Primary>
    : step === 'review' ? <Primary disabled={!lines.length} onClick={() => setStep('pay')}>Take payment · {usd(due)}</Primary>
    : step === 'pay' ? (
      method === 'cash' ? <Primary busy={busy} busyText="Recording…" disabled={short > 0 && received > 0} onClick={take}>
          {received <= 0 ? `Exact cash ${usd(due)} received` : short > 0 ? `${usd(short)} still to pay` : change > 0 ? `Received · give ${usd(change)} change` : `Cash ${usd(due)} received`}</Primary>
      : method === 'card' ? <Primary busy={busy} busyText="Recording…" onClick={take}>Card payment {usd(due)} received</Primary>
      : method === 'usdc' ? <Primary busy={busy} busyText="Making the QR…" onClick={take}>Show QR for {usd(due)}</Primary>
      : method === 'credit' ? <Primary tone="credit" busy={busy} busyText="Recording…" disabled={!customer} onClick={take}>{customer ? `Put ${usd(due)} on credit` : 'Pick a customer first'}</Primary>
      : method === 'bill' ? <Primary busy={busy} busyText="Making the bill…" onClick={() => void sendBill()}>{customer ? `Send bill to ${customer.name}` : `Make bill link · ${usd(due)}`}</Primary>
      : <Primary busy={busy} busyText="Recording…" disabled={!!splitIssue} onClick={take}>{splitIssue ?? (splitT.usdc > 0 ? `Show QR for ${usd(splitT.usdc)}` : `Take ${usd(due)}`)}</Primary>
    )
    : step === 'usdc' ? <Primary tone="quiet" onClick={cancelUsdc}>Cancel</Primary>
    : step === 'done' || step === 'billsent' ? <div className="grid grid-cols-2 gap-2.5"><Primary tone="quiet" onClick={() => { reset(); onBack() }}>Done</Primary><Primary onClick={reset}>New sale</Primary></div>
    : undefined

  return (
    <BusinessScreen open={open} title={title} onBack={back} step={step === 'customer' ? '' : step} footer={footer}>
      {step !== 'done' && step !== 'usdc' && step !== 'billsent' && <Progress step={step} />}

      {step === 'customer' && (
        <div className="px-5 pb-6 flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={() => { setNewCust({ name: '', contact: '' }); setStep('newcustomer') }} className={`${card} p-4 text-left active:opacity-80`}>
              <UserPlus className="size-5 text-brand-text" /><p className="mt-2 text-[15px] font-bold">New customer</p><p className="text-[12px] text-text-muted">Name and phone</p>
            </button>
            <button type="button" onClick={() => { setCustomer(null); setFind(''); setStep('products') }} className={`${card} p-4 text-left active:opacity-80`}>
              <Footprints className="size-5 text-brand-text" /><p className="mt-2 text-[15px] font-bold">Walk-in</p><p className="text-[12px] text-text-muted">Sell without a name</p>
            </button>
          </div>
          {customers.length > 0 && (
            <>
              <div className="relative"><Search className="absolute left-4 top-1/2 -translate-y-1/2 size-4 text-text-muted" />
                <input className={`${input} pl-10`} value={find} placeholder="Search customers" aria-label="Search customers" onChange={e => setFind(e.target.value)} /></div>
              <p className="text-[13px] font-semibold text-text-secondary px-0.5">Customers · {customers.length}</p>
              <div className={`${card} overflow-hidden divide-y divide-border`}>
                {shownCustomers.map((c, i) => {
                  const b = ledgerBalance(entries, c.id)
                  return (
                    <button key={c.id} type="button" onClick={() => { setCustomer(c); setFind(''); setStep('products') }} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">
                      <span className="size-10 rounded-full inline-flex items-center justify-center font-extrabold shrink-0" style={tint(i)}>{(c.name.trim()[0] || '?').toUpperCase()}</span>
                      <span className="flex-1 min-w-0"><span className="block text-[15px] font-semibold truncate">{c.name}</span>
                        {c.contact && <span className="block text-[12px] text-text-muted truncate">{c.contact}</span>}</span>
                      {b > 0 && <span className="text-[12px] font-bold tabular-nums" style={{ color: RED }}>owes {usd(b)}</span>}
                      <ChevronRight className="size-4 text-text-muted shrink-0" />
                    </button>
                  )
                })}
                {shownCustomers.length === 0 && <p className="px-4 py-3 text-[13px] text-text-muted">No one called "{find.trim()}".</p>}
              </div>
            </>
          )}
        </div>
      )}

      {step === 'newcustomer' && (
        <div className="px-5 pb-6 flex flex-col gap-4">
          <div><span className={fieldLabel}>Name</span><input autoFocus className={input} value={newCust.name} maxLength={80} placeholder="Full name, e.g. John K, or their MeshPort name" aria-label="Name" onChange={e => setNewCust({ ...newCust, name: e.target.value })} /></div>
          <div><span className={fieldLabel}>WhatsApp or phone <span className="font-normal text-text-muted">(for receipts and reminders)</span></span>
            <input className={input} value={newCust.contact} maxLength={120} inputMode="tel" placeholder="With country code" aria-label="Phone" onChange={e => setNewCust({ ...newCust, contact: e.target.value })} /></div>
        </div>
      )}

      {step === 'products' && (
        <div className="px-5 pb-6 flex flex-col gap-3">
          <div className={`${card} px-4 py-2.5 flex items-center gap-3`}>
            <span className="size-8 rounded-full inline-flex items-center justify-center font-extrabold text-[13px]" style={tint(0)}>{customer ? (customer.name.trim()[0] || '?').toUpperCase() : <Footprints className="size-4" />}</span>
            <span className="flex-1 text-[14px] font-semibold truncate">{who}</span>
            <button type="button" onClick={() => setStep('customer')} className="text-[13px] font-bold text-brand-text">Change</button>
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1"><Search className="absolute left-4 top-1/2 -translate-y-1/2 size-4 text-text-muted" />
              <input className={`${input} pl-10`} value={find} placeholder={`Search ${model.catalogue.toLowerCase()}`} aria-label="Search products" onChange={e => setFind(e.target.value)} /></div>
            <button type="button" aria-label="Scan a barcode" onClick={() => setScan(true)} className="size-12 rounded-2xl border border-border bg-card inline-flex items-center justify-center shrink-0"><ScanBarcode className="size-5 text-brand-text" /></button>
          </div>
          {items.length === 0 ? (
            <Empty icon={<Plus className="size-5" />} title="No saved products yet" hint="Add an item below, or add products with stock in Products." />
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {shownItems.map((it, i) => {
                const q = qtyOf(it.id)
                return (
                  <div key={it.id} className={`${card} p-3 flex flex-col gap-2 ${q > 0 ? 'ring-2 ring-brand' : ''}`}>
                    <div className="flex items-start gap-2">
                      <ItemIcon item={it} i={i} size={36} />
                      <span className="min-w-0"><span className="block text-[14px] font-bold leading-tight line-clamp-2">{it.name}</span>
                        <span className="block text-[13px] font-extrabold tabular-nums text-text-primary">{usd(it.price)}<span className="font-medium text-text-muted">/{UNIT_LABEL[it.unit ?? 'pc']}</span></span></span>
                    </div>
                    <StockBadge item={it} />
                    {q > 0 ? <div className="flex justify-center"><Stepper qty={q} label={it.name} onChange={n => setQty(it, n)} /></div>
                      : <button type="button" onClick={() => addOne(it)} className="h-8 rounded-full border border-border bg-surface text-[13px] font-bold text-brand-text inline-flex items-center justify-center gap-1"><Plus className="size-3.5" /> Add</button>}
                  </div>
                )
              })}
            </div>
          )}
          {items.length > 0 && shownItems.length === 0 && <p className="text-[13px] text-text-muted px-0.5">No product called "{find.trim()}".</p>}
          <button type="button" onClick={() => setStep('custom')} className="h-11 rounded-2xl border border-dashed border-border text-[14px] font-semibold text-brand-text inline-flex items-center justify-center gap-1.5"><Plus className="size-4" /> Item not in the list</button>
        </div>
      )}

      {step === 'custom' && (
        <div className="px-5 pb-6 flex flex-col gap-4">
          <div><span className={fieldLabel}>Item</span><input autoFocus className={input} value={custom.name} maxLength={80} placeholder="e.g. Carry bag" aria-label="Item" onChange={e => setCustom({ ...custom, name: e.target.value })} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><span className={fieldLabel}>Price</span><MoneyField label="Price" value={custom.price} onChange={price => setCustom({ ...custom, price })} /></div>
            <div><span className={fieldLabel}>Quantity</span><input className={input} value={custom.qty} inputMode="decimal" aria-label="Quantity" onChange={e => setCustom({ ...custom, qty: decimalText(e.target.value, 3) })} /></div>
          </div>
        </div>
      )}

      {step === 'review' && (
        <div className="px-5 pb-6 flex flex-col gap-3">
          <div className={`${card} px-4 py-2.5 flex items-center gap-3`}>
            <span className="flex-1 text-[14px] font-semibold truncate">{who}</span>
            <button type="button" onClick={() => setStep('customer')} className="text-[13px] font-bold text-brand-text">Change</button>
          </div>
          <p className="text-[13px] font-semibold text-text-secondary px-0.5">Items · {lines.length}</p>
          <div className={`${card} overflow-hidden divide-y divide-border`}>
            {lines.map(l => (
              <div key={l.key} className="px-4 py-3 flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex-1 min-w-0 text-[15px] font-semibold truncate">{l.name}</span>
                  <span className="text-[15px] font-extrabold tabular-nums">{usd(cents(l.qty * l.price))}</span>
                  <button type="button" aria-label={`Remove ${l.name}`} onClick={() => editLine(l.key, { qty: 0 })} className="text-text-muted"><Trash2 className="size-4" /></button>
                </div>
                <div className="flex items-center gap-3">
                  <Stepper qty={l.qty} label={l.name} onChange={qty => editLine(l.key, { qty })} />
                  <span className="text-[12px] text-text-muted">{UNIT_LABEL[l.unit] ?? l.unit} ×</span>
                  <div className="w-28"><MoneyField label={`Price of ${l.name}`} value={String(l.price)} onChange={v => editLine(l.key, { price: num(v) })} /></div>
                </div>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setStep('products')} className="h-11 rounded-2xl border border-dashed border-border text-[14px] font-semibold text-brand-text inline-flex items-center justify-center gap-1.5"><Plus className="size-4" /> Add more items</button>
          {model.tables && (
            <div className={`${card} px-4 py-3.5 flex flex-col gap-2.5`}>
              <Chips<OrderType> size="sm" value={orderType} onPick={setOrderType} options={ORDER_TYPES} />
              {orderType === 'dine' && <input className={input} value={table} maxLength={12} placeholder="Table (optional)" aria-label="Table" onChange={e => setTable(e.target.value)} />}
              <div className="flex items-center justify-between gap-2"><span className="text-[14px] font-semibold">Tip</span>
                <Chips<'0' | '10' | '15' | '20'> size="sm" value={tipPct} onPick={setTipPct} options={[{ id: '0', label: 'None' }, { id: '10', label: '10%' }, { id: '15', label: '15%' }, { id: '20', label: '20%' }]} /></div>
            </div>
          )}
          <div className={`${card} px-4 py-3.5 flex flex-col gap-2.5`}>
            <div className="flex items-center justify-between"><span className="text-[14px] font-semibold">Discount</span>
              <Chips size="sm" value={discType} onPick={t => { setDiscType(t); setDiscValue('') }} options={[{ id: 'amount', label: '$' }, { id: 'percent', label: '%' }]} /></div>
            {discType === 'amount' ? <MoneyField label="Discount" value={discValue} onChange={setDiscValue} placeholder="How much off" />
              : <input className={input} value={discValue} inputMode="decimal" placeholder="Percent off" aria-label="Discount percent" onChange={e => setDiscValue(num(decimalText(e.target.value)) > 100 ? '100' : decimalText(e.target.value))} />}
          </div>
          <div className={`${card} px-4 py-3.5 flex flex-col gap-1.5`}>
            <div className="flex justify-between text-[14px] text-text-secondary"><span>Subtotal</span><span className="tabular-nums">{usd(base.subtotal)}</span></div>
            {totals.discount > 0 && <div className="flex justify-between text-[14px]" style={{ color: GREEN }}><span>Discount</span><span className="tabular-nums">−{usd(totals.discount)}</span></div>}
            {tip > 0 && <div className="flex justify-between text-[14px] text-text-secondary"><span>Tip · {tipPct}%</span><span className="tabular-nums">{usd(tip)}</span></div>}
            <div className="flex justify-between text-[18px] font-extrabold pt-1 border-t border-border"><span>Total</span><span className="tabular-nums">{usd(due)}</span></div>
          </div>
        </div>
      )}

      {step === 'pay' && (
        <div className="px-5 pb-6 flex flex-col gap-3">
          <div className={`${card} px-4 py-4 text-center`}>
            <p className="text-[13px] text-text-muted">Total · {who}</p>
            <p className="text-[34px] font-extrabold tabular-nums leading-tight">{usd(due)}</p>
            <p className="text-[12px] text-text-muted">{lines.length} item{lines.length === 1 ? '' : 's'}</p>
          </div>
          <p className="text-[13px] font-semibold text-text-secondary px-0.5">How did they pay?</p>
          <div className="grid grid-cols-3 gap-1.5">
            {methodChips.map(m => (
              <button key={m.id} type="button" onClick={() => setMethod(m.id)} aria-pressed={method === m.id}
                className={`h-14 rounded-2xl border flex flex-col items-center justify-center gap-1 text-[12px] font-bold ${method === m.id ? 'border-brand bg-brand/10 text-brand-text' : 'border-border bg-card text-text-secondary'}`}>
                <m.icon className="size-5" />{m.label}
              </button>
            ))}
          </div>

          {method === 'cash' && (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className={`${card} px-3 py-2.5`}><p className="text-[11px] font-semibold text-text-muted">BILL</p><p className="text-[17px] font-extrabold tabular-nums">{usd(due)}</p></div>
                <div className={`${card} px-3 py-2.5`}><p className="text-[11px] font-semibold text-text-muted">RECEIVED</p><p className="text-[17px] font-extrabold tabular-nums" style={{ color: GREEN }}>{usd(received)}</p></div>
                <div className={`${card} px-3 py-2.5`} style={short > 0 && received > 0 ? { borderColor: 'var(--danger)' } : change > 0 ? { borderColor: 'var(--warning, #b7791f)' } : undefined}>
                  <p className="text-[11px] font-semibold text-text-muted">{short > 0 && received > 0 ? 'STILL DUE' : 'CHANGE'}</p>
                  <p className="text-[17px] font-extrabold tabular-nums" style={{ color: short > 0 && received > 0 ? RED : undefined }}>{usd(short > 0 && received > 0 ? short : change)}</p></div>
              </div>
              {change > 0 && (
                <div className={`${card} px-4 py-3`}>
                  <p className="text-[12px] font-semibold text-text-muted mb-2">Give back</p>
                  <div className="flex flex-wrap gap-1.5">{changeBreakdown(change).map(d => (
                    <span key={d.cents} className="h-7 px-2.5 rounded-full text-[13px] font-bold inline-flex items-center" style={tint(d.cents >= 100 ? 3 : 0)}>{denomLabel(d.cents)} × {d.count}</span>
                  ))}</div>
                </div>
              )}
              <div className="flex items-center justify-between px-0.5"><span className="text-[13px] font-semibold text-text-secondary">Notes they gave</span>
                {(received > 0) && <button type="button" onClick={() => { setTapped({}); setTypedCash('') }} className="text-[13px] font-bold text-brand-text">Clear</button>}</div>
              <div className="grid grid-cols-4 gap-2">
                {[...NOTES].reverse().map(c => (
                  <button key={c} type="button" onClick={() => { setTypedCash(''); setTapped(t => ({ ...t, [c]: (t[c] ?? 0) + 1 })) }}
                    className="relative h-12 rounded-xl text-[15px] font-extrabold active:scale-95 transition-transform" style={tint(c >= 2000 ? 3 : c >= 500 ? 2 : 0)}>
                    {denomLabel(c)}{tapped[c] ? <span className="absolute -top-1.5 -right-1.5 size-5 rounded-full bg-danger text-white text-[11px] inline-flex items-center justify-center">{tapped[c]}</span> : null}
                  </button>
                ))}
              </div>
              <p className="text-[13px] font-semibold text-text-secondary px-0.5">Coins</p>
              <div className="grid grid-cols-4 gap-2">
                {COINS.map(c => (
                  <button key={c} type="button" onClick={() => { setTypedCash(''); setTapped(t => ({ ...t, [c]: (t[c] ?? 0) + 1 })) }}
                    className="relative h-11 rounded-full bg-surface border border-border text-[14px] font-bold active:scale-95 transition-transform">
                    {denomLabel(c)}{tapped[c] ? <span className="absolute -top-1.5 -right-1 size-5 rounded-full bg-danger text-white text-[11px] inline-flex items-center justify-center">{tapped[c]}</span> : null}
                  </button>
                ))}
              </div>
              <MoneyField label="Or type the cash received" value={typedCash} onChange={v => { setTapped({}); setTypedCash(v) }} placeholder="Or type the amount received" />
            </>
          )}

          {method === 'card' && <p className={`${card} px-4 py-3.5 text-[14px] text-text-secondary`}>Take {usd(due)} on your card machine, then tap below once it's approved.</p>}
          {method === 'usdc' && <p className={`${card} px-4 py-3.5 text-[14px] text-text-secondary`}>The customer scans a QR for exactly {usd(due)} with MeshPort or any wallet. The sale is recorded as soon as it's paid.</p>}
          {method === 'credit' && (customer ? (
            <div className={`${card} px-4 py-3.5 flex flex-col gap-1`}>
              <p className="text-[14px] font-semibold">{customer.name} pays later</p>
              <p className="text-[13px] text-text-muted">Owes now <b style={{ color: owed > 0 ? RED : undefined }}>{usd(owed)}</b> → after this sale <b style={{ color: RED }}>{usd(cents(owed + due))}</b></p>
            </div>
          ) : <p className={`${card} px-4 py-3.5 text-[14px] text-text-secondary`}>A walk-in can't buy on credit. <button type="button" className="font-bold text-brand-text" onClick={() => setStep('customer')}>Pick a customer</button></p>)}

          {method === 'bill' && (customer ? (
            <div className={`${card} px-4 py-3.5 flex flex-col gap-3`}>
              <p className="text-[14px] text-text-secondary">{customer.username
                ? <><b>{customer.name}</b> gets the bill in MeshPort and pays it in USDC.</>
                : <><b>{customer.name}</b> gets a pay link - any wallet, no app needed.</>}{tax ? ` ${tax.name} ${tax.rate}% is ${tax.inclusive ? 'included in the prices' : 'added to the total'}.` : ''}</p>
              <div><span className={fieldLabel}>Pay by <span className="font-normal text-text-muted">(optional - otherwise open for 7 days)</span></span>
                <input type="date" className={input} value={billDue} min={new Date().toLocaleDateString('en-CA')} aria-label="Pay by" onChange={e => setBillDue(e.target.value)} /></div>
              <p className="text-[12px] text-text-muted">Shows under Owes you on their page until it's paid. Stock isn't changed by a bill.</p>
            </div>
          ) : (
            <div className={`${card} px-4 py-3.5 flex flex-col gap-3`}>
              <p className="text-[14px] text-text-secondary">A bill link anyone can pay in USDC - share it by WhatsApp, message or email.{tax ? ` ${tax.name} ${tax.rate}% is ${tax.inclusive ? 'included in the prices' : 'added to the total'}.` : ''} <button type="button" className="font-bold text-brand-text" onClick={() => setStep('customer')}>Add a name</button></p>
              <div><span className={fieldLabel}>Pay by <span className="font-normal text-text-muted">(optional - otherwise open for 7 days)</span></span>
                <input type="date" className={input} value={billDue} min={new Date().toLocaleDateString('en-CA')} aria-label="Pay by" onChange={e => setBillDue(e.target.value)} /></div>
              <p className="text-[12px] text-text-muted">Track it in Payments → Orders until it's paid. Stock isn't changed by a bill.</p>
            </div>
          ))}

          {method === 'split' && (
            <div className={`${card} px-4 py-3.5 flex flex-col gap-2.5`}>
              <p className="text-[13px] text-text-muted">Type what came each way. <b>Rest</b> puts whatever is left on that line.</p>
              {TENDERS.map(t => (
                <div key={t.id} className="flex items-center gap-3">
                  <span className="w-16 text-[14px] font-semibold">{t.label}</span>
                  <div className="flex-1"><MoneyField label={`${t.label} part`} value={split[t.id]} onChange={v => setSplit(s => ({ ...s, [t.id]: v }))}
                    trailing={<button type="button" onClick={() => setSplit(s => ({ ...s, [t.id]: String(fillRest(splitT, t.id, due)[t.id] || '') }))}
                      className="h-8 px-3 rounded-full bg-brand/10 text-brand-text text-[12px] font-bold">Rest</button>} /></div>
                </div>
              ))}
              {tendersLeft(splitT, due) !== 0 && <p className="text-[13px] font-bold" style={{ color: RED }}>{tendersLeft(splitT, due) > 0 ? `Left: ${usd(tendersLeft(splitT, due))}` : `Over by ${usd(-tendersLeft(splitT, due))}`}</p>}
              {splitT.credit > 0 && customer && <p className="text-[12px] text-text-muted">{usd(splitT.credit)} goes into {customer.name}'s credit book.</p>}
            </div>
          )}
        </div>
      )}

      {step === 'usdc' && usdcCode && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-3 items-center">
          <QrCard dataUrl={qr} title={usd(pendingTenders?.usdc ?? due)} subtitle={storeName} paid={live?.status === 'paid'} />
          <Live view={live} />
          {pendingTenders && pendingTenders.usdc < due && <p className="text-[13px] text-text-muted text-center">The rest ({usd(cents(due - pendingTenders.usdc))}) is recorded with the USDC part.</p>}
          {busy && <p className="text-[13px] font-semibold text-brand-text">Recording the sale…</p>}
        </div>
      )}

      {step === 'done' && sale && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-3">
          <div className="flex flex-col items-center text-center gap-1 py-2">
            <CheckCircle2 className="size-14" style={{ color: GREEN }} />
            <p className="text-[20px] font-extrabold">Payment successful</p>
            <p className="text-[13px] text-text-muted">{usd(sale.total)} · {sale.customerName ?? 'Walk-in'}</p>
          </div>
          {sale.changeGiven > 0 && <p className="rounded-2xl px-4 py-2.5 text-center text-[14px] font-bold" style={tint(0)}>Give {usd(sale.changeGiven)} change</p>}
          {sale.paid.credit > 0 && <p className="rounded-2xl px-4 py-2.5 text-center text-[14px] font-bold" style={{ background: 'color-mix(in srgb, var(--danger) 12%, transparent)', color: RED }}>{usd(sale.paid.credit)} added to {sale.customerName}'s credit book</p>}
          <ReceiptView sale={sale} storeName={storeName} />
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={() => void shareReceipt(false)} className="h-11 rounded-2xl border border-border bg-card text-[14px] font-bold inline-flex items-center justify-center gap-1.5"><Share2 className="size-4" /> Share</button>
            <button type="button" onClick={() => void shareReceipt(true)} className="h-11 rounded-2xl border border-border bg-card text-[14px] font-bold inline-flex items-center justify-center gap-1.5"><MessageCircle className="size-4" style={{ color: GREEN }} /> WhatsApp</button>
          </div>
        </div>
      )}

      {step === 'billsent' && bill && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-3">
          <div className="flex flex-col items-center text-center gap-1 py-2">
            <CheckCircle2 className="size-14" style={{ color: GREEN }} />
            <p className="text-[20px] font-extrabold">{customer ? 'Bill sent' : 'Bill link ready'}</p>
            <p className="text-[13px] text-text-muted">{usd(bill.amount)} · {customer?.name ?? 'Anyone with the link'}{bill.dueDate ? ` · pay by ${new Date(bill.dueDate).toLocaleDateString('en-US', { day: 'numeric', month: 'short' })}` : ''}</p>
          </div>
          <p className={`${card} px-4 py-3 text-[13px] text-text-secondary`}>{customer ? `${customer.username ? 'It is in their MeshPort notifications. ' : ''}Send the pay link too` : 'Share the link with whoever pays'} - it's counted as a sale when it's paid.</p>
          <div className="grid grid-cols-2 gap-2.5">
            <button type="button" onClick={() => void shareBill(false)} className="h-11 rounded-2xl border border-border bg-card text-[14px] font-bold inline-flex items-center justify-center gap-1.5"><Share2 className="size-4" /> Share link</button>
            <button type="button" onClick={() => void shareBill(true)} className="h-11 rounded-2xl border border-border bg-card text-[14px] font-bold inline-flex items-center justify-center gap-1.5"><MessageCircle className="size-4" style={{ color: GREEN }} /> WhatsApp</button>
          </div>
        </div>
      )}

      <BarcodeScanner open={scan} items={items} onClose={() => setScan(false)} onAdd={addOne}
        onSaveNew={async (name, price, code) => { const it = await saveBarcodeItem(name, price, code); onItemsChanged(); return it }} />
    </BusinessScreen>
  )
}

/** A counter sale's receipt (also opened from Counter sales). */
export function ReceiptView({ sale, storeName }: { sale: Sale; storeName: string }) {
  return (
    <div className={`${card} overflow-hidden`}>
      <div className="px-4 py-3 text-center text-white" style={{ background: 'var(--brand)' }}>
        <p className="text-[16px] font-extrabold">{storeName}</p>
        <p className="text-[12px] opacity-85">Receipt #{sale.saleNo}{sale.status === 'voided' ? ' · VOIDED' : ''}</p>
      </div>
      <div className="px-4 py-3 flex flex-col gap-1.5 text-[13px]">
        <div className="flex justify-between text-text-muted"><span>{sale.customerName ?? 'Walk-in'}</span>
          <span>{new Date(sale.createdAt).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></div>
        <div className="border-t border-dashed border-border my-1" />
        {sale.items.map((i, n) => (
          <div key={n} className="flex justify-between gap-2"><span className="min-w-0 truncate">{i.name} <span className="text-text-muted">· {qtyText(i.qty, i.unit)} × {usd(i.price)}</span></span><span className="tabular-nums font-semibold">{usd(i.total)}</span></div>
        ))}
        <div className="border-t border-dashed border-border my-1" />
        {sale.discountAmount > 0 && <>
          <div className="flex justify-between text-text-muted"><span>Subtotal</span><span className="tabular-nums">{usd(sale.subtotal)}</span></div>
          <div className="flex justify-between" style={{ color: GREEN }}><span>Discount</span><span className="tabular-nums">−{usd(sale.discountAmount)}</span></div>
        </>}
        <div className="flex justify-between text-[16px] font-extrabold"><span>Total</span><span className="tabular-nums">{usd(sale.total)}</span></div>
        {TENDERS.filter(t => sale.paid[t.id] > 0).map(t => (
          <div key={t.id} className="flex justify-between text-text-muted"><span>{t.id === 'credit' ? 'On credit' : t.label}</span><span className="tabular-nums">{usd(sale.paid[t.id])}</span></div>
        ))}
        {sale.cashReceived != null && sale.changeGiven > 0 && (
          <div className="flex justify-between text-text-muted"><span>Cash received · change</span><span className="tabular-nums">{usd(sale.cashReceived)} · {usd(sale.changeGiven)}</span></div>
        )}
        <p className="text-center text-[12px] text-text-muted pt-2">Thank you, come again!</p>
      </div>
    </div>
  )
}
