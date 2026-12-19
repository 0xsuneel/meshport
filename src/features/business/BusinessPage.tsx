// Business tab (business accounts; replaces Rewards in the bottom bar).
// Self-contained: every action opens a Business screen (./screens), nothing
// sends the merchant to another page.
//
//   Overview     today's money, Show QR / Charge, ways to get paid, recent
//                payments, business tools
//   Payments     every merchant payment, by day, with where the money is now
//   Settlements  USDC waiting on other chains and Settle (./settlement: CCTP +
//                claims, MeshPort pays the gas), live progress and history
//
// The UI kit in ./ui was designed with Arc Studio.
import { ReviewsScreen, OffersScreen } from './shopScreens'
import { useUserAvatars } from '@/lib/userAvatars'
import { useLatched } from '@/hooks/useLatched'
import { DesktopTwoColumn } from '@/components/layout/DesktopTwoColumn'
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { countryFlag, countryName, savedCountry } from '@/lib/country'
import { openCountryPicker } from '@/components/CountryPrompt'
import { SalesTrendCard, DesktopTiles, PaymentMixCard, NeedsAttentionCard, SidePlaceholder, trendBars, trendPeak, paymentMix, type TrendRange } from './ui/BizDesktopPanels'
import { useLocation, useNavigate } from 'react-router-dom'
import { DESKTOP_QUERY } from '@/lib/motion'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useBackLayer } from '@/lib/backLayers'
import { useBizTerms, setActiveStoreCategory } from '@/lib/businessCategories'
import { getUserByUsername, getOrCreateConversation } from '@/lib/supabase'
import { ArrowLeft } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { useArcAssets } from './useArcAssets'
import { QrCode, BadgeDollarSign, ReceiptText, Link2, Store as StoreIcon, Users, BarChart2, Banknote, Send, ArrowLeftRight, Undo2, ScanLine, UserRound, ChevronRight, X, BadgeCheck, Globe, ShoppingCart, Package, Star, UtensilsCrossed, Scissors, FileText, BedDouble, Repeat, CalendarCheck, CalendarDays } from 'lucide-react'
import { Avatar } from '@/components/ui/Avatar'
import { ActionSheet } from '@/components/ui/ActionSheet'
import type { PaymentVia } from './ui/types'
import { getBusinessAlerts, saveBusinessAlerts, saveDailyGoal, alertsSummary, hourLabel, WEEKDAYS, DEFAULT_ALERTS, type BusinessAlerts } from '@/lib/businessAlerts'
import { lastCashOutAt, receivedSince, type CashOutLike } from './sinceCashOut'
import { listCashOuts } from '@/lib/businessCashOut'
import { useAuthStore, useWalletStore, useNotificationStore, useChatUnreadStore } from '@/store'
import { useMerchant, useBusinessTab } from '@/lib/merchant'
import { explorerTxUrl } from '@/lib/chainExplorers'
import { chainLogoSrc } from '@/lib/chainLogos'
import { listMyPayments, listMyIntents, isAskedOrder, listChainReceipts, subscribeMerchantPayments, subscribeChainReceipts, createPaymentRequest, displayOrderNumber, orderTitle, listFeeReturns, smallUsd, type MerchantPayment, type MerchantIntent } from '@/lib/merchantPay'
import { listStores, listStaff, activeStoreId, setActiveStoreId, type Store, type StaffMember } from '@/lib/businessTeam'
import { listCounters, listPayLinks, type Counter, type PayLink } from '@/lib/businessCounters'
import { CountersScreen, PayLinksScreen } from './countersLinks'
import { CheckQrScreen, LimitsScreen } from './creditStaff'
import { ledgerOwedTotal } from './ledgerPanel'
import { ProductsScreen } from './productsScreen'
import { CloseDayScreen } from './closeDayScreen'
import { BookingsScreen } from './bookingsScreen'
import { PlansScreen } from './plansScreen'
import { listBookings, upcomingToday, type Booking } from '@/lib/bookings'
import { listPlanMembers, dueMembers, type PlanMember } from '@/lib/plans'
import { SetupChecklist } from './setupChecklist'
import { useBusinessModel, type BusinessModel } from '@/lib/businessModels'
import { CheckoutScreen } from './checkoutScreen'
import { CounterSalesScreen, SalesReportCard } from './counterSalesScreen'
import { listItems, isLowStock, type SavedItem } from '@/lib/businessItems'
import { listSales, offChainSales, type Sale } from '@/lib/counterSales'
import { AttendanceScreen } from './staffPayUi'
import { listLedger, listAttendance, autosaveCustomers, type LedgerCustomer, type LedgerEntry, type Shift } from '@/lib/businessLedger'
import { getShopLimits } from '@/lib/shop'
import { StorePicker } from '@/features/merchant/StorePicker'
import { useVoiceAlerts, setVoiceAlerts, speakPayment, spokenLine, MIN_AMOUNTS } from '@/lib/voiceAlerts'
import { useSettlement, useSettlementHistory, useSettlementRecords, chainLabel, claimStage, unlockSigner } from './settlement'
import { watchSettlement, type Settlement } from '@/lib/settlements'
import { recoverSettlementLeg } from '@/lib/settlementRecovery'
import { legRows, needsAttention } from './settlementRows'
import { settlementDetail, settlementRecordDetail } from './settlementDetail'
import { TxDetailPage } from '@/components/ui/TxDetailPage'
import { listMyRefunds, subscribeMyRefunds, refundPayment, unrecordedRefund, REFUND_SENT_SAVING, chainUsdcBalance, checkRefundableSender, canRefundFromArc, quoteArcRefund, arcRefundDelivery, type ArcRefundQuote, type SenderCheck, REFUND_REASONS, type MerchantRefund, type RefundRoute } from '@/lib/merchantRefunds'
import { mergeSales } from '@/lib/businessSales'
import { groupRefunds, refundedSum, remainingAfter, isFullyRefunded, canRefundMore, netPayments, MIN_REFUND } from '@/lib/refundTotals'
import { makePeriod, inPeriod, inPrevious, periodTrend, savedPeriod, savePeriod, type PeriodId } from './period'
import { getDirectToArc, setDirectToArc } from '@/lib/shop'
import { PaymentSettingsScreen } from './paymentSettings'
import { TeamScreen } from './teamScreens'
import { CashOutScreen } from './cashOutScreen'
import { PayoutsScreen } from './payoutsScreen'
import { ToolsScreen, type ToolId } from './toolsScreen'
import { StaffModePage } from './staffMode'
import { ActivityScreen } from './activityScreen'
const PaidOutView = lazy(() => import('./paidOutView'))
import { readArcBalanceOrThrow, notifyExternalBalanceChanged } from '@/blockchain/BlockchainManager'
import { refreshBalancesAfterTx, isLaggingRead } from '@/lib/balanceRefresh'
import { lastRead, shownBalanceNotice, storedGoal, rememberGoal } from './lastRead'
import { useUIStore } from '@/store'
import { PinSheet } from '@/components/ui/PinSheet'
import { DesktopHistoryPanel, DesktopHistoryEmpty, DesktopHistorySkeleton } from '@/components/ui/DesktopHistoryPanel'
import { CustomersScreen } from './customersScreen'
import { RequestMaker, ShopQrScreen, ReceiveScreen, RequestsList, ReportsScreen, ProfileScreen, ReceiptScreen, HelpScreen } from './screens'
import {
  BusinessHeader, SetupBanner, BizHomeView, BizBalanceView, BizPaymentsView, paymentsDateParam, SummarySheet, LockedHubView, PaymentsView, PaymentDetailSheet, PaymentRow,
  SettlementsView, SettleProgressSheet, VoiceSheet, RefundSheet, TrendChip,
  DateRangeSheet, PeriodSheet, ArcBalanceCard, ScreenLevel, PushLayer, useHubShift,
  type BusinessTab, type Payment, type VerificationStatus, type SettleProgressRow,
  GoalSheet, goalSuggestions,
} from './ui'
import { errorText } from '@/lib/errorText'
import { markBalanceRead, useStaleBalanceLabel } from '@/lib/balanceFreshness'
import { appLocale } from '@/lib/appLocale'
import { BUSINESS_ROWS_CAP } from '@/lib/pageAll'

type ScreenId = 'checkout' | 'products' | 'closeday' | 'bookings' | 'plans' | 'counter' | 'reviews' | 'offers' | 'qr' | 'receive' | 'customers' | 'reports' | 'profile' | 'receipt' | 'help' | 'cashout' | 'team' | 'payouts' | 'tools' | 'activity' | 'counters' | 'links' | 'checkqr' | 'attendance' | 'limits' | 'appsettings' | 'paysettings'
/** Screens a link (?screen=) can open - all but a payment's receipt. */
const LINKABLE: ScreenId[] = ['checkout', 'products', 'closeday', 'bookings', 'plans', 'counter', 'reviews', 'offers', 'qr', 'receive', 'customers', 'reports', 'profile', 'help', 'cashout', 'team', 'payouts', 'tools', 'activity', 'counters', 'links', 'checkqr', 'attendance', 'limits', 'appsettings', 'paysettings']
const linkedScreenOf = (q: URLSearchParams): ScreenId | null => {
  const v = q.get('screen') as ScreenId | null
  return v && LINKABLE.includes(v) ? v : null
}

const trimZeros = (s: string) => s.includes('.') ? s.replace(/\.?0+$/, '') : s
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
/** The Reports store picker's whole-business choice. */
const ALL_STORES = '__all_stores'
const who = (p: MerchantPayment) => p.method === 'own_transfer' ? 'Your transfer'
  : p.customerUsername ? `${p.customerUsername}.arc`
  : /^0x0{40}$/i.test(p.from) ? 'A bridge' : `${p.from.slice(0, 6)}…${p.from.slice(-4)}`
const inWords = (ms: number) => {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

// What the Business tab last showed, per wallet: reopening the tab shows it at
// once and refreshes quietly, instead of a loading skeleton every visit while
// payments, orders, stores and refunds load again.
const bizCache = new Map<string, { raw: MerchantPayment[]; intents: MerchantIntent[] | null; stores: Store[]; refunds: MerchantRefund[] }>()
// The owner's cash outs as last read, per login (Balance's "Since last cash out").
const seenCashOuts = lastRead<CashOutLike[]>()
// The business's alert settings and daily goal as last read, per wallet.
const seenAlerts = lastRead<BusinessAlerts>()

/** Business accounts get their Business tab; staff of a business get staff mode. */
export type BusinessRoot = 'home' | 'payments' | 'balance' | 'customers' | 'account'
// Screens a business that isn't approved yet can still open.
const LOCKED_OPEN = new Set<ScreenId>(['profile', 'help', 'appsettings'])
const ROOT_SCREEN: Partial<Record<BusinessRoot, ScreenId>> = { customers: 'customers', account: 'tools' }

/** Manage orders / money: a pushed page - or, on the Payments tab, the page itself. */
function SubLayer({ root, open, covered, children }: { root: boolean; open: boolean; covered: boolean; children: ReactNode }) {
  if (root) return <div className="absolute inset-0 flex flex-col items-center bg-bg" style={{ zIndex: 1 }}>{children}</div>
  return <PushLayer open={open} covered={covered} zIndex={40}>{children}</PushLayer>
}

/** The business's ID for support and the bank: from its application. */
const businessIdOf = (applicationId: string) => `MB-${applicationId.replace(/-/g, '').slice(0, 10).toUpperCase()}`

// Which page the Business tab chose, per wallet. The account check refreshes
// in the background; while it does, the page already on screen stays - it
// used to be swapped for a blank and built again, so staff mode re-loaded,
// jumped and dropped an open shop (30 Nov screen recording).
const chosenPage = new Map<string, 'owner' | 'staff'>()

// Two-way switches (Received / Paid out, Orders / Payments): the personal
// Home's Quick Actions / Updates look - the chosen one a white pill with teal
// text and a soft shadow, so which one is on is plain to see.
const SEG_BOX: React.CSSProperties = { background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)' }
const segBtn = (on: boolean): React.CSSProperties => ({
  background: on ? 'var(--surface)' : 'transparent', color: on ? 'var(--brand-text)' : 'var(--text-secondary)',
  boxShadow: on ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
})

export function BusinessPage({ root = 'home' }: { root?: BusinessRoot } = {}) {
  const business = useBusinessTab()
  const { loaded } = useMerchant()
  const wallet = (useAuthStore(s => s.walletAddress) ?? '').toLowerCase()
  if (business) chosenPage.set(wallet, 'owner')
  else if (loaded) chosenPage.set(wallet, 'staff')
  const chosen = chosenPage.get(wallet)
  // Wait for the account type before the first choice (no flash of staff mode).
  if (!chosen) return <div className="h-full bg-bg" />
  return chosen === 'owner' ? <OwnerBusinessPage root={root} /> : <StaffModePage />
}

function OwnerBusinessPage({ root }: { root: BusinessRoot }) {
  const unreadCount = useNotificationStore(s => s.unreadCount)
  const chatsUnread = useChatUnreadStore(s => s.unreadChats)
  // Phone Home: the status bar's teal comes from the address (/business,
  // lib/statusBarTint, 29 Nov) - set the moment you leave or come back.

  // This tab's own screen (Collect, Customers, Account): the bottom of the
  // stack, shown as the page itself - never closed, no back arrow.
  const rootScreen = ROOT_SCREEN[root] ?? null
  const location = useLocation()
  const query = new URLSearchParams(location.search)
  const { isMerchant, status, application, storeName: accountStoreName } = useMerchant()
  const walletAddress = useAuthStore(s => s.walletAddress)
  const username = useAuthStore(s => s.username)
  const userAvatar = useAuthStore(s => s.user?.avatar ?? null)
  const voice = useVoiceAlerts()

  const [tab, setTab] = useState<BusinessTab>(() => {
    if (root === 'payments') return 'payments'
    if (query.get('claim')) return 'settlements'
    const t = (location.state as { btab?: BusinessTab } | null)?.btab ?? query.get('tab')
    return t === 'payments' || t === 'settlements' ? t : 'overview'
  })

  const toast = useUIStore(s => s.showToastMessage)
  const navigate = useNavigate()
  const myUserId = useAuthStore(s => s.user?.id)
  const openChat = async (customer: string) => {
    try {
      const other = await getUserByUsername(customer)
      if (!other || !myUserId) throw new Error('Could not find this customer')
      const { id, error } = await getOrCreateConversation(myUserId, other.id)
      if (error || !id) throw new Error('Could not open the chat')
      const { cacheOtherUser } = await import('@/features/chat/ChatPage')
      cacheOtherUser(id, other)
      navigate(`/chat/${id}`)
    } catch (e) { toast(errorText(e, 'Could not open the chat'), 'error') }
  }

  // ── Payments and refunds (live; the pop-up and voice alert for a new
  // payment come from PaymentReceivedWatcher, on every screen) ──────────
  const cached = walletAddress ? bizCache.get(walletAddress) : undefined
  const [raw, setRaw] = useState<MerchantPayment[]>(() => cached?.raw ?? [])
  const [loaded, setLoaded] = useState(() => !!cached)
  // More payments than the Business tab reads: the statement says so.
  const [capped, setCapped] = useState(false)
  // What the business was paid: order payments (requests, bills, Shop QR -
  // on Arc or another chain), every USDC receipt on another chain (even with
  // no order: sent straight to the address, a bridge, ...; 'direct', counted),
  // and the owner's own transfers between chains ('own_transfer', shown but
  // never counted). USDC sent straight to the wallet ON ARC with no order
  // isn't a sale: it stays a plain receive in Activity. (A direct transfer of
  // exactly an open order's amount is matched to that order by the watcher.)
  const seenReceipts = useRef<Set<string> | null>(null)
  // A failed read (network) keeps what is shown - the loading placeholders
  // on a first load - and tries again in 4 s, rather than showing no sales.
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (retry.current) clearTimeout(retry.current) }, [])
  const load = useCallback(async () => {
    let orders: MerchantPayment[], rcpts: Awaited<ReturnType<typeof listChainReceipts>> | null
    try {
      [orders, rcpts] = await Promise.all([listMyPayments(BUSINESS_ROWS_CAP, { strict: true }), listChainReceipts(BUSINESS_ROWS_CAP).catch(() => null)])
    } catch {
      if (retry.current) clearTimeout(retry.current)
      retry.current = setTimeout(() => { retry.current = null; void load() }, 4_000)
      return
    }
    const receipts = rcpts ?? []
    // USDC just landed on another chain: re-read that chain's balance at once
    // (the "to settle" figure and Settle all), like Home does for Arc.
    if (rcpts) {
      const key = (r: { chain: string; txHash: string }) => `${r.chain}:${r.txHash.toLowerCase()}`
      if (seenReceipts.current && walletAddress) {
        for (const r of rcpts) if (!seenReceipts.current.has(key(r)) && Date.now() - Date.parse(r.createdAt) < 10 * 60_000) notifyExternalBalanceChanged(r.chain, walletAddress)
      }
      seenReceipts.current = new Set(rcpts.map(key))
    }
    setCapped(orders.length >= BUSINESS_ROWS_CAP || receipts.length >= BUSINESS_ROWS_CAP)
    setRaw(mergeSales(orders, receipts, walletAddress)); setLoaded(true)
  }, [walletAddress])
  useEffect(() => { void load() }, [load])
  useEffect(() => (walletAddress ? subscribeMerchantPayments(walletAddress, () => { void load() }) : undefined), [walletAddress, load])
  // Other-chain receipts: live too (falls back to the 30 s refresh below).
  useEffect(() => (walletAddress ? subscribeChainReceipts(walletAddress, () => { void load() }) : undefined), [walletAddress, load])
  // Safety net if the live feeds drop - refresh while the tab is open.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load() }, 30_000)
    return () => clearInterval(t)
  }, [load])
  const [refunds, setRefunds] = useState<MerchantRefund[]>(() => cached?.refunds ?? [])
  const loadRefunds = useCallback(() => listMyRefunds().then(setRefunds).catch(() => {}), [])
  useEffect(() => { void loadRefunds(); return subscribeMyRefunds(() => { void loadRefunds() }) }, [loadRefunds])
  // Payment charges given back on refunds (sent by MeshPort a little after the refund).
  const [feeReturns, setFeeReturns] = useState<Map<string, number>>(() => new Map())
  useEffect(() => {
    void listFeeReturns().then(setFeeReturns).catch(() => {})
    const t = setTimeout(() => { void listFeeReturns().then(setFeeReturns).catch(() => {}) }, 150_000)
    return () => clearTimeout(t)
  }, [refunds])
  // A payment can be refunded several times (never more than it in total):
  // it counts for what the business kept, and is "refunded" only when all of
  // it went back.
  const refundsOf = useMemo(() => groupRefunds(refunds), [refunds])
  const refundedOf = useCallback((id: string) => refundedSum(refundsOf.get(id)), [refundsOf])
  const kept = useCallback((p: MerchantPayment) => remainingAfter(p.amount, refundedOf(p.id)), [refundedOf])
  const refundedIds = useMemo(() => new Set([...refundsOf.keys()].filter(id => {
    const p = raw.find(x => x.id === id); return !p || isFullyRefunded(p.amount, refundedOf(id))
  })), [refundsOf, raw, refundedOf])
  /** Payments with refunds taken off (fully refunded ones dropped). */
  const netOf = useCallback((list: MerchantPayment[]) => netPayments(list.filter(p => p.method !== 'own_transfer'), refundedOf), [refundedOf])

  // ── Stores (which store this device works as - always one; mixing every
  // store's numbers together confused owners) ─────────────────────────────
  const [stores, setStores] = useState<Store[]>(() => cached?.stores ?? [])
  const [storeId, setStoreId] = useState<string | null>(activeStoreId)
  const [intents, setIntents] = useState<MerchantIntent[] | null>(() => cached?.intents ?? null)
  useEffect(() => {
    if (walletAddress && loaded) bizCache.set(walletAddress, { raw, intents, stores, refunds })
  }, [walletAddress, loaded, raw, intents, stores, refunds])
  const intentStore = useMemo(() => new Map((intents ?? []).map(i => [i.id, i.storeId ?? null] as const)), [intents])
  // Other-chain receipts carry the order number, not the order id.
  const orderStore = useMemo(() => new Map((intents ?? []).filter(i => i.orderNumber).map(i => [i.orderNumber!, i.storeId ?? null] as const)), [intents])
  const [periodSheet, setPeriodSheet] = useState(false)
  const [payView, setPayView] = useState<'payments' | 'requests' | 'paidout'>(() => query.get('view') === 'paidout' ? 'paidout' : 'payments')
  useEffect(() => { if (tab !== 'payments') setPayView('payments') }, [tab])
  // /biz/payments?view=paidout (the Pay staff success screen) opens Paid out.
  useEffect(() => { if (new URLSearchParams(location.search).get('view') === 'paidout') setPayView('paidout') }, [location.search])
  const [payFilter, setPayFilter] = useState<'all' | 'refunded'>('all')
  // Until the stores are known, a total can't be split by store: Home keeps
  // its loading bar rather than show every store's sales, then one store's.
  const [storesLoaded, setStoresLoaded] = useState(() => !!cached)
  useEffect(() => { listStores().then(setStores).catch(() => {}).finally(() => setStoresLoaded(true)) }, [])
  // Staff names, for who took a payment (payments name the staff member).
  const [staffList, setStaffList] = useState<StaffMember[]>([])
  const reloadStaff = useCallback(() => { listStaff().then(setStaffList).catch(() => {}) }, [])
  useEffect(reloadStaff, [reloadStaff])
  // Credit book, attendance and the Shop QR limits (28 Nov).
  const [ledger, setLedger] = useState<{ customers: LedgerCustomer[]; entries: LedgerEntry[] }>({ customers: [], entries: [] })
  // Loaded once (or failed): until then the screens show placeholders, not "None yet".
  const [ledgerLoaded, setLedgerLoaded] = useState(false)
  const reloadLedger = useCallback(() => { listLedger().then(setLedger).catch(() => {}).finally(() => setLedgerLoaded(true)) }, [])
  // Home's Owed to you and the Customers tab both count the credit book.
  useEffect(() => { if (isMerchant && (root === 'home' || root === 'customers')) reloadLedger() }, [isMerchant, root, reloadLedger])
  // The old Credit book link (search, bookmarks): it's Customers → Owes you now.
  useEffect(() => { if (query.get('screen') === 'credit') navigate('/biz/customers?owes=1', { replace: true }) }, [location.search]) // eslint-disable-line react-hooks/exhaustive-deps
  // Shop counter (19 Dec): products with stock, and counter sales (the last 62 days: every period the Counter shows).
  const [shopItems, setShopItems] = useState<SavedItem[]>([])
  const [itemsLoaded, setItemsLoaded] = useState(false)
  const reloadItems = useCallback(() => { listItems().then(setShopItems).catch(() => {}).finally(() => setItemsLoaded(true)) }, [])
  const [counterSales, setCounterSales] = useState<Sale[]>([])
  const [salesLoaded, setSalesLoaded] = useState(false)
  const reloadSales = useCallback(() => {
    const since = new Date(); since.setHours(0, 0, 0, 0); since.setDate(since.getDate() - 62)
    listSales(since).then(setCounterSales).catch(() => {}).finally(() => setSalesLoaded(true))
  }, [])
  // Home's sales total counts counter sales too.
  useEffect(() => { if (isMerchant && (root === 'home' || root === 'customers')) reloadSales() }, [isMerchant, root, reloadSales])
  useEffect(() => { if (isMerchant && root === 'home') reloadItems() }, [isMerchant, root, reloadItems])
  // MeshPort users who paid you or got a bill are saved customers (19 Dec):
  // saved once the payments, bills and saved list have loaded. Tried once per
  // set of names, so a failure doesn't retry in a loop.
  const autosaveTried = useRef('')
  useEffect(() => {
    if (!isMerchant || !loaded || !ledgerLoaded || intents === null) return
    const have = new Set(ledger.customers.map(c => c.username).filter(Boolean))
    const names = [...new Set([...raw.map(p => p.customerUsername), ...intents.filter(i => i.kind === 'invoice' || i.customerUsername).map(i => i.customerUsername)]
      .filter((u): u is string => !!u).map(u => u.replace(/^@/, '').replace(/\.arc$/i, '').toLowerCase()))].filter(u => !have.has(u)).sort()
    const sig = names.join(',')
    if (!names.length || autosaveTried.current === sig) return
    autosaveTried.current = sig
    autosaveCustomers(names).then(n => { if (n > 0) reloadLedger() }).catch(e => console.warn('[customers] autosave', e))
  }, [isMerchant, loaded, ledgerLoaded, intents, raw, ledger.customers, reloadLedger])
  // New sale / Bill from a customer's page: Checkout starts with them.
  const [checkoutStart, setCheckoutStart] = useState<{ customerId: string; method: 'sale' | 'bill'; key: number } | null>(null)
  const [shifts, setShifts] = useState<Shift[]>([])
  const reloadShifts = useCallback(() => { listAttendance(7).then(setShifts).catch(() => {}) }, [])
  const [shopLimits, setShopLimitsState] = useState<{ min: number | null; max: number | null }>({ min: null, max: null })
  const [limitsLoaded, setLimitsLoaded] = useState(false)
  const staffNames = useMemo(() => new Map(staffList.filter(s => s.authUid).map(s => [s.authUid!, `${s.username}.arc`])), [staffList])
  // Counters (a QR each) and payment links (28 Nov).
  const [counters, setCounters] = useState<Counter[]>([])
  const [payLinks, setPayLinks] = useState<PayLink[]>([])
  const [countersLoaded, setCountersLoaded] = useState(false)
  const [linksLoaded, setLinksLoaded] = useState(false)
  const reloadCounters = useCallback(() => { listCounters().then(setCounters).catch(() => {}).finally(() => setCountersLoaded(true)) }, [])
  const reloadLinks = useCallback(() => { listPayLinks().then(setPayLinks).catch(() => {}).finally(() => setLinksLoaded(true)) }, [])
  useEffect(() => { reloadCounters(); reloadLinks() }, [reloadCounters, reloadLinks])
  const reloadIntents = useCallback(() => { listMyIntents(BUSINESS_ROWS_CAP).then(setIntents).catch(() => setIntents(l => l ?? [])) }, [])
  // Home's sales card waits for the orders (the "Waiting to be paid" line
  // and each store's sales come from them) so it doesn't grow a line when
  // they land - but never more than 4 s: a slow read then shows the rest.
  const [intentsWaitOver, setIntentsWaitOver] = useState(false)
  useEffect(() => { const t = setTimeout(() => setIntentsWaitOver(true), 4_000); return () => clearTimeout(t) }, [])
  useEffect(reloadIntents, [raw.length, tab, reloadIntents])
  // The picked store, else the main store (also after its store was removed).
  const activeStore = stores.find(s => s.id === storeId) ?? stores.find(s => s.isDefault) ?? stores[0] ?? null
  // Its category sets the words the Business tab uses (Guests, Patients…).
  useEffect(() => {
    let cat = activeStore?.type ?? null
    // Test build only: try the business as another category (meshport_e2e_category).
    if (import.meta.env.VITE_E2E === '1' && !cat) { try { cat = localStorage.getItem('meshport_e2e_category') } catch { /* storage off */ } }
    setActiveStoreCategory(cat)
  }, [activeStore?.type])
  // Requests and the Shop QR belong to the store being viewed.
  const qrStore = activeStore
  const pickStore = (id: string) => { setStoreId(id); setActiveStoreId(id) }
  const storePickList = useMemo(() => [...stores].sort((a, b) => Number(b.isDefault) - Number(a.isDefault)).map(st => ({ id: st.id, name: st.name, isDefault: st.isDefault })), [stores])
  // A payment's store is its order's store; anything without one (taken
  // before stores, other-chain receipts, plain transfers) is the main store's.
  const mainStoreId = stores.find(s => s.isDefault)?.id ?? stores[0]?.id ?? null
  // Paid to the business's username or address (28 Nov): the
  // business's, not one store's - with several stores it counts in the
  // business's total, in no store's (a store's sales come from its own QR).
  const multiStore = stores.length > 1
  const businessWide = useCallback((p: MerchantPayment) => multiStore && p.method !== 'own_transfer'
    && (p.direct || (!p.intentId && !p.orderNumber)), [multiStore])
  const storeOf = useCallback((p: MerchantPayment) => businessWide(p) ? null
    : (p.intentId ? intentStore.get(p.intentId) : p.orderNumber ? orderStore.get(p.orderNumber) : null) ?? mainStoreId, [intentStore, orderStore, mainStoreId, businessWide])
  const inStore = (i: MerchantIntent, id: string) => (i.storeId ?? mainStoreId) === id
  const storeRaw = useMemo(() => activeStore ? raw.filter(p => storeOf(p) === activeStore.id) : raw, [raw, activeStore, storeOf])
  // Reports can cover the whole business: with several stores, payments to
  // the business's username or address (and other-chain receipts) belong to
  // no store, so a store's statement alone would leave them out.
  const [reportAll, setReportAll] = useState(false)
  const reportRaw = reportAll && multiStore ? raw : storeRaw
  const paymentsByStore = useMemo(() => {
    const m = new Map<string, { total: number; count: number }>()
    for (const p of netOf(raw)) { const sid = storeOf(p); if (!sid) continue; const v = m.get(sid) ?? { total: 0, count: 0 }; v.total += p.amount; v.count++; m.set(sid, v) }
    return m
  }, [raw, storeOf, netOf])

  // ── Date filter (Overview, Payments, Settlements) ─────────────────────
  const [periodSel, setPeriodSel] = useState(savedPeriod)
  const [rangeSheet, setRangeSheet] = useState<{ from: string; to: string } | null>(null)
  const rangeShown = useLatched(rangeSheet)
  const choosePeriod = (v: { id: PeriodId; from: string; to: string }) => { setPeriodSel(v); savePeriod(v) }
  const period = useMemo(() => makePeriod(periodSel.id, periodSel), [periodSel])
  const periodRaw = useMemo(() => storeRaw.filter(p => inPeriod(p.createdAt, period)), [storeRaw, period])
  // Reports → Compare stores: each store's own sales in the period.
  const storeCompare = useMemo(() => stores.map(st => {
    const list = netOf(raw.filter(p => storeOf(p) === st.id && inPeriod(p.createdAt, period)))
    return { id: st.id, name: st.name, isDefault: st.isDefault, total: list.reduce((t, p) => t + p.amount, 0), count: list.length }
  }), [stores, raw, storeOf, netOf, period])
  // Viewing one store: the business-wide payments of the period, shown on their own.
  const businessWideNow = useMemo(() => {
    if (!multiStore) return null
    const list = netOf(raw.filter(p => businessWide(p) && inPeriod(p.createdAt, period)))
    return list.length ? { total: list.reduce((t, p) => t + p.amount, 0), count: list.length } : null
  }, [multiStore, raw, businessWide, netOf, period])

  // ── Settlements ───────────────────────────────────────────────────────
  const settle = useSettlement()
  const { chains } = settle
  const history = useSettlementHistory()
  // Settle all records (one per Settle all, every network a leg).
  const records = useSettlementRecords(settle.record ? `${settle.record.id}:${settle.record.status}` : null)
  const waitingOn = new Set((chains ?? []).map(c => c.id))

  // Payers' profile photos (MeshPort users), looked up once.
  const avatars = useUserAvatars(storeRaw.map(p => p.customerUsername))
  // A payment on another chain is "to settle" while its USDC sits in the
  // business's wallet on that chain (heldOnChain) and no Settle has moved it yet.
  // How a payment was collected - what the business sees instead of an
  // order number (27 Nov): Shop QR · counter, Charge · what for,
  // Bill #N (a bill is a document), or a direct transfer.
  const storeNameOf = (p: MerchantPayment) => stores.length > 1 ? stores.find(st => st.id === storeOf(p))?.name ?? null : null
  const viaOf = (p: MerchantPayment): PaymentVia => {
    const counter = p.counterId ? counters.find(c => c.id === p.counterId)?.name ?? null : null
    const st = counter ?? (businessWide(p) ? 'Business' : storeNameOf(p))
    if (p.linkId) return { kind: 'link', tag: 'Link', detail: payLinks.find(l => l.id === p.linkId)?.title ?? p.purpose }
    switch (p.orderKind) {
      // Paid to the business's username or wallet address: no QR, still a sale.
      case 'shop': return p.direct ? { kind: 'transfer', tag: 'Direct', detail: st } : { kind: 'shop', tag: 'Shop QR', detail: st }
      case 'merchant_request': return { kind: 'charge', tag: 'Charge', detail: p.purpose || st }
      case 'bill': return { kind: 'bill', tag: 'Bill', detail: p.purpose || st }
      case 'request': return { kind: 'request', tag: 'Request', detail: p.purpose }
      default: return { kind: 'transfer', tag: p.method === 'own_transfer' ? 'Your transfer' : 'Direct', detail: st }
    }
  }
  const toRow = (p: MerchantPayment): Payment => ({
    via: viaOf(p), store: (p.counterId ? counters.find(c => c.id === p.counterId)?.name : null) ?? (businessWide(p) ? 'Business' : stores.find(st => st.id === storeOf(p))?.name ?? null),
    staff: p.staffUid ? staffNames.get(p.staffUid) ?? 'Staff' : null, reference: p.reference ? displayOrderNumber(p.reference) : null,
    avatar: p.customerUsername ? avatars.get(p.customerUsername.toLowerCase().replace(/\.arc$/, '')) ?? null : null,
    id: p.id, from: !p.customerUsername && p.payerName ? p.payerName : who(p), amount: money(p.amount), chainLabel: chainLabel(p.chain), chainLogo: chainLogoSrc(p.chain),
    time: p.createdAt, wallet: p.from, late: !!p.late, blocked: !!p.screenFlag,
    ...(p.method === 'own_transfer' ? { own: true } : {}),
    status: refundedIds.has(p.id) ? 'refunded' as const
      // Already moved by a Settle (its receipt carries the settlement): never
      // "to settle" again, even when newer payments wait on the same chain.
      // Only USDC that landed in the business's own wallet on that chain waits
      // for a Settle: one paid over CCTP straight into the Arc balance doesn't.
      : p.heldOnChain && !p.settlementId && waitingOn.has(p.chain) ? 'to_settle' as const : 'received' as const,
    partlyRefunded: !refundedIds.has(p.id) && refundedOf(p.id) > 0 ? money(refundedOf(p.id)) : undefined,
    ...(p.fee && p.fee > 0 ? { charges: p.fee, chargesReturned: feeReturns.get(p.id) ?? 0 } : {}),
  })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  const payments: Payment[] = useMemo(() => periodRaw.map(toRow), [periodRaw, chains, refundedOf, refundedIds, avatars, stores, staffNames, counters, payLinks])
  // Payments screen: every payment, grouped by day (Today, Yesterday… headers).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  const payList: Payment[] = useMemo(() => (root === 'payments' ? raw : storeRaw).map(toRow), [root, raw, storeRaw, chains, refundedOf, refundedIds, avatars, stores, staffNames, counters, payLinks])

  // Counter sales (19 Dec) count on Home and in Reports too: their cash,
  // card and credit parts (the USDC part is already a payment above).
  const saleInStore = useCallback((s: Sale, all = false) => all || !activeStore || (s.storeId ?? mainStoreId) === activeStore.id, [activeStore, mainStoreId])
  const counterIn = useMemo(() => offChainSales(counterSales, s => saleInStore(s) && inPeriod(s.createdAt, period)), [counterSales, saleInStore, period])
  const today = useMemo(() => {
    const t = netOf(periodRaw)
    const usdcTotal = t.reduce((s, p) => s + p.amount, 0)
    const total = usdcTotal + counterIn.amount
    const count = t.length + counterIn.count
    const onArc = t.filter(p => p.chain === 'Arc_Testnet').reduce((s, p) => s + p.amount, 0)
    // Payment charges in the period (less any given back on refunds): what the business keeps.
    const charges = t.reduce((s, p) => s + (p.fee ?? 0) - (p.fee ? feeReturns.get(p.id) ?? 0 : 0), 0)
    return { total, usdcTotal, count, average: count ? total / count : 0, customers: new Set(t.map(who)).size, onArc, charges }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- who reads the same payments
  }, [periodRaw, netOf, feeReturns, counterIn])
  const trend = useMemo(() => periodTrend(today.total,
    netOf(storeRaw.filter(p => inPrevious(p.createdAt, period))).reduce((s, p) => s + p.amount, 0)
      + offChainSales(counterSales, s => saleInStore(s) && inPrevious(s.createdAt, period)).amount), [today.total, storeRaw, period, netOf, counterSales, saleInStore])
  // Average day over the last 4 weeks (days with sales), for goal suggestions.
  const [goalOpen, setGoalOpen] = useState(false)
  const avgDay = useMemo(() => {
    if (!goalOpen) return 0
    const from = Date.now() - 28 * 86_400_000
    const days = new Map<string, number>()
    for (const p of netOf(storeRaw)) {
      const t = Date.parse(p.createdAt); if (t < from) continue
      const k = new Date(t).toDateString(); days.set(k, (days.get(k) ?? 0) + p.amount)
    }
    return days.size ? [...days.values()].reduce((a, b) => a + b, 0) / days.size : 0
  }, [goalOpen, storeRaw, netOf])
  const arcBalance = useWalletStore(s => s.balance)
  const arcAssets = useArcAssets(walletAddress, root === 'balance')
  // Received since the last finished cash out (Balance tab, 6 Dec).
  const userId = useAuthStore(s => s.user?.id ?? null)
  const [cashOuts, setCashOuts] = useState<CashOutLike[] | null>(() => seenCashOuts.get(userId) ?? null)
  useEffect(() => {
    if (root !== 'balance' || !userId) return
    let live = true
    listCashOuts(userId).then(t => { seenCashOuts.set(userId, t); if (live) setCashOuts(t) }).catch(() => { if (live) setCashOuts(c => c ?? []) })
    return () => { live = false }
  }, [root, userId])
  const sinceCashOut = useMemo(() => {
    if (!cashOuts || !loaded) return null
    const at = lastCashOutAt(cashOuts)
    const r = receivedSince(raw, at, kept)
    const day = at ? new Date(at).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' }) : null
    return { label: day ? `Since last cash out · ${day}` : 'Received so far · no cash out yet',
      amount: money(r.total), hint: `${r.count} payment${r.count === 1 ? '' : 's'}${at ? '' : ' in total'}` }
  }, [cashOuts, loaded, raw, kept])
  const staleNotice = useStaleBalanceLabel(walletAddress)
  // The read made on open (below) settles the notice: shown only once it has
  // failed or taken over 5 s, never flashed for the second it takes to land.
  const [openRead, setOpenRead] = useState(false)
  useEffect(() => { const t = setTimeout(() => setOpenRead(true), 5_000); return () => clearTimeout(t) }, [])
  const balanceNotice = shownBalanceNotice(staleNotice, openRead)
  // The Arc balance is read here too (on open, when the app is back in front,
  // after a settle arrives, a refund, or leaving Cash out / Payouts) - not only
  // by Home's poll. Same reads as Home; a failed read keeps the shown balance.
  const refreshArc = useCallback((afterTx = false) => {
    if (!walletAddress) return
    if (afterTx) { refreshBalancesAfterTx(walletAddress); return }
    setOpenRead(false)
    readArcBalanceOrThrow(walletAddress, 'USDC').then(b => {
      markBalanceRead(walletAddress)
      // A node still a block behind a payment just made (Cash out, Pay staff)
      // answers with the old balance: don't put it back over the new one, as
      // Home doesn't - the figure jumped back and forth.
      if (useAuthStore.getState().walletAddress === walletAddress && !isLaggingRead(walletAddress, 'USDC', b)) useWalletStore.getState().setBalance(b)
    }).catch(() => {}).finally(() => setOpenRead(true))
  }, [walletAddress])
  useEffect(() => {
    refreshArc()
    const onFront = () => { if (document.visibilityState === 'visible') refreshArc() }
    document.addEventListener('visibilitychange', onFront)
    window.addEventListener('focus', onFront)
    return () => { document.removeEventListener('visibilitychange', onFront); window.removeEventListener('focus', onFront) }
  }, [refreshArc])
  const settledArrived = settle.run.filter(r => r.stage === 'arrived').length
  useEffect(() => { if (settledArrived > 0) refreshArc(true) }, [settledArrived, refreshArc])

  // ── Sheets ────────────────────────────────────────────────────────────
  const [detail, setDetail] = useState<Payment | null>(null)
  // Desktop (29 Nov): the right column - a page's detail lands here.
  const [sideEl, setSideEl] = useState<HTMLDivElement | null>(null)
  const [trendRange, setTrendRange] = useState<TrendRange>('week')
  // Home → Pay: who to pay (one person, a QR, or staff & suppliers at once).
  const [payChoice, setPayChoice] = useState(false)
  // App settings → Log out (confirmed first).
  const [logoutAsk, setLogoutAsk] = useState(false)
  // App settings → Country (where the business is; it orders cash-out's payment methods).
  const [myCountry, setMyCountry] = useState(() => savedCountry())
  useEffect(() => {
    const on = () => setMyCountry(savedCountry())
    window.addEventListener('mp:country-changed', on)
    return () => window.removeEventListener('mp:country-changed', on)
  }, [])
  const logout = useAuthStore(s => s.logout)
  // ?pay=<tx hash> (the payment card's "View payment"): open that payment
  // once the list has it, then drop the parameter. Matched by transaction -
  // the card and this list name other-chain payments differently.
  const payParam = query.get('pay')
  useEffect(() => {
    if (!payParam || !loaded) return
    const tx = payParam.toLowerCase()
    const found = raw.find(p => p.txHash.toLowerCase() === tx)
    if (found) setDetail(toRow(found))
    navigate({ pathname: location.pathname, search: '' }, { replace: true, state: location.state })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per link, when the list is in
  }, [payParam, loaded])
  const [voiceOpen, setVoiceOpen] = useState(false)
  // Summaries & cash-out day: sent by the server, set here (Account).
  const [alerts, setAlerts] = useState<BusinessAlerts | null>(() => seenAlerts.get(walletAddress) ?? null)
  // Kept for the next visit, and the goal on this device for the next app open.
  useEffect(() => { if (alerts) { seenAlerts.set(walletAddress, alerts); rememberGoal(walletAddress, alerts.dailyGoal) } }, [alerts, walletAddress])
  // The goal Home can show before the settings load: this session's, else the one saved on this device.
  const knownGoal: number | null | undefined = alerts ? alerts.dailyGoal : storedGoal(walletAddress)
  const [alertsOpen, setAlertsOpen] = useState(false)
  const [alertsSaving, setAlertsSaving] = useState(false)
  // Read again on every visit (another device may have changed the goal); what was known shows meanwhile.
  useEffect(() => { if ((root === 'account' || root === 'home') && isMerchant) getBusinessAlerts().then(setAlerts).catch(() => {}) }, [root, isMerchant])
  // Daily sales goal (6 Dec): Home shows today against it.
  const [goalSaving, setGoalSaving] = useState(false)
  const saveGoal = (g: number | null) => {
    setGoalSaving(true)
    saveDailyGoal(g)
      .then(() => { setAlerts(a => ({ ...(a ?? DEFAULT_ALERTS), dailyGoal: g })); setGoalOpen(false); toast(g ? 'Goal saved' : 'Goal removed', 'success') })
      .catch(e => toast(errorText(e, 'Could not save'), 'error'))
      .finally(() => setGoalSaving(false))
  }
  const changeAlerts = (v: Partial<Omit<BusinessAlerts, 'timeZone'>>) => {
    const before = alerts
    const next = { ...(alerts ?? DEFAULT_ALERTS), ...v }
    setAlerts(next); setAlertsSaving(true)
    saveBusinessAlerts(next, before)
      .catch(e => { setAlerts(before); toast(errorText(e, 'Could not save'), 'error') })
      .finally(() => setAlertsSaving(false))
  }
  // Payment alerts → Today: this store's payments since midnight, newest first.
  const alertsToday = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0)
    const list = storeRaw.filter(p => p.method !== 'own_transfer' && Date.parse(p.createdAt) >= start.getTime())
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    const where = (p: MerchantPayment) => p.orderKind === 'shop' ? (p.direct ? 'Direct' : 'Shop QR')
      : p.orderKind ? orderTitle(p.orderKind, null, { short: true })
      : p.chain !== 'Arc_Testnet' ? `from ${chainLabel(p.chain)}` : 'Payment'
    return {
      total: money(list.reduce((t, p) => t + kept(p), 0)),
      list: list.slice(0, 20).map(p => ({
        id: p.id, who: who(p), amount: money(kept(p)),
        detail: `${new Date(p.createdAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })} · ${where(p)}`,
      })),
    }
  }, [storeRaw, kept])
  const [progressOpen, setProgressOpen] = useState(false)
  const [historyId, setHistoryId] = useState<string | null>(() => query.get('claim'))
  // A finished settlement tapped in the history opens as the history card.
  const [historyAsCard, setHistoryAsCard] = useState(false)
  // A Settle all record's receipt (history row, the sheet's View receipt, or the push's link).
  const [recordReceiptId, setRecordReceiptId] = useState<string | null>(() => query.get('settlement'))
  // A settlement opened in the Settle all sheet (one still moving, or with a network to recover).
  const [viewRecordId, setViewRecordId] = useState<string | null>(null)
  const [viewRecord, setViewRecord] = useState<Settlement | null>(null)
  useEffect(() => (viewRecordId ? watchSettlement(viewRecordId, setViewRecord) : setViewRecord(null)), [viewRecordId])
  // Recover's answer per network (settlement leg id).
  const [legRecover, setLegRecover] = useState<Record<string, { busy?: boolean; text?: string; tone?: 'ok' | 'wait' | 'bad' }>>({})
  const [pin, setPin] = useState<{ kind: 'settle'; retry?: string[] } | { kind: 'one'; chainId: string } | { kind: 'refund' } | null>(null)
  const pinShown = useLatched(pin)
  const [pinError, setPinError] = useState<string | undefined>()
  const [pinValue, setPinValue] = useState('')
  const askPin = (p: NonNullable<typeof pin>) => { setPinError(undefined); setPinValue(''); setPin(p) }

  // Open screens, bottom to top: a screen opened from another one (Business
  // tools → Stores & staff, Stores → a store's QR, a payment → its receipt)
  // pushes over it, and back uncovers the one beneath - like pages.
  // ?screen=<id> opens that screen directly (More → Business Insights opens
  // Reports; search opens any of them). ?tab=payments / settlements opens
  // Manage orders / Manage money.
  const linkedScreen = useRef<ScreenId | null>(linkedScreenOf(query))
  const [stack, setStack] = useState<ScreenId[]>(() => {
    const base = rootScreen ? [rootScreen] : []
    if (query.get('apply')) return [...base, 'profile']
    return linkedScreen.current && linkedScreen.current !== rootScreen ? [...base, linkedScreen.current] : base
  })
  const screen = stack.length ? stack[stack.length - 1] : null
  // Back from Cash out or Payouts: USDC may have moved (escrow, staff pay).
  // Credit book, attendance and limits load when their screen opens.
  useEffect(() => {
    if (screen === 'customers') { reloadLedger(); reloadSales() }
    if (screen === 'checkout') { reloadItems(); reloadLedger() }
    if (screen === 'products') reloadItems()
    if (screen === 'bookings' || screen === 'plans') { reloadItems(); reloadLedger() }
    if (screen === 'counter' || screen === 'reports' || screen === 'closeday') { reloadSales(); reloadLedger() }
    if (screen === 'attendance') { reloadShifts(); reloadStaff() }
    if (screen === 'limits' && handle) getShopLimits(handle.replace(/\.arc$/i, '')).then(setShopLimitsState).catch(() => {}).finally(() => setLimitsLoaded(true))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- when the screen changes
  }, [screen])
  const prevScreen = useRef(screen)
  useEffect(() => {
    if ((prevScreen.current === 'cashout' || prevScreen.current === 'payouts') && screen !== prevScreen.current) refreshArc(true)
    prevScreen.current = screen
  }, [screen, refreshArc])
  // Until MeshPort approves the business, only the apply banner, the
  // application (Business profile), Help and App settings (log out,
  // security, appearance) are open.
  const locked = !isMerchant

  // Payment settings: "Receive straight on Arc" (null while loading).
  const [directToArc, setDirectToArcState] = useState<boolean | null>(null)
  const [directSaving, setDirectSaving] = useState(false)
  useEffect(() => {
    if (!walletAddress || locked || directToArc !== null) return
    getDirectToArc({ wallet: walletAddress }).then(setDirectToArcState).catch(() => setDirectToArcState(true))
  }, [walletAddress, locked, directToArc])

  // Labels follow the business's category (a café has guests, a freelancer invoices).
  const terms = useBizTerms()
  // How this business sells (19 Dec): its Home, catalogue and sell action follow its category.
  const model = useBusinessModel()
  // Model features on Home (19 Dec): today's bookings, plans due.
  const [homeBookings, setHomeBookings] = useState<Booking[]>([])
  const [planMembers, setPlanMembers] = useState<PlanMember[]>([])
  useEffect(() => {
    if (!isMerchant || root !== 'home' || stack.length) return
    if (model.bookings) { const f = new Date(); f.setHours(0, 0, 0, 0); const t = new Date(f); t.setDate(t.getDate() + 1); listBookings(f, t).then(setHomeBookings).catch(() => {}) }
    if (model.plans) listPlanMembers().then(setPlanMembers).catch(() => {})
  }, [isMerchant, root, stack.length, model.bookings, model.plans])
  useEffect(() => {
    if (!locked) return
    if (tab !== 'overview' && root !== 'payments') setTab('overview')
    if (stack.some(id => !LOCKED_OPEN.has(id) && id !== rootScreen)) setStack(rootScreen ? [rootScreen] : [])
  }, [locked, tab, stack, root, rootScreen])
  // A link while Business is already open (search from the desktop header).
  const lastSearch = useRef(location.search)
  useEffect(() => {
    if (location.search === lastSearch.current) return
    lastSearch.current = location.search
    const q = new URLSearchParams(location.search)
    const id = linkedScreenOf(q)
    if (id) { linkedScreen.current = id; setStack(rootScreen && id !== rootScreen ? [rootScreen, id] : [id]) }
    const t = q.get('tab')
    if (t === 'payments' || t === 'settlements') { setStack(rootScreen ? [rootScreen] : []); setTab(t) }
  }, [location.search, rootScreen])
  // Money on other networks lives in the Balance tab: any way into the old
  // Manage money view (a link, a notification) opens Balance instead.
  useEffect(() => {
    if (tab !== 'settlements') return
    setTab('overview')
    if (root !== 'balance') navigate('/biz/balance', { replace: true })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the tab changes
  }, [tab])
  // Home's Charge / Bill open Collect payment on that part.
  // Pay link: the business's payment page, shared (or copied).
  const sharePayLink = () => {
    const url = `${window.location.origin}/paylink/${(username || '').replace(/\.arc$/i, '')}${stores.length > 1 && activeStore ? `?store=${encodeURIComponent(activeStore.id)}` : ''}`
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> }
    if (nav.share) { nav.share({ title: storeName, text: `Pay ${storeName}`, url }).catch(() => {}); return }
    void copyToClipboard(url).then(ok => toast(ok ? 'Payment link copied' : 'Could not copy', ok ? 'success' : 'error'))
  }
  const [collectStart, setCollectStart] = useState<'qr' | 'charge' | 'bill' | undefined>(undefined)
  const open = (id: ScreenId) => () => setStack(rootScreen && id !== rootScreen ? [rootScreen, id] : [id])
  const close = () => setStack(rootScreen ? [rootScreen] : [])
  // Stores that customers can't find on Nearby: no pin yet (and not hidden on purpose).
  const [editStoreId, setEditStoreId] = useState<string | null>(null)
  useEffect(() => { if (!stack.includes('team')) setEditStoreId(null) }, [stack])
  const unpinned = isMerchant ? stores.filter(st => st.lat == null && st.showInNearby && st.locationVisibility !== 'hidden') : []
  const pinNudge = unpinned.length ? {
    id: 'location',
    label: unpinned.length === 1 ? (stores.length > 1 ? `Put ${unpinned[0].name} on the map` : 'Put your shop on the map') : `${unpinned.length} stores aren't on the map`,
    hint: "Customers can't find you on Nearby yet",
    onClick: () => { setEditStoreId(unpinned.length === 1 ? unpinned[0].id : null); open('team')() },
  } : null
  const back = () => {
    // The tab's own screen stays (it is the page).
    if (rootScreen && stack.length <= 1) return
    // Opened from Home's More → Business Insights: Back returns Home (like
    // Back on any tab), not to the Business overview it never showed.
    if (linkedScreen.current && stack.length === 1 && stack[0] === linkedScreen.current) {
      linkedScreen.current = null
      setStack([])
      navigate('/', { replace: true })
      return
    }
    setStack(s => s.slice(0, -1))
  }
  /** Opened from the screen on top: pushes over it, back returns to it. */
  const child = (id: ScreenId) => setStack(s => [...s.filter(x => x !== id), id])
  /** Where a screen sits in the stack (BusinessScreen reads it). */
  const level = (id: ScreenId, children: ReactNode) => {
    const i = stack.indexOf(id)
    const node = <ScreenLevel.Provider value={{ level: Math.max(0, i), covered: i >= 0 && i < stack.length - 1, root: id === rootScreen }}>{children}</ScreenLevel.Provider>
    // Desktop Account: a setting opens in the right column, beside the list.
    return sideScreens && sideEl && id !== rootScreen ? createPortal(node, sideEl) : node
  }
  // Desktop Account: a row replaces what the right column shows (no stacking
  // settings on top of each other); elsewhere it pushes over the screen.
  const openFromTools = (id: ScreenId) => { if (sideScreens) setStack(rootScreen ? [rootScreen, id] : [id]); else child(id) }

  const beginSettle = (retry?: string[]) => {
    if (settle.running) { setProgressOpen(true); return }
    // Settle all once per cooldown (retrying failed chains is part of the same run).
    if (!retry && !settle.ready) { if (root !== 'balance') navigate('/biz/balance'); return }
    if (settle.needsPasscode) { askPin({ kind: 'settle', retry }); return }
    setProgressOpen(true)
    void settle.settle(undefined, retry)
  }
  // The Activity log line is written by useSettlement once money has left.
  const onPin = async (code: string) => {
    if (!await settle.checkPasscode(code)) { setPinValue(''); setPinError('Incorrect passcode. Try again.'); return }
    const p = pin
    setPin(null)
    if (p?.kind === 'refund') { void runRefund(code); return }
    if (p?.kind === 'one') { setProgressOpen(true); void settle.settleOne(p.chainId, code); return }
    setProgressOpen(true)
    void settle.settle(code, p?.kind === 'settle' ? p.retry : undefined)
  }

  /** Settle one chain (Settlements → On each chain → Settle). */
  const beginSettleOne = (chainId: string) => {
    if (settle.running) { setProgressOpen(true); return }
    if (settle.needsPasscode) { askPin({ kind: 'one', chainId }); return }
    setProgressOpen(true)
    void settle.settleOne(chainId)
  }

  // ── Refund (signed on this device) ────────────────────────────────────
  // Always back to the wallet on the chain the payment came in on: an Arc
  // payment through MeshPortRefunds on Arc; another chain's from the USDC
  // still there, or from the Arc balance to that chain over CCTP (a payment
  // that came in over CCTP straight to Arc, or was settled to Arc). Never a swap.
  const [refundFor, setRefundFor] = useState<MerchantPayment | null>(null)
  /** Off-Arc payments: from the USDC on its chain ('chain') or from Arc by CCTP ('cctp'). */
  const [refundDest, setRefundDest] = useState<'chain' | 'cctp'>('chain')
  const [arcQuote, setArcQuote] = useState<{ key: string; quote?: ArcRefundQuote; error?: string } | null>(null)
  const refundId = useRef<string | null>(null)
  const [refundReason, setRefundReason] = useState(REFUND_REASONS[0])
  const [refundNote, setRefundNote] = useState('')
  // USDC still on the payment's chain (the refund comes from there when it can).
  const [chainLeft, setChainLeft] = useState<number | null>(null)
  const [refundBusy, setRefundBusy] = useState(false)
  const [refundError, setRefundError] = useState<string>()
  /** `amount` prefills a part (e.g. the extra on an overpaid order); never more than what's left. */
  const openRefund = (p: MerchantPayment, amount?: number) => {
    const left = kept(p)
    setRefundFor(p); refundId.current = p.id; setRefundAmount((Math.floor(Math.min(amount ?? left, left) * 100 + 1e-6) / 100).toFixed(2)); setRefundReason(REFUND_REASONS[0]); setRefundNote(''); setRefundError(undefined)
    // Paid on another chain: from the USDC still there; from Arc by CCTP when
    // it came in straight to Arc, or what's there won't cover it.
    setChainLeft(null); setArcQuote(null)
    if (p.chain === 'Arc_Testnet') return
    const fromArc = canRefundFromArc(p.chain)
    setRefundDest(fromArc && p.method === 'external_arc' ? 'cctp' : 'chain')
    if (!walletAddress) return
    chainUsdcBalance(p.chain, walletAddress).then(b => {
      if (refundId.current !== p.id) return
      setChainLeft(b)
      if (fromArc && b !== null && b < Math.min(amount ?? left, left) - 1e-9) setRefundDest('cctp')
    })
  }
  const [refundAmount, setRefundAmount] = useState('')
  // What can still go back on the payment being refunded.
  // Minus a refund this device sent that isn't saved yet (it can't go out twice).
  const refundLeft = refundFor ? Math.max(0, kept(refundFor) - unrecordedRefund(refundFor.id)) : 0
  // What the refund / passcode / date sheets show while they slide away -
  // reading the live values they went blank or changed title as they closed.
  const refundShown = useLatched(refundFor)
  const refundShownLeft = refundShown ? kept(refundShown) : 0
  const confirmRefund = () => {
    if (settle.needsPasscode) { askPin({ kind: 'refund' }); return }
    void runRefund()
  }
  const runRefund = async (passcode?: string) => {
    if (!refundFor) return
    setRefundBusy(true); setRefundError(undefined)
    try {
      const signer = await unlockSigner(passcode)
      const reason = (refundNote.trim() ? `${refundReason}: ${refundNote.trim()}` : refundReason).slice(0, 140)
      const amount = Number(refundAmount)
      if (!(amount + 1e-9 >= MIN_REFUND) || amount > refundLeft + 1e-9) throw new Error(`Enter ${money(MIN_REFUND)} to ${money(refundLeft)}`)
      // Back to the payer on the network it was paid on (from Arc by CCTP when picked).
      const route: RefundRoute = refundFor.chain === 'Arc_Testnet' ? 'arc' : refundDest
      await refundPayment({ paymentId: refundFor.id, customer: refundFor.from, amount, reason, signer, route, chain: refundFor.chain, remaining: kept(refundFor) })
      await loadRefunds()
      refreshArc(true)
      toast(route === 'cctp' ? `Refund of ${money(amount)} sent to ${who(refundFor)} - arriving on ${chainLabel(refundFor.chain)}`
        : `Refunded ${money(amount)} to ${who(refundFor)} on ${chainLabel(refundFor.chain)}`, 'success')
      setRefundFor(null)
    } catch (e) {
      // The refund is out and still being saved: close the sheet so it can't be sent again.
      if (e instanceof Error && e.message === REFUND_SENT_SAVING) { toast(REFUND_SENT_SAVING, 'success'); setRefundFor(null); void loadRefunds() }
      else setRefundError(errorText(e, 'Refund failed'))
    }
    setRefundBusy(false)
  }
  // From Arc: Circle's fee for this amount, read again as the amount changes.
  const refundFromArc = !!refundFor && refundFor.chain !== 'Arc_Testnet' && refundDest === 'cctp'
  const quoteKey = refundFromArc && refundFor ? `${refundFor.id}:${Number(refundAmount) || 0}` : ''
  useEffect(() => {
    if (!quoteKey || !refundFor || !walletAddress) return
    const amount = Number(refundAmount)
    if (!(amount >= MIN_REFUND)) return
    let live = true
    const t = setTimeout(() => {
      quoteArcRefund({ chain: refundFor.chain, amount, owner: walletAddress })
        .then(quote => { if (live) setArcQuote({ key: quoteKey, quote }) })
        .catch((e: unknown) => { if (live) setArcQuote({ key: quoteKey, error: errorText(e, "Couldn't get Circle's fee right now") }) })
    }, 350)
    return () => { live = false; clearTimeout(t) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the key holds the payment and amount
  }, [quoteKey, walletAddress])
  const quoteNow = arcQuote?.key === quoteKey ? arcQuote : null
  // Not enough USDC on the payment's chain (or on Arc) for the route picked.
  const refundShort = !!refundFor && refundFor.chain !== 'Arc_Testnet' && refundDest === 'chain' && chainLeft !== null
    && chainLeft < (Number(refundAmount) || refundLeft) - 1e-9
  const refundBlocked = refundShort && refundFor
    ? (canRefundFromArc(refundFor.chain)
      ? `Not enough USDC left on ${chainLabel(refundFor.chain)} - pick From Arc to send it there from your Arc balance.`
      : `Not enough USDC left on ${chainLabel(refundFor.chain)}. Refunds go back on the network the customer paid on - add USDC there to refund.`)
    : refundFromArc && quoteNow?.error ? quoteNow.error
    : refundFromArc && quoteNow?.quote && quoteNow.quote.total > arcBalance + 1e-9
      ? `Not enough USDC on Arc: this refund needs ${money(quoteNow.quote.total)} with Circle's fee, and you have ${money(arcBalance)}.` : undefined
  const [receiptFor, setReceiptFor] = useState<MerchantPayment | null>(null)

  // Refund only to a person's own wallet: checked on the chain it was paid on.
  const [sender, setSender] = useState<{ id: string; check: SenderCheck | null } | null>(null)
  useEffect(() => {
    const p = detail ? raw.find(x => x.id === detail.id) : undefined
    if (!p) { setSender(null); return }
    let live = true
    // Your own transfer, or a direct receive (no order to refund against):
    // no Refund here - send it back with Pay.
    if (p.method === 'own_transfer') { setSender({ id: p.id, check: { refundable: false, reason: 'Your own transfer from another chain - not a customer payment.' } }); return }
    if (p.method === 'direct') { setSender({ id: p.id, check: { refundable: false, reason: 'A direct transfer to your wallet. To give it back, send it with Pay.' } }); return }
    // Screening: a flagged sender (USDC blocklist, sanctions, frozen, high-risk) can't be refunded.
    if (p.screenFlag) { setSender({ id: p.id, check: { refundable: false, reason: "This address failed compliance screening, so it can't be refunded. Don't ship goods; contact support." } }); return }
    setSender({ id: p.id, check: null })
    checkRefundableSender(p.chain, p.from).then(check => { if (live) setSender({ id: p.id, check }) })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [detail?.id])

  // ── Labels ────────────────────────────────────────────────────────────
  const scanning = chains === undefined || !settle.checked
  const settleLabel = scanning ? 'Checking chains…'
    : settle.running ? 'Settling…'
    : !settle.ready ? `Settle all again in ${inWords(settle.nextAt - Date.now())}`
    : settle.due.length === 0 ? 'Nothing to settle'
    : `Settle all · ${money(settle.total)} to Arc`
  const settleNote = `Moves your USDC to Arc - MeshPort pays the gas.${settle.waitHours ? ` Settle all once every ${settle.waitHours} hour${settle.waitHours === 1 ? '' : 's'}; settle one chain any time below.` : ' You can also settle one chain at a time below.'}`

  const handle = `${application?.username || username || 'store'}.arc`
  // The business is its username; the name set in Business profile (or one
  // from an older application) is shown when there is one.
  const appliedName = application?.businessName && !/\.arc$/i.test(application.businessName) ? application.businessName : null
  const namedStore = accountStoreName || appliedName || null
  const storeName = namedStore || handle
  const storeInText = namedStore || 'your business'
  const headerStatus: VerificationStatus = isMerchant ? 'verified' : status === 'pending' ? 'review' : 'unverified'

  const banner = isMerchant ? undefined
    : status === 'pending'
      ? <SetupBanner tone="warning" title="Verification in progress" text={`We're checking ${storeInText} - usually within 1–2 days. You'll get a notification once it's verified.`} action="View details" onAction={open('profile')} />
      : status === 'rejected' || status === 'revoked'
        ? <SetupBanner tone="danger" title={status === 'revoked' ? 'Business access removed' : 'Verification not approved'} text={application?.reviewNote || 'Check your details and send them again.'} action="Try again" onAction={open('profile')} />
        : <SetupBanner tone="brand" title="Verify your business" text="Takes about 2 minutes. Once verified, you can take payments, send bills and use all business tools." action="Get verified" onAction={open('profile')} />

  // History: one row per Settle all record (its networks inside), plus single-network
  // settles and older ones that have no record. A tapped record opens its receipt.
  const historyItems = [
    ...(records ?? []).map(r => ({
      id: `stl:${r.id}`, amount: money(r.status === 'running' ? r.expectedTotal : r.arrivedTotal),
      chainLabels: r.legs.filter(l => l.status !== 'skipped').map(l => chainLabel(l.chain)), when: r.createdAt,
      status: r.status === 'running' ? 'in_progress' as const : r.status === 'failed' ? 'failed' as const : 'completed' as const,
      // Found by its settlement ID or any of its transaction hashes.
      code: r.code,
      searchText: [r.code, ...r.legs.flatMap(l => [l.burnTxHash, l.arcTxHash])].filter(Boolean).join(' ').toLowerCase(),
    })),
    ...(history ?? []).filter(c => !c.settlementId).map(c => ({
      id: c.id, amount: money(c.arrivedAmount ?? c.amount), chainLabels: [chainLabel(c.sourceChain)], when: c.createdAt,
      status: c.status === 'completed' ? 'completed' as const : c.status === 'failed' ? 'failed' as const : 'in_progress' as const,
      searchText: [c.txHash, c.bridgeTxHash, c.destinationTxHash].filter(Boolean).join(' ').toLowerCase(),
    })),
  ].sort((a, b) => Date.parse(b.when) - Date.parse(a.when)).slice(0, 100)
  // A settlement: still moving or needing recovery → the Settle all sheet; finished → its receipt.
  const openRecord = (id: string) => {
    const rec = (records ?? []).find(r => r.id === id)
    if (rec && needsAttention(rec)) { setRecordReceiptId(null); setViewRecordId(id) } else setRecordReceiptId(id)
  }
  // A push or link (?settlement=) can arrive before the records load.
  useEffect(() => {
    if (!recordReceiptId || !records) return
    const rec = records.find(r => r.id === recordReceiptId)
    if (rec && needsAttention(rec)) { setRecordReceiptId(null); setViewRecordId(rec.id) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [records])
  const openHistory = (id: string) => {
    setProgressOpen(false)
    if (id.startsWith('stl:')) { openRecord(id.slice(4)); return }
    setHistoryAsCard(true); setHistoryId(id)
  }
  const receiptRecord = recordReceiptId ? (settle.record?.id === recordReceiptId ? settle.record : (records ?? []).find(r => r.id === recordReceiptId)) : undefined
  // The sheet's heading while a Settle all record is open.
  const sheetRecord = progressOpen ? settle.record : viewRecord
  const recoverLeg = async (legId: string) => {
    const leg = sheetRecord?.legs.find(l => l.id === legId)
    if (!leg?.claimId) return
    setLegRecover(m => ({ ...m, [legId]: { busy: true } }))
    const r = await recoverSettlementLeg(leg.claimId)
    setLegRecover(m => ({ ...m, [legId]: r }))
  }
  // Settle a record's skipped networks: this run's rows when it's this run, else from their balances now.
  const settleSkipped = (rec: Settlement) => {
    const chainsLeft = rec.legs.filter(l => l.status === 'skipped').map(l => l.chain)
    const inRun = chainsLeft.filter(c => settle.run.some(r => r.id === c))
    setViewRecordId(null)
    if (inRun.length === chainsLeft.length) { beginSettle(inRun); return }
    if (chainsLeft.length === 1) { setProgressOpen(true); beginSettleOne(chainsLeft[0]); return }
    beginSettle()
  }
  const skippedIds = settle.run.filter(r => r.stage === 'skipped').map(r => r.id)
  const historyFound = historyId ? (history ?? []).find(c => c.id === historyId) : undefined
  const historyCard = historyAsCard && historyFound && (historyFound.status === 'completed' || historyFound.status === 'failed') ? historyFound : undefined
  const historyClaim = historyCard ? undefined : historyFound
  const progressRows: SettleProgressRow[] = sheetRecord
    ? legRows(sheetRecord, progressOpen ? settle.run : [], legRecover)
    : progressOpen
    ? settle.run.map(r => ({ id: r.id, label: r.label, logo: r.logo, amount: money(r.balance), stage: r.stage, message: r.message }))
    : historyClaim ? [{ id: historyClaim.id, label: chainLabel(historyClaim.sourceChain), logo: chainLogoSrc(historyClaim.sourceChain),
        amount: money(historyClaim.arrivedAmount ?? historyClaim.amount), stage: claimStage(historyClaim.status), message: historyClaim.error ?? undefined }]
    : []
  const failedIds = settle.run.filter(r => r.stage === 'failed').map(r => r.id)

  // Open and partly paid orders (Manage orders → Open / Partly paid), in the store being viewed.
  const pending = useMemo(() => {
    if (!intents) return null
    const now = Date.now()
    const live = intents.filter(i => isAskedOrder(i) && (i.status === 'pending' || i.status === 'partially_paid')
      && (!i.expiresAt || Date.parse(i.expiresAt) > now) && (!activeStore || inStore(i, activeStore.id)))
    return { count: live.length, due: live.reduce((t, i) => t + Math.max(0, i.amount - i.received), 0) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [intents, activeStore, mainStoreId])
  const openOrders = () => { setPayView('requests'); setTab('payments') }
  // Still owed by named customers (credit ledger), for the Customers row.
  const pendingCredit = useMemo(() => (intents ?? []).filter(i => (i.customerUsername || i.savedCustomerId) && (i.status === 'pending' || i.status === 'partially_paid')
    && (!i.expiresAt || Date.parse(i.expiresAt) > Date.now()) && (!activeStore || inStore(i, activeStore.id)))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
    .reduce((t, i) => t + Math.max(0, i.amount - i.received), 0), [intents, activeStore, mainStoreId])
  // Owed to you (19 Dec): unpaid bills + the credit book - the same figure Customers → Owes you adds up.
  const owedTotal = Math.round((pendingCredit + ledgerOwedTotal(ledger.customers, ledger.entries)) * 100) / 100
  const openOwed = () => navigate('/biz/customers?owes=1')

  // Order → its payments (badges and refunds on Manage orders).
  const paymentsByIntent = useMemo(() => {
    const m = new Map<string, MerchantPayment[]>()
    for (const p of raw) if (p.intentId) m.set(p.intentId, [...(m.get(p.intentId) ?? []), p])
    return m
  }, [raw])
  // Refund extra / refund a payment to a cancelled order: same checks as the payment's Refund.
  const refundFromOrder = async (p: MerchantPayment, amount: number) => {
    if (!canRefundMore(p.amount, refundedOf(p.id))) { toast('This payment is already fully refunded', 'error'); return }
    if (p.screenFlag) { toast('This address failed compliance screening - contact support', 'error'); return }
    const check = await checkRefundableSender(p.chain, p.from).catch(() => null)
    if (!check?.refundable) { toast(check?.reason ?? 'Could not check who sent this payment', 'error'); return }
    openRefund(p, amount)
  }

  const rawDetail = detail ? raw.find(p => p.id === detail.id) : undefined
  const detailRefunds = detail ? refundsOf.get(detail.id) ?? [] : []
  // Refunds sent from Arc by CCTP: on their way, or delivered (Circle's record of the burn).
  const [arcDelivery, setArcDelivery] = useState<Record<string, 'arriving' | 'delivered'>>({})
  const arcRefundKeys = detailRefunds.filter(r => r.route === 'cctp' && arcDelivery[r.txHash] !== 'delivered').map(r => r.txHash).join(',')
  useEffect(() => {
    if (!arcRefundKeys) return
    let live = true
    const look = () => arcRefundKeys.split(',').forEach(h => {
      void arcRefundDelivery(h).then(state => { if (live && state) setArcDelivery(m => m[h] === state ? m : { ...m, [h]: state }) })
    })
    look()
    const t = setInterval(look, 10_000)
    return () => { live = false; clearInterval(t) }
  }, [arcRefundKeys])
  const detailCanRefund = !!rawDetail && canRefundMore(rawDetail.amount, refundedOf(rawDetail.id))
  // The payer's history with this business, for the detail's customer card.
  const detailCustomer = useMemo(() => {
    if (!rawDetail) return undefined
    const key = (p: MerchantPayment) => p.customerUsername ? p.customerUsername.toLowerCase() : p.from.toLowerCase()
    const mine = netOf(raw.filter(p => key(p) === key(rawDetail)))
    return { payments: mine.length, total: money(mine.reduce((s, p) => s + p.amount, 0)) }
  }, [rawDetail, raw, netOf])

  // Opening a sub-view (Manage orders / Manage money) now reads like opening
  // any other page: the overview hub stays mounted and parallaxes left (the
  // "old page moves -28%" half of the app's shared page push), while the
  // sub-tab slides the full width in from the right over a dim veil with the
  // same edge shadow - the exact PageTransition / ScreenPush look. (Screen
  // overlays below already supply this themselves.)
  const subOpen = tab !== 'overview'
  // Payments tab: Manage orders / payments is the page itself (no slide, no back).
  const subRoot = root === 'payments' && tab === 'payments'
  const isDesktop = useMediaQuery(DESKTOP_QUERY)
  // Desktop: Account's settings and Payments' detail open in the right column.
  const sideScreens = isDesktop && root === 'account'
  const detailInline = isDesktop && root === 'payments'
  // Desktop Account opens on Business details (once, when the page opens).
  const openedProfile = useRef(false)
  useEffect(() => {
    if (openedProfile.current || !sideScreens || !rootScreen) return
    openedProfile.current = true
    if (stack.length <= 1) setStack([rootScreen, 'profile'])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when desktop Account opens
  }, [sideScreens])
  // Desktop: screens fade in the content area (no sliding), nothing shifts.
  const hubCovered = !isDesktop && (!!screen || subOpen) && root === 'home'
  // The hub (and the bottom tab bar) parallaxes left under a pushed page.
  const hubShift = useHubShift(hubCovered)
  // Manage orders / money shifts left too when a screen opens over it.
  const subCovered = !isDesktop && !!screen
  // Phone / browser Back from Manage orders / money returns to the overview.
  const closeSub = () => { if (root === 'payments') { setTab('payments'); return } setPayFilter('all'); setTab('overview') }
  useBackLayer(subOpen && !subRoot, closeSub)
  // The hub shows the bottom nav, so its body clears it (65px + safe area).
  // A sub-view covers the nav (like every other detail page), so its body
  // only needs the safe area.
  // Collect payment / Shop QR: the store chip in their title row.
  const screenStorePick = stores.length > 1 && activeStore
    ? { stores: storePickList, value: activeStore.id, onChange: pickStore, onManage: open('team') } : undefined
  const bodyPad = { paddingBottom: isDesktop ? 24 : 'var(--nav-space)' }
  const panelPad = { paddingBottom: 'calc(var(--safe-bottom) + 24px)' }
  const seeAllPayments = () => { setPayFilter('all'); setPayView('payments'); setTab('payments') }
  // Desktop: the shared 65/35 layout (DesktopTwoColumn) like P2P, Swap and
  // Multichain - the hub and every Business page in the main column (a stage
  // its screens push over), Verified payments on the right. One tree for
  // both, so resizing across the breakpoint keeps all state.
  // Desktop Home: the sales trend and how customers paid (store being viewed).
  const trendSales = useMemo(() => netOf(storeRaw).map(p => ({ createdAt: p.createdAt, amount: p.amount })), [storeRaw, netOf])
  const bars = useMemo(() => trendBars(trendRange, trendSales), [trendRange, trendSales])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- toRow reads the same inputs as the payment rows
  const mix = useMemo(() => paymentMix(netOf(periodRaw).map(p => ({ tag: toRow(p).via?.tag ?? 'Other', amount: p.amount }))), [periodRaw, netOf, payments])
  // Per business model (19 Dec): the catalogue's icon, low stock, and Close
  // the day in the evening for counters that take cash.
  const CatalogueIcon = ({ shop: Package, food: UtensilsCrossed, appointments: Scissors, invoices: FileText, bookings: BedDouble, recurring: Repeat } satisfies Record<BusinessModel, typeof Package>)[model.id]
  const lowItems = shopItems.filter(isLowStock)
  const cashCounter = model.id === 'shop' || model.id === 'food'
  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const soldToday = counterSales.some(x => x.status === 'completed' && Date.parse(x.createdAt) >= startOfToday && saleInStore(x))
  const closeNudge = cashCounter && soldToday && new Date().getHours() >= 18
  const stockNudge = lowItems.length > 0 ? { id: 'stock', label: `${lowItems.length} ${model.stock ? (lowItems.length === 1 ? model.item : model.catalogue.toLowerCase()) : (lowItems.length === 1 ? "item" : "items")} low on stock`, onClick: open('products') } : null
  const bookingsLeft = model.bookings ? upcomingToday(homeBookings.filter(b => !activeStore || !b.storeId || b.storeId === activeStore.id)) : []
  const plansDue = model.plans ? dueMembers(planMembers) : []
  const todayKey = new Date().toLocaleDateString('en-CA')
  const overdue = model.invoices ? (intents ?? []).filter(i => (i.status === 'pending' || i.status === 'partially_paid') && i.dueDate && i.dueDate < todayKey && (!activeStore || inStore(i, activeStore.id))) : []
  const modelNudges = [
    ...(bookingsLeft.length ? [{ id: 'bookings', label: `${bookingsLeft.length} booking${bookingsLeft.length === 1 ? '' : 's'} left today`, hint: `Next: ${bookingsLeft[0].customerName} at ${new Date(bookingsLeft[0].startsAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`, onClick: open('bookings') }] : []),
    ...(plansDue.length ? [{ id: 'plans', label: `${plansDue.length} plan${plansDue.length === 1 ? '' : 's'} due · charge them`, hint: 'They go into the credit book', onClick: open('plans') }] : []),
    ...(overdue.length ? [{ id: 'overdue', label: `${overdue.length} overdue invoice${overdue.length === 1 ? '' : 's'}`, hint: 'Past their pay-by date · remind them', onClick: openOrders }] : []),
  ]
  const setupSteps = [
    { id: 'item', label: `Add your first ${model.item}`, hint: 'Name and price - its icon is picked for you', done: shopItems.length > 0, onClick: open('products') },
    { id: 'paid', label: 'Take your first payment', hint: 'Show your QR or charge an amount', done: raw.length > 0 || counterSales.length > 0, onClick: () => { setCollectStart('qr'); open('receive')() } },
    { id: 'customer', label: `Save a ${terms.customer.toLowerCase()}`, hint: 'For credit, bills and reminders', done: ledger.customers.length > 0, onClick: () => navigate('/biz/customers') },
    { id: 'goal', label: 'Set a daily sales goal', hint: 'See how today is going', done: !!knownGoal, onClick: () => setGoalOpen(true) },
  ]
  const setupReady = loaded && itemsLoaded && ledgerLoaded && salesLoaded && knownGoal !== undefined
  const attention = [
    ...(pending && pending.count > 0 ? [{ id: 'orders', label: `${pending.count} ${(pending.count === 1 ? terms.order : terms.orders).toLowerCase()} waiting to be paid`,
      hint: `${money(pending.due)} due · remind or check them`, tone: 'warn' as const, onClick: openOrders }] : []),
    ...(settle.total > 0 ? [{ id: 'arriving', label: `${money(settle.total)} on other networks`, hint: 'Settle it to Arc to use it',
      onClick: () => navigate('/biz/balance') }] : []),
    ...(owedTotal > 0 ? [{ id: 'credit', label: `${money(owedTotal)} owed to you`, hint: `Unpaid bills and credit · see who owes`,
      tone: 'warn' as const, onClick: openOwed }] : []),
    ...(stockNudge ? [{ ...stockNudge, hint: lowItems.slice(0, 3).map(i => i.name).join(', '), tone: 'warn' as const }] : []),
    ...modelNudges.map(n => ({ ...n, tone: n.id === 'bookings' ? undefined : 'warn' as const })),
    ...(closeNudge ? [{ id: 'close', label: 'Close the day', hint: 'Count the cash drawer and share the summary', onClick: open('closeday') }] : []),
    ...(pinNudge ? [pinNudge] : []),
  ]
  // The right column, by page (desktop).
  const verifiedPanel = (count: number) => (
    <DesktopHistoryPanel title="Verified payments" onViewAll={locked ? undefined : seeAllPayments}>
      {!loaded ? <DesktopHistorySkeleton />
        : payments.length === 0 ? <DesktopHistoryEmpty label={locked ? 'Payments show up here once MeshPort approves your business' : 'No payments yet - open Collect payment to show your QR'} />
        : <div className="divide-y divide-border">{payments.slice(0, count).map(p => <PaymentRow key={p.id} payment={p} onClick={setDetail} />)}</div>}
    </DesktopHistoryPanel>
  )
  const sideColumn = () => {
    if (root === 'home' && !locked) return (
      <div className="flex flex-col gap-4 h-full min-h-0">
        <div className="flex-1 min-h-[240px]">{verifiedPanel(8)}</div>
        <div className="shrink-0"><NeedsAttentionCard items={attention} /></div>
      </div>
    )
    if (root === 'payments' && tab === 'payments' && payView === 'payments') return detail ? (
      <div className="rounded-[20px] bg-card border border-card-border min-h-full">
        <div className="flex items-center justify-between gap-3 px-5 pt-4 pb-1">
          <p className="text-[15px] font-bold text-text-primary">Payment</p>
          <button type="button" onClick={() => setDetail(null)} aria-label="Close" className="size-8 rounded-full flex items-center justify-center hover:bg-surface">
            <X className="size-4 text-text-muted" />
          </button>
        </div>
        {detailView(true)}
      </div>
    ) : <SidePlaceholder icon={<ReceiptText className="size-6 text-brand-text" />} title="Pick a payment" hint="Its details, refund and receipt open here." />
    if (root === 'balance') return <div className="-mx-5">{balanceView('side')}</div>
    // Customers and Account fill it themselves (the chosen customer, a setting).
    if (root === 'customers' || root === 'account') return (
      <div ref={setSideEl} className="relative h-full min-h-0">
        {root === 'account' && stack.length <= 1 && (
          <SidePlaceholder icon={<StoreIcon className="size-6 text-brand-text" />} title="Pick a setting" hint="It opens here, beside the list." />
        )}
      </div>
    )
    return verifiedPanel(30)
  }
  const detailView = (inline: boolean) => (
    <PaymentDetailSheet inline={inline} payment={inline || !detailInline ? detail : null} explorerUrl={rawDetail ? explorerTxUrl(rawDetail.chain, rawDetail.txHash) ?? undefined : undefined}
        onClose={() => setDetail(null)} onSettle={() => { setDetail(null); navigate('/biz/balance') }}
        onReceipt={() => { if (rawDetail) { setReceiptFor(rawDetail); setDetail(null); child('receipt') } }}
        onRefund={rawDetail && detailCanRefund && sender?.id === rawDetail.id && sender.check?.refundable ? () => { openRefund(rawDetail); setDetail(null) } : undefined}
        refundNote={sender?.id === detail?.id ? (sender?.check ? sender.check.reason : 'Checking who sent this payment…') : undefined}
        wallet={rawDetail && !rawDetail.customerUsername && rawDetail.method !== 'own_transfer' ? rawDetail.from : undefined}
        onCopyWallet={rawDetail ? () => { void copyToClipboard(rawDetail.from).then(ok => toast(ok ? 'Address copied' : 'Could not copy', ok ? 'success' : 'error')) } : undefined}
        customer={detailCustomer} store={rawDetail && stores.length ? stores.find(st => st.id === storeOf(rawDetail))?.name : undefined}
        via={detail?.via ? [detail.via.tag, detail.via.detail].filter(Boolean).join(' · ') : undefined} staff={detail?.staff ?? undefined} reference={detail?.reference ?? undefined}
        settlement={(() => {
          const rec = rawDetail?.settlementId ? (records ?? []).find(r => r.id === rawDetail.settlementId) : undefined
          return rec ? { code: rec.code, onOpen: () => { setDetail(null); openRecord(rec.id) } } : undefined
        })()}
        onChat={rawDetail?.customerUsername ? () => { const u = rawDetail.customerUsername!; setDetail(null); void openChat(u) } : undefined}
        refunds={detailRefunds.map(r => ({ id: r.id, amount: money(r.amount), reason: r.reason, when: r.createdAt, chainLabel: chainLabel(r.chain),
          status: r.route === 'cctp' ? (arcDelivery[r.txHash] === 'delivered' ? 'Delivered' : arcDelivery[r.txHash] === 'arriving' ? 'On its way' : undefined) : undefined,
          txUrl: explorerTxUrl(r.route === 'chain' ? r.chain : 'Arc_Testnet', r.txHash) ?? undefined }))}
        refundTotals={rawDetail && detailRefunds.length ? { refunded: money(refundedOf(rawDetail.id)), left: money(kept(rawDetail)) } : undefined}
        charges={rawDetail?.fee && rawDetail.fee > 0 ? (() => {
          const returned = feeReturns.get(rawDetail.id) ?? 0
          const received = rawDetail.amount - rawDetail.fee + returned
          const refunded = refundedOf(rawDetail.id)
          return {
            fee: smallUsd(rawDetail.fee),
            rate: String(Math.round(rawDetail.fee / rawDetail.amount * 1000) / 10),
            returned: returned ? smallUsd(returned) : undefined,
            received: smallUsd(received),
            // Refunded: the box ends with what the business keeps, not the full amount.
            ...(refunded > 0 ? { refunded: smallUsd(refunded), kept: smallUsd(Math.max(0, received - refunded)) } : {}),
          }
        })() : undefined} />
  )
  // Balance: one view, or (desktop) split - other networks in the right column.
  const balanceView = (part: 'all' | 'main' | 'side') => (
    <BizBalanceView part={part} notice={balanceNotice} sinceCashOut={sinceCashOut}
              total={money(arcAssets.total + settle.total)} ready={money(arcAssets.total)} arriving={money(settle.total)} scanning={scanning}
              tokens={arcAssets.rows.map(r => ({ symbol: r.symbol, name: r.name, icon: r.icon,
                amount: `${r.symbol === 'cirBTC' ? trimZeros(r.amount.toFixed(r.amount && r.amount < 0.0001 ? 8 : 6)) : r.amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${r.symbol}`,
                value: r.usd === null ? null : money(r.usd) }))}
              chains={(settle.chains ?? []).map(c => ({ id: c.id, label: c.label, logo: c.logo, amount: c.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                onMove: () => beginSettleOne(c.id), moveDisabled: settle.running || c.balance < settle.singleMin,
                note: c.balance < settle.singleMin ? `Needs ${money(settle.singleMin)} to settle` : undefined }))}
              networks={(settle.allChains ?? []).map(c => ({ id: c.id, label: c.label, logo: c.logo }))}
              moveAll={{ enabled: !scanning && settle.ready && !settle.running && settle.due.length > 0, running: settle.running,
                label: settle.running ? 'Settling…' : settle.due.length === 0 ? `Needs ${money(settle.singleMin)} on a network to settle`
                  : !settle.ready ? `Settle all again in ${inWords(settle.nextAt - Date.now())}` : `Settle all to Arc · ${money(settle.total)}` }}
              onMoveAll={() => beginSettle()} onRefresh={settle.rescan}
              onCashOut={open('cashout')} onPayStaff={open('payouts')} onSwap={() => navigate('/swap')} onTransfer={() => navigate('/multichain')}
              history={historyItems} onHistory={openHistory}
              lastRun={settle.run.length ? { running: settle.running, onOpen: () => { setHistoryId(null); setProgressOpen(true) } } : undefined} />
  )
  // Home's cards (the phone's Home; desktop puts them in the left column).
  const homeView = (
            <BizHomeView loading={!loaded || !storesLoaded || (intents === null && !intentsWaitOver)} banner={banner} periodLabel={period.label} onPeriod={() => setPeriodSheet(true)}
              total={money(today.total)} trend={<TrendChip pct={trend} compare={period.compareLabel} />}
              net={today.charges > 0 ? `Net ${money(today.total - today.charges)} · after ${smallUsd(today.charges)} payment charges` : undefined}
              stats={{ count: today.count, average: money(today.average), openOrders: pending ? pending.count : null }}
              waiting={pending && pending.count > 0 ? {
                text: `Waiting to be paid · ${money(pending.due)} · ${pending.count} ${pending.count === 1 ? terms.order.toLowerCase() : terms.orders.toLowerCase()}`,
                hint: pendingCredit > 0 ? `${money(pendingCredit)} from MeshPort ${terms.customers.toLowerCase()} · remind them` : 'Bills and requests not paid yet',
                onClick: openOrders,
              } : undefined}
              businessWide={businessWideNow ? {
                text: `Paid to the business · ${money(businessWideNow.total)} · ${businessWideNow.count} payment${businessWideNow.count === 1 ? '' : 's'}`,
                hint: 'By username or address - not counted in a store',
                onClick: () => navigate('/biz/payments?counter=Business'),
              } : undefined}
              // Home (27 Nov): Today / Yesterday / 7 days on the sales
              // card, then titled groups of four with View all.
              periodTabs={(['today', 'yesterday', 'week'] as const).map(id => ({ id, label: id === 'today' ? 'Today' : id === 'yesterday' ? 'Yesterday' : '7 days',
                on: period.id === id, onPick: () => choosePeriod({ id, from: '', to: '' }) }))}
              goal={!isMerchant || period.id !== 'today' ? null : knownGoal === undefined ? { pending: true } : knownGoal ? (() => {
                const g = knownGoal, pct = today.total / g * 100
                return { pct, reached: today.total >= g, onClick: () => setGoalOpen(true),
                  text: today.total >= g ? `Goal reached 🎉 · ${money(today.total)} of ${money(g)}` : `${money(today.total)} of ${money(g)} goal · ${Math.floor(pct)}%` }
              })() : { set: () => setGoalOpen(true) }}
              address={walletAddress}
              third={{ value: stores.length > 1 ? money(today.onArc) : money(arcBalance), label: 'Ready to cash out', onClick: () => navigate('/biz/balance') }}
              sections={[
                // One way to do each thing (19 Dec): New sale covers bills; Show QR
                // leads to counter QRs and Check a QR; Customers holds the credit book.
                // The first action in the business's words (19 Dec): New sale,
                // New order, Charge, Invoice, Book or Bill.
                { id: 'accept', title: 'Get paid', items: [
                  { id: 'sale', icon: model.invoices ? FileText : model.id === 'food' ? UtensilsCrossed : model.bookings && model.capacity ? BedDouble : model.id === 'appointments' ? Scissors : ShoppingCart, label: model.sell, tint: 'peach', onClick: open('checkout') },
                  { id: 'qr', icon: QrCode, label: 'Show QR', tint: 'mint', onClick: () => { setCollectStart('qr'); open('receive')() } },
                  { id: 'charge', icon: BadgeDollarSign, label: model.sell === 'Charge' ? 'Quick charge' : 'Charge', tint: 'butter', onClick: () => { setCollectStart('charge'); open('receive')() } },
                  { id: 'link', icon: Link2, label: 'Pay links', tint: 'sky', onClick: open('links') },
                ] },
                { id: 'manage', title: model.id === 'shop' ? 'Your shop' : 'Your business', items: [
                  // Nothing that's already a tab below (Customers, Balance) - 28 Nov.
                  // Counters that take cash get Close the day; Reviews stays in Account.
                  { id: 'products', icon: CatalogueIcon, label: model.catalogue, tint: 'butter', onClick: open('products') },
                  ...(model.bookings ? [{ id: 'bookings', icon: CalendarDays, label: 'Bookings', tint: 'sky' as const, onClick: open('bookings') }] : []),
                  ...(model.plans ? [{ id: 'plans', icon: Repeat, label: 'Members', tint: 'sky' as const, onClick: open('plans') }] : []),
                  ...(cashCounter ? [{ id: 'closeday', icon: CalendarCheck, label: 'Close day', tint: 'sky' as const, onClick: open('closeday') }] : []),
                  { id: 'staff', icon: Users, label: `${terms.stores} & staff`, tint: 'mint', onClick: open('team') },
                  { id: 'reports', icon: BarChart2, label: 'Reports', tint: 'peach', onClick: open('reports') },
                  ...(cashCounter || model.bookings || model.plans ? [] : [{ id: 'reviews', icon: Star, label: 'Reviews', tint: 'sky' as const, onClick: open('reviews') }]),
                ] },
                { id: 'money', title: 'Money', items: [
                  // One Pay (one person, a QR, or staff & suppliers at once) and Refund (28 Nov).
                  { id: 'cashout', icon: Banknote, label: 'Cash out', tint: 'mint', onClick: open('cashout') },
                  { id: 'pay', icon: Send, label: 'Pay', tint: 'butter', onClick: () => setPayChoice(true) },
                  { id: 'swap', icon: ArrowLeftRight, label: 'Swap', tint: 'sky', onClick: () => navigate('/swap') },
                  { id: 'refund', icon: Undo2, label: 'Refund', tint: 'peach', onClick: () => navigate('/biz/payments?refund=1') },
                ] },
              ]}
              onOpenOrders={openOrders}
              onQr={() => { setCollectStart('qr'); open('receive')() }}
              onCharge={() => { setCollectStart('charge'); open('receive')() }}
              onBill={open('checkout')}
              onPayLink={sharePayLink}
              available={stores.length > 1 ? money(today.onArc) : money(arcBalance)} availableLabel={stores.length > 1 ? 'On Arc' : undefined}
              arriving={settle.total > 0 ? money(settle.total) : null} arrivingBusy={scanning && settle.total <= 0}
              onMove={() => beginSettle()} onMoney={() => navigate('/biz/balance')}
              onCashOut={open('cashout')} onPayStaff={open('payouts')}
              attention={[
                ...(settle.total > 0 ? [{ id: 'arriving', label: `${money(settle.total)} on other networks · Settle`, tone: 'brand' as const, onClick: () => beginSettle() }] : []),
                ...(stockNudge ? [{ ...stockNudge, tone: 'warning' as const }] : []),
                ...modelNudges.map(n => ({ id: n.id, label: n.label, onClick: n.onClick, ...(n.id === 'bookings' ? {} : { tone: 'warning' as const }) })),
                ...(closeNudge ? [{ id: 'close', label: 'Close the day', onClick: open('closeday') }] : []),
                ...(pinNudge ? [{ id: pinNudge.id, label: pinNudge.label, onClick: pinNudge.onClick }] : []),
              ]}
              setup={setupReady ? <SetupChecklist steps={setupSteps} /> : undefined}
              recent={payments.slice(0, 5)} onSeeAll={() => navigate('/biz/payments')} onPayment={setDetail} hideRecent={isDesktop} />
  )
  const hubTop = <>
    <BusinessHeader desktop={isDesktop} storeName={storeName} handle={handle}
      status={headerStatus} voiceOn={voice.enabled}
      onVoice={() => setVoiceOpen(true)}
      // Phone Home: with the bell, on the page colour like personal Home
      // (15 Dec 2026: no band). No menu button: Account is a tab.
      {...(!isDesktop && root === 'home'
        ? { onBell: () => navigate('/notifications'), bellDot: unreadCount > 0 }
        : {})}
      // Home: the address is on the sales card (with copy), not under the name.
      avatarName={storeName} avatarUrl={userAvatar ?? undefined} address={root === 'home' && !locked ? undefined : walletAddress} />
    {stores.length > 1 && activeStore && (
      <div className="px-5 pb-2">
        <StorePicker stores={storePickList} value={activeStore.id} onChange={pickStore} onManage={open('team')}
          label="Showing store" hint="Sales, payments, requests and the QR show this store only" />
      </div>
    )}
  </>
  return (
    <DesktopTwoColumn isDesktop={isDesktop} stage className="bg-bg"
      phoneClassName="relative flex flex-col h-full min-h-0 bg-bg overflow-hidden"
      main={<>
      {/* ── Overview hub: always mounted; parallaxes left under a sub-view ── */}
      {root === 'home' && <div className="flex-1 min-h-0 flex flex-col" style={hubShift}>
        {/* The business, then (several stores) the one store everything below
            is for, with Switch - never every store mixed together. */}
        {isDesktop && hubTop}
        <div className="flex-1 min-h-0 overflow-y-auto relative" style={bodyPad}>
          {/* Phone: the header sits inside the scroll box (sticky glass), so
              the hub scrolls under it like Home. */}
          {!isDesktop && hubTop}
          {locked && <LockedHubView banner={banner} terms={terms} />}
          {!locked && (isDesktop ? (
            // Desktop (29 Nov): the phone's Home cards beside the sales trend,
            // tiles and how customers paid; one column under 1400px.
            <div className="grid grid-cols-1 min-[1400px]:grid-cols-2 gap-x-5 items-start">
              <div className="min-w-0">{homeView}</div>
              <div className="min-w-0 flex flex-col gap-4 px-5 min-[1400px]:pl-0 pt-1 pb-6">
                <SalesTrendCard range={trendRange} onRange={setTrendRange} bars={bars} total={money(bars.reduce((t, b) => t + b.value, 0))}
                  peak={trendPeak(trendRange, bars)} money={money} />
                <DesktopTiles tiles={[
                  { label: 'Sales', value: String(today.count), onClick: () => navigate(`/biz/payments?date=${period.id === 'custom' ? 'all' : period.id}`) },
                  { label: terms.customers, value: String(today.customers), onClick: () => navigate('/biz/customers') },
                  { label: 'Owed to you', value: money(owedTotal), tone: owedTotal > 0 ? 'warn' : undefined, onClick: openOwed },
                ]} />
                <PaymentMixCard periodLabel={period.label} rows={mix.map(m => ({ label: m.label, amount: money(m.total), pct: m.pct }))} />
              </div>
            </div>
          ) : homeView)}
        </div>
      </div>}

      {/* ── Balance tab: every token on Arc + USDC waiting on other networks ── */}
      {root === 'balance' && (
        <div className="absolute inset-0 flex flex-col bg-bg" style={{ zIndex: 1 }}>
          <header className={`header-row gap-3 px-5 ${isDesktop ? 'pt-0' : 'pt-header'} pb-header`}><h1 className="header-title">Balance</h1></header>
          <div className="flex-1 min-h-0 overflow-y-auto" style={bodyPad}>
            {balanceView(isDesktop ? 'main' : 'all')}
          </div>
        </div>
      )}

      {/* ── Manage orders / Manage money: a full page that slides in from the
          right over a dim veil with the edge shadow - the same page push the
          rest of the app uses. Like every other detail page (Pay, Receive) and
          the Business screens, it covers the bottom nav (fixed, z-40). ── */}
      <SubLayer root={subRoot} open={subOpen} covered={subCovered}>
             <div className={`relative w-full flex flex-col h-full ${isDesktop ? '' : 'max-w-md'}`}>
              {/* Payments and Settlements open from Overview (See all, the settle
                  bar, the menu) and come back with the arrow - no tab bar. */}
              <header className={`header-row gap-3 px-5 ${isDesktop ? 'pt-0' : 'pt-header'} pb-header`}>
                {(!subRoot || payView === 'requests') && <button type="button" aria-label="Back" onClick={subRoot ? () => setPayView('payments') : closeSub} className="back-btn">
                  <ArrowLeft className="w-5 h-5 text-text-primary" />
                </button>}
                <h1 className="header-title">{subRoot ? (payView === 'requests' ? 'Waiting to be paid' : 'Payments') : tab === 'payments' ? `Manage ${terms.orders.toLowerCase()}` : 'Manage money'}</h1>
                {tab === 'payments' && stores.length > 1 && <span className="ml-auto mr-2 text-xs text-text-muted truncate">{activeStore?.name}</span>}
              </header>
              {/* Payments tab: money in, or money the business sent (staff, suppliers). */}
              {tab === 'payments' && subRoot && payView !== 'requests' && <div className="px-5 pt-1">
                <div className="flex gap-1 p-1 rounded-[14px]" style={SEG_BOX} role="tablist" aria-label="Received or paid out">
                  {([['payments', 'Received'], ['paidout', 'Paid out']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={payView === id} onClick={() => setPayView(id)}
                      className="flex-1 h-9 rounded-[11px] text-[14px] font-semibold transition-colors" style={segBtn(payView === id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>}
              {tab === 'payments' && !subRoot && <div className="px-5 pt-2">
                <div className="flex gap-1 p-1 rounded-[14px]" style={SEG_BOX} role="tablist" aria-label="Orders or payments">
                  {([['requests', terms.orders], ['payments', 'Payments']] as const).map(([id, label]) => (
                    <button key={id} type="button" role="tab" aria-selected={payView === id} onClick={() => setPayView(id)}
                      className="flex-1 h-9 rounded-[11px] text-[14px] font-semibold transition-colors" style={segBtn(payView === id)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>}
              <div className="flex-1 min-h-0 overflow-y-auto" style={subRoot ? bodyPad : panelPad}>
                {tab === 'payments' && payView === 'paidout' && <Suspense fallback={null}><PaidOutView walletAddress={walletAddress ?? null} /></Suspense>}
                {tab === 'payments' && payView === 'requests' && <RequestsList active storeId={activeStore?.id ?? null} mainStoreId={mainStoreId}
                  storeName={storeName} storeNameOf={i => stores.find(st => st.id === (i.storeId ?? mainStoreId))?.name ?? null} paymentsOf={i => paymentsByIntent.get(i.id) ?? []} refundedOf={p => refundedOf(p.id)} onRefund={refundFromOrder} />}
                {tab === 'payments' && payView === 'payments' && (subRoot
                  ? <BizPaymentsView loading={!loaded} payments={payList} onPayment={setDetail} refundedOf={refundedOf} initialStore={query.get('counter') ?? ''}
                      initialDate={query.get('refund') === '1' ? 'week' : paymentsDateParam(query.get('date'))}
                      openOrders={pending ? { count: pending.count, onOpen: () => setPayView('requests') } : undefined} onDownload={open('reports')}
                      header={query.get('refund') === '1' ? (
                        <div className="mx-5 mt-2 mb-1 flex items-center gap-3 rounded-2xl border border-card-border bg-surface px-4 py-3">
                          <Undo2 className="size-5 text-brand-text shrink-0" />
                          <span className="flex-1 min-w-0 text-[13px] text-text-secondary"><b className="block text-text-primary text-sm">Refund a payment</b>Tap the payment to refund, then Refund.</span>
                          <button type="button" aria-label="Close" onClick={() => navigate('/biz/payments', { replace: true })} className="size-8 rounded-full flex items-center justify-center active:bg-border/40">
                            <X className="size-4 text-text-muted" />
                          </button>
                        </div>
                      ) : undefined} />
                  : <PaymentsView key={payFilter} initialFilter={payFilter} loading={!loaded} payments={payList} onPayment={setDetail} />)}
                {tab === 'settlements' && <div className="mx-5 mt-2 mb-1"><ArcBalanceCard amount={money(arcBalance)} note="Ready to spend, refund or cash out"
                  action={<span className="flex gap-2 shrink-0">
                    <button type="button" onClick={open('payouts')} className="min-h-[40px] px-3.5 rounded-xl border border-border bg-card text-text-primary text-[13px] font-semibold active:bg-border/30">Pay staff</button>
                    <button type="button" onClick={open('cashout')} className="min-h-[40px] px-3.5 rounded-xl bg-brand text-white text-[13px] font-semibold active:opacity-90">Cash out</button>
                  </span>} /></div>}
                {tab === 'settlements' && (
                  <SettlementsView scanning={scanning}
                    chains={(settle.allChains ?? []).map(c => ({ id: c.id, label: c.label, logo: c.logo, balance: money(c.balance),
                      onSettle: () => beginSettleOne(c.id), settleDisabled: settle.running || c.balance < settle.singleMin }))}
                    total={money(settle.total)}
                    settle={{ enabled: !scanning && settle.ready && !settle.running && settle.due.length > 0, label: settleLabel, note: settleNote }}
                    onSettle={() => beginSettle()} onRefresh={settle.rescan}
                    history={historyItems} onHistory={openHistory}
                    lastRun={settle.run.length ? { running: settle.running, onOpen: () => { setHistoryId(null); setProgressOpen(true) } } : undefined} />
                )}
              </div>
             </div>
      </SubLayer>

      {detailView(false)}

      <ActionSheet open={payChoice} onClose={() => setPayChoice(false)} id="biz-pay-choice">
        <div className="px-5 pt-2 pb-5">
          <p className="text-base font-bold text-text-primary mb-3">Pay</p>
          <div className="rounded-2xl border border-card-border bg-surface divide-y divide-border overflow-hidden">
            {[
              { icon: <UserRound className="size-5" />, label: 'Pay one person', hint: 'Username, address or contact', go: () => navigate('/pay') },
              { icon: <ScanLine className="size-5" />, label: 'Scan & pay', hint: "A supplier's or shop's QR", go: () => navigate('/scanner') },
              { icon: <Users className="size-5" />, label: 'Pay staff & suppliers', hint: 'Many people at once - salaries, bills', go: () => open('payouts')() },
              { icon: <Globe className="size-5" />, label: 'Send to another network', hint: 'USDC to a wallet on Base, Ethereum, Solana…', go: () => navigate('/multichain') },
            ].map(o => (
              <button key={o.label} type="button" onClick={() => { setPayChoice(false); o.go() }}
                className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-card">
                <span className="size-9 rounded-xl flex items-center justify-center bg-brand/10 text-brand-text shrink-0">{o.icon}</span>
                <span className="flex-1 min-w-0"><span className="block text-sm font-semibold text-text-primary">{o.label}</span><span className="block text-xs text-text-muted truncate">{o.hint}</span></span>
                <ChevronRight className="size-4 text-text-muted shrink-0" />
              </button>
            ))}
          </div>
        </div>
      </ActionSheet>

      <RefundSheet open={!!refundFor} amount={refundShown ? money(refundShownLeft) : ''} customer={refundShown ? who(refundShown) : ''}
        already={refundShown && refundedOf(refundShown.id) > 0 ? `${money(refundedOf(refundShown.id))} of ${money(refundShown.amount)} already refunded` : undefined}
        reasons={REFUND_REASONS} reason={refundReason} onReason={setRefundReason} note={refundNote} onNote={setRefundNote}
        value={refundAmount} onValue={setRefundAmount} max={refundShown ? refundShownLeft : undefined}
        busy={refundBusy} error={refundError} onConfirm={confirmRefund} onClose={() => { if (!refundBusy) setRefundFor(null) }}
        destinations={refundShown && canRefundFromArc(refundShown.chain) ? [
          { id: 'cctp', label: 'From Arc', hint: `Your Arc balance · arrives on ${chainLabel(refundShown.chain)}` },
          { id: 'chain', label: `From ${chainLabel(refundShown.chain)}`,
            hint: chainLeft === null ? `Checking your ${chainLabel(refundShown.chain)} balance…` : `Your ${money(chainLeft)} there` },
        ] : undefined}
        destination={refundDest}
        onDestination={id => { if (!refundBusy) setRefundDest(id === 'cctp' ? 'cctp' : 'chain') }}
        blocked={refundBlocked}
        note2={refundShown && refundShown.chain !== 'Arc_Testnet'
          ? (refundDest === 'cctp'
            ? `Sent from your Arc balance to their wallet on ${chainLabel(refundShown.chain)} over Circle CCTP. ${!quoteNow?.quote
              ? "Any Circle fee is added on top, so they get exactly the refund."
              : quoteNow.quote.fee > 0
                ? `Circle's fee of ${smallUsd(quoteNow.quote.fee)} is added on top, so they get exactly ${money(quoteNow.quote.amount)} (${money(quoteNow.quote.total)} from Arc in all).`
                : `No Circle fee on this route - they get exactly ${money(quoteNow.quote.amount)}, plus a little Arc gas from you.`} Usually arrives within a minute.`
            : `Sent from your USDC on ${chainLabel(refundShown.chain)}, straight to their wallet - MeshPort pays the gas.${chainLeft === null ? '' : ` You have ${money(chainLeft)} there.`}`)
          : undefined} />

      <SettleProgressSheet open={progressOpen || !!historyClaim || !!viewRecordId} running={progressOpen && settle.running} rows={progressRows}
        onClose={() => { setProgressOpen(false); setHistoryId(null); setViewRecordId(null) }}
        onRetryFailed={() => { if (failedIds.length) beginSettle(failedIds); else { setViewRecordId(null); beginSettle() } }}
        onTrack={id => { const c = settle.run.find(r => r.id === id)?.claimId; if (c) { setProgressOpen(false); setHistoryAsCard(false); setHistoryId(c) } }}
        title={historyClaim && !sheetRecord ? `Settling from ${chainLabel(historyClaim.sourceChain)}`
          : progressRows.length === 1 && progressRows[0].stage !== 'skipped' ? `Settling from ${progressRows[0].label}` : undefined}
        startedAt={sheetRecord?.createdAt ?? historyClaim?.createdAt}
        code={sheetRecord?.code}
        totals={sheetRecord ? { expected: sheetRecord.expectedTotal, arrived: sheetRecord.arrivedTotal, fees: sheetRecord.feesTotal } : undefined}
        arcTransfers={sheetRecord ? new Set(sheetRecord.legs.map(l => l.arcTxHash).filter(Boolean)).size : undefined}
        onReceipt={sheetRecord && sheetRecord.status !== 'running' ? () => { setProgressOpen(false); setViewRecordId(null); setRecordReceiptId(sheetRecord.id) } : undefined}
        onSettleSkipped={sheetRecord && sheetRecord.legs.some(l => l.status === 'skipped') && !settle.running ? () => settleSkipped(sheetRecord)
          : !sheetRecord && skippedIds.length && !settle.running ? () => beginSettle(skippedIds) : undefined}
        onRecover={sheetRecord ? id => { void recoverLeg(id) } : undefined} />

      {receiptRecord && <TxDetailPage detail={settlementRecordDetail(receiptRecord, { handle: username ? `${username.replace(/\.arc$/i, '')}.arc` : undefined, address: walletAddress || undefined })}
        onClose={() => setRecordReceiptId(null)} />}

      {historyCard && <TxDetailPage detail={settlementDetail(historyCard, { handle: username ? `${username.replace(/\.arc$/i, '')}.arc` : undefined, address: walletAddress || undefined })}
        onClose={() => { setHistoryId(null); setHistoryAsCard(false) }} />}

      <PinSheet open={!!pin} title={pinShown?.kind === 'refund' ? 'Confirm refund' : 'Confirm settle'}
        // Desktop: the refund popup (z 200) stays open under it - the passcode opened behind it.
        zIndex={isDesktop ? 210 : undefined}
        // Refund: the amount; settle: the balances moved to Arc.
        subtitle={pinShown?.kind === 'refund' ? `Send ${money(Number(refundAmount) || 0)} back to ${refundShown ? who(refundShown) : 'the customer'}${refundShown && refundShown.chain !== 'Arc_Testnet' && refundDest === 'cctp'
            ? ` on ${chainLabel(refundShown.chain)}${quoteNow?.quote && quoteNow.quote.fee > 0 ? ` (+${smallUsd(quoteNow.quote.fee)} Circle fee)` : ''}` : ''}`
          : pinShown?.kind === 'one' ? `Settle ${money((chains ?? []).find(c => c.id === pinShown.chainId)?.balance ?? 0)} from ${chainLabel(pinShown.chainId)} to Arc`
          : `Settle ${money(pinShown?.kind === 'settle' && pinShown.retry ? settle.run.filter(r => pinShown.retry!.includes(r.id)).reduce((s, r) => s + r.balance, 0) : settle.total)} to your Arc balance`}
        bioVerb={pinShown?.kind === 'refund' ? 'Refund' : 'Settle'}
        value={pinValue} onChange={v => { setPinValue(v); setPinError(undefined) }}
        error={pinError} onComplete={code => { void onPin(code) }} onClose={() => setPin(null)} />

      <GoalSheet open={goalOpen} goal={alerts?.dailyGoal ?? null} saving={goalSaving} onSave={saveGoal} onClose={() => setGoalOpen(false)}
        suggestions={goalOpen ? goalSuggestions(avgDay) : []} />
      <SummarySheet open={alertsOpen} onClose={() => setAlertsOpen(false)} value={alerts ?? DEFAULT_ALERTS}
        timeZone={(alerts ?? DEFAULT_ALERTS).timeZone} saving={alertsSaving} hourLabel={hourLabel} weekdays={WEEKDAYS}
        onChange={changeAlerts} />
      <VoiceSheet open={voiceOpen} enabled={voice.enabled} vibrate={voice.vibrate}
        minAmount={voice.minAmount} minChoices={MIN_AMOUNTS} testLine={spokenLine(24.5)} today={alertsToday}
        onToggle={() => setVoiceAlerts({ enabled: !voice.enabled })}
        onVibrate={() => setVoiceAlerts({ vibrate: !voice.vibrate })}
        onMinAmount={n => setVoiceAlerts({ minAmount: n })}
        onTest={() => speakPayment(24.5, { test: true })} onClose={() => setVoiceOpen(false)} />

      {level('tools', (
        <ToolsScreen open={stack.includes('tools')} onBack={back} title={rootScreen === 'tools' ? 'Account' : 'Business tools'}
          onOpen={(id: ToolId) => {
            if (id === 'voice') { setVoiceOpen(true); return }
            if (id === 'summaries') { setAlertsOpen(true); if (!alerts) getBusinessAlerts().then(setAlerts).catch(() => {}); return }
            if (id === 'attendance') { openFromTools('attendance'); return }
            const link: Partial<Record<ToolId, string>> = { pay: '/pay', swap: '/swap', multichain: '/multichain', settings: '/profile' }
            const to = link[id]
            if (to) { navigate(to); return }
            openFromTools(id as ScreenId)
          }}
          header={rootScreen === 'tools' ? (
            // The business card (28 Nov): name, badge, handle, Business ID.
            <button type="button" onClick={() => openFromTools('profile')}
              className="w-full flex items-center gap-3 rounded-2xl bg-card soft-card px-4 py-4 text-left active:bg-border/20">
              <Avatar name={accountStoreName || storeName} src={userAvatar ?? undefined} size="lg" />
              <span className="flex-1 min-w-0">
                <span className="flex items-center gap-1 text-[17px] font-bold text-text-primary"><span className="truncate">{accountStoreName || storeName}</span>
                  {headerStatus === 'verified' && <BadgeCheck className="size-4 text-brand-text shrink-0" aria-label="Verified business" />}</span>
                <span className="block text-[13px] text-link truncate">{handle}</span>
                {application?.id && <span className="block text-xs text-text-muted mt-0.5">Business ID {businessIdOf(application.id)}</span>}
              </span>
              <ChevronRight className="size-4 text-text-muted shrink-0" />
            </button>
          ) : undefined}
          groups={[
            // One menu for the Account tab and the header's Business tools (19 Dec).
            { title: 'My business', rows: [
              { id: 'profile', label: 'Business details', hint: `${headerStatus === 'verified' ? 'Verified' : 'Complete your application'} · name, logo, tax ID` },
              { id: 'team', label: `${terms.stores} & staff`, hint: stores.length ? `${stores.length} ${stores.length === 1 ? 'store' : 'stores'} · staff and attendance` : 'Add outlets, invite cashiers' },
              { id: 'products', label: model.stock ? `${model.catalogue} & stock` : model.catalogue, hint: shopItems.some(isLowStock) ? `${shopItems.filter(isLowStock).length} low on stock` : 'Prices, purchase prices and stock' },
              { id: 'links', label: 'Payment links', hint: payLinks.length ? `${payLinks.filter(l => l.active).length} active` : 'Sell a product or a fixed price by link' },
              { id: 'counters', label: 'Counter QRs', hint: counters.length ? `${counters.length} counter${counters.length === 1 ? '' : 's'} · check a QR` : 'A QR for each till · check a QR' },
              { id: 'reviews', label: 'Reviews', hint: 'What customers say · reply to them' },
              { id: 'offers', label: 'Offers & notices', hint: 'On your shop page and pay screen' },
              { id: 'reports', label: 'Reports', hint: 'All sales, profit, cash in drawer · statement, CSV and PDF' },
              ...(model.bookings ? [{ id: 'bookings' as const, label: 'Bookings', hint: 'Appointments and reservations · reminders' }] : []),
              ...(model.plans ? [{ id: 'plans' as const, label: 'Members & plans', hint: 'Who pays every week or month · charge what is due' }] : []),
              { id: 'closeday', label: 'Close the day', hint: 'Count the cash drawer · share the day\'s summary' },
              { id: 'activity', label: 'Activity log', hint: 'Who billed, refunded, settled · you and staff' },
            ] },
            { title: 'Money', rows: [
              { id: 'cashout', label: 'Cash out', hint: 'To your bank, in your currency' },
              { id: 'payouts', label: 'Pay staff & suppliers', hint: 'Salary and suppliers · everyone in one payment' },
            ] },
            { title: 'Settings', rows: [
              { id: 'voice', label: 'Payment alerts', hint: voice.enabled ? `Voice on${voice.minAmount ? ` · above $${voice.minAmount}` : ''}` : 'Voice off' },
              { id: 'paysettings', label: 'Payment settings', hint: directToArc === false ? 'Receive straight on Arc · off' : 'Receive straight on Arc · on' },
              { id: 'limits', label: 'Limits & charges', hint: 'What MeshPort charges · payment limits' },
              { id: 'appsettings', label: 'App settings', hint: 'Alerts, security, country, log out' },
              { id: 'help', label: 'Help & disputes', hint: 'Customer says they paid' },
            ] },
          ]} />
      ))}


      <DateRangeSheet open={!!rangeSheet} from={rangeShown?.from ?? ''} to={rangeShown?.to ?? ''}
        onFrom={v => setRangeSheet(r => r && { ...r, from: v })} onTo={v => setRangeSheet(r => r && { ...r, to: v })}
        presets={[{ id: '30', label: 'Last 30 days' }, { id: 'lastmonth', label: 'Last month' }, { id: 'year', label: 'This year' }]}
        onPreset={id => {
          const d = new Date(), iso = (x: Date) => x.toLocaleDateString('en-CA')
          const r = id === '30' ? { from: iso(new Date(Date.now() - 29 * 86_400_000)), to: iso(d) }
            : id === 'lastmonth' ? { from: iso(new Date(d.getFullYear(), d.getMonth() - 1, 1)), to: iso(new Date(d.getFullYear(), d.getMonth(), 0)) }
            : { from: iso(new Date(d.getFullYear(), 0, 1)), to: iso(d) }
          setRangeSheet(r)
        }}
        onApply={() => {
          if (rangeSheet?.from && rangeSheet.to) choosePeriod({ id: 'custom', ...rangeSheet })
          setRangeSheet(null)
        }}
        onClose={() => setRangeSheet(null)} />

      <PeriodSheet open={periodSheet} value={periodSel.id} customLabel={period.id === 'custom' ? period.label : undefined}
        onPick={id => { choosePeriod({ ...periodSel, id }); setPeriodSheet(false) }}
        onCustom={() => { setPeriodSheet(false); setRangeSheet({ from: periodSel.from, to: periodSel.to }) }}
        onClose={() => setPeriodSheet(false)} />

      <RequestMaker.Provider value={{ create: createPaymentRequest, storeId: qrStore?.id ?? null, canBill: true, chat: true }}>
      {level('qr', (
        <ShopQrScreen open={stack.includes('qr')} onBack={back} storeName={storeName} outlet={stores.length > 1 ? qrStore?.publicName : null} handle={handle} storePick={screenStorePick} avatar={qrStore?.publicLogoUrl ?? userAvatar} />
      ))}
      {level('receive', (
        <ReceiveScreen key={collectStart ?? 'qr'} only={collectStart} qrLinks={{ onCounters: () => child('counters'), onCheck: () => child('checkqr') }} storeTax={(qrStore ?? stores.find(st => st.isDefault))?.tax ?? null} open={stack.includes('receive')} onBack={() => { back(); reloadIntents(); setCollectStart(undefined) }} onChanged={reloadIntents} storeName={storeName}
          shopQr={{ handle, outlet: stores.length > 1 ? qrStore?.publicName : null }} storePick={screenStorePick} avatar={qrStore?.publicLogoUrl ?? userAvatar} />
      ))}
      {level('customers', (
        <CustomersScreen open={stack.includes('customers')} onBack={back} loading={!loaded || !ledgerLoaded}
          onChats={rootScreen === 'customers' ? () => navigate('/chat') : undefined} chatsUnread={chatsUnread} payments={storeRaw.filter(p => p.method !== 'own_transfer').map(p => refundedOf(p.id) > 0 && !refundedIds.has(p.id) ? { ...p, amount: kept(p) } : p)} refundedIds={refundedIds}
          onPayment={p => setDetail(toRow(p))} onChat={u => { close(); void openChat(u) }}
          orders={(intents ?? []).filter(i => !activeStore || inStore(i, activeStore.id))} onOrdersChanged={reloadIntents}
          ledgerCustomers={ledger.customers} ledgerEntries={ledger.entries} onLedgerChanged={reloadLedger} storeName={storeName}
          sales={counterSales.filter(s => saleInStore(s, false))} onNewSale={(customerId, method) => { setCheckoutStart({ customerId, method, key: Date.now() }); child('checkout') }}
          owedKey={query.get('owes') === '1' ? location.key : null}
          detailTarget={isDesktop && root === 'customers' ? sideEl : undefined}
          emptyDetail={<SidePlaceholder icon={<Users className="size-6 text-brand-text" />} title={`Pick a ${terms.customer.toLowerCase()}`}
            hint="Their payments, what they owe and reminders open here." />} />
      ))}
      {level('reviews', <ReviewsScreen open={stack.includes('reviews')} onBack={back} handle={handle} />)}
      {level('offers', <OffersScreen open={stack.includes('offers')} onBack={back} stores={stores.map(x => ({ id: x.id, name: x.name }))} />)}
      {level('reports', (
        <ReportsScreen open={stack.includes('reports')} onBack={back} loading={!loaded}
          salesCard={counterSales.length > 0 ? <SalesReportCard usdc={netOf(reportRaw).filter(p => inPeriod(p.createdAt, period)).reduce((t, p) => t + p.amount, 0)}
            sales={counterSales.filter(s => saleInStore(s, reportAll && multiStore))} entries={ledger.entries} period={period} onOpen={() => child('counter')} /> : undefined}
          insights={{ payments: netOf(reportRaw), waiting: money(settle.total), period, scope: reportAll ? 'All stores' : stores.length > 1 ? activeStore?.name : null, compare: storeCompare }}
          storePick={stores.length > 1 && activeStore ? { stores: [...storePickList, { id: ALL_STORES, name: 'All stores', isDefault: false }], value: reportAll ? ALL_STORES : activeStore.id,
            onChange: id => { if (id === ALL_STORES) setReportAll(true); else { setReportAll(false); pickStore(id) } }, onManage: open('team') } : undefined}
          statement={{ storeName: stores.length > 1 && activeStore && !reportAll ? `${storeName} · ${activeStore.name}` : storeName, handle,
            payments: reportRaw.filter(p => p.method !== 'own_transfer'), refunds: activeStore && !reportAll ? refunds.filter(r => storeRaw.some(p => p.id === r.paymentId)) : refunds,
            settled: (history ?? []).filter(c => c.status === 'completed').map(c => ({ amount: c.arrivedAmount ?? c.amount, createdAt: c.createdAt })),
            waiting: (chains ?? []).reduce((s, c) => s + c.balance, 0), loading: !loaded, capped }} />
      ))}
      {level('receipt', (
        <ReceiptScreen open={stack.includes('receipt')} onBack={back} storeName={storeName} handle={handle} payment={receiptFor} refunded={!!(receiptFor && refundedIds.has(receiptFor.id))}
          avatar={(receiptFor ? (stores.find(st => st.id === storeOf(receiptFor)) ?? stores.find(st => st.isDefault))?.publicLogoUrl : null) ?? userAvatar} outlet={stores.length > 1 && receiptFor ? stores.find(st => st.id === storeOf(receiptFor))?.publicName ?? null : null}
          taxId={receiptFor ? (stores.find(st => st.id === storeOf(receiptFor)) ?? stores.find(st => st.isDefault))?.taxId ?? null : null}
          address={receiptFor ? (stores.find(st => st.id === storeOf(receiptFor)) ?? stores.find(st => st.isDefault))?.address ?? null : null}
          refundedAmount={receiptFor ? refundedOf(receiptFor.id) : 0} />
      ))}
      {level('appsettings', (
        // My app → App settings (28 Nov): everything for this app in one place.
        <ToolsScreen open={stack.includes('appsettings')} onBack={back} title="App settings"
          onOpen={(id: ToolId) => {
            if (id === 'voice') { setVoiceOpen(true); return }
            if (id === 'summaries') { setAlertsOpen(true); if (!alerts) getBusinessAlerts().then(setAlerts).catch(() => {}); return }
            if (id === 'language') { toast('MeshPort is in English for now - more languages are coming', 'info'); return }
            if (id === 'logout') { setLogoutAsk(true); return }
            if (id === 'country') { openCountryPicker(); return }
            const link: Partial<Record<ToolId, string>> = { security: '/security', appearance: '/appearance', legal: '/terms-privacy', about: '/about' }
            const to = link[id]
            if (to) navigate(to)
          }}
          groups={[
            { title: 'Payment notifications', rows: [
              { id: 'voice', label: 'Payment alerts', hint: voice.enabled ? `Voice on${voice.minAmount ? ` · above $${voice.minAmount}` : ''}` : 'Voice off' },
              { id: 'summaries', label: 'Summaries & cash-out day', hint: alerts ? alertsSummary(alerts) : 'Daily, weekly and monthly sales, a cash-out reminder' },
            ] },
            { title: 'Security', rows: [
              { id: 'security', label: 'App lock & passcode', hint: 'Passcode, fingerprint or face' },
            ] },
            { title: 'App', rows: [
              { id: 'appearance', label: 'Appearance', hint: 'Light or dark' },
              { id: 'country', label: 'Country', hint: myCountry ? `${countryFlag(myCountry)} ${countryName(myCountry)} · sets payment methods` : 'Choose where you are' },
              { id: 'language', label: 'Language', hint: 'English' },
              { id: 'legal', label: 'Legal & privacy', hint: 'Terms and privacy policy' },
              { id: 'about', label: 'About MeshPort', hint: '' },
            ] },
            { title: ' ', rows: [{ id: 'logout', label: 'Log out', hint: '' }] },
          ]} />
      ))}
      <ActionSheet open={logoutAsk} onClose={() => setLogoutAsk(false)} id="biz-logout">
        <div className="px-5 pt-2 pb-5 flex flex-col gap-3">
          <p className="text-base font-bold text-text-primary">Log out of MeshPort?</p>
          <p className="text-sm text-text-secondary">You'll need to sign in again to get back in. Payments still reach your business while you're logged out.</p>
          <div className="grid grid-cols-2 gap-3 mt-1">
            <button type="button" onClick={() => setLogoutAsk(false)} className="min-h-[48px] rounded-2xl border border-border text-sm font-semibold text-text-primary">Cancel</button>
            <button type="button" onClick={() => { setLogoutAsk(false); logout(); navigate('/auth', { replace: true }) }}
              className="min-h-[48px] rounded-2xl bg-danger text-white text-sm font-semibold">Log out</button>
          </div>
        </div>
      </ActionSheet>
      {level('counters', (
        <CountersScreen open={stack.includes('counters')} onBack={back} loading={!countersLoaded} counters={counters} stores={stores} staff={staffList} payments={raw}
          handle={handle} storeName={storeName} onChanged={reloadCounters} onSeePayments={c => navigate(`/biz/payments?counter=${encodeURIComponent(c.name)}`)}
          onCheckQr={() => child('checkqr')} />
      ))}
      {level('links', (
        <PayLinksScreen open={stack.includes('links')} onBack={back} loading={!linksLoaded} links={payLinks} counters={counters} payments={raw}
          handle={handle} storeName={storeName} onChanged={reloadLinks} />
      ))}
      {level('checkout', (
        <CheckoutScreen start={checkoutStart} open={stack.includes('checkout')} onBack={() => { back(); setCheckoutStart(null) }} items={shopItems} customers={ledger.customers} entries={ledger.entries}
          storeName={storeName} storeId={activeStore?.id ?? null} onItemsChanged={reloadItems} onLedgerChanged={reloadLedger} onRecorded={() => reloadSales()}
          storeTax={(activeStore ?? stores.find(st => st.isDefault))?.tax ?? null} onBillSent={reloadIntents} />
      ))}
      {level('products', (
        <ProductsScreen open={stack.includes('products')} onBack={back} items={shopItems} loading={!itemsLoaded} onChanged={reloadItems} />
      ))}
      {level('bookings', (
        <BookingsScreen open={stack.includes('bookings')} onBack={back} model={model} items={shopItems} customers={ledger.customers} storeId={activeStore?.id ?? null}
          onCharge={customerId => { if (customerId) setCheckoutStart({ customerId, method: 'sale', key: Date.now() }); child('checkout') }} />
      ))}
      {level('plans', (
        <PlansScreen open={stack.includes('plans')} onBack={back} items={shopItems} customers={ledger.customers} onCharged={reloadLedger} onCustomers={() => navigate('/biz/customers')} />
      ))}
      {level('closeday', (
        <CloseDayScreen open={stack.includes('closeday')} onBack={back} business={storeName} storeId={activeStore?.id ?? null}
          sales={counterSales.filter(x => saleInStore(x))} entries={ledger.entries} usdc={netOf(storeRaw).map(x => ({ amount: x.amount, createdAt: x.createdAt }))} />
      ))}
      {level('counter', (
        <CounterSalesScreen open={stack.includes('counter')} onBack={back} sales={counterSales.filter(x => saleInStore(x))} entries={ledger.entries} customers={ledger.customers}
          loading={!salesLoaded} storeName={storeName} onNewSale={() => child('checkout')} billsOwed={pendingCredit} onCreditBook={openOwed} onChanged={() => { reloadSales(); reloadItems(); reloadLedger() }}
          payments={netOf(storeRaw)} orders={intents ?? []} onPayment={id => { const p = raw.find(x => x.id === id); if (p) setDetail(toRow(p)) }} />
      ))}
      {level('checkqr', (
        <CheckQrScreen open={stack.includes('checkqr')} onBack={back} me={{ username: handle, wallet: walletAddress }} counters={counters} storeName={storeName} onPrint={() => { back(); open('qr')() }} />
      ))}
      {level('attendance', (
        <AttendanceScreen open={stack.includes('attendance')} onBack={back} staff={staffList} shifts={shifts} counters={counters} onChanged={() => { reloadStaff(); reloadShifts() }} onPayStaff={() => child('payouts')} />
      ))}
      {level('paysettings', (
        <PaymentSettingsScreen open={stack.includes('paysettings')} onBack={back} directToArc={directToArc !== false} loading={directToArc === null}
          saving={directSaving} onDirectToArc={on => {
            setDirectSaving(true); setDirectToArcState(on)
            setDirectToArc(on).then(() => toast(on ? 'Customers can now pay straight into your Arc balance' : 'Straight-to-Arc payments are off', 'success'))
              .catch(e => { setDirectToArcState(!on); toast(String(e?.message ?? 'Could not save'), 'error') })
              .finally(() => setDirectSaving(false))
          }} />
      ))}
      {level('limits', (
        <LimitsScreen open={stack.includes('limits')} onBack={back} shopLimits={shopLimits} loading={!limitsLoaded} onEditShopLimits={open('profile')}
          monthCharges={smallUsd(Math.max(0, raw.filter(p => new Date(p.createdAt).getMonth() === new Date().getMonth() && new Date(p.createdAt).getFullYear() === new Date().getFullYear())
            .reduce((s, p) => s + (p.fee ?? 0) - (p.fee ? feeReturns.get(p.id) ?? 0 : 0), 0)))} />
      ))}
      {level('help', (
        <HelpScreen open={stack.includes('help')} onBack={back} />
      ))}
      {level('profile', (
        <ProfileScreen open={stack.includes('profile')} onBack={back} handle={handle} />
      ))}
      </RequestMaker.Provider>
      {level('cashout', (
        <CashOutScreen open={stack.includes('cashout')} onBack={back} />
      ))}
      {level('payouts', (
        <PayoutsScreen open={stack.includes('payouts')} onBack={back} />
      ))}
      {level('activity', (
        <ActivityScreen open={stack.includes('activity')} onBack={back} />
      ))}
      {level('team', (
        <TeamScreen open={stack.includes('team')} onBack={back} canAddStores={isMerchant} stores={stores} onChanged={setStores} paymentsByStore={paymentsByStore} editStore={editStoreId}
          onQr={id => { pickStore(id); child('qr') }} onAttendance={() => child('attendance')} />
      ))}
      </>}
      side={sideColumn()}
      // Home: a fixed right column so the two left columns get the room.
      // Every page: never narrower than 330px (a payment, a customer, a setting fit).
      sideProps={{ style: root === 'home' && !locked ? { flex: '0 0 340px' } : { minWidth: 330 } }}
      mainProps={root === 'home' && !locked ? { style: { flex: '1 1 0%' } } : undefined} />
  )
}
