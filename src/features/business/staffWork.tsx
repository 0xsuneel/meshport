/**
 * Work (29 Nov): what a personal account sees under Business when shops have
 * added it as staff - one card per shop (who, role, today's attendance, what
 * the role allows) with Start work, invites to accept, and how to get added.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { ArrowRight, BadgeCheck, Clock, Copy, FileText, ListChecks, Loader2, QrCode, ReceiptText, ShieldCheck, Store, Wallet, ClipboardList } from 'lucide-react'
import type { Membership } from '@/lib/businessTeam'
import { businessDay, listStaffDays, DAY_STATUS_LABEL, type StaffDay } from '@/lib/staffPay'
import { getShopInfo } from '@/lib/shop'
import { copyToClipboard } from '@/lib/utils'
import { useUIStore } from '@/store'

const HIDDEN_KEY = 'meshport_hidden_invites'
const readHidden = (): string[] => { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]') } catch { return [] } }
const writeHidden = (ids: string[]) => { try { localStorage.setItem(HIDDEN_KEY, JSON.stringify(ids)) } catch { /* storage off */ } }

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

/** Today at this shop (its own time zone): Present, Waiting… or null = not marked. */
function useToday(m: Membership): { loaded: boolean; day: StaffDay | null } {
  const [s, setS] = useState<{ loaded: boolean; day: StaffDay | null }>({ loaded: false, day: null })
  useEffect(() => {
    if (m.status !== 'active') return
    let live = true
    businessDay(m.ownerAuthUid)
      .then(({ today }) => listStaffDays(today, m.ownerAuthUid).then(days => { if (live) setS({ loaded: true, day: days.find(d => d.day === today) ?? null }) }))
      .catch(() => { if (live) setS({ loaded: false, day: null }) })
    return () => { live = false }
  }, [m.ownerAuthUid, m.status])
  return s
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

function ShopCard({ m, onStart, onAccept, onHide }: { m: Membership; onStart: () => void; onAccept: () => Promise<void>; onHide: () => void }) {
  const today = useToday(m)
  const [busy, setBusy] = useState(false)
  const role = m.role === 'manager' ? 'manager' : 'cashier'
  const where = m.storeName || m.storePublicName
  const invited = m.status === 'invited'
  const todayText = today.day ? DAY_STATUS_LABEL[today.day.status] ?? 'Marked' : 'Not marked'
  return (
    <div className="rounded-[22px] bg-card border border-border p-4 soft-card">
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
      {!invited && today.loaded && (
        <div className="mt-3 flex items-center justify-between gap-3 rounded-[14px] px-3 py-2.5 text-[12.5px] text-text-secondary" style={{ background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)' }}>
          <span>Today</span>
          <span className="truncate"><b className="text-text-primary">{todayText}</b>{today.day ? '' : ' · Mark present when you start'}</span>
        </div>
      )}
      <CanList role={role} title={invited ? `As a ${roleLabel(role).toLowerCase()} you can` : 'You can'} />
      {invited ? (
        <div className="flex gap-2.5 mt-3.5">
          <button type="button" onClick={onHide} disabled={busy}
            className="flex-1 h-[50px] rounded-2xl border border-border bg-card text-text-primary text-[15px] font-semibold active:bg-border/30">Not now</button>
          <button type="button" disabled={busy} onClick={async () => { setBusy(true); try { await onAccept() } finally { setBusy(false) } }}
            className="flex-[1.4] h-[50px] rounded-2xl bg-brand text-white text-[15px] font-semibold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-60">
            {busy && <Loader2 className="size-4 animate-spin" />}Accept invite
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

export function StaffWork({ list, username, isDesktop, onStart, onAccept }: {
  list: Membership[]
  username: string | null
  isDesktop: boolean
  onStart: (m: Membership) => void
  onAccept: (m: Membership) => Promise<void>
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [hidden, setHidden] = useState<string[]>(readHidden)
  const hide = (id: string) => { const next = [...new Set([...hidden, id])]; setHidden(next); writeHidden(next) }
  const showAll = () => { setHidden([]); writeHidden([]) }
  const shown = list.filter(m => m.status === 'active' || !hidden.includes(m.id))
  const hiddenCount = list.length - shown.length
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
              <ShopCard key={m.id} m={m} onStart={() => onStart(m)} onAccept={() => onAccept(m)} onHide={() => hide(m.id)} />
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
                <>Give the owner your username{handle ? <> - <b className="text-text-primary">{handle}</b></> : null}</>,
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

        {hiddenCount > 0 && (
          <button type="button" onClick={showAll} className="mt-4 w-full text-center text-[13px] font-semibold text-brand-text py-2">
            <BadgeCheck className="inline size-4 mr-1 -mt-0.5" />{hiddenCount} invite{hiddenCount === 1 ? '' : 's'} put aside · Show
          </button>
        )}
      </div>
    </div>
  )
}
