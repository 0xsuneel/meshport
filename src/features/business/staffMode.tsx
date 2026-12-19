// Business → staff mode: what a cashier or manager sees on their own phone.
// They take payments that go straight to the business they work for
// (staff_create_request) and see its payments (staff_payments: cashiers
// today only, unless the owner sets 7 days, 30 days or all time). Managers also get the store's Requests (staff_intents) and a
// Statement (with staff_refunds). No balances, refunds, settlements or cash
// out - those stay with the owner. Pending invites are accepted here.
import { DesktopTwoColumn } from '@/components/layout/DesktopTwoColumn'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useBackLayer } from '@/lib/backLayers'
import { useUIStore } from '@/store'
import { chainLogoSrc } from '@/lib/chainLogos'
import { myMemberships, acceptInvite, declineInvite, cancelJoinRequest, staffCreateRequest, staffPayments, staffBusinessPayments, staffRefunds, type Membership } from '@/lib/businessTeam'
import type { MerchantRefund } from '@/lib/merchantRefunds'
import { ChevronRight, ClipboardList, FileText, QrCode, BadgeDollarSign, ReceiptText, ListChecks, Package, CalendarDays } from 'lucide-react'
import { myAuthUid, type MerchantPayment } from '@/lib/merchantPay'
import { RequestMaker, ShopQrScreen, ReceiveScreen, RequestsList, StatementBody } from './screens'
import { setDueDate } from '@/lib/businessBills'
import { listCounters, counterQrUrl, type Counter } from '@/lib/businessCounters'
import { StaffToday } from './staffPayUi'
import { StaffWork } from './staffWork'
import { useAuthStore } from '@/store'
import { logBusiness } from '@/lib/businessActivity'
import { StaffModeHeader, PaymentsView, BizHomeView, PaymentRow, Skeleton, BusinessScreen, useHubShift, type Payment } from './ui'
import { chainLabel } from './settlement'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { DESKTOP_QUERY, PUSH_OPEN_MS, PUSH_BACK_MS, PUSH_EASE_CSS, DESKTOP_FADE_KEYFRAMES, DESKTOP_FADE_MS } from '@/lib/motion'
import { DesktopHistoryPanel, DesktopHistoryEmpty } from '@/components/ui/DesktopHistoryPanel'
import { errorText } from '@/lib/errorText'
import { staffListItems, isLowStock, type SavedItem } from '@/lib/businessItems'
import { staffListBookings, upcomingToday, type Booking } from '@/lib/bookings'
import { useBusinessModel } from '@/lib/businessModels'
import { ProductsScreen } from './productsScreen'
import { BookingsScreen } from './bookingsScreen'

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const who = (p: MerchantPayment) => p.customerUsername ? `${p.customerUsername}.arc` : `${p.from.slice(0, 6)}…${p.from.slice(-4)}`

// Shops and payments as last seen, for the signed-in wallet only.
const staffSeen: { who: string; list: Membership[] | null; payments: Map<string, { raw: MerchantPayment[]; biz: MerchantPayment[] }> } = { who: '', list: null, payments: new Map() }
function staffSeenFor(wallet: string | null | undefined) {
  const who = (wallet ?? '').toLowerCase()
  if (staffSeen.who !== who) { staffSeen.who = who; staffSeen.list = null; staffSeen.payments = new Map() }
  return staffSeen
}

export function StaffModePage() {
  const toast = useUIStore(s => s.showToastMessage)
  const username = useAuthStore(s => s.username)
  // Shops and their payments as last seen: opening Work or a shop again draws
  // them at once and refreshes quietly (30 Nov: everything re-loaded and
  // jumped on every visit).
  const [list, setList] = useState<Membership[] | null>(() => staffSeenFor(useAuthStore.getState().walletAddress).list)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [raw, setRaw] = useState<MerchantPayment[]>([])
  // This shop's payments are in (or failed): until then placeholders, not "$0.00 / No payments yet".
  const [rawLoaded, setRawLoaded] = useState(false)
  // Paid to the business's username or address (not this store): shown so
  // the cashier can confirm it, never counted in this store's sales.
  const [bizWide, setBizWide] = useState<MerchantPayment[]>([])
  const [screen, setScreen] = useState<'qr' | 'receive' | 'payments' | 'requests' | 'statement' | 'stock' | 'bookings' | null>(null)
  // Roles (19 Dec): the business's products and stock, and the store's bookings.
  const [items, setItems] = useState<SavedItem[]>([])
  const [itemsLoaded, setItemsLoaded] = useState(false)
  const [bookings, setBookings] = useState<Booking[]>([])
  const model = useBusinessModel()
  const [me, setMe] = useState<string | null>(null)
  // The counters this staff member is added to (only theirs are visible to them).
  const [myCounters, setMyCounters] = useState<Counter[]>([])
  // Charge or Bill: each its own page, like the owner's.
  const [collect, setCollect] = useState<'charge' | 'bill'>('charge')
  useEffect(() => { void myAuthUid().then(setMe) }, [])
  const [refunds, setRefunds] = useState<MerchantRefund[]>([])
  const isDesktop = useMediaQuery(DESKTOP_QUERY)
  // The status bar's teal comes from the address (/business, lib/statusBarTint).

  const load = () => {
    if (import.meta.env.VITE_E2E === '1') {
      try {
        const role = localStorage.getItem('meshport_e2e_staff')
        if (role === 'cashier' || role === 'manager') {
          setList([{ id: 'e2e', role, status: localStorage.getItem('meshport_e2e_staff_status') === 'invited' ? 'invited' : 'active', ownerName: 'Sharma General Store', storeName: null, ownerAuthUid: 'o', ownerUsername: 'shop', storeId: null, storePublicName: null } as unknown as Membership])
          return Promise.resolve()
        }
      } catch { /* storage off */ }
    }
    return myMemberships().then(l => { staffSeen.list = l; setList(l) }).catch(() => setList(cur => cur ?? []))
  }
  useEffect(() => { void load() }, [])
  const active = list?.find(m => m.id === activeId && m.status === 'active') ?? null
  // Only the counters of the business being worked in (staff at two
  // businesses would otherwise get the other shop's counter).
  const reloadItems = () => { if (active) staffListItems(active.ownerAuthUid).then(setItems).catch(() => setItems([])).finally(() => setItemsLoaded(true)) }
  useEffect(() => {
    if (!active) { setItems([]); setBookings([]); return }
    reloadItems()
    const f = new Date(); f.setHours(0, 0, 0, 0); const t = new Date(f); t.setDate(t.getDate() + 7)
    staffListBookings(active.ownerAuthUid, f, t).then(setBookings).catch(() => setBookings([]))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- when the business changes
  }, [active?.id])
  useEffect(() => {
    if (!active) { setMyCounters([]); return }
    listCounters(active.ownerAuthUid).then(setMyCounters).catch(() => setMyCounters([]))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [active?.id])
  useEffect(() => {
    if (!active) return
    const owner = active.ownerAuthUid
    const was = staffSeen.payments.get(owner)
    if (was) { setRaw(was.raw); setBizWide(was.biz); setRawLoaded(true) } else setRawLoaded(false)
    const get = () => {
      void staffPayments(owner).then(r => { setRaw(r); staffSeen.payments.set(owner, { raw: r, biz: staffSeen.payments.get(owner)?.biz ?? [] }) }).catch(() => {}).finally(() => setRawLoaded(true))
      void staffBusinessPayments(owner).then(b => { setBizWide(b); const cur = staffSeen.payments.get(owner); if (cur) cur.biz = b }).catch(() => setBizWide(cur => cur))
    }
    void get()
    const t = setInterval(get, 15_000)
    return () => clearInterval(t)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [active?.id])

  const payments: Payment[] = useMemo(() => {
    const mine = new Set(raw.map(p => p.id))
    const row = (p: MerchantPayment, order?: string): Payment => ({ id: p.id, from: who(p), amount: money(p.amount), chainLabel: chainLabel(p.chain),
      chainLogo: chainLogoSrc(p.chain), time: p.createdAt, late: !!p.late, blocked: !!p.screenFlag, status: 'received' as const, ...(order ? { order } : {}) })
    const business = bizWide.filter(p => !mine.has(p.id)).map(p => row(p, `Paid to ${active?.ownerName ?? 'the business'} (business)`))
    return [...raw.map(p => row(p)), ...business].sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
  }, [raw, bizWide, active?.ownerName])
  const today = raw.filter(p => new Date(p.createdAt).toDateString() === new Date().toDateString())
  const total = today.reduce((s, p) => s + p.amount, 0)
  // Like the owner's hub: the home (and the bottom tab bar) parallaxes left
  // under a Business screen pushed over it (phone only).
  const homeShift = useHubShift(!isDesktop && !!active && !!screen)
  // Start work opens the shop over the Work page like any page: it slides in
  // (desktop: a quick fade), Exit and the phone's Back slide it out to Work
  // (29 Nov - Back used to leave staff mode for Home, skipping Work).
  const shopRef = useRef<HTMLDivElement>(null)
  const leaving = useRef(false)
  useLayoutEffect(() => {
    const el = shopRef.current
    if (!active || !el) return
    leaving.current = false
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    if (isDesktop) el.animate(DESKTOP_FADE_KEYFRAMES, { duration: DESKTOP_FADE_MS, easing: PUSH_EASE_CSS })
    else el.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }], { duration: PUSH_OPEN_MS, easing: PUSH_EASE_CSS })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- when a shop opens
  }, [active?.id])
  const exitShop = () => {
    const el = shopRef.current
    if (leaving.current) return
    leaving.current = true
    const done = () => { setScreen(null); setActiveId(null) }
    if (!el || isDesktop || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { done(); return }
    const a = el.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], { duration: PUSH_BACK_MS, easing: PUSH_EASE_CSS, fill: 'forwards' })
    a.onfinish = done
  }
  // Phone / browser Back in the shop: back to Work (a screen opened in the
  // shop - QR, Charge, Payments - takes its own Back first).
  useBackLayer(!!active, exitShop)

  // The Work page's shape while memberships load: title, then a shop card.
  if (!list) return (
    <div role="status" className="relative h-full bg-bg overflow-hidden" aria-busy="true" aria-label="Loading">
      {!isDesktop && <div aria-hidden className="absolute left-0 right-0 top-0 pointer-events-none" style={{ height: 'calc(var(--safe-top) + 235px)', background: 'var(--home-band)' }} />}
      <div className={`relative ${isDesktop ? 'px-10' : 'px-5'}`} style={{ paddingTop: isDesktop ? 20 : 'calc(var(--safe-top) + 20px)' }}>
      <h1 className={`text-[24px] font-bold ${isDesktop ? 'text-text-primary' : 'text-white'}`}>Work</h1>
      <p className="text-[13px] mt-0.5" style={{ color: isDesktop ? 'var(--text-secondary)' : 'var(--home-band-sub)' }}>Shops you work at</p>
      <div className={`mt-4 rounded-[22px] bg-card border border-border p-4 flex flex-col gap-3 ${isDesktop ? 'max-w-[480px]' : ''}`}>
        {/* The real card's shape: header, Today / Your pay / Last paid, You can, Start work. */}
        <div className="flex items-center gap-3"><Skeleton className="size-[52px] rounded-2xl" /><span className="flex-1 flex flex-col gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-24" /></span></div>
        <Skeleton className="h-10 w-full rounded-[14px]" />
        <Skeleton className="h-10 w-full rounded-[14px] -mt-1" />
        <Skeleton className="h-10 w-full rounded-[14px] -mt-1" />
        <span className="pt-3 border-t border-border flex flex-col gap-2.5"><Skeleton className="h-3 w-16" /><span className="grid grid-cols-2 gap-2"><Skeleton className="h-7 w-full" /><Skeleton className="h-7 w-full" /><Skeleton className="h-7 w-full" /><Skeleton className="h-7 w-full" /></span></span>
        <Skeleton className="h-[50px] w-full rounded-2xl" />
      </div>
      </div>
    </div>
  )

  // The Work page stays under an open shop, so the shop slides in over it and
  // Exit / Back slide it away to show Work again (no blank screen between).
  const work = (
    <StaffWork list={list} username={username} isDesktop={isDesktop}
      onStart={m => setActiveId(m.id)}
      onAccept={async m => {
        try { await acceptInvite(m.id); toast(`You joined ${m.ownerName}`, 'success'); await load() }
        catch (e) { toast(errorText(e, 'Could not accept'), 'error') }
      }}
      onDecline={async m => {
        try {
          if (m.status === 'requested') { await cancelJoinRequest(m.id); toast(`Request to ${m.ownerName} cancelled`, 'success') }
          else { await declineInvite(m.id); toast(`Invite from ${m.ownerName} declined`, 'success') }
          await load()
        }
        catch (e) { toast(errorText(e, 'Could not decline'), 'error') }
      }} />
  )
  if (!active) return work

  const manager = active.role === 'manager'
  const myCounter = myCounters.find(c => !active.storeId || !c.storeId || c.storeId === active.storeId) ?? null
  const back = () => setScreen(null)
  const openStatement = () => { setScreen('statement'); void staffRefunds(active.ownerAuthUid).then(setRefunds).catch(() => setRefunds([])) }
  const where = active.storeName ? `${active.ownerName} · ${active.storeName}` : active.ownerName
  const row = (icon: React.ReactNode, label: string, hint: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-card">
      <span className="size-9 rounded-xl flex items-center justify-center bg-brand/10 text-brand-text shrink-0">{icon}</span>
      <span className="flex-1 min-w-0"><span className="block text-sm font-semibold text-text-primary">{label}</span><span className="block text-xs text-text-muted truncate">{hint}</span></span>
      <ChevronRight className="size-4 text-text-muted shrink-0" />
    </button>
  )
  // Desktop: the owner's Business layout (the shared DesktopTwoColumn) - this
  // column, today's payments on the right; its screens open inside the column
  // (a stage: PushLayer is absolute).
  return (
    <div className="relative h-full">
    {!isDesktop && <div aria-hidden className="absolute inset-0 pointer-events-none">{work}</div>}
    <div ref={shopRef} className={`h-full bg-bg ${isDesktop ? '' : 'absolute inset-0'}`} style={isDesktop ? undefined : { boxShadow: '-10px 0 28px rgba(0,0,0,0.18)' }}>
    <DesktopTwoColumn isDesktop={isDesktop} stage className="bg-bg"
      phoneMainClassName="flex flex-col h-full min-h-0 bg-bg"
      main={<>
      <div className="flex-1 min-h-0 flex flex-col" style={homeShift}>
      {/* The business look (27 Nov): the owner's Home, limited by role - the
          store on the teal band, today's sales, the ways to get paid
          (cashier: QR, Charge, Payments; manager: Bill too) and the latest
          payments. No balances, settling or cash out: those are the owner's. */}
      <div className="flex-1 overflow-y-auto relative" style={{ paddingBottom: isDesktop ? 24 : 'calc(var(--safe-bottom) + 96px)' }}>
        {!isDesktop && <div aria-hidden className="absolute left-0 right-0 top-0 pointer-events-none" style={{ height: 'calc(var(--safe-top) + 235px)', background: 'var(--home-band)' }} />}
        <div className="relative" style={{ paddingTop: isDesktop ? 0 : 'var(--safe-top)' }}>
          <StaffModeHeader onBand={!isDesktop} store={active.storeName ? `${active.ownerName} · ${active.storeName}` : active.ownerName} role={active.role} onExit={exitShop} />
        </div>
        {/* Mark present, check out, half day, overtime, My pay (29 Nov). */}
        <div className="relative mb-3"><StaffToday owner={active.ownerAuthUid} counterName={myCounter?.name ?? null} /></div>
        <BizHomeView loading={!rawLoaded} periodLabel="Today" total={money(total)}
          stats={{ count: today.length, average: money(today.length ? total / today.length : 0), openOrders: null }}
          third={{ value: new Set(today.map(who)).size, label: 'Customers' }}
          hideMoney attention={[]}
          quick={[
            { id: 'qr', icon: QrCode, label: 'Show QR', tint: 'mint', onClick: () => setScreen('qr') },
            { id: 'charge', icon: BadgeDollarSign, label: 'Charge', tint: 'butter', onClick: () => { setCollect('charge'); setScreen('receive') } },
            ...(manager ? [{ id: 'bill', icon: ReceiptText, label: 'Bill', tint: 'peach', onClick: () => { setCollect('bill'); setScreen('receive') } }] : []),
            { id: 'payments', icon: ListChecks, label: 'Payments', tint: manager ? 'mint' : 'peach', onClick: () => setScreen('payments') },
          ]}
          recent={payments.slice(0, 5)} onSeeAll={() => setScreen('payments')} onPayment={() => {}} hideRecent={isDesktop}
          emptyHint="Show the QR at the counter to take the first payment" />
        {/* Everyone: stock (managers take deliveries and count) and the store's bookings. */}
        {(items.length > 0 || bookings.length > 0) && (
          <div className="mx-5 mt-1 mb-3 rounded-[20px] bg-card border border-card-border overflow-hidden divide-y divide-border">
            {items.length > 0 && row(<Package className="size-[18px]" />, 'Stock', `${items.filter(isLowStock).length ? `${items.filter(isLowStock).length} low · ` : ''}${manager ? 'deliveries and counts' : 'what is in stock'}`, () => setScreen('stock'))}
            {bookings.length > 0 && row(<CalendarDays className="size-[18px]" />, 'Bookings', `${upcomingToday(bookings).length} left today`, () => setScreen('bookings'))}
          </div>
        )}
        {/* Managers: the store's requests and its statement. */}
        {manager && (
          <div className="mx-5 mt-1 rounded-[20px] bg-card border border-card-border overflow-hidden divide-y divide-border">
            {row(<ClipboardList className="size-[18px]" />, 'Requests', 'Requests and bills · share, cancel your own', () => setScreen('requests'))}
            {row(<FileText className="size-[18px]" />, 'Statement', 'CSV or PDF of the store\'s payments', openStatement)}
          </div>
        )}
      </div>
      </div>
      {manager && (
        <>
          <BusinessScreen open={screen === 'requests'} title="Requests" onBack={back}>
            <RequestsList active={screen === 'requests'} storeName={where} staff={{ owner: active.ownerAuthUid, me }} />
          </BusinessScreen>
          <BusinessScreen open={screen === 'statement'} title="Statement" onBack={back}>
            <StatementBody storeName={where} handle={`${active.ownerUsername}.arc`} payments={raw} refunds={refunds}
              settled={[]} waiting={0} loading={!rawLoaded} staff />
          </BusinessScreen>
        </>
      )}
      <RequestMaker.Provider value={{
        create: async p => {
          const i = await staffCreateRequest(active.ownerAuthUid, { ...p, storeId: p.storeId ?? active.storeId })
          // A manager's bill can carry a due date (set right after it's made).
          if (p.dueDate) { await setDueDate(i.id, p.dueDate).catch(() => toast('Bill made, but the due date was not saved', 'error')); return { ...i, dueDate: p.dueDate } }
          return i
        },
        storeId: active.storeId, canBill: manager, savedItems: false,
        // Staff actions go into the owner's activity log.
        log: (action, x) => { void logBusiness(action, { ...x, owner: active.ownerAuthUid }) },
      }}>
        <ShopQrScreen open={screen === 'qr'} onBack={back} storeName={active.ownerName} outlet={active.storePublicName} handle={`${active.ownerUsername}.arc`} payTo={active.ownerUsername}
          // Staff at a counter show that counter's QR (its payments name the counter).
          {...(myCounter ? { url: counterQrUrl(window.location.origin, active.ownerUsername, myCounter), place: { label: 'Counter', value: myCounter.name } } : {})} />
        <ReceiveScreen key={collect} only={collect} open={screen === 'receive'} onBack={back} storeName={active.ownerName} />
      </RequestMaker.Provider>
      <ProductsScreen open={screen === 'stock'} onBack={back} items={items} loading={!itemsLoaded} onChanged={reloadItems} staff={{ owner: active.ownerAuthUid, manager }} />
      <BookingsScreen open={screen === 'bookings'} onBack={() => { back(); const f = new Date(); f.setHours(0, 0, 0, 0); const t = new Date(f); t.setDate(t.getDate() + 7); staffListBookings(active.ownerAuthUid, f, t).then(setBookings).catch(() => {}) }}
        model={model} items={items} customers={[]} storeId={active.storeId} staff={{ owner: active.ownerAuthUid }}
        onCharge={() => { setCollect('charge'); setScreen('receive') }} />
      {/* Same page push and header as every other Business screen. */}
      <BusinessScreen open={screen === 'payments'} title="Payments" onBack={back}>
        <PaymentsView loading={!rawLoaded} payments={payments} onPayment={() => {}} />
      </BusinessScreen>
      </>}
      side={
        <DesktopHistoryPanel title="Recent payments" onViewAll={payments.length ? () => setScreen('payments') : undefined}>
          {!rawLoaded ? <div className="flex flex-col gap-2.5 p-3.5">{[0, 1, 2, 3].map(i => <Skeleton key={i} className="h-11 w-full" />)}</div>
            : payments.length === 0 ? <DesktopHistoryEmpty label="No payments yet - show your QR at the counter to get paid" />
            : <div className="divide-y divide-border">{payments.slice(0, 30).map(p => <PaymentRow key={p.id} payment={p} onClick={() => {}} />)}</div>}
        </DesktopHistoryPanel>
      } />
    </div>
    </div>
  )
}
