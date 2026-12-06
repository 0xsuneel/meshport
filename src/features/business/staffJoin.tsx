// Staff join by QR, and how far back staff see payments (6 Dec 2026).
//  · JoinQrPanel (owner): a QR that changes every 10 minutes. Staff scan it in
//    MeshPort and ask to join; the owner approves them right here.
//  · StaffJoinPage (/staff/join/<code>): what the scan opens - it sends the
//    request and says what happens next.
//  · SeeDaysField: Today only / 7 days / 30 days / All time.
import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Loader2, CheckCircle2, AlertCircle, RefreshCw } from 'lucide-react'
import { useUIStore } from '@/store'
import { useQr } from '@/features/merchant/RequestResult'
import { errorText } from '@/lib/errorText'
import {
  listStaff, staffJoinCode, staffJoinUrl, requestToJoin, approveStaff, removeStaff,
  type StaffMember, type StaffRole, type SeeDays, type Store,
} from '@/lib/businessTeam'
import { JoinRequestRow } from './ui'

const ROLE_LABEL: Record<StaffRole, string> = { cashier: 'Cashier', manager: 'Manager' }

export const SEE_DAYS: { id: SeeDays; label: string }[] = [
  { id: 1, label: 'Today only' }, { id: 7, label: 'Last 7 days' }, { id: 30, label: 'Last 30 days' }, { id: 0, label: 'All time' },
]

export function SeeDaysField({ value, onChange, name }: { value: SeeDays; onChange: (d: SeeDays) => void; name?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-text-muted font-medium">Can see payments from</span>
      <div className="rounded-2xl bg-card border border-card-border divide-y divide-border" role="radiogroup" aria-label="Can see payments from">
        {SEE_DAYS.map(o => (
          <button key={o.id} type="button" role="radio" aria-checked={value === o.id} onClick={() => onChange(o.id)}
            className="w-full flex items-center justify-between px-4 min-h-[46px] text-sm text-text-primary text-left">
            {o.label}
            <span className={`size-5 rounded-full border-2 flex items-center justify-center ${value === o.id ? 'border-brand' : 'border-border'}`}>
              {value === o.id && <span className="size-2.5 rounded-full bg-brand" />}
            </span>
          </button>
        ))}
      </div>
      <p className="text-xs text-text-muted">This only changes what {name ?? 'they'} can see. You always see everything.</p>
    </div>
  )
}

function useCountdown(until: string | null): number {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (!until) { setLeft(0); return }
    const tick = () => setLeft(Math.max(0, Math.round((Date.parse(until) - Date.now()) / 1000)))
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [until])
  return left
}

export function JoinQrPanel({ stores, storeLabel, onDone, onChanged }: {
  stores: Store[]; storeLabel: string; onDone: () => void; onChanged?: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [role, setRole] = useState<StaffRole>('cashier')
  const [store, setStore] = useState('')
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<StaffMember[]>([])
  const left = useCountdown(code?.expiresAt ?? null)

  const fresh = useCallback(() => {
    setError(null)
    staffJoinCode(role, store || null).then(setCode).catch(e => { setCode(null); setError(errorText(e, 'Could not make a code')) })
  }, [role, store])
  useEffect(fresh, [fresh])
  // A new code just before the old one runs out, so the QR on screen always works.
  useEffect(() => { if (code && left === 0) fresh() }, [code, left, fresh])

  // Who has asked to join: checked every few seconds while this is open.
  const loadWaiting = useCallback(() => { listStaff().then(l => setWaiting(l.filter(m => m.status === 'requested'))).catch(() => {}) }, [])
  useEffect(() => { loadWaiting(); const t = setInterval(loadWaiting, 4000); return () => clearInterval(t) }, [loadWaiting])

  const qr = useQr(code ? staffJoinUrl(window.location.origin, code.code) : null)
  const storeName = (id: string | null) => stores.find(s => s.id === id)?.name
  const mm = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-text-muted font-medium">Join as</span>
        <div className="flex gap-1.5 bg-bg rounded-2xl p-1">
          {(['cashier', 'manager'] as StaffRole[]).map(r => (
            <button key={r} type="button" onClick={() => setRole(r)}
              className={`mp-hit-y flex-1 h-9 rounded-xl text-sm font-medium transition ${role === r ? 'bg-brand text-white' : 'text-text-secondary'}`}>
              {ROLE_LABEL[r]}
            </button>
          ))}
        </div>
      </div>
      {stores.length > 1 && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-text-muted font-medium">Store</span>
          <select value={store} onChange={e => setStore(e.target.value)}
            className="h-12 px-4 rounded-2xl bg-card border border-border text-text-primary text-sm">
            <option value="">{storeLabel}</option>
            {stores.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      )}

      <div className="rounded-2xl bg-card border border-card-border p-4 flex flex-col items-center text-center gap-2">
        <p className="text-[15px] font-bold text-text-primary">Scan to join as {ROLE_LABEL[role].toLowerCase()}</p>
        <p className="text-xs text-text-muted">Ask them to open MeshPort and tap Scan QR</p>
        <div className="size-[220px] rounded-2xl bg-white flex items-center justify-center overflow-hidden">
          {error ? <span className="flex flex-col items-center gap-2 px-4 text-sm text-danger"><AlertCircle className="size-6" />{error}</span>
            : qr ? <img src={qr} alt="Staff join QR code" className="size-full object-contain" />
            : <Loader2 className="size-6 animate-spin text-text-muted" />}
        </div>
        {error ? (
          <button type="button" onClick={fresh} className="h-9 px-4 rounded-full border border-border text-sm font-semibold flex items-center gap-1.5"><RefreshCw className="size-3.5" />Try again</button>
        ) : (
          <p className="text-xs text-text-muted tabular-nums">{code ? `New code in ${mm}` : 'Making a code…'}</p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-xs text-text-muted font-medium">{waiting.length ? 'Waiting for you to approve' : 'No one has asked yet'}</p>
        {waiting.map(m => (
          <JoinRequestRow key={m.id} name={`${m.username}.arc`} role={m.role} store={storeName(m.storeId)}
            onApprove={async () => {
              try { await approveStaff(m.id); toast(`${m.username}.arc joined your staff`, 'success'); loadWaiting(); onChanged?.() }
              catch (e) { toast(errorText(e, 'Could not approve'), 'error') }
            }}
            onDecline={async () => {
              try { await removeStaff(m.id); loadWaiting(); onChanged?.() }
              catch (e) { toast(errorText(e, 'Could not remove'), 'error') }
            }} />
        ))}
      </div>

      <button type="button" onClick={onDone}
        className="w-full h-12 rounded-2xl border border-border text-text-primary text-sm font-semibold active:bg-border/20">Done</button>
    </div>
  )
}

/** /staff/join/<code>: the scan sends a join request and says what's next. */
export function StaffJoinPage() {
  const { code = '' } = useParams<{ code: string }>()
  const navigate = useNavigate()
  const [state, setState] = useState<{ kind: 'busy' } | { kind: 'sent'; shop: string; role: StaffRole } | { kind: 'error'; text: string }>({ kind: 'busy' })
  useEffect(() => {
    let live = true
    requestToJoin(code)
      .then(r => { if (live) setState({ kind: 'sent', shop: r.shop, role: r.role }) })
      .catch(e => { if (live) setState({ kind: 'error', text: errorText(e, 'Could not send your request') }) })
    return () => { live = false }
  }, [code])
  return (
    <div className="h-full bg-bg flex items-center justify-center px-6" style={{ paddingTop: 'var(--safe-top)' }}>
      <div className="w-full max-w-sm rounded-[22px] bg-card border border-card-border p-6 flex flex-col items-center text-center gap-3">
        {state.kind === 'busy' ? <>
          <Loader2 className="size-8 animate-spin text-brand-text" />
          <p className="text-sm text-text-secondary">Sending your request…</p>
        </> : state.kind === 'sent' ? <>
          <CheckCircle2 className="size-10 text-brand-text" />
          <p className="text-[17px] font-bold text-text-primary">Request sent</p>
          <p className="text-sm text-text-secondary">You asked to join <b className="text-text-primary">{state.shop}</b> as a {state.role}. You'll get a message when they approve.</p>
          <button type="button" onClick={() => navigate('/business', { replace: true })}
            className="mt-2 w-full h-12 rounded-2xl bg-brand text-white text-sm font-semibold">Open Business</button>
        </> : <>
          <AlertCircle className="size-10 text-danger" />
          <p className="text-[17px] font-bold text-text-primary">Couldn't join</p>
          <p className="text-sm text-text-secondary">{state.text}</p>
          <button type="button" onClick={() => navigate('/', { replace: true })}
            className="mt-2 w-full h-12 rounded-2xl border border-border text-text-primary text-sm font-semibold">Go home</button>
        </>}
      </div>
    </div>
  )
}
