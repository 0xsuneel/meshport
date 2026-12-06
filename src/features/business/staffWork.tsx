/**
 * Work (29 Nov): what a personal account sees under Business when shops have
 * added it as staff - one card per shop (who, role, today's attendance, what
 * the role allows) with Start work, invites to accept, and how to get added.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, Clock, Copy, FileText, ListChecks, Loader2, QrCode, ReceiptText, ShieldCheck, Store, Wallet, ClipboardList } from 'lucide-react'
import type { Membership } from '@/lib/businessTeam'
import { businessDay, listSalaryPayments, listStaffDays, myPayAt, payTerms, DAY_STATUS_LABEL, type SalaryPayment, type StaffDay, type StaffPay } from '@/lib/staffPay'
import { getShopInfo } from '@/lib/shop'
import { copyToClipboard } from '@/lib/utils'
import { useUIStore } from '@/store'
import { appLocale } from '@/lib/appLocale'
import { Skeleton } from '@/components/ui/Skeleton'
import { useAuthStore } from '@/store'


const CAN: Record<'cashier' | 'manager', { icon: ReactNode; label: string }[]> = {
  manager: [
    { icon: <QrCode className="size-[15px]" />, label: 'Take payments' },
    { icon: <ReceiptText className="size-[15px]" />, label: 'Send bills' },
    { icon: <ClipboardList className="size-[15px]" />, label: 'Requests' },
    { icon: <FileText className="size-[15px]" />, label: 'Statements' },
    { icon: <Clock className="size-[15px]" />, label: 'Attendance' },
    { icon: <Wallet className="size-[15px]" />, label: 'My pay' },
  ],
  cashier: [
    { icon: <QrCode className="size-[15px]" />, label: 'Take payments' },
    { icon: <ListChecks className="size-[15px]" />, label: 'See payments' },
    { icon: <Clock className="size-[15px]" />, label: 'Attendance' },
    { icon: <Wallet className="size-[15px]" />, label: 'My pay' },
  ],
}
const roleLabel = (r: string) => r === 'manager' ? 'Manager' : 'Cashier'
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join('') || '?'

// What each shop card last showed: opening Work again (Exit, Back) draws it
// at once and refreshes quietly, instead of every row loading and the card
// growing in steps each time (30 Nov screen recording: "elements dancing").
const seen = new Map<string, unknown>()
// Per signed-in wallet: another person signing in on this phone never sees these.
const me = () => (useAuthStore.getState().walletAddress ?? '').toLowerCase()
function remembered<T>(key: string): T | undefined { return seen.get(`${me()}:${key}`) as T | undefined }
function remember(key: string, v: unknown) { seen.set(`${me()}:${key}`, v) }

/** Today at this shop (its own time zone): Present, Waiting… or null = not marked. */
function useToday(m: Membership): { loaded: boolean; day: StaffDay | null } {
  const key = `today:${m.ownerAuthUid}`
  const [s, setS] = useState<{ loaded: boolean; day: StaffDay | null }>(() => remembered(key) ?? { loaded: false, day: null })
  useEffect(() => {
    if (m.status !== 'active') return
    let live = true
    businessDay(m.ownerAuthUid)
      .then(({ today }) => listStaffDays(today, m.ownerAuthUid).then(days => {
        const v = { loaded: true, day: days.find(d => d.day === today) ?? null }
        remember(key, v); if (live) setS(v)
      }))
      // A failed read keeps what was shown (or "Not marked"): never a row that vanishes.
      .catch(() => { if (live) setS(cur => cur.loaded ? cur : { loaded: true, day: null }) })
    return () => { live = false }
  }, [m.ownerAuthUid, m.status, key])
  return s
}

/** The salary the owner set for me at this shop (readable from the invite on). */
function usePay(m: Membership): { loaded: boolean; pay: StaffPay | null } {
  const key = `pay:${m.ownerAuthUid}`
  const [s, setS] = useState<{ loaded: boolean; pay: StaffPay | null }>(() => remembered(key) ?? { loaded: false, pay: null })
  useEffect(() => {
    let live = true
    if (import.meta.env.VITE_E2E === '1') {
      try {
        if (localStorage.getItem('meshport_e2e_staff_pay') === '1') {
          setS({ loaded: true, pay: { type: 'monthly', amount: 300, weeklyOff: [0], shiftHours: 8, otMode: 'multiple', otRate: 1.5, offDayWork: 'normal', payStart: '2026-12-01', paidUntil: null, createdAt: new Date().toISOString() } })
          return
        }
      } catch { /* storage off */ }
    }
    // Never a skeleton forever: no answer in 8 s reads as "not set yet".
    const late = setTimeout(() => { if (live) setS(cur => cur.loaded ? cur : { loaded: true, pay: null }) }, 8000)
    myPayAt(m.ownerAuthUid).then(pay => { const v = { loaded: true, pay }; remember(key, v); if (live) setS(v) })
      .catch(() => { if (live) setS(cur => cur.loaded ? cur : { loaded: true, pay: null }) })
      .finally(() => clearTimeout(late))
    return () => { live = false; clearTimeout(late) }
  }, [m.ownerAuthUid, m.status, key])
  return s
}

/** The latest salary or advance this shop paid me (newest first from the server). */
function useLastPaid(m: Membership): { loaded: boolean; last: SalaryPayment | null } {
  const key = `last:${m.ownerAuthUid}`
  const [s, setS] = useState<{ loaded: boolean; last: SalaryPayment | null }>(() => remembered(key) ?? { loaded: false, last: null })
  useEffect(() => {
    if (m.status !== 'active') return
    let live = true
    listSalaryPayments(m.ownerAuthUid)
      .then(list => { const v = { loaded: true, last: list[0] ?? null }; remember(key, v); if (live) setS(v) })
      .catch(() => { if (live) setS(cur => cur.loaded ? cur : { loaded: true, last: null }) })
    return () => { live = false }
  }, [m.ownerAuthUid, m.status, key])
  return s
}

/** "Your pay" on an invite: the salary, shift, days off, overtime and start. */
function PaySection({ pay, loaded }: { pay: StaffPay | null; loaded: boolean }) {
  const t = payTerms(pay)
  const tile = (label: string, value: string) => (
    <div className="rounded-xl px-2.5 py-2 min-w-0" style={{ background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
      <p className="text-[11px] text-text-muted">{label}</p>
      <p className="text-[13px] font-semibold text-text-primary truncate">{value}</p>
    </div>
  )
  return (
    <div className="mt-3.5 pt-3 border-t border-border">
      <p className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-text-muted mb-2">Your pay</p>
      {!loaded ? <div className="h-16 rounded-xl mp-skel" style={{ background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)' }} />
        : !t ? (
          <p className="rounded-xl px-3 py-2.5 text-[13px] font-medium" style={{ background: 'color-mix(in srgb, var(--warning) 12%, transparent)', color: 'var(--warning)' }}>
            Not set yet - ask the owner before you accept. It shows here once they add it.
          </p>
        ) : (<>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[22px] font-bold tabular-nums text-text-primary">{t.amount} <span className="text-[13px] font-medium text-text-muted">/ {t.per}</span></span>
            <span className="shrink-0 text-[12px] font-semibold px-2.5 py-1 rounded-full bg-brand/10 text-brand-text">Paid in USDC</span>
          </div>
          <div className="grid grid-cols-2 gap-2 mt-2.5">
            {tile('Shift', t.shift)}{tile('Weekly off', t.off)}{tile('Overtime', t.overtime)}{tile('Starts', t.starts ?? 'When you join')}
          </div>
          {t.perDay && <p className="text-[11.5px] text-text-muted mt-2">{t.perDay} · half days count half</p>}
        </>)}
    </div>
  )
}

function ShopLogo({ m }: { m: Membership }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    getShopInfo(m.ownerUsername, m.storeId).then(s => { if (live && s?.avatarUrl) setSrc(s.avatarUrl) }).catch(() => {})
    return () => { live = false }
  }, [m.ownerUsername, m.storeId])
  return src
    ? <img src={src} alt="" className="size-[52px] rounded-2xl object-cover shrink-0" />
    : <span className="size-[52px] rounded-2xl shrink-0 flex items-center justify-center text-[18px] font-bold" style={{ background: '#F7E3D6', color: '#A4542A' }}>{initials(m.ownerName)}</span>
}

function CanList({ role, title }: { role: 'cashier' | 'manager'; title: string }) {
  return (
    <div className="mt-3.5 pt-3 border-t border-border">
      <p className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-text-muted mb-2">{title}</p>
      <div className="grid grid-cols-2 gap-2">
        {CAN[role].map(c => (
          <span key={c.label} className="flex items-center gap-2 text-[13px] font-medium text-text-primary min-w-0">
            <span className="size-7 rounded-[9px] flex items-center justify-center shrink-0 bg-brand/10 text-brand-text">{c.icon}</span>
            <span className="truncate">{c.label}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

function ShopCard({ m, onStart, onAccept, onDecline }: { m: Membership; onStart: () => void; onAccept: () => Promise<void>; onDecline: () => Promise<void> }) {
  const today = useToday(m)
  const pay = usePay(m)
  const terms = payTerms(pay.pay)
  const { loaded: lastLoaded, last: lastPaid } = useLastPaid(m)
  const [busy, setBusy] = useState<null | 'accept' | 'decline'>(null)
  const [confirmDecline, setConfirmDecline] = useState(false)
  const role = m.role === 'manager' ? 'manager' : 'cashier'
  const where = m.storeName || m.storePublicName
  const invited = m.status === 'invited'
  const [cancelling, setCancelling] = useState(false)
  // Scanned the join QR: waiting for the owner to approve.
  if (m.status === 'requested') return (
    <div className="rounded-[22px] bg-card border border-card-border p-4 soft-card">
      <span className="inline-flex text-[12px] font-semibold px-2.5 py-1 rounded-full mb-3" style={{ background: 'color-mix(in srgb, var(--warning) 14%, transparent)', color: 'var(--warning)' }}>Waiting for approval</span>
      <div className="flex items-center gap-3">
        <ShopLogo m={m} />
        <div className="flex-1 min-w-0">
          <p className="text-[17px] font-bold leading-tight text-text-primary break-words">{m.ownerName}</p>
          <p className="text-[12.5px] text-text-muted mt-0.5">You asked to join as a <b className="text-text-primary">{roleLabel(role)}</b>{where ? ` · ${where}` : ''}</p>
        </div>
      </div>
      <p className="text-[12.5px] text-text-secondary mt-3">You'll get a message when the owner approves. Then tap Start work here.</p>
      <button type="button" disabled={cancelling} onClick={async () => { setCancelling(true); try { await onDecline() } finally { setCancelling(false) } }}
        className="mt-3.5 w-full h-[46px] rounded-2xl border border-border bg-card text-text-primary text-[14px] font-semibold flex items-center justify-center gap-2 active:bg-border/30 disabled:opacity-60">
        {cancelling && <Loader2 className="size-4 animate-spin" />}Cancel request
      </button>
    </div>
  )
  const todayText = today.day ? DAY_STATUS_LABEL[today.day.status] ?? 'Marked' : 'Not marked'
  return (
    <div className="rounded-[22px] bg-card border border-card-border p-4 soft-card">
      {invited && <span className="inline-flex text-[12px] font-semibold px-2.5 py-1 rounded-full mb-3" style={{ background: 'color-mix(in srgb, var(--warning) 14%, transparent)', color: 'var(--warning)' }}>New invite</span>}
      <div className="flex items-center gap-3">
        <ShopLogo m={m} />
        <div className="flex-1 min-w-0">
          <p className="text-[17px] font-bold leading-tight text-text-primary break-words">{m.ownerName}</p>
          <p className="text-[12.5px] text-text-muted mt-0.5 truncate">
            {invited ? <>invited you as a <b className="text-text-primary">{roleLabel(role)}</b>{where ? ` · ${where}` : ''}</> : [where, `${m.ownerUsername}.arc`].filter(Boolean).join(' · ')}
          </p>
        </div>
        {!invited && (
          <span className="shrink-0 inline-flex items-center gap-1 text-[12px] font-semibold px-2.5 py-1 rounded-full bg-brand/10 text-brand-text">
            <ShieldCheck className="size-3.5" />{roleLabel(role)}
          </span>
        )}
      </div>
      {/* The three rows are always there (a placeholder line until their
          answer is in), so the card never grows row by row as they load. */}
      {!invited && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-[14px] px-3 py-2.5 text-[12.5px] text-text-secondary" style={{ background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
          <span>Today</span>
          {today.loaded
            ? <span className="truncate"><b className="text-text-primary">{todayText}</b>{today.day ? '' : ' · Mark present when you start'}</span>
            : <Skeleton className="h-3.5 w-40" />}
        </div>
      )}
      {!invited && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-[14px] px-3 py-2.5 text-[12.5px] text-text-secondary" style={{ background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
          <span>Your pay</span>
          {pay.loaded ? <b className="text-text-primary truncate">{terms ? terms.short : 'Not set yet'}</b> : <Skeleton className="h-3.5 w-36" />}
        </div>
      )}
      {!invited && (
        <div className="mt-2 flex items-center justify-between gap-3 rounded-[14px] px-3 py-2.5 text-[12.5px] text-text-secondary" style={{ background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
          <span>Last paid</span>
          {!lastLoaded ? <Skeleton className="h-3.5 w-32" />
            : lastPaid ? (
              <b className="truncate" style={{ color: 'var(--success-text, var(--brand-text))' }}>
                {lastPaid.kind === 'salary' ? 'Salary' : 'Advance'} ${lastPaid.amount.toFixed(2)} · {new Date(lastPaid.createdAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })}
              </b>
            ) : <span className="text-text-muted">Nothing yet</span>}
        </div>
      )}
      {invited && <PaySection pay={pay.pay} loaded={pay.loaded} />}
      <CanList role={role} title={invited ? `As a ${roleLabel(role).toLowerCase()} you can` : 'You can'} />
      {invited && confirmDecline ? (
        <div className="mt-3.5 rounded-2xl border border-border p-3">
          <p className="text-[13px] text-text-primary font-semibold">Decline this invite?</p>
          <p className="text-[12px] text-text-muted mt-0.5">{m.ownerName} is told. They can invite you again later.</p>
          <div className="flex gap-2.5 mt-3">
            <button type="button" onClick={() => setConfirmDecline(false)} disabled={!!busy}
              className="flex-1 h-11 rounded-xl border border-border bg-card text-text-primary text-[14px] font-semibold active:bg-border/30">Keep it</button>
            <button type="button" disabled={!!busy} onClick={async () => { setBusy('decline'); try { await onDecline() } finally { setBusy(null) } }}
              className="flex-1 h-11 rounded-xl text-white text-[14px] font-semibold flex items-center justify-center gap-2 disabled:opacity-60" style={{ background: 'var(--danger)' }}>
              {busy === 'decline' && <Loader2 className="size-4 animate-spin" />}Decline
            </button>
          </div>
        </div>
      ) : invited ? (
        <div className="flex gap-2.5 mt-3.5">
          <button type="button" onClick={() => setConfirmDecline(true)} disabled={!!busy}
            className="flex-1 h-[50px] rounded-2xl border border-border bg-card text-text-primary text-[15px] font-semibold active:bg-border/30">Decline</button>
          <button type="button" disabled={!!busy} onClick={async () => { setBusy('accept'); try { await onAccept() } finally { setBusy(null) } }}
            className="flex-[1.4] h-[50px] rounded-2xl bg-brand text-white text-[15px] font-semibold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-60">
            {busy === 'accept' && <Loader2 className="size-4 animate-spin" />}Accept invite
          </button>
        </div>
      ) : (
        <button type="button" onClick={onStart}
          className="mt-3.5 w-full h-[50px] rounded-2xl bg-brand text-white text-[15px] font-semibold flex items-center justify-center gap-2 active:opacity-90">
          Start work <ArrowRight className="size-[18px]" />
        </button>
      )}
    </div>
  )
}

export function StaffWork({ list, username, isDesktop, onStart, onAccept, onDecline }: {
  list: Membership[]
  username: string | null
  isDesktop: boolean
  onStart: (m: Membership) => void
  onAccept: (m: Membership) => Promise<void>
  onDecline: (m: Membership) => Promise<void>
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const shown = list
  const anyInvite = shown.some(m => m.status === 'invited')
  const handle = username ? `${username.replace(/\.arc$/i, '')}.arc` : null
  const empty = shown.length === 0

  return (
    <div className="relative h-full overflow-y-auto bg-bg" style={{ paddingBottom: isDesktop ? 24 : 120 }}>
      {!empty && !isDesktop && <div aria-hidden className="absolute left-0 right-0 top-0 pointer-events-none" style={{ height: 'calc(var(--safe-top) + 235px)', background: 'var(--home-band)' }} />}
      <div className={`relative ${isDesktop ? 'px-10 max-w-[560px]' : 'px-5'}`} style={{ paddingTop: isDesktop ? 20 : 'calc(var(--safe-top) + 20px)' }}>
        <h1 className={`text-[24px] font-bold ${!empty && !isDesktop ? 'text-white' : 'text-text-primary'}`}>Work</h1>
        <p className="text-[13px] mt-0.5" style={{ color: !empty && !isDesktop ? 'var(--home-band-sub)' : 'var(--text-secondary)' }}>Shops you work at</p>

        {!empty && (
          <div className="flex flex-col gap-4 mt-4">
            {shown.map(m => (
              <ShopCard key={m.id} m={m} onStart={() => onStart(m)} onAccept={() => onAccept(m)} onDecline={() => onDecline(m)} />
            ))}
            <p className="text-[12px] text-text-muted text-center px-4">
              {anyInvite ? "Payments always go to the shop's own wallet, never to yours." : "You can't see the shop's balance or cash out - that's the owner's."}
            </p>
          </div>
        )}

        {empty && (
          <div className="text-center pt-14 px-2">
            <span className="size-[72px] rounded-3xl mx-auto mb-4 flex items-center justify-center bg-brand/10 text-brand-text"><Store className="size-8" /></span>
            <p className="text-[17px] font-bold text-text-primary">Not working at a shop yet</p>
            <p className="text-[13px] text-text-secondary mt-1.5">When a business adds you as staff, the invite shows up here.</p>
            <div className="text-left mt-6 flex flex-col gap-3">
              {[
                <>Give the owner your username{handle ? <> - <b className="text-text-primary">{handle}</b></> : null}, or scan their staff QR with Scan QR</>,
                <>They add you in Stores &amp; staff as a cashier or manager</>,
                <>Accept here, then tap Start work at the counter</>,
              ].map((t, i) => (
                <div key={i} className="flex items-start gap-3 text-[13.5px] text-text-secondary">
                  <span className="size-[26px] rounded-full shrink-0 flex items-center justify-center text-[13px] font-bold bg-brand/10 text-brand-text">{i + 1}</span>
                  <span className="pt-0.5">{t}</span>
                </div>
              ))}
            </div>
            {handle && (
              <button type="button" onClick={() => { void copyToClipboard(handle).then(ok => toast(ok ? 'Username copied' : 'Could not copy', ok ? 'success' : 'error')) }}
                className="mt-6 w-full h-[50px] rounded-2xl border border-border bg-card text-text-primary text-[15px] font-semibold flex items-center justify-center gap-2 active:bg-border/30">
                <Copy className="size-4" /> Copy my username
              </button>
            )}
          </div>
        )}

      </div>
    </div>
  )
}
