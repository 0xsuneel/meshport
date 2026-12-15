// Public Shop QR page (/paylink/<business>?store=<id>). One screen: the
// payer types the amount, picks a network and pays from their wallet - no
// order, no timer. The store and counter are fixed in the QR; after sending,
// merchant-pay `shop_pay_external` verifies the transfer on-chain and records
// it in the owner's Business tab with that store. (A payment link keeps the
// keypad + order page: its price and payer details need an order.)
import { Suspense, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, BadgeCheck, LogOut, MapPin, Phone, Store, Wallet } from 'lucide-react'
import { businessCurrency } from '@/lib/localCurrency'
import { formatFiat } from '@/lib/currencyRegistry'
import { supabase } from '@/lib/supabase'
import { getDirectToArc, getShopLimits, shopSubline, shopTitle, type ShopInfo, type ShopLimits } from '@/lib/shop'
import { useAuthStore, useUIStore, useWalletStore } from '@/store'
import { Avatar } from '@/components/ui/Avatar'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { AmountKeypad, sanitizeAmountInput } from '@/components/ui/AmountKeypad'
import { errorText } from '@/lib/errorText'
import { openPayLinkOrder, type PublicPayLink } from '@/lib/businessCounters'
import { MERCHANT_QR_CHAINS, MERCHANT_QR_EXTERNAL, merchantQrChain, type MerchantQrChain } from '@/lib/merchantQrChains'
import { ARC_PAY_CHAIN, type PayChain } from '@/lib/merchantPayBasics'
import { lazyRetry } from '@/lib/lazyRetry'
import { ShopStrip } from '@/features/shop/shopBits'
import type { BrowserWallet } from '@/lib/merchantPay'
import { intoArcFrom } from '@/lib/merchantPayBasics'

const WalletPayPanel = lazyRetry(() => import('./WalletPayPanel').then(m => ({ default: m.WalletPayPanel })), 'WalletPayPanel')

// Shop payments: cents, up to $100,000 - the same caps typed and on the keys.
const SHOP_DECIMALS = 2
const SHOP_MAX = 100000

// The payer's own currency (their phone's region): how much the dollars are
// locally, for a payer from another country. One small read, cached 15 min.
const FX_KEY = 'meshport_fx_rate_v1'
function useLocalRate(): { currency: string; rate: number } | null {
  const [fx, setFx] = useState<{ currency: string; rate: number } | null>(null)
  useEffect(() => {
    const currency = businessCurrency()
    if (currency === 'USD') return
    try {
      const c = JSON.parse(sessionStorage.getItem(FX_KEY) || 'null')
      if (c && c.currency === currency && Date.now() - c.at < 15 * 60_000 && c.rate > 0) { setFx({ currency, rate: c.rate }); return }
    } catch { /* storage unavailable */ }
    let live = true
    void supabase.from('p2p_fx_rates').select('usd_rate').eq('currency', currency).maybeSingle().then(({ data }) => {
      const rate = Number((data as { usd_rate?: number } | null)?.usd_rate)
      if (!live || !(rate > 0)) return
      setFx({ currency, rate })
      try { sessionStorage.setItem(FX_KEY, JSON.stringify({ currency, rate, at: Date.now() })) } catch { /* storage unavailable */ }
    })
    return () => { live = false }
  }, [])
  return fx
}

// The amount as a big centred figure with a small raised $, grey while
// nothing is typed, shrinking as it grows. Desktop types into it directly.
function ShopAmount({ value, onType, onTap, balance, compact = false, approx }: {
  value: string; onType?: (raw: string) => void
  /** The amount was tapped. */
  onTap?: () => void
  /** The amount in the payer's own currency ("≈ £0.79"), when it isn't USD. */
  approx?: string | null
  /** Signed in: the payer's Arc USDC balance (shown under the amount); null hides it. */
  balance?: number | null
  /** A short screen: smaller figure and less room around it. */
  compact?: boolean
}) {
  const shown = value || '0'
  const full = shown.length <= 4 ? 64 : shown.length <= 6 ? 54 : shown.length <= 8 ? 44 : 36
  const size = compact ? Math.round(full * 0.72) : full
  const color = value ? 'var(--text-primary)' : 'var(--text-muted)'
  const digits = { fontSize: size, fontWeight: 700, lineHeight: 1.1, letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums' as const, color, opacity: value ? 1 : 0.45 }
  return (
    <div className={`flex flex-col items-center ${compact ? 'py-0.5' : 'py-4'}`}>
      <div onClick={onTap} className="flex items-start justify-center max-w-full" aria-live="polite">
        <span style={{ fontSize: Math.round(size * 0.45), fontWeight: 600, lineHeight: 1, marginTop: Math.round(size * 0.12), marginRight: 4, color: 'var(--text-muted)' }}>$</span>
        {onType ? (
          // Sized by an invisible copy of the text, so the "$" sits right
          // against the number (a ch-wide box left a gap before "12.5").
          <span className="relative inline-block">
            <span aria-hidden style={{ ...digits, visibility: 'hidden', whiteSpace: 'pre' }}>{shown}</span>
            <input autoFocus inputMode="decimal" value={value} placeholder="0" aria-label="Amount in USDC"
              onChange={e => onType(e.target.value)}
              className="absolute inset-0 w-full bg-transparent outline-none text-left p-0 border-0 placeholder:text-text-muted caret-[var(--brand)]"
              style={digits} />
          </span>
        ) : (
          <span style={digits} aria-label={`Amount ${shown} USDC`}>{shown}</span>
        )}
      </div>
      {onType && !value && <p className="mt-1 text-[13px] text-text-muted">Type an amount, or use the keys below</p>}
      <span className={`${compact ? 'mt-1.5' : 'mt-3'} inline-flex items-center gap-1.5 rounded-full bg-surface border border-border px-3 py-1 text-xs font-semibold text-text-secondary`}>
        <img decoding="async" src="/logos/tokens/usdc.png" alt="" width={16} height={16} className="rounded-full" /> USDC
      </span>
      {approx && <p className="mt-1.5 text-[13px] text-text-muted tabular-nums">{approx}</p>}
      {balance != null && (
        // Rounded down, so it never shows more than can be paid.
        <p className={`mt-2 text-[13px] ${Number(value) > balance ? 'text-danger font-semibold' : 'text-text-muted'}`}>
          Available balance {(Math.floor(balance * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC
        </p>
      )}
    </div>
  )
}

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

function NetLogo({ c, size }: { c: MerchantQrChain; size: number }) {
  return <img decoding="async" src={c.logo} alt="" width={size} height={size} style={{ borderRadius: '50%', flexShrink: 0 }}
    onError={e => { (e.currentTarget as HTMLImageElement).src = '/logos/chains/_fallback.svg' }} />
}

// "Pay on network": every chain as a chip in one sliding row, the same as the
// Hub's Transfer page - slide and tap to switch, Arc first.
function NetworkChips({ chains, selected, onSelect }: { chains: MerchantQrChain[]; selected: string; onSelect: (id: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Pay on network" className="flex gap-2 overflow-x-auto" style={{ scrollbarWidth: 'none', paddingBottom: 2 }}>
      {chains.map(c => {
        const on = c.id === selected
        return (
          <button key={c.id} type="button" role="radio" aria-checked={on} onClick={() => onSelect(c.id)}
            className="active:scale-[.97] transition-transform"
            style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 8, height: 44, padding: '0 14px 0 8px', borderRadius: 999, cursor: 'pointer',
              fontSize: 14, fontWeight: on ? 700 : 600, whiteSpace: 'nowrap',
              background: on ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 5%, transparent)',
              color: on ? '#fff' : 'var(--text-primary)', border: on ? '1px solid var(--brand)' : '1px solid var(--border)' }}>
            <NetLogo c={c} size={28} />
            {c.label}
            {c.native && <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.75 }}>MeshPort</span>}
          </button>
        )
      })}
    </div>
  )
}

// The single pay screen for a shop's fixed QR (no order).
function ShopWalletPay({ shop, wallet, counterId, initialAmount }: { shop: ShopInfo; wallet: string; counterId: string | null; initialAmount?: string | null }) {
  const navigate = useNavigate()
  const [amount, setAmount] = useState(initialAmount && Number(initialAmount) > 0 ? String(Number(initialAmount)) : '')
  const [note, setNote] = useState('')
  const [netId, setNetId] = useState('Arc_Testnet')
  // The pay panel starts afresh when this changes (a chain tapped, or a new
  // amount typed after a payment); clearing the form after a payment leaves it alone.
  const [panelKey, setPanelKey] = useState(0)
  const [paidDone, setPaidDone] = useState(false)
  const toast = useUIStore(st => st.showToastMessage)
  // The payer's own wallet: connected here (top right), so its USDC on the
  // chosen network can be shown, and Disconnect is one tap. merchantPay (the
  // wallet library) is loaded on demand, not with this page.
  const [wallets, setWallets] = useState<BrowserWallet[]>([])
  const [conn, setConn] = useState<{ wallet: BrowserWallet; address: string } | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [pickWallet, setPickWallet] = useState(false)
  const [bal, setBal] = useState<number | 'loading' | null>(null)
  const [balTick, setBalTick] = useState(0)
  const [limits, setLimits] = useState<ShopLimits>({ min: null, max: null })
  const localRate = useLocalRate()
  useEffect(() => { getShopLimits(shop.username).then(setLimits).catch(() => {}) }, [shop.username])
  // Business › Payment settings: may other networks pay straight into its Arc balance?
  const [directToArc, setDirectToArc] = useState(true)
  useEffect(() => { getDirectToArc({ username: shop.username }).then(setDirectToArc).catch(() => {}) }, [shop.username])
  const value = Number(amount) || 0
  const limitError = !value ? null
    : limits.min != null && value < limits.min ? `The smallest payment here is ${money(limits.min)}`
    : limits.max != null && value > limits.max ? `The largest payment here is ${money(limits.max)}` : null
  const net = merchantQrChain(netId)
  const payChain: PayChain = net.native ? ARC_PAY_CHAIN : { id: net.id, label: net.label, chainId: net.chainId, usdc: net.usdc ?? '', route: 'ub' }
  useEffect(() => {
    let live = true
    import('@/lib/merchantPay').then(m => m.discoverWallets(600)).then(w => { if (live) setWallets(w) }).catch(() => {})
    return () => { live = false }
  }, [])
  // A wallet that switches or removes its account while connected.
  useEffect(() => {
    const p = conn?.wallet.provider
    if (!p?.on) return
    const onAccounts = (a: string[]) => { if (!a?.[0]) { setConn(null); setBal(null) } else setConn(c => (c ? { ...c, address: a[0].toLowerCase() } : c)) }
    p.on('accountsChanged', onAccounts)
    return () => { try { p.removeListener?.('accountsChanged', onAccounts) } catch { /* ignore */ } }
  }, [conn?.wallet])
  // That wallet's USDC on the chosen network; again when the chain or account changes or after a payment.
  useEffect(() => {
    if (!conn || !payChain.usdc) { setBal(null); return }
    let live = true
    setBal('loading')
    import('@/lib/merchantPay').then(m => m.walletBalances(conn.address, [payChain], conn.wallet.provider))
      .then(r => { if (live) setBal(typeof r[payChain.id] === 'number' ? r[payChain.id] : null) })
      .catch(() => { if (live) setBal(null) })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- payChain follows netId
  }, [conn?.address, netId, balTick])
  const connect = async (w: BrowserWallet) => {
    setPickWallet(false); setConnecting(true)
    try {
      const { connectWallet } = await import('@/lib/merchantPay')
      setConn({ wallet: w, address: await connectWallet(w) })
    } catch (e: any) {
      if (e?.code !== 4001) toast(errorText(e, 'Could not connect the wallet'), 'error')
    } finally { setConnecting(false) }
  }
  const disconnect = () => {
    const w = conn?.wallet
    setConn(null); setBal(null)
    // Wallets that can revoke the site's access do; the rest just forget it here.
    try { void Promise.resolve(w?.provider?.request?.({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] })).catch(() => {}) } catch { /* ignore */ }
  }
  const netChains = [MERCHANT_QR_CHAINS[0], ...MERCHANT_QR_EXTERNAL]
  const restartPanel = () => { setPaidDone(false); setPanelKey(k => k + 1) }
  const type = (raw: string) => {
    const next = sanitizeAmountInput(raw, SHOP_DECIMALS)
    if (Number(next) > SHOP_MAX) return
    if (paidDone) restartPanel()
    setAmount(next)
  }
  const chooseNet = (id: string) => { setNetId(id); restartPanel() }
  // Paid: clear the amount, the note and the chosen network (back to Arc) for
  // the next payment; the panel keeps showing what was sent until a new one starts.
  const onPaid = () => {
    setAmount(''); setNote(''); setNetId('Arc_Testnet'); setPaidDone(true)
    setBalTick(t => t + 1); setTimeout(() => setBalTick(t => t + 1), 4000)
  }
  const signIn = () => {
    const here = new URL(window.location.href)
    if (value > 0) here.searchParams.set('amount', String(value))
    try { sessionStorage.setItem('meshport_return_to', `${here.pathname}${here.search}`) } catch { /* storage unavailable */ }
    navigate('/auth')
  }
  // The panel keeps its "waiting" animation until the shop's side has the payment.
  const onSent = async (txHash: string) => {
    const { recordExternalShopPayment } = await import('@/lib/merchantPay')
    return recordExternalShopPayment({ username: shop.username, chain: netId, txHash, store: shop.storeId, counter: counterId, note: note.trim() })
  }

  return (
    <div className="h-full flex flex-col bg-bg overflow-y-auto">
      {/* Name beside Back, not centred: the wallet button is wide and ran into it. */}
      <div className="flex items-center gap-2 px-4 pb-2" style={{ paddingTop: 'calc(var(--safe-top) + 20px)' }}>
          <button onClick={() => navigate('/')} className="back-btn" aria-label="Back"><ArrowLeft className="w-5 h-5 text-text-primary" /></button>
        <div className="flex items-center gap-1.5 shrink-0">
          <img decoding="async" src="/favicon.svg" alt="MeshPort" className="w-6 h-6 rounded-lg" />
          <span className="text-text-primary font-bold text-sm">MeshPort</span>
        </div>
        <div className="flex-1 min-w-0 flex justify-end relative">
          {conn ? (
            <div className="flex items-center gap-1 pl-3 pr-1 h-9 rounded-full bg-surface border border-border">
              {conn.wallet.icon ? <img decoding="async" src={conn.wallet.icon} alt="" width={16} height={16} style={{ borderRadius: 4 }} /> : <Wallet className="w-4 h-4 text-brand-text" />}
              <span className="text-xs font-semibold text-text-primary tabular-nums whitespace-nowrap">{conn.address.slice(0, 4)}…{conn.address.slice(-4)}</span>
              <button type="button" onClick={disconnect} aria-label="Disconnect wallet" title="Disconnect wallet"
                className="w-7 h-7 flex items-center justify-center rounded-full active:opacity-60 text-text-secondary"><LogOut className="w-4 h-4" /></button>
            </div>
          ) : wallets.length > 0 ? (
            <>
              <button type="button" disabled={connecting} onClick={() => (wallets.length === 1 ? void connect(wallets[0]) : setPickWallet(v => !v))}
                className="flex items-center gap-1.5 px-3 h-9 rounded-full bg-surface border border-border text-xs font-semibold text-text-primary active:opacity-70 disabled:opacity-60">
                <Wallet className="w-4 h-4 text-brand-text" /> {connecting ? 'Connecting…' : 'Connect wallet'}
              </button>
              {pickWallet && (
                <div role="menu" className="absolute right-0 top-11 z-40 min-w-[190px] rounded-2xl bg-surface border border-border p-1 shadow-lg">
                  {wallets.map(w => (
                    <button key={w.id} type="button" role="menuitem" onClick={() => void connect(w)}
                      className="w-full flex items-center gap-2 px-3 py-2.5 rounded-xl text-left text-sm font-semibold text-text-primary active:opacity-70">
                      {w.icon ? <img decoding="async" src={w.icon} alt="" width={20} height={20} style={{ borderRadius: 5 }} /> : <Wallet className="w-5 h-5" />}
                      <span className="truncate">{w.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : <span className="w-10" />}
        </div>
      </div>
      <div className="mx-auto w-full max-w-md flex flex-col gap-4 px-5 pb-8">
        <div className="flex flex-col items-center text-center pt-2">
          <Avatar src={shop.avatarUrl ?? undefined} name={shopTitle(shop)} size="lg" />
          <h1 className="mt-3 text-[22px] leading-tight font-bold text-text-primary flex items-center justify-center gap-2 max-w-full">
            <span className="truncate">{shopTitle(shop)}</span>
            {shop.verified && <BadgeCheck className="w-6 h-6 shrink-0 text-brand-text" aria-label="Verified business" />}
          </h1>
          {shopSubline(shop) && (
            <p className="mt-1 text-[13px] text-text-muted flex items-center justify-center gap-1.5 max-w-full">
              <Store className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">{shopSubline(shop)}</span>
            </p>
          )}
          <ShopStrip username={shop.username} storeId={shop.storeId} className="mt-2" />
        </div>
        {/* Tapping the amount after paying clears "Payment sent" too. */}
        <ShopAmount value={amount} onType={type} onTap={() => { if (paidDone) restartPanel() }} compact
          approx={localRate && value > 0 ? `≈ ${formatFiat(value * localRate.rate, localRate.currency)}` : null} />
        <input type="text" value={note} onChange={e => setNote(e.target.value)} placeholder="Add a note (optional)" maxLength={60} aria-label="Payment note"
          className="w-full max-w-[280px] mx-auto bg-transparent text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] text-center text-text-secondary placeholder:text-text-muted border-b border-border pb-1.5 outline-none focus:border-brand-text transition-colors" />
        {(limitError || limits.min != null || limits.max != null) && (
          <p className={`text-xs text-center ${limitError ? 'text-danger font-semibold' : 'text-text-muted'}`}>
            {limitError ?? `Payments here: ${limits.min != null && limits.max != null ? `${money(limits.min)} – ${money(limits.max)}` : limits.min != null ? `From ${money(limits.min)}` : `Up to ${money(limits.max ?? 0)}`}`}
          </p>
        )}
        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold text-text-secondary">Pay on network</p>
          <NetworkChips chains={netChains} selected={netId} onSelect={chooseNet} />
          <p className="text-[12px] leading-snug text-text-muted">
            {directToArc && intoArcFrom(payChain.id)
              ? <>Pay with <b className="text-text-primary">USDC on {net.label}</b> - it lands in {shopTitle(shop)}'s Arc balance.</>
              : <>Send only <b className="text-text-primary">USDC on {net.label}</b> - other tokens or networks won't reach {shopTitle(shop)}.</>}
          </p>
          {conn && (
            <p className={`text-[13px] font-semibold tabular-nums ${typeof bal === 'number' && value > bal ? 'text-danger' : 'text-text-secondary'}`} aria-live="polite">
              {bal === 'loading' ? `Checking your USDC on ${net.label}…`
                : bal === null ? `Your USDC balance isn't available on ${net.label}`
                : `Your balance: ${(Math.floor(bal * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC on ${net.label}${value > bal ? ' - not enough for this payment' : ''}`}
            </p>
          )}
        </div>
        <Suspense fallback={<div className="h-40" />}>
          <WalletPayPanel key={panelKey} to={wallet} amount={value >= 0.01 && !limitError ? value : null} hideTyped chain={payChain} directToArc={directToArc} onSent={onSent} onPaid={onPaid} connected={conn?.wallet ?? null} onConnect={w => void connect(w)} connecting={connecting} onDone={restartPanel} />
        </Suspense>
        {/* MeshPort pays on Arc only: the button is left out while another network is picked. */}
        {net.native && (
          <button type="button" onClick={signIn} className="w-full min-h-[52px] rounded-2xl bg-brand text-white font-bold text-base">Pay with MeshPort</button>
        )}
        <p className="text-[12px] text-center text-text-muted">Secured by MeshPort · payments are confirmed on-chain</p>
      </div>
    </div>
  )
}

export function ShopPayPage({ shop, initialAmount, wallet, counterId = null, link = null }: {
  shop: ShopInfo; initialAmount?: string | null
  /** The business's wallet (PayPage already looked it up), so Pay can open the pay screen at once. */
  wallet?: string | null
  /** A counter's own QR (?counter=): the payment is tagged with that counter. */
  counterId?: string | null
  /** A payment link (/l/<shop>/<slug>): its title, price (or any amount), and whether it asks for a name and phone. */
  link?: { slug: string; info: PublicPayLink } | null
}) {
  const navigate = useNavigate()
  const isDesktop = useMediaQuery('(min-width: 980px)')
  // A short screen (an in-app browser's bars take ~150px; OKX leaves ~790px): everything above
  // the keys tightens so the whole keypad stays above the Pay button.
  const short = useMediaQuery('(max-height: 820px)') && !isDesktop
  // Small phones (≤ 640px tall, e.g. 320×568): everything tighter, so the
  // keys and the Pay button fit without the keys being cut off (29 Nov).
  const tiny = useMediaQuery('(max-height: 640px)') && !isDesktop
  const nameRef = useRef<HTMLInputElement>(null)
  const toast = useUIStore(s => s.showToastMessage)
  const signedIn = useAuthStore(s => s.isAuthenticated)
  // Signed in to MeshPort, a shop is paid on the normal pay screen, shown as
  // the business (28 Nov) - this page is for paying from
  // outside MeshPort (another wallet or network). Its store and counter go
  // along. Not a payment link (a product page), not the owner's own page.
  const myWallet = useAuthStore(s => s.walletAddress)
  const toPayScreen = signedIn && !link && !!wallet && /^0x[0-9a-fA-F]{40}$/.test(wallet)
    && (!myWallet || myWallet.toLowerCase() !== wallet.toLowerCase())
  useEffect(() => {
    if (!toPayScreen || !wallet) return
    const q = new URLSearchParams({ to: `${shop.username}|${wallet}|${shopTitle(shop)}|${shop.avatarUrl ?? ''}` })
    if (shop.storeId) q.set('store', shop.storeId)
    if (counterId) q.set('counter', counterId)
    if (initialAmount && Number(initialAmount) > 0) q.set('amount', String(Number(initialAmount)))
    q.set('via', 'qr')
    navigate(`/pay?${q}`, { replace: true })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the shop is known
  }, [toPayScreen])
  // The same Arc USDC balance the pay screen shows (kept per wallet by the store).
  const balance = useWalletStore(s => s.balance)
  const fixed = link?.info.amount ?? null
  const [amount, setAmount] = useState(() => fixed !== null ? String(fixed) : initialAmount && Number(initialAmount) > 0 ? String(Number(initialAmount)) : '')
  const [payer, setPayer] = useState({ name: '', contact: '' })
  const localRate = useLocalRate()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [limits, setLimits] = useState<ShopLimits>({ min: null, max: null })
  useEffect(() => { getShopLimits(shop.username).then(setLimits).catch(() => {}) }, [shop.username])
  // While the amount is typed, fetch the pay screen's code, so tapping Pay
  // opens it at once (it took ~2s on mobile data when fetched after the tap).
  useEffect(() => {
    if (!signedIn) return
    import('@/features/paysend/PaySendPage').catch(() => {})
    import('@/lib/merchantPay').catch(() => {})
  }, [signedIn])

  // Typed (desktop): same caps as the keys (AmountKeypad's decimals / maxValue).
  const type = (raw: string) => {
    const next = sanitizeAmountInput(raw, SHOP_DECIMALS)
    if (Number(next) <= SHOP_MAX) setAmount(next)
  }
  const value = Number(amount) || 0
  // "Add your name" only once they tried to pay without it - not before
  // they've had a chance to type (29 Nov).
  const [tried, setTried] = useState(false)
  const needsName = !!link?.info.askContact && !payer.name.trim()
  const limitError = link ? (!link.info.open ? "This link isn't taking payments right now" : tried && value && needsName ? 'Add your name' : null)
    : !value ? null
    : limits.min != null && value < limits.min ? `The smallest payment here is ${money(limits.min)}`
    : limits.max != null && value > limits.max ? `The largest payment here is ${money(limits.max)}` : null
  const limitHint = link ? null : limits.min != null && limits.max != null ? `${money(limits.min)} – ${money(limits.max)}`
    : limits.min != null ? `From ${money(limits.min)}` : limits.max != null ? `Up to ${money(limits.max)}` : null

  const go = async () => {
    setBusy(true)
    try {
      let data: string
      if (link) data = await openPayLinkOrder(shop.username, link.slug, fixed === null ? value : null, link.info.askContact ? payer : undefined)
      else {
        const r = await supabase.rpc('shop_open_order', { p_username: shop.username, p_amount: value, p_store: shop.storeId, p_note: note || null, ...(counterId ? { p_counter: counterId } : {}) })
        if (r.error) throw new Error(r.error.message)
        data = String(r.data)
      }
      const noteOut = link ? link.info.title : note
      // Signed in: straight to the pay screen's Review - the amount was just
      // typed here, so there is nothing to confirm on an order page. The
      // order page stays for paying from another wallet (it picks a network).
      // With the business's wallet known, go at once: the pay screen loads
      // the order from the server itself and keeps Pay disabled until it has
      // checked it (payable, and paid to this wallet) - it fails closed to the
      // order page otherwise, exactly as when the order is handed over.
      // Keep the amount on this page's link, so Back from Review shows it again.
      const here = new URL(window.location.href)
      here.searchParams.set('amount', String(value))
      navigate(`${here.pathname}${here.search}`, { replace: true })
      if (useAuthStore.getState().isAuthenticated && wallet && /^0x[0-9a-fA-F]{40}$/.test(wallet)) {
        // Named as on this page (the store), so the confirm sheet matches it.
        const to = `${shop.username}|${wallet}|${shopTitle(shop)}|${shop.avatarUrl ?? ''}`
        // &store: kept on the payment in history, so "Pay again" reopens this store.
        const storeQ = (shop.storeId ? `&store=${encodeURIComponent(shop.storeId)}` : '')
          + (noteOut.trim() ? `&note=${encodeURIComponent(noteOut.trim().slice(0, 140))}` : '')
          // What the payment screens show under the name instead of the username.
          + (shopSubline(shop) ? `&shopline=${encodeURIComponent(shopSubline(shop))}` : '')
        navigate(`/pay?to=${encodeURIComponent(to)}&amount=${encodeURIComponent(String(value))}&merchantPay=${encodeURIComponent(String(data))}&review=1${storeQ}`)
        return
      }
      if (useAuthStore.getState().isAuthenticated) {
        const { getPayment, orderPaySendUrl, isOrderPayable } = await import('@/lib/merchantPay')
        const v = await getPayment(String(data)).catch(() => null)
        if (v && isOrderPayable(v)) { navigate(`${orderPaySendUrl(v)}&review=1${shop.storeId ? `&store=${encodeURIComponent(shop.storeId)}` : ''}${noteOut.trim() ? `&note=${encodeURIComponent(noteOut.trim().slice(0, 140))}` : ''}${shopSubline(shop) ? `&shopline=${encodeURIComponent(shopSubline(shop))}` : ''}`, { state: { merchantView: v } }); return }
      }
      navigate(`/paylink/r/${data}`)
    } catch (e) {
      toast(errorText(e, 'Could not start the payment'), 'error')
      setBusy(false)
    }
  }

  // Off to the pay screen (above) - nothing to show meanwhile.
  if (toPayScreen) return null
  // A shop's fixed QR: one screen, no order (a payment link keeps the order flow).
  if (!link && wallet && /^0x[0-9a-fA-F]{40}$/.test(wallet)) return <ShopWalletPay shop={shop} wallet={wallet} counterId={counterId} initialAmount={initialAmount} />

  return (
    // Desktop, a fixed price (no keys): the content and the Pay button sit
    // together in the middle of the card, not with an empty gap between.
    <div className={`h-full flex flex-col bg-bg ${isDesktop && fixed !== null ? 'justify-center' : ''}`}>
      <div className={`flex items-center justify-between px-5 ${tiny ? 'pb-1' : 'pb-2'}`} style={{ paddingTop: tiny ? 'calc(var(--safe-top) + 10px)' : 'calc(var(--safe-top) + 20px)' }}>
        {!isDesktop ? <button onClick={() => navigate('/')} className="back-btn" aria-label="Back"><ArrowLeft className="w-5 h-5 text-text-primary" /></button> : <span />}
        <div className="flex items-center gap-2">
          <img decoding="async" src="/favicon.svg" alt="MeshPort" className="w-6 h-6 rounded-lg" />
          <span className="text-text-primary font-bold text-sm">MeshPort</span>
        </div>
        <span className="w-10" />
      </div>

      {/* Phone: a column that fills the space above the Pay button - the
          amount takes whatever room is left (centred in it), so the note and
          keys sit right above the button with no empty band under them. */}
      <div className={`${isDesktop && fixed !== null ? 'shrink-0' : 'flex-1'} overflow-y-auto ${isDesktop ? '' : 'flex flex-col'}`}>
        {/* Who is being paid: photo, then the name with its badge. */}
        <div className="shrink-0 mx-auto w-full max-w-md flex flex-col items-center text-center px-5 pt-2">
          <Avatar src={shop.avatarUrl ?? undefined} name={shopTitle(shop)} size={tiny ? 'sm' : short ? 'md' : 'lg'} />
          <h1 className={`${tiny ? 'mt-1.5 text-[18px]' : short ? 'mt-2 text-[20px]' : 'mt-4 text-[22px]'} leading-tight font-bold text-text-primary flex items-center justify-center gap-2 max-w-full`}>
            <span className="truncate">{shopTitle(shop)}</span>
            {shop.verified && <BadgeCheck className="w-6 h-6 shrink-0 text-brand-text" aria-label="Verified business" />}
          </h1>
          {/* What kind of business and which branch - like a payment app's
              merchant screen; the username isn't what a customer looks for. */}
          {shopSubline(shop) && (
            <p className="mt-1 text-[13px] text-text-muted flex items-center justify-center gap-1.5 max-w-full">
              <Store className="w-3.5 h-3.5 shrink-0" /> <span className="truncate">{shopSubline(shop)}</span>
            </p>
          )}
          {!tiny && !link && <ShopStrip username={shop.username} storeId={shop.storeId} className={short ? 'mt-1' : 'mt-2'} />}
          {shop.contact && !short && (
            <p className="mt-0.5 text-[12px] text-text-muted flex items-center justify-center gap-1 max-w-full">
              <Phone className="w-3 h-3 shrink-0" /> <span className="truncate">{shop.contact}</span>
            </p>
          )}
          {link && (
            <div className={`${tiny ? 'mt-2 py-2' : 'mt-3 py-3'} w-full rounded-2xl bg-surface border border-border px-4 text-left`}>
              <p className="text-[15px] font-bold text-text-primary">{link.info.title}</p>
              {link.info.description && <p className={`text-[13px] text-text-secondary mt-0.5 ${tiny ? 'line-clamp-1' : ''}`}>{link.info.description}</p>}
            </div>
          )}
          {shop.address && !short && !link && (
            <p className="mt-0.5 text-[12px] text-text-muted flex items-center justify-center gap-1 max-w-full">
              <MapPin className="w-3 h-3 shrink-0" /> <span className="truncate">{shop.address}</span>
            </p>
          )}
        </div>
        <div className={`mx-auto w-full max-w-md flex flex-col px-5 ${isDesktop ? '' : 'flex-1'} ${tiny ? 'gap-2 pt-1' : short ? 'gap-3 pt-3' : 'gap-5 pt-6'}`}>
          {/* The amount, large and centred: typed straight in on desktop; on
              a phone the keys sit right in the page under it. */}
          <div className={isDesktop ? '' : 'flex-1 flex flex-col justify-center'}>
            <ShopAmount value={amount} onType={isDesktop && fixed === null ? type : undefined} balance={signedIn ? balance : null} compact={short}
              approx={localRate && Number(amount) > 0 ? `≈ ${formatFiat(Number(amount) * localRate.rate, localRate.currency)}` : null} />
          </div>
          {link?.info.askContact && (
            <div className="shrink-0 w-full flex flex-col gap-2">
              <input ref={nameRef} value={payer.name} onChange={e => setPayer(p => ({ ...p, name: e.target.value.slice(0, 80) }))} placeholder="Your name" aria-label="Your name"
                className={`w-full ${tiny ? 'h-11' : 'h-12'} px-4 rounded-2xl bg-card border text-[15px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40 ${tried && needsName ? 'border-danger' : 'border-border'}`} />
              <input value={payer.contact} onChange={e => setPayer(p => ({ ...p, contact: e.target.value.slice(0, 120) }))} placeholder="Phone (with country code) or email" aria-label="Your phone or email" inputMode="email"
                className={`w-full ${tiny ? 'h-11' : 'h-12'} px-4 rounded-2xl bg-card border border-border text-[15px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40`} />
            </div>
          )}
          {!link && <div className="shrink-0 w-full max-w-[280px] mx-auto">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a note (optional)"
              maxLength={60}
              className="w-full bg-transparent text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] text-center text-text-secondary placeholder:text-text-muted border-b border-border pb-1.5 outline-none focus:border-brand-text transition-colors"
              aria-label="Payment note"
            />
          </div>}
          {/* The keys: on a phone, and on desktop too (smaller) for mouse users. */}
          {fixed === null && (
            <div className={`shrink-0 pb-2 ${isDesktop ? 'mx-auto w-full max-w-[300px]' : ''}`}><AmountKeypad variant="inline" open value={amount} onChange={setAmount} token="USDC"
              decimals={SHOP_DECIMALS} maxValue={SHOP_MAX} showMax={false} /></div>
          )}
        </div>
      </div>

      <div className={`mx-auto w-full max-w-md px-5 ${tiny ? 'pt-2' : 'pt-3'}`} style={{ paddingBottom: tiny ? 'calc(var(--safe-bottom) + 10px)' : 'calc(var(--safe-bottom) + 16px)' }}>
        {(limitError || limitHint) && (
          <p className={`mb-2 text-xs text-center ${limitError ? 'text-danger font-semibold' : 'text-text-muted'}`}>{limitError ?? `Payments here: ${limitHint}`}</p>
        )}
        <button type="button" disabled={!(value >= 0.01) || !!limitError || busy}
          onClick={() => { if (needsName) { setTried(true); nameRef.current?.focus(); return } void go() }}
          className={`w-full ${tiny ? 'min-h-[48px]' : 'min-h-[52px]'} rounded-2xl bg-brand text-white font-bold text-base disabled:opacity-40 transition-opacity`}>
          {/* In the app the next screen is Review; a payment link's visitor pays from their own wallet. */}
          {busy ? 'Starting…' : value >= 0.01 ? (signedIn ? 'Review' : `Pay ${money(value)}`) : 'Enter amount'}
        </button>
        {!tiny && <p className="mt-2 text-[12px] text-center text-text-muted">Pay in USDC from Arc or any supported chain</p>}
      </div>
    </div>
  )
}
