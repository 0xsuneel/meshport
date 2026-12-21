// The phone's transaction page (approved preview, 18 Nov 2026): one card -
// the amount with the status check at its corner, the note, the type, the
// people (name and address each with a copy button, Pay / Chat), the steps,
// the time and transaction hash(es) with copy, and "details" that open.
// Used by every history record kind that has one (payments, swaps,
// multichain transfers, bridges in, reward claims, bulk payments) and by a
// chat's payment cards - so a payment looks the same from everywhere.
import { useState, type ReactNode } from 'react'
import { receiptFile } from '@/lib/receiptImage'
import { StepDot, StepList, type StepState } from '@/components/ui/StepList'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { ArrowDown, ArrowLeft, BadgeCheck, Check, ChevronDown, Clock, Copy, ExternalLink, Share2, X, Zap } from 'lucide-react'
import { useBackLayer } from '@/lib/backLayers'
import { DESKTOP_QUERY, EASE_OUT, PAGE_TRANSITION } from '@/lib/motion'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { DesktopDialogFrame } from './DesktopDialogFrame'
import { copyToClipboard } from '@/lib/utils'
import { useUIStore } from '@/store'
import type { PromoFeature } from './SuccessPromo'
import { PoweredByFooter } from './PoweredByFooter'
import { ActionIcon, type ActionIconName } from './ActionIcon'
import { UserPhoto } from './PhotoFill'
import { ownAccountName } from '@/lib/ownName'
import { chainLogoByName } from '@/lib/chainLogos'

export interface TxParty {
  label: 'From' | 'To'
  name: string
  /** A MeshPort name (copyable), e.g. "suneel.arc". */
  handle?: string
  /** Full address (copyable; shown shortened). */
  address?: string
  /** A chain chip before the handle / address, e.g. "Base Sepolia". */
  chain?: string
  /** Extra line, e.g. "MeshPort wallet · USDC on Arc". */
  sub?: string
  you?: boolean
  /** A small tag beside the name, e.g. "SHOP". */
  tag?: string
  /** A verified business: a check after its name. */
  verified?: boolean
  /** A picture for the circle (a store's logo) instead of the person's photo. */
  photo?: string
  /** A cross-chain move (14 Dec 2026): only the wallet address and its chain -
   *  no name or username, the chain's logo in the circle. */
  addressOnly?: boolean
  actions?: { label: string; onClick: () => void; busy?: boolean }[]
}

export interface TxDetail {
  title: string
  status: 'success' | 'pending' | 'failed'
  amountLabel: string
  amount: string
  /** Money came to this account (the badge's arrow points in). Without it, a "+" on the amount says so. */
  received?: boolean
  unit?: string
  note?: string
  /** The band's tag. A kind of record: the app's own icon for it and its
   *  name ({ icon: 'chat', text: 'Paid in chat' }). A plain string is a speed
   *  line ("Settled in 1.2s on Arc") and gets the lightning mark. */
  pill?: string | { icon: ActionIconName; text: string }
  /** A swap: what was paid and what came back. */
  /** A swap: what went in, what came back, and its fee ("~0.0035 USDC") when known. */
  exchange?: { paid: string; got: string; fee?: string }
  parties?: TxParty[]
  /** A cross-chain move: what left and what the receiver actually got, after fees. */
  flow?: { sent: { label: string; value: string }; got: { label: string; value: string }; fee?: string }
  /** A bulk payment's people. */
  recipients?: { name: string; amount: string }[]
  steps: ReactNode[]
  whenLabel: string
  when: string
  /** Each with its explorer link when there is one (shown beside the copy button). */
  hashes: { label: string; hash: string; href?: string }[]
  /**
   * The same hashes as a journey per network (a settlement): a heading
   * ("Polygon → Arc · $4.90") and its steps joined by a line - sent there,
   * received on Arc. Shown instead of the flat list when given.
   */
  hashGroups?: { title: string; amount?: string; note?: string; steps: { label: string; hash: string; href?: string }[] }[]
  detailsTitle: string
  details: { label: string; value: ReactNode; href?: string; tone?: 'ok' | 'bad'; copy?: string }[]
  /** A reference on the band with a copy button, e.g. { label: 'Settlement ID', value: 'STL-…' }. */
  reference?: { label: string; value: string }
  /** A failure or recovery note under the amount. */
  reason?: ReactNode
  /** A button at the foot (e.g. "Open Recover"). */
  action?: { label: string; onClick: () => void }
  /** A second, outlined button under it (a bill's Save as PDF). */
  secondaryAction?: { label: string; onClick: () => void; icon?: ReactNode }
  /** Unused since 19 Nov 2026 (history cards show no offers); kept so callers needn't change. */
  promo?: PromoFeature | boolean
}

const short = (a: string) => (a.length > 16 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a)
const initials = (name: string) => {
  // A wallet address has no name: "0x", not its first hex digit.
  if (/^0x[0-9a-f]/i.test(name.trim())) return '0x'
  const w = name.replace(/\.arc$/i, '').replace(/[^\p{L}\p{N}\s._-]/gu, '').split(/[\s._-]+/).filter(Boolean)
  return ((w[0]?.[0] ?? '?') + (w.length > 1 ? w[1][0] : '')).toUpperCase()
}

function CopyBtn({ value, what }: { value: string; what: string }) {
  const copy = async () => {
    const ok = await copyToClipboard(value)
    useUIStore.getState().showToastMessage(ok ? `${what} copied` : `Could not copy ${what.toLowerCase()}`, ok ? 'success' : 'error')
  }
  return (
    <button type="button" onClick={() => { void copy() }} aria-label={`Copy ${what.toLowerCase()}`}
      style={{ width: 24, height: 24, borderRadius: 7, border: 0, flexShrink: 0, display: 'inline-grid', placeItems: 'center', cursor: 'pointer',
        color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 12%, transparent)' }}>
      <Copy size={13} strokeWidth={2.4} />
    </button>
  )
}

// Staggered reveal: the parts under the band fade and rise in turn, 0.05 s
// apart, while the page slides in - not after it (18 Nov 2026: waiting for
// the slide left the card blank, then a second animation). The band's own
// content (amount, check, pill) comes in with the page. Off with reduce motion.
function Rv({ i, children }: { i: number; children: ReactNode }) {
  const reduce = useReducedMotion()
  // Phone: no reveal - the record opens with everything in place. Computer keeps it.
  const desktop = useMediaQuery(DESKTOP_QUERY)
  if (!desktop) return <div>{children}</div>
  return (
    <motion.div initial={reduce ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }}
      // A tween, not a spring (a spring's slow start made rows look late),
      // slow enough to see each part arrive in turn: 0.45 s each, 0.1 s apart,
      // starting at once (no wait for the slide).
      transition={{ duration: 0.45, ease: EASE_OUT, delay: Math.max(0, i - 1) * 0.1 }}>
      {children}
    </motion.div>
  )
}

/** "06:55 PM, 15 Dec 2026" - the time a receipt shows. */
export const receiptWhen = (at: Date = new Date()) =>
  `${at.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}, ${at.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`

/** Who the receipt is about, as its band shows it (shared with Share). */
function receiptHero(d: TxDetail) {
  const incoming = /^\+/.test(d.amount.trim())
  // From always above To (14 Dec 2026), whatever order a record lists them in.
  const parties = [...(d.parties ?? [])].sort((a, b) => (a.label === b.label ? 0 : a.label === 'From' ? -1 : 1))
  const cp = parties.find(p => !p.you && (incoming ? p.label === 'From' : p.label === 'To'))
    ?? parties.find(p => !p.you) ?? null
  const cpChainOnly = !!cp?.chain && (cp.addressOnly || (!cp.handle && !cp.photo)) && !!chainLogoByName(cp.chain)
  const heroName = d.exchange ? 'Swap'
    : d.recipients?.length ? d.title.replace(/ details$/i, '')
    : !cp ? d.title.replace(/ details$/i, '')
    : cpChainOnly ? `${cp.label} ${cp.chain}`
    : cp.you ? ownAccountName() : cp.name
  const kindText = d.pill ? (typeof d.pill === 'string' ? d.pill : d.pill.text) : d.amountLabel
  return { incoming, parties, cp, cpChainOnly, heroName, kindText }
}

/**
 * Shares a receipt (15 Dec 2026): the picture and the text the history
 * receipt sends. Success screens call it with the same TxDetail, so a
 * receipt shared right after paying matches one shared from history.
 */
export async function shareTxDetail(d: TxDetail) {
  const { incoming, parties, cp, cpChainOnly, heroName, kindText } = receiptHero(d)
  // Short (15 Dec 2026: the long one was hard to read): what happened, the
  // amounts, the time and one explorer link - no hashes or extra rows.
  const statusWord = d.status === 'success' ? 'Completed' : d.status === 'pending' ? 'Processing' : 'Failed'
  const who = cp && !cpChainOnly && !d.exchange && !d.recipients?.length && !cp.you
    ? `${cp.name}${cp.handle ? ` (${cp.handle})` : ''}`
    : heroName
  const moved = d.exchange
    ? `You paid ${d.exchange.paid} → You got ${d.exchange.got}${d.exchange.fee ? ` · Fee ${d.exchange.fee}` : ''}`
    : d.flow
    ? `${d.flow.sent.label} ${d.flow.sent.value} → ${d.flow.got.label} ${d.flow.got.value}${d.flow.fee ? ` · Fee ${d.flow.fee}` : ''}`
    : d.recipients?.length ? `Paid ${d.recipients.length} ${d.recipients.length === 1 ? 'person' : 'people'}` : ''
  // The one link: where the money landed (the last explorer link).
  const links = d.details.filter(r => r.href)
  const link = links[links.length - 1]
  const text = [
    'MeshPort receipt',
    `${d.amount}${d.unit ? ` ${d.unit}` : ''} · ${statusWord}`,
    `${kindText} · ${who}`,
    ...(moved ? [moved] : []),
    d.when,
    ...(link ? ['', `View: ${link.href}`] : []),
  ].join('\n')
  // The receipt as a picture, with the short text as the message.
  const strings = (v: unknown): v is string => typeof v === 'string'
  const file = await receiptFile({
    name: heroName,
    initials: cpChainOnly && cp?.chain ? cp.chain.charAt(0).toUpperCase() : initials(cp && !d.exchange && !d.recipients?.length ? (cp.you ? ownAccountName() : cp.handle || cp.name) : heroName),
    line: `${kindText} · ${d.when}`, amount: d.amount, unit: d.unit, status: d.status, incoming,
    // A cross-chain move: only the wallet address and its chain, as on the page.
    parties: parties.map(p => p.addressOnly
      ? { label: p.label, name: p.address ? `${p.address.slice(0, 6)}…${p.address.slice(-4)}` : p.name, chain: p.chain, addressOnly: true }
      : { label: p.label, name: p.you ? ownAccountName() : p.name, handle: p.handle, address: p.address, chain: p.chain }),
    rows: [
      ...(d.exchange ? [{ label: 'You paid', value: d.exchange.paid }, { label: 'You got', value: d.exchange.got }, ...(d.exchange.fee ? [{ label: 'Fee', value: d.exchange.fee }] : [])] : []),
      ...(d.flow ? [d.flow.sent, d.flow.got, ...(d.flow.fee ? [{ label: 'Fee', value: d.flow.fee }] : [])] : []),
      ...(d.recipients?.length ? d.recipients.slice(0, 6).map(r => ({ label: r.name, value: r.amount })) : []),
      ...(d.reference ? [{ label: d.reference.label, value: d.reference.value }] : []),
    ],
    links: link ? [{ label: strings(link.value) ? link.value : link.label, href: link.href! }] : [],
  }, `meshport-receipt-${(d.hashes[0]?.hash ?? String(Date.now())).slice(2, 10)}.png`).catch(() => null)
  try {
    if (file && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: d.title, text }); return }
    if (navigator.share) { await navigator.share({ title: d.title, text }); return }
    // A computer: the picture to downloads, the text (with the links) to the clipboard.
    if (file) {
      const a = document.createElement('a'); a.download = file.name; a.href = URL.createObjectURL(file); a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    }
    await navigator.clipboard.writeText(text)
    useUIStore.getState().showToastMessage(file ? 'Receipt saved - details and links copied' : 'Copied - paste it anywhere', 'success')
  } catch { /* share sheet closed */ }
}

export function TxDetailPage({ detail, onClose }: { detail: TxDetail; onClose: () => void }) {
  useBackLayer(true, onClose)
  // Phones: a page that slides in. Computers: the app's centred popup (as before).
  const desktop = useMediaQuery(DESKTOP_QUERY)
  const [open, setOpen] = useState(false)
  const d = detail
  const infoRows = d.details.filter(r => !r.href)
  const linkRows = d.details.filter(r => r.href)
  // A single explorer link goes beside the details toggle (see below).
  const inlineLink = linkRows.length === 1 && (infoRows.length > 0 || d.steps.length > 0) ? linkRows[0] : null
  const line = <div style={{ height: 1, background: 'var(--border)', margin: '18px 0' }} />
  const muted = 'var(--text-secondary)'

  const share = () => shareTxDetail(d)

  // The steps it went through, in the app's one checklist: done when it went through; the
  // second step is where a failed one stopped or a pending one is now.
  const stepState = (i: number): StepState =>
    d.status === 'success' || i === 0 ? 'done' : i === 1 ? (d.status === 'failed' ? 'fail' : 'now') : 'todo'

  const head = (
      <div className="header-row mp-glass-header flex-shrink-0 gap-3 px-5 pt-header pb-header" style={{ position: 'relative', zIndex: 2 }}>
        <button type="button" onClick={onClose} className="back-btn" aria-label="Back"><ArrowLeft className="w-5 h-5 text-text-primary" /></button>
        <h1 className="text-xl font-bold text-text-primary" style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.title}</h1>
        <button type="button" onClick={() => { void share() }} className="back-btn" aria-label="Share"><Share2 className="w-5 h-5 text-text-primary" /></button>
      </div>
  )
  // A computer: the same card in the app's centred popup, with a close button.
  const deskHead = (
      <div className="flex items-center flex-shrink-0 gap-3 px-5 pt-4 pb-3" style={{ position: 'relative', zIndex: 2 }}>
        <h1 className="text-xl font-bold text-text-primary" style={{ flex: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{d.title}</h1>
        <button type="button" onClick={() => { void share() }} className="back-btn" aria-label="Share"><Share2 className="w-5 h-5 text-text-primary" /></button>
        <button type="button" onClick={onClose} className="back-btn" aria-label="Close" style={{ marginLeft: 8 }}><X className="w-5 h-5 text-text-primary" /></button>
      </div>
  )
  // The counterpart the record is about: who paid you / whom you paid, or the
  // other chain for a bridge - shown big at the top, as in the history row.
  const { incoming, parties, cp, cpChainOnly, heroName, kindText } = receiptHero(d)
  const kindIcon: ActionIconName = d.exchange ? 'swap' : d.recipients?.length ? 'bulk' : d.pill && typeof d.pill !== 'string' ? d.pill.icon : incoming ? 'receive' : 'pay'
  const statusTone = d.status === 'success' ? 'var(--success-text)' : d.status === 'pending' ? 'var(--warning-text)' : 'var(--danger-text)'
  const statusBase = d.status === 'success' ? 'var(--success)' : d.status === 'pending' ? 'var(--warning)' : 'var(--danger)'
  const hasHashes = !!(d.hashGroups?.length || d.hashes.length > 0)
  // A receipt (14 Dec 2026): one ticket - the top, then each part below a
  // torn line (the success receipt's: notches at both edges, dashes between),
  // ending in a scalloped edge like a till roll.
  const sec: React.CSSProperties = { padding: '10px 16px 12px' }
  const tear = (
    <div aria-hidden style={{ position: 'relative', height: 14 }}>
      <span style={{ position: 'absolute', left: 18, right: 18, top: '50%', borderTop: '2px dashed var(--border)' }} />
      <span style={{ position: 'absolute', top: 0, left: -8, width: 14, height: 14, borderRadius: '50%', background: 'var(--bg)', boxShadow: 'inset -1px 0 0 var(--soft-edge)' }} />
      <span style={{ position: 'absolute', top: 0, right: -8, width: 14, height: 14, borderRadius: '50%', background: 'var(--bg)', boxShadow: 'inset 1px 0 0 var(--soft-edge)' }} />
    </div>
  )
  const sectionTitle = (t: string) => <div style={{ fontSize: 13, fontWeight: 700, color: muted, marginBottom: 8, letterSpacing: '.2px' }}>{t}</div>

  const body = (
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', padding: '6px 16px 16px' }}>
        <div style={{ maxWidth: 480, margin: '0 auto' }}>
          {/* The top (14 Dec 2026): the same parts as the history row, large -
              who / which chain with the direction badge, the name, kind and time,
              the amount and where it stands. */}
          <div style={{ marginTop: 2, filter: 'drop-shadow(0 8px 16px rgba(0,0,0,0.07))' }}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--soft-edge)', borderBottom: 0, borderRadius: '22px 22px 0 0' }}>
          {/* The top in the brand colour (14 Dec 2026), as on the success
              screen: white text, lighter status colours that read on navy. */}
          <div style={{ textAlign: 'center', padding: '14px 14px 14px', margin: '-1px -1px 0', borderRadius: '22px 22px 0 0', background: 'var(--hero-fill)', color: '#fff',
            ['--text-primary' as string]: '#FFFFFF', ['--text-secondary' as string]: 'rgba(255,255,255,0.72)', ['--text-muted' as string]: 'rgba(255,255,255,0.55)',
            ['--brand' as string]: '#FFFFFF', ['--brand-text' as string]: '#FFFFFF', ['--border' as string]: 'rgba(255,255,255,0.18)',
            ['--success' as string]: '#7CF0B8', ['--success-text' as string]: '#7CF0B8', ['--warning' as string]: '#F5C065', ['--warning-text' as string]: '#F5C065',
            ['--danger' as string]: '#FF8A8A', ['--danger-text' as string]: '#FF8A8A',
            ['--surface' as string]: 'var(--hero-fill)', ['--bg' as string]: 'rgba(255,255,255,0.10)' } as React.CSSProperties}>
            <div style={{ position: 'relative', width: 56, height: 56, margin: '0 auto' }}>
              <span aria-hidden style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 20,
                color: incoming ? 'var(--success-text)' : 'var(--brand-text)',
                background: cpChainOnly ? '#FFFFFF' : incoming ? 'color-mix(in srgb, var(--success) 14%, transparent)' : 'color-mix(in srgb, var(--brand) 12%, transparent)',
                border: cpChainOnly ? '1px solid var(--border)' : 'none', boxSizing: 'border-box' }}>
                {cpChainOnly ? <img src={chainLogoByName(cp!.chain!)!} alt="" width={38} height={38} />
                  : cp && !d.exchange && !d.recipients?.length ? (<>
                    {initials(cp.photo ? cp.name : cp.you ? ownAccountName() : cp.handle || cp.name)}
                    {cp.photo
                      ? <img src={cp.photo} alt="" onError={e => { e.currentTarget.style.display = 'none' }} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', background: 'var(--surface)' }} />
                      : <UserPhoto name={cp.handle} />}
                  </>)
                  : <ActionIcon name={kindIcon} size={24} color={incoming ? 'var(--success-text)' : 'var(--brand-text)'} />}
              </span>
              {(cpChainOnly || (cp && !d.exchange && !d.recipients?.length)) && (
                <span aria-hidden style={{ position: 'absolute', right: -3, bottom: -3, width: 22, height: 22, borderRadius: '50%', display: 'grid', placeItems: 'center',
                  background: `color-mix(in srgb, ${statusTone} 22%, var(--hero-fill))`, boxShadow: '0 0 0 3px var(--hero-fill)', color: statusTone }}>
                  {d.status === 'pending' ? <Clock size={12} strokeWidth={2.6} />
                    : d.status === 'failed' ? <X size={12} strokeWidth={3} />
                    : <ArrowDown size={13} strokeWidth={2.8} style={{ transform: (d.received ?? incoming) ? 'rotate(45deg)' : 'rotate(-135deg)' }} />}
                </span>
              )}
            </div>
            <div style={{ marginTop: 8, fontSize: 18, fontWeight: 750, letterSpacing: '-.3px', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, minWidth: 0 }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{heroName}</span>
              {cp?.verified && !d.exchange && <BadgeCheck size={19} color="#fff" fill="var(--success)" aria-label="Verified business" style={{ flexShrink: 0 }} />}
            </div>
            <div style={{ marginTop: 2, fontSize: 13, color: muted, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, flexWrap: 'wrap' }}>
              {typeof d.pill === 'string' && <Zap size={13} color="#E8A400" fill="#FFD25E" />}
              <span>{kindText}</span><span aria-hidden>·</span><span>{d.when}</span>
            </div>
            <div style={{ marginTop: 6, display: 'flex', alignItems: 'baseline', justifyContent: 'center', gap: 6, flexWrap: 'wrap' }}>
              <b style={{ fontSize: 34, fontWeight: 800, letterSpacing: '-1.2px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere',
                color: d.status === 'failed' ? 'var(--text-muted)' : incoming ? 'var(--success-text)' : 'var(--text-primary)',
                textDecoration: d.status === 'failed' ? 'line-through' : undefined }}>{d.amount}</b>
              {d.unit && <span style={{ fontSize: 15, fontWeight: 700, color: muted }}>{d.unit}</span>}
            </div>
            <div style={{ marginTop: 6, display: 'inline-flex', alignItems: 'center', gap: 5, padding: '4px 11px', borderRadius: 999, fontSize: 12.5, fontWeight: 700,
              color: statusTone, background: `color-mix(in srgb, ${statusBase} 13%, transparent)` }}>
              {d.status === 'success' ? <Check size={14} strokeWidth={3} /> : d.status === 'pending' ? <Clock size={14} strokeWidth={2.6} /> : <X size={14} strokeWidth={3} />}
              {d.status === 'success' ? 'Completed' : d.status === 'pending' ? 'Processing' : 'Failed'}
            </div>
            {d.note && (
              <div style={{ marginTop: 14 }}>
                <span style={{ display: 'inline-block', padding: '9px 14px', borderRadius: '16px 16px 16px 4px', background: 'var(--bg)', border: '1px solid var(--border)', fontSize: 14, fontWeight: 600, maxWidth: '100%', overflowWrap: 'anywhere' }}>“{d.note}”</span>
              </div>
            )}
            {d.reason && <div style={{ marginTop: 12, textAlign: 'left' }}>{d.reason}</div>}
          </div>

          {/* A swap: what went in and what came back. */}
          {d.exchange && (
            <Rv i={1}>{tear}<div style={sec}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 8 }}>
                {[['You paid', d.exchange.paid], ['You got', d.exchange.got]].map(([k, v], i) => (
                  <div key={k} style={{ gridColumn: i ? 3 : 1, minWidth: 0, textAlign: i ? 'right' : 'left' }}>
                    <small style={{ display: 'block', fontSize: 13, color: muted, fontWeight: 600 }}>{k}</small>
                    <b style={{ display: 'block', fontSize: 17, fontWeight: 750, marginTop: 2, overflowWrap: 'anywhere', color: i ? 'var(--success-text)' : undefined }}>{v}</b>
                  </div>
                ))}
                <span style={{ gridColumn: 2, gridRow: 1, display: 'grid', justifyItems: 'center', gap: 3 }}>
                  <span style={{ width: 30, height: 30, borderRadius: '50%', display: 'grid', placeItems: 'center',
                    color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 12%, transparent)' }}><ActionIcon name="swap" size={16} color="var(--brand-text)" /></span>
                </span>
                {d.exchange.fee && <small style={{ gridColumn: '1 / -1', textAlign: 'center', fontSize: 12.5, fontWeight: 600, color: muted }}>Fee {d.exchange.fee}</small>}
              </div>
            </div></Rv>
          )}

          {/* A cross-chain move (14 Dec 2026): what left, and what the
              receiver actually got once the network's fee came out. */}
          {d.flow && (
            <Rv i={1}>{tear}<div style={sec}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 8 }}>
                {[d.flow.sent, d.flow.got].map((v, i) => (
                  <div key={v.label} style={{ gridColumn: i ? 3 : 1, minWidth: 0, textAlign: i ? 'right' : 'left' }}>
                    <small style={{ display: 'block', fontSize: 13, color: muted, fontWeight: 600 }}>{v.label}</small>
                    <b style={{ display: 'block', fontSize: 17, fontWeight: 750, marginTop: 2, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums', color: i ? 'var(--success-text)' : undefined }}>{v.value}</b>
                  </div>
                ))}
                <span style={{ gridColumn: 2, gridRow: 1, display: 'grid', justifyItems: 'center', gap: 3 }}>
                  <span style={{ width: 30, height: 30, borderRadius: '50%', display: 'grid', placeItems: 'center', color: 'var(--brand-text)',
                    background: 'color-mix(in srgb, var(--brand) 12%, transparent)' }}><ArrowDown size={15} strokeWidth={2.6} style={{ transform: 'rotate(-90deg)' }} /></span>
                </span>
                {d.flow.fee && <small style={{ gridColumn: '1 / -1', textAlign: 'center', fontSize: 12.5, fontWeight: 600, color: muted }}>Fee {d.flow.fee}</small>}
              </div>
            </div></Rv>
          )}

          {(parties.length > 0 || !!d.recipients?.length) && (<>
            {tear}
            <div style={sec}>
            {parties.map((p, k) => (
              <Rv key={p.label} i={2 + k}>
                {k > 0 && (
                  <div aria-hidden style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '3px 0' }}>
                    <span style={{ width: 38, display: 'grid', placeItems: 'center', flex: 'none' }}>
                      <span style={{ width: 20, height: 20, borderRadius: '50%', display: 'grid', placeItems: 'center', color: 'var(--brand-text)',
                        background: 'color-mix(in srgb, var(--brand) 12%, transparent)' }}>
                        <ArrowDown size={12} strokeWidth={2.6} />
                      </span>
                    </span>
                    <span style={{ flex: 1, height: 1, background: 'var(--border)' }} />
                  </div>
                )}
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <span aria-hidden style={{ position: 'relative', overflow: 'hidden', width: 38, height: 38, borderRadius: '50%', flex: 'none', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 14,
                    color: p.you ? 'var(--warning-text)' : 'var(--brand-text)',
                    background: p.you ? 'color-mix(in srgb, var(--warning) 16%, transparent)' : 'color-mix(in srgb, var(--brand) 12%, transparent)' }}>
                    {p.addressOnly && p.chain && chainLogoByName(p.chain)
                      ? <span style={{ position: 'absolute', inset: 0, borderRadius: '50%', background: '#FFFFFF', border: '1px solid var(--border)', boxSizing: 'border-box', display: 'grid', placeItems: 'center' }}>
                          <img src={chainLogoByName(p.chain)!} alt="" width={26} height={26} />
                        </span>
                      : (<>
                        {initials(p.photo ? p.name : p.you ? ownAccountName() : p.handle || p.name)}
                        {p.photo
                          ? <img src={p.photo} alt="" onError={e => { e.currentTarget.style.display = 'none' }} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', background: 'var(--surface)' }} />
                          : <UserPhoto name={p.handle} />}
                      </>)}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <span style={{ fontSize: 12, fontWeight: 600, color: muted }}>{p.label}</span>
                      {p.chain && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, padding: '2px 8px', borderRadius: 999, flexShrink: 0,
                          background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)' }}>
                          {chainLogoByName(p.chain)
                            ? <img src={chainLogoByName(p.chain)!} alt="" width={14} height={14} style={{ borderRadius: 4 }} />
                            : <i style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--brand-text)', display: 'inline-block' }} />}
                          {p.chain}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 15.5, fontWeight: 750, letterSpacing: '-.2px', marginTop: 0, minWidth: 0 }}>
                      {p.addressOnly
                        ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontVariantNumeric: 'tabular-nums' }}>{p.address ? short(p.address) : p.name}{p.address && <CopyBtn value={p.address} what="Address" />}</span>
                        : <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 0, maxWidth: '60%' }}>{p.you ? ownAccountName() : p.name}</span>}
                      {/* Username beside the name (14 Dec 2026), one line not two. */}
                      {p.handle && !p.addressOnly && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0, fontSize: 13, fontWeight: 500, letterSpacing: 0, color: muted }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.handle}</span><CopyBtn value={p.handle} what="Username" />
                      </span>}
                      {p.verified && <BadgeCheck size={18} color="#fff" fill="var(--success)" aria-label="Verified business" style={{ flexShrink: 0 }} />}
                      {p.tag && <span style={{ fontSize: 11, fontWeight: 800, padding: '2px 7px', borderRadius: 6, color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 12%, transparent)', flexShrink: 0 }}>{p.tag}</span>}
                    </div>
                    {p.address && !p.addressOnly && (
                      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 2, fontSize: 13, color: muted, marginTop: 1 }}>
                        {p.address && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontVariantNumeric: 'tabular-nums' }}>
                          {short(p.address)}<CopyBtn value={p.address} what="Address" />
                        </span>}
                      </div>
                    )}
                    {p.sub && <div style={{ fontSize: 13.5, color: muted, marginTop: 4 }}>{p.sub}</div>}
                  </div>
                </div>
                {/* The buttons side by side across the card, never stacked. */}
                {!!p.actions?.length && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 8, marginLeft: 48 }}>
                    {p.actions.map(a => (
                      <button key={a.label} type="button" onClick={a.onClick} disabled={a.busy}
                        style={{ flex: '1 1 0', minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', padding: '8px 6px', borderRadius: 999, border: '1.5px solid var(--brand)', background: 'transparent', color: 'var(--brand-text)',
                          fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', opacity: a.busy ? 0.6 : 1 }}>{a.busy ? 'Opening…' : a.label}</button>
                    ))}
                  </div>
                )}
              </Rv>
            ))}

            {!!d.recipients?.length && (<Rv i={2}>
              {!!d.parties?.length && line}
              <div style={{ fontSize: 13, fontWeight: 700, color: muted, marginBottom: 2 }}>To</div>
              {d.recipients.map((r, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: i ? '1px solid var(--border)' : 'none', fontSize: 14 }}>
                  <span style={{ position: 'relative', overflow: 'hidden', width: 30, height: 30, borderRadius: '50%', flex: 'none', display: 'grid', placeItems: 'center', fontWeight: 800, fontSize: 12,
                    color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 12%, transparent)' }}>{initials(r.name)}<UserPhoto name={r.name} /></span>
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
                  <b style={{ fontWeight: 700 }}>{r.amount}</b>
                </div>
              ))}
            </Rv>)}

            </div>
          </>)}

          <Rv i={2 + Math.max(parties.length, d.recipients?.length ? 1 : 0)}>
          {tear}
          <div style={{ ...sec, paddingBottom: 4 }}>
            {sectionTitle('Transaction')}
            {/* The time is in the top already; the row only when there's
                nothing else here (14 Dec 2026, so the receipt fits one screen). */}
            {!hasHashes && !d.reference && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 0 7px', fontSize: 14 }}>
                <span style={{ flex: 1, color: muted }}>{d.whenLabel}</span>
                <span style={{ fontWeight: 600 }}>{d.when}</span>
              </div>
            )}
            {d.reference && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 0 7px', fontSize: 14, borderBottom: hasHashes ? '1px solid var(--border)' : 'none' }}>
                <span style={{ flex: 1, color: muted }}>{d.reference.label}</span>
                <span style={{ fontWeight: 600, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{d.reference.value}</span>
                <CopyBtn value={d.reference.value} what={d.reference.label} />
              </div>
            )}
            {hasHashes && d.reference && <div style={{ height: 4 }} />}
            {d.hashGroups?.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {d.hashGroups.map(g => (
                  <div key={g.title}>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                      <b style={{ fontSize: 15, fontWeight: 700 }}>{g.title}</b>
                      {g.amount && <b style={{ fontSize: 14, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{g.amount}</b>}
                    </div>
                    {g.note && <p style={{ margin: '0 0 6px', fontSize: 13, color: muted }}>{g.note}</p>}
                    {g.steps.map((h, i) => (
                      <div key={`${h.label}:${h.hash}`} style={{ display: 'flex', alignItems: 'stretch', gap: 12 }}>
                        {/* The journey: the app's done tick per step (StepList's), joined by a green line */}
                        <span aria-hidden style={{ position: 'relative', width: 24, flex: 'none', display: 'flex', justifyContent: 'center' }}>
                          {i > 0 && <span style={{ position: 'absolute', top: 0, height: '50%', width: 2, background: 'var(--success)' }} />}
                          {i < g.steps.length - 1 && <span style={{ position: 'absolute', top: '50%', bottom: 0, width: 2, background: 'var(--success)' }} />}
                          <span style={{ position: 'relative', alignSelf: 'center' }}><StepDot state="done" /></span>
                        </span>
                        <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, padding: '5px 0', fontSize: 14 }}>
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: 'block', color: muted, fontSize: 13 }}>{h.label}</span>
                            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{short(h.hash)}</span>
                          </span>
                          <CopyBtn value={h.hash} what="Transaction hash" />
                          {h.href && (
                            <a href={h.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${h.label} on the explorer`}
                              style={{ display: 'inline-grid', placeItems: 'center', width: 30, height: 30, borderRadius: 8, color: 'var(--brand-text)',
                                background: 'color-mix(in srgb, var(--brand) 10%, transparent)', flex: 'none' }}>
                              <ExternalLink size={14} />
                            </a>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : (
            <div>
              {d.hashes.map((h, i) => (
                <div key={`${h.label}:${h.hash}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', fontSize: 14, borderTop: i ? '1px solid var(--border)' : 'none' }}>
                  <span style={{ flex: 1, minWidth: 0, color: muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h.label}</span>
                  <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>{short(h.hash)}</span>
                  <CopyBtn value={h.hash} what="Transaction hash" />
                  {h.href && (
                    <a href={h.href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${h.label} on the explorer`}
                      style={{ display: 'inline-grid', placeItems: 'center', width: 24, height: 24, borderRadius: 7, color: 'var(--brand-text)',
                        background: 'color-mix(in srgb, var(--brand) 12%, transparent)', flex: 'none' }}>
                      <ExternalLink size={13} />
                    </a>
                  )}
                </div>
              ))}
            </div>
            )}

            {/* Explorer links stay visible under the details toggle (19 Nov
                2026); the details open above them and push them down. */}
            {/* One explorer link sits beside the toggle (14 Dec 2026), so the
                receipt fits one screen; more than one keep their own row below. */}
            {(infoRows.length > 0 || d.steps.length > 0) && (<>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: hasHashes ? 6 : 0, paddingBottom: inlineLink ? 8 : 0, borderTop: hasHashes ? '1px solid var(--border)' : 'none' }}>
              <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
                style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-start', gap: 6, color: 'var(--brand-text)', fontWeight: 700, fontSize: 15, padding: '10px 0', background: 'none', border: 0, cursor: 'pointer', fontFamily: 'inherit' }}>
                {d.detailsTitle} <ChevronDown size={16} style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .2s' }} />
              </button>
              {inlineLink && (
                <a href={inlineLink.href} target="_blank" rel="noopener noreferrer"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '9px 14px', borderRadius: 999, fontSize: 13.5, fontWeight: 700, flexShrink: 0, maxWidth: '62%',
                    color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 10%, transparent)', textDecoration: 'none' }}>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inlineLink.value}</span><ExternalLink size={14} style={{ flexShrink: 0 }} />
                </a>
              )}
              </div>
              <AnimatePresence initial={false}>
              {open && (
                <motion.div key="more" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.28, ease: EASE_OUT }} style={{ overflow: 'hidden' }}>
                <div style={{ borderTop: '1px solid var(--border)', padding: '6px 0 10px' }}>
                  {/* The steps it went through (18 Nov 2026: inside the details). */}
                  {d.steps.length > 0 && (
                    <div style={{ padding: '10px 0 12px', marginBottom: 6, borderBottom: '1px solid var(--border)' }}>
                      <StepList compact steps={d.steps.map((st, i) => ({ key: String(i), title: st, state: stepState(i) }))} />
                    </div>
                  )}
                  {infoRows.map(r => (
                    <div key={r.label} style={{ display: 'flex', justifyContent: 'space-between', gap: 14, fontSize: 14, padding: '8px 0' }}>
                      <span style={{ color: muted, flexShrink: 0 }}>{r.label}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end', minWidth: 0 }}>
                        <span style={{ fontWeight: 600, textAlign: 'right', overflowWrap: 'anywhere', color: r.tone === 'ok' ? 'var(--success-text)' : r.tone === 'bad' ? 'var(--danger-text)' : undefined }}>{r.value}</span>
                        {r.copy && <CopyBtn value={r.copy} what={r.label} />}
                      </span>
                    </div>
                  ))}
                </div>
                </motion.div>
              )}
              </AnimatePresence>
            </>)}
            {linkRows.length > 0 && !inlineLink && (
              <div style={{ display: 'grid', gridTemplateColumns: linkRows.length === 2 ? '1fr 1fr' : '1fr', gap: 8, padding: infoRows.length > 0 || d.steps.length > 0 ? '2px 0 16px' : '14px 0 16px' }}>
                {linkRows.map((r, i) => (
                  <a key={`${r.href}-${i}`} href={r.href} target="_blank" rel="noopener noreferrer"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: linkRows.length === 2 ? 5 : 6, padding: linkRows.length === 2 ? '11px 6px' : '11px 10px', borderRadius: 14,
                      fontSize: linkRows.length === 2 ? 13 : 13.5, fontWeight: 700, minWidth: 0, letterSpacing: linkRows.length === 2 ? '-0.1px' : undefined,
                      color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 10%, transparent)', textDecoration: 'none' }}>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.value}</span><ExternalLink size={linkRows.length === 2 ? 13 : 14} style={{ flexShrink: 0 }} />
                  </a>
                ))}
              </div>
            )}
            {infoRows.length === 0 && d.steps.length === 0 && linkRows.length === 0 && <div style={{ height: 10 }} />}
          </div>
          </Rv>
          </div>
          {/* The till-roll edge: a row of half circles in the ticket's colour. */}
          <div aria-hidden style={{ height: 9, margin: '0 1px', background: 'radial-gradient(circle at 8px 0, var(--surface) 8px, transparent 8.6px) 0 0 / 16px 9px repeat-x' }} />
          </div>

          <Rv i={4 + (d.parties?.length ?? 0)}>
          {d.action && (
            <button type="button" onClick={d.action.onClick}
              style={{ width: '100%', marginTop: 14, border: 'none', borderRadius: 14, padding: 14, fontSize: 15, fontWeight: 800, color: '#fff', background: 'var(--brand)', cursor: 'pointer' }}>
              {d.action.label}
            </button>
          )}
          {d.secondaryAction && (
            <button type="button" onClick={d.secondaryAction.onClick}
              style={{ width: '100%', marginTop: 10, borderRadius: 14, padding: 13, fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', background: 'var(--surface)', border: '1px solid var(--border)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
              {d.secondaryAction.icon}{d.secondaryAction.label}
            </button>
          )}
          {/* No "For you" offers on a history card (19 Nov 2026) - only on success screens. */}
          </Rv>
          {/* The footer sits under the receipt (14 Dec 2026), in the scroll - not pinned. */}
          <PoweredByFooter style={{ padding: '18px 0 calc(var(--safe-bottom) + 6px)', opacity: 1 }} />
        </div>
      </div>
  )

  if (desktop) return (
    <DesktopDialogFrame onClose={onClose} maxWidth={440} zIndex={1000} backClose={false} bare>
      <div role="dialog" aria-label={d.title} onMouseDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}
        style={{ display: 'flex', flexDirection: 'column', maxHeight: 'min(88vh, 900px)', borderRadius: 30, overflow: 'hidden', background: 'var(--bg)', color: 'var(--text-primary)' }}>
        {deskHead}
        {body}
      </div>
    </DesktopDialogFrame>
  )
  return createPortal(
    <motion.div role="dialog" aria-modal="true" aria-label={d.title}
      initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }} transition={PAGE_TRANSITION}
      onMouseDown={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()}
      style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--bg)', display: 'flex', flexDirection: 'column', willChange: 'transform', color: 'var(--text-primary)' }}>
      {head}
      {body}
    </motion.div>,
    document.body,
  )
}
