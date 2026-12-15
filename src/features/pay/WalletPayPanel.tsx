// "Pay from your wallet" - for someone who scanned a MeshPort QR with their
// wallet app (MetaMask, OKX, Trust, Coinbase…): the wallet opens this page in
// its own browser, we add Arc Testnet to the wallet if it's missing, and the
// wallet shows the send with address, amount and network filled in.
// In a normal browser (no wallet inside) it offers "Open in <wallet>" links
// and the payment details to copy.
import { useEffect, useState } from 'react'
import { CheckCircle2, Copy, Wallet, ExternalLink } from 'lucide-react'
import { useUIStore } from '@/store'
import { formatAmount, copyToClipboard } from '@/lib/utils'
import {
  discoverWallets, payArcFromBrowserWallet, payWithBrowserWallet, canPayDirectToArc, quoteDirectToArc, payDirectToArcFromBrowserWallet, type DirectToArcQuote, walletAppLinks, submitPayment, gasCoin, txExplorerUrl,
  ARC_PAY_CHAIN, type BrowserWallet, type PayChain,
  } from '@/lib/merchantPay'
import { MERCHANT_QR_NETWORK_NAME } from '@/lib/merchantQr'
import { ARC_CHAIN_KEY } from '@/lib/chainExplorers'
import { useLeaveGuard } from '@/lib/leaveGuard'
import { sanitizeAmountInput, tokenDecimals } from '@/components/ui/AmountKeypad'

// Circle's fee is fractions of a cent: shown to 4 places so the total matches the wallet.
const usd4 = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

type Props = {
  /** Recipient wallet on Arc. */
  to: string
  /** Fixed amount (orders / requests). Null → the payer types it. */
  amount: number | null
  /** Order code: the payment is confirmed against the order after sending. */
  code?: string
  orderNumber?: string | null
  /** Network to pay on (Merchant QR). Default: Arc. */
  chain?: PayChain
  onPaid?: () => void
  /** No order code: called with the tx hash once the wallet has sent (the page records it, e.g. for a Shop QR). */
  /** The page shows the amount field itself. */
  hideTyped?: boolean
  onSent?: (txHash: string, amount: number) => Promise<unknown> | void
  /** The wallet the page already connected: the only one offered to pay with. */
  connected?: BrowserWallet | null
  /** The page owns the wallet connection (it has its own Connect button): until
   *  `connected` is set, this panel offers Connect through it instead of Pay. */
  onConnect?: (w: BrowserWallet) => void
  connecting?: boolean
  /** Adds Done to "Payment sent"; the page then clears it for the next payment. */
  onDone?: () => void
  /** Who is being paid: a shop (business) or a person (personal account). Wording only. */
  payee?: 'shop' | 'person'
  /** The person's name, used in the wording when payee is 'person'. */
  payeeName?: string | null
  /** A business is paid: from another chain the payment can land straight in
   *  its Arc balance (Circle CCTP + forwarder). Never for personal accounts. */
  directToArc?: boolean
}

export function WalletPayPanel({ to, amount, code, orderNumber, chain = ARC_PAY_CHAIN, onPaid, onSent, hideTyped, connected, onConnect, connecting, onDone, payee = 'shop', payeeName, directToArc = false }: Props) {
  const person = payee === 'person'
  const who = person ? (payeeName || 'them') : 'the shop'
  const isArc = chain.id === ARC_CHAIN_KEY
  const netName = MERCHANT_QR_NETWORK_NAME[chain.id] ?? chain.label
  const { showToastMessage } = useUIStore()
  const [wallets, setWallets] = useState<BrowserWallet[] | null>(null)
  const [typed, setTyped] = useState('')
  const [step, setStep] = useState<'idle' | 'working' | 'confirming' | 'done'>('idle')
  // From the wallet prompt until the payment is recorded: hold Back / links.
  const busy = step === 'working' || step === 'confirming'
  useLeaveGuard(busy, 'Payment')
  const [error, setError] = useState('')
  const [hash, setHash] = useState('')
  // What was sent: the page may clear its amount and network once paid, so the
  // waiting and success screens show this, not the live props.
  const [paid, setPaid] = useState<{ value: number; chain: PayChain; intoArc?: boolean } | null>(null)
  // Sent, but attaching it to the order failed: the shop's watcher still matches it.
  const [unconfirmed, setUnconfirmed] = useState(false)

  // Paying a business from another chain: straight into its Arc balance
  // (default) or a plain send on that chain.
  const directOffered = directToArc && payee === 'shop' && canPayDirectToArc(chain.id)
  const [intoArc, setIntoArc] = useState(true)
  const direct = directOffered && intoArc
  const [quote, setQuote] = useState<DirectToArcQuote | null>(null)
  const [quoting, setQuoting] = useState(false)

  useEffect(() => { discoverWallets(600).then(setWallets).catch(() => setWallets([])) }, [])

  // The wallet the page connected, else whatever the browser offers.
  const list = connected ? [connected] : wallets
  const value = amount ?? Number(typed)
  const valid = Number.isFinite(value) && value > 0

  useEffect(() => {
    if (!direct || !valid) { setQuote(null); return }
    let live = true
    setQuoting(true)
    const load = () => quoteDirectToArc(chain.id, value, code, chain.usdc).then(q => { if (live) { setQuote(q); setQuoting(false) } })
    const t = setTimeout(load, 300)
    // Circle's signed fee lasts ~2 minutes: keep the shown one fresh.
    const every = setInterval(() => { if (step === 'idle') void load() }, 60_000)
    return () => { live = false; clearTimeout(t); clearInterval(every) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [direct, valid, value, chain.id, code, chain.usdc])
  const charge = direct && quote ? quote.total : value

  const pay = async (w: BrowserWallet) => {
    if (!valid) { setError('Enter an amount'); return }
    setError(''); setStep('working'); setPaid({ value, chain, intoArc: direct })
    try {
      // Arc: native USDC send. Other chains: USDC token transfer there.
      // A business from another chain: burn there, Circle mints into its Arc balance.
      let h: string
      if (direct) {
        const q = quote ?? await quoteDirectToArc(chain.id, value, code, chain.usdc)
        if (!q) throw new Error("Couldn't get Circle's fee right now. Try again, or pay on this network instead.")
        h = await payDirectToArcFromBrowserWallet(w, chain, to, q, code)
      } else {
        h = isArc ? await payArcFromBrowserWallet(w, to, value, code ? { code, orderNumber } : undefined) : await payWithBrowserWallet(w, chain, to, value)
      }
      setHash(h)
      if (code) {
        setStep('confirming')
        const ok = await submitPayment(code, chain.id, h, { orderNumber: orderNumber ?? undefined, amount: value }).then(() => true, () => false)
        setUnconfirmed(!ok)
      } else if (onSent) {
        setStep('confirming')
        const ok = await Promise.resolve(onSent(h, value)).then(r => r !== false, () => false)
        setUnconfirmed(!ok)
      }
      setStep('done')
      onPaid?.()
    } catch (e: any) {
      setStep('idle'); setPaid(null)
      const msg = String(e?.message ?? e ?? '')
      setError(e?.code === 4001 || /reject|denied|cancel/i.test(msg) ? 'Payment cancelled in the wallet' : msg || 'Payment failed')
    }
  }

  const copy = async (v: string, what: string) => {
    const ok = await copyToClipboard(v)
    showToastMessage(ok ? `${what} copied` : 'Could not copy', ok ? 'success' : 'error')
  }

  const box: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--soft-edge)', boxShadow: 'var(--soft-card)', borderRadius: 20, padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }
  const btn: React.CSSProperties = { width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '13px 14px', borderRadius: 14, border: '1px solid color-mix(in srgb, black 12%, transparent)', background: 'var(--brand)', color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer' }
  const row = (k: string, v: string, full?: string, what?: string) => (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
      <span style={{ width: 64, flexShrink: 0, color: 'var(--text-secondary)' }}>{k}</span>
      <span style={{ flex: 1, minWidth: 0, color: 'var(--text-primary)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v}</span>
      {full && (
        <button onClick={() => copy(full, what ?? k)} aria-label={`Copy ${k}`}
          style={{ background: 'none', border: 'none', padding: 2, cursor: 'pointer', color: 'var(--text-secondary)', display: 'flex' }}><Copy size={14} /></button>
      )}
    </div>
  )

  const shownValue = paid?.value ?? value
  const shownChain = paid?.chain ?? chain
  const shownWhere = paid?.intoArc ? `from ${shownChain.label} to the shop's Arc balance` : `on ${shownChain.label}`

  // Sent, now waiting for the receiving side to confirm it: the MeshPort mark
  // (no tile, held still) sits in a 44px box like the check below, and only the
  // ring around it pulses, until the shop's record exists, then the check.
  if (step === 'confirming') {
    return (
      <div style={{ ...box, alignItems: 'center', textAlign: 'center' }} data-leave-guard="">
        <style>{'@keyframes mpRing{0%{transform:scale(1);opacity:.5}100%{transform:scale(1.5);opacity:0}}@media (prefers-reduced-motion: reduce){.mp-wait *{animation:none!important}}'}</style>
        <div className="mp-wait" style={{ position: 'relative', width: 44, height: 44, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span aria-hidden style={{ position: 'absolute', inset: 0, borderRadius: '50%', border: '2px solid var(--brand)', animation: 'mpRing 1.6s ease-out infinite' }} />
          <svg role="img" aria-label="MeshPort" width={34} height={34} viewBox="28 35 140 140" style={{ color: 'var(--mesh-loader)', display: 'block' }}>
            <g stroke="currentColor" strokeWidth={10}>
              <line x1="84" y1="84.9" x2="70.7" y2="72.3" /><line x1="116.2" y1="85.2" x2="136.4" y2="66.8" /><line x1="120.7" y1="107.5" x2="141.5" y2="115" />
              <line x1="103.3" y1="121.7" x2="106.8" y2="144.1" /><line x1="83.8" y1="114.8" x2="65.8" y2="131.2" />
            </g>
            <g fill="none" stroke="currentColor" strokeWidth={10}>
              <circle cx="62" cy="64" r="12" /><circle cx="146" cy="58" r="13" /><circle cx="150" cy="118" r="9" /><circle cx="108" cy="152" r="8" /><circle cx="54" cy="142" r="16" />
            </g>
            <circle cx="100" cy="100" r="22" fill="none" stroke="currentColor" strokeWidth={10} />
          </svg>
        </div>
        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>{person ? `Confirming payment to ${who}…` : 'Waiting for the shop to receive it…'}</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>${formatAmount(shownValue)} USDC {shownWhere}. Keep this page open.</div>
      </div>
    )
  }

  if (step === 'done') {
    return (
      <div style={{ ...box, alignItems: 'center', textAlign: 'center' }}>
        <CheckCircle2 size={44} color="var(--success)" />
        <div style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>Payment sent</div>
        <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>${formatAmount(shownValue)} USDC {shownWhere}</div>
        {paid?.intoArc && <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Circle lands it on Arc in about a minute.</div>}
        {unconfirmed && (
          <div style={{ fontSize: 13, color: 'var(--warning-text)' }}>
            We&apos;re confirming it with {who}. Keep the transaction link below in case they ask for it.
          </div>
        )}
        {hash && txExplorerUrl(shownChain.id, hash) && (
          <a href={txExplorerUrl(shownChain.id, hash)!} target="_blank" rel="noreferrer" style={{ fontSize: 13, color: 'var(--brand-text)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            View transaction <ExternalLink size={12} />
          </a>
        )}
        {onDone && <button type="button" onClick={onDone} style={btn}>Done</button>}
      </div>
    )
  }

  const pageUrl = typeof window !== 'undefined' ? window.location.href.replace(/[?&]stay=1/, '') : ''

  return (
    <div style={box} data-leave-guard={busy ? '' : undefined}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Wallet size={18} color="var(--brand-text)" />
        <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>Pay from your wallet</span>
      </div>

      {amount == null && !hideTyped && (
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: 4 }}>
          <span style={{ fontSize: 26, fontWeight: 800, color: 'var(--text-secondary)' }}>$</span>
          <input inputMode="decimal" value={typed} placeholder="0.00" aria-label="Amount in USDC"
            onChange={e => setTyped(sanitizeAmountInput(e.target.value, tokenDecimals('USDC')))}
            style={{ width: `${Math.max(4, typed.length) + 0.6}ch`, maxWidth: 220, fontSize: 32, fontWeight: 800, textAlign: 'center', background: 'transparent', border: 'none', outline: 'none', color: 'var(--text-primary)' }} />
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>USDC</span>
        </div>
      )}

      {directOffered && (
        <div role="radiogroup" aria-label="Where the shop receives it" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, padding: 4, borderRadius: 12, background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)' }}>
          {([[true, 'Into Arc balance'], [false, `On ${chain.label}`]] as const).map(([v, label]) => (
            <button key={label} type="button" role="radio" aria-checked={intoArc === v} disabled={step !== 'idle'} onClick={() => setIntoArc(v)}
              style={{ padding: '8px 6px', borderRadius: 9, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700,
                background: intoArc === v ? 'var(--surface)' : 'transparent', color: intoArc === v ? 'var(--text-primary)' : 'var(--text-secondary)',
                boxShadow: intoArc === v ? 'var(--soft-card)' : 'none' }}>
              {label}
            </button>
          ))}
        </div>
      )}

      <div style={{ padding: '10px 12px', borderRadius: 12, border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {row(direct ? 'From' : 'Network', `${netName} · chain ${chain.chainId}`)}
        {direct && row('Lands on', 'Arc Testnet')}
        {row('To', `${to.slice(0, 8)}…${to.slice(-6)}`, to, 'Address')}
        {valid && row(direct ? 'Shop gets' : 'Amount', `${formatAmount(value)} USDC`, String(value), 'Amount')}
        {direct && valid && row('Circle fee', quote ? `${usd4(quote.fee)} USDC` : quoting ? 'Checking…' : 'Unavailable')}
        {direct && valid && quote && row('You pay', `${usd4(quote.total)} USDC`)}
      </div>

      {/* Until a browser wallet is found, show the wallet-app links straight
          away (not a one-line "looking…" placeholder that then grew and
          pushed the page down). */}
      {onConnect && !connected && list && list.length > 0 && step === 'idle' ? (
        <>
          {list.slice(0, 3).map(w => (
            <button key={w.id} type="button" onClick={() => onConnect(w)} disabled={connecting}
              style={{ ...btn, opacity: connecting ? 0.6 : 1 }}>
              {w.icon ? <img decoding="async" src={w.icon} alt="" width={20} height={20} style={{ borderRadius: 5 }} /> : <Wallet size={18} />}
              {connecting ? 'Connecting…' : list.length > 1 ? `Connect ${w.name}` : 'Connect wallet'}
            </button>
          ))}
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', lineHeight: 1.45 }}>
            Connect your wallet to pay. Gas is paid in {gasCoin(chain.id)}.
          </div>
        </>
      ) : list && list.length > 0 ? (
        <>
          {list.slice(0, 3).map(w => (
            <button key={w.id} onClick={() => pay(w)} disabled={step !== 'idle' || !valid}
              style={{ ...btn, opacity: step !== 'idle' || !valid ? 0.6 : 1 }}>
              {w.icon ? <img decoding="async" src={w.icon} alt="" width={20} height={20} style={{ borderRadius: 5 }} /> : <Wallet size={18} />}
              {step === 'working' ? 'Confirm in your wallet…'
                : `Pay${valid ? ` $${direct && quote ? usd4(charge) : formatAmount(charge)}` : ''} with ${connected || list.length > 1 ? w.name : 'this wallet'}`}
            </button>
          ))}
          <div style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', lineHeight: 1.45 }}>
            {direct
              ? <>Sent through Circle: it lands in the shop&apos;s Arc balance in about a minute. The first time, your wallet asks to approve USDC. Gas is paid in {gasCoin(chain.id)}.</>
              : <>Your wallet adds {netName} if it doesn&apos;t have it yet, then shows the payment to confirm. Gas is paid in {gasCoin(chain.id)}.</>}
          </div>
        </>
      ) : (
        <>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
            Open this page in your wallet app to pay - it fills in the network, address and amount:
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {walletAppLinks(pageUrl).map(l => (
              <a key={l.id} href={l.href}
                style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '10px 8px', borderRadius: 12, border: '1px solid var(--border)', color: 'var(--text-primary)', fontSize: 13, fontWeight: 600, textDecoration: 'none' }}>
                {l.name}
              </a>
            ))}
          </div>
        </>
      )}

      {error && <div role="alert" style={{ fontSize: 13, color: 'var(--danger-text)', textAlign: 'center' }}>{error}</div>}
    </div>
  )
}
