// Business → Pay staff: saved pay groups (salary, a supplier), once, weekly
// or monthly. Paying one checks this month's amounts, then sends everyone in
// ONE Arc payment through lib/batchPay (the same engine as Bulk Pay) - all
// inside Business. A due group shows here and as a notification; nothing is
// sent without the owner.
import { SalariesCard, type SalaryRunRow } from './staffPayUi'
import { StepList, stepTimer } from '@/components/ui/StepList'
import { recordSalaryPayment } from '@/lib/staffPay'
import { logBusiness } from '@/lib/businessActivity'
import { listStaff, type StaffMember } from '@/lib/businessTeam'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Trash2, Users, CalendarClock, Check, ChevronRight, AlertCircle, Loader2, ShieldCheck } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { SuccessReceipt, ReceiptAmount } from '@/components/ui/SuccessReceipt'
import { shareTxDetail, receiptWhen } from '@/components/ui/TxDetailPage'
import { ARC_EXPLORER } from '@/lib/chainExplorers'
import { useAuthStore, useUIStore, useWalletStore } from '@/store'
import { Avatar } from '@/components/ui/Avatar'
import { useLeaveGuard, useDraftGuard } from '@/lib/leaveGuard'
import { useMerchant } from '@/lib/merchant'
import { isValidAddress } from '@/lib/arcService'
import { searchPeopleDb, searchUsersDb, type DbUser } from '@/lib/supabase'
import { isFullUsername, pickerProblem } from '@/lib/userSearch'
import { shortenAddress, copyToClipboard } from '@/lib/utils'
import { getResumableOperation, clearResumableOperation } from '@/lib/resumableOperation'
import { hasAnyActivityForTx } from '@/lib/ActivityService'
import { prepareBatch, findUnpayable, sendBatch, resolvePayee, batchFee, BATCH_STILL_CONFIRMING, type BatchRecipient } from '@/lib/batchPay'
import {
  listPayouts, savePayout, deletePayout, payoutTotal, markPayoutPaid,
  type BusinessPayout, type PayoutRecipient, type PayoutRepeat,
} from '@/lib/businessPayouts'
import { AmountKeypad, sanitizeAmountInput } from '@/components/ui/AmountKeypad'
import { AmountChip } from '@/components/ui/AmountField'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { DESKTOP_QUERY } from '@/lib/motion'
import { BusinessScreen, ScreenLevel, useScreenLevel, PrimaryBtn, GhostBtn, Skeleton, Field, TextInput, ChipSelect } from './ui'
import { usePasscodeGate } from './passcodeGate'
import { unlockSigner } from './settlement'
import { SearchField } from '@/components/ui/SearchField'
import { countryFlag } from '@/lib/country'
import { errorText } from '@/lib/errorText'
import { appLocale } from '@/lib/appLocale'

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const short = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
// Local date (YYYY-MM-DD), not UTC.
const today = () => new Date().toLocaleDateString('en-CA')
const dayLabel = (iso: string) => new Date(iso.length === 10 ? iso + 'T00:00:00' : iso).toLocaleDateString(appLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`
const REPEATS: Array<{ id: PayoutRepeat; label: string }> = [
  { id: 'none', label: 'Once' }, { id: 'weekly', label: 'Weekly' }, { id: 'monthly', label: 'Monthly' },
]
const RESUME_KEY = 'staffpay'

/** A salary to record once its payment is confirmed (kept with the resume marker). */
type SalarySlip = { staffUid: string; kind: 'salary' | 'advance'; amount: number; calc?: Parameters<typeof recordSalaryPayment>[0]['calc'] }
// Payments whose salary slips were already written this session (the late
// confirmation and the resume check can both see the same batch land).
const slipsWritten = new Set<string>()
/** Writes the salary slips of a confirmed payment, once. False if any failed. */
async function writeSlips(slips: SalarySlip[], txHash: string | null): Promise<boolean> {
  if (!slips.length) return true
  if (txHash) { if (slipsWritten.has(txHash)) return true; slipsWritten.add(txHash) }
  const results = await Promise.allSettled(slips.map(x => recordSalaryPayment({ ...x, txHash })))
  return !results.some(x => x.status === 'rejected')
}

/** Days from today to a group's next date (negative = overdue), or null when it has none. */
function daysToDue(p: BusinessPayout): number | null {
  if (!p.nextDue || p.repeat === 'none') return null
  return Math.round((new Date(p.nextDue + 'T00:00:00').getTime() - new Date(today() + 'T00:00:00').getTime()) / 86400_000)
}
/** Paid, and set to happen once: history, not a pay group. */
export const isPaidOnce = (p: Pick<BusinessPayout, 'repeat' | 'lastPaidAt'>) => p.repeat === 'none' && !!p.lastPaidAt
function dueChip(p: BusinessPayout): { text: string; tone: 'warn' | 'ok' | 'mute' } {
  const days = daysToDue(p)
  if (days === null) return p.lastPaidAt ? { text: `Paid ${new Date(p.lastPaidAt).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })}`, tone: 'ok' } : { text: 'Not paid yet', tone: 'mute' }
  if (days < 0) return { text: `Overdue ${-days}d`, tone: 'warn' }
  if (days === 0) return { text: 'Due today', tone: 'warn' }
  if (days <= 7) return { text: `Due ${new Date(p.nextDue + 'T00:00:00').toLocaleDateString(appLocale(), { weekday: 'short' })}`, tone: 'warn' }
  return { text: new Date(p.nextDue + 'T00:00:00').toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' }), tone: 'mute' }
}
const CHIP = { warn: 'bg-warning/12 text-warning', ok: 'bg-success/12 text-success', mute: 'bg-bg border border-border text-text-secondary' }

// A person on the check-this-month screen.
type RunRow = {
  key: string; input: string; label?: string; amount: string; on: boolean
  payee: Omit<BatchRecipient, 'id' | 'amount'> | null; state: 'checking' | 'ok' | 'missing' | 'refused'; why?: string
}
type Run = { id: number; payoutId: string | null; name: string; nextDue: string | null; repeat: PayoutRepeat; rows: RunRow[]
  /** Salaries / advances from attendance (29 Nov), by row key: recorded once paid. */
  salary?: Record<string, SalaryRunRow> }
type Phase = { kind: 'review' } | { kind: 'sending'; status: string; startedAt: number }
  | { kind: 'done'; paid: RunRow[]; total: number; txHash: string | null; seconds: number; at: number } | { kind: 'failed'; error: string }
  | { kind: 'confirming'; txHash: string }

type DraftRow = { to: string; name: string; avatar: string | null; amount: string; label: string }
type Draft = { id?: string; name: string; repeat: PayoutRepeat; nextDue: string; rows: DraftRow[] }
const emptyDraft = (once = false): Draft => ({ name: once ? 'One-time payment' : '', repeat: once ? 'none' : 'monthly', nextDue: today(), rows: [] })
// Pay is in dollars and cents: 2 decimals, like the totals.
const amountInput = (v: string) => sanitizeAmountInput(v, 2).slice(0, 9)
/** Phone: keep the row being edited in view above the keypad sheet. */
const revealRow = (label: string) => requestAnimationFrame(() =>
  document.querySelector(`[aria-label="${CSS.escape(label)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }))

export function PayoutsScreen({ open, onBack }: { open: boolean; onBack: () => void }) {
  const toast = useUIStore(s => s.showToastMessage)
  const [list, setList] = useState<BusinessPayout[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [run, setRun] = useState<Run | null>(null)
  const [resuming, setResuming] = useState<string | null>(null)

  // Staff with a pay: their salaries from attendance (29 Nov).
  const [staff, setStaff] = useState<StaffMember[]>([])
  const load = () => { listPayouts().then(setList).catch(() => setList([])); listStaff().then(setStaff).catch(() => {}) }
  useEffect(() => { if (open) { setDraft(null); setRun(null); load() } }, [open])

  // A staff payment that was still confirming when the app closed: say how
  // it ended (Activity is the source of truth), never offer to pay again blind.
  useEffect(() => {
    if (!open) return
    const marker = getResumableOperation(RESUME_KEY)
    const wallet = (marker?.context as any)?.walletAddress as string | undefined
    if (!marker || !wallet) return
    setResuming('Checking your last staff payment…')
    let live = true, tries = 0
    const poll = async () => {
      if (!live) return
      tries++
      if (await hasAnyActivityForTx(wallet, marker.txHash)) {
        clearResumableOperation(RESUME_KEY)
        const id = (marker.context as any)?.payoutId as string | undefined
        if (id) await markPayoutPaid(id).catch(() => {})
        // Salaries paid by it: their slips (so the same period isn't shown as due again).
        const slips = ((marker.context as any)?.salaries ?? []) as SalarySlip[]
        if (!(await writeSlips(slips, marker.txHash))) toast('Paid - but a salary slip could not be saved. Check Attendance before paying again.', 'error')
        setResuming(null); load()
        toast(`Your staff payment of ${money(Number((marker.context as any)?.totalAmount ?? 0))} went through`, 'success')
        return
      }
      if (tries >= 8) { setResuming('Still confirming - check Activity before paying again.'); return }
      setTimeout(poll, 1500)
    }
    void poll()
    return () => { live = false }
  }, [open, toast])

  // Each run / draft opened gets its own screen (fresh state); the last one
  // stays rendered while it slides off.
  const seq = useRef(0)
  const openDraft = (d: Draft) => { seq.current++; setDraft(d) }
  const startRun = (p: { id: string | null; name: string; recipients: PayoutRecipient[]; nextDue: string | null; repeat: PayoutRepeat }) =>
    setRun({ id: ++seq.current, payoutId: p.id, name: p.name, nextDue: p.nextDue, repeat: p.repeat, rows: p.recipients.map((r, i) => ({
      key: `${i}_${r.to}`, input: r.to, label: r.label, amount: String(r.amount), on: true, payee: null, state: 'checking',
    })) })
  const startSalaryRun = (rows: SalaryRunRow[]) => {
    const keyed = rows.map((r, i) => ({ key: `s${i}_${r.staffUid}`, r }))
    setRun({ id: ++seq.current, payoutId: null, repeat: 'none', nextDue: null,
      name: rows.length > 1 ? 'Salaries' : `${rows[0].kind === 'advance' ? 'Advance' : 'Salary'} · ${rows[0].username}.arc`,
      rows: keyed.map(({ key, r }) => ({ key, input: r.username, label: r.label, amount: r.amount > 0 ? r.amount.toFixed(2) : '', on: true, payee: null, state: 'checking' })),
      salary: Object.fromEntries(keyed.map(({ key, r }) => [key, r])) })
  }

  // Next group to pay: overdue or due within a week, soonest first.
  const due = (list ?? []).map(p => ({ p, d: daysToDue(p) })).filter(x => x.d !== null && x.d <= 7).sort((a, b) => a.d! - b.d!)
  const next = due[0]?.p
  // A one-time payment already paid isn't a group to pay again: it moves to
  // Recently paid (tap it to pay the same again or delete it).
  const groups = (list ?? []).filter(p => !isPaidOnce(p))
  const recent = (list ?? []).filter(p => p.lastPaidAt).sort((a, b) => b.lastPaidAt!.localeCompare(a.lastPaidAt!)).slice(0, 5)

  const lastRun = useRef(run)
  if (run) lastRun.current = run
  const lastDraft = useRef<{ draft: Draft; key: number } | null>(null)
  if (draft) lastDraft.current = { draft, key: seq.current }
  // A run (check this month's pay) and a pay group being made or edited push
  // over the list, which stays mounted and shifts left beneath them - like
  // any screen opened from another (Cash out's tracker does the same).
  const { level, covered } = useScreenLevel()

  return (
    <>
    <ScreenLevel.Provider value={{ level, covered: covered || !!run || !!draft }}>
    <BusinessScreen open={open} title="Pay staff" onBack={onBack}
      action={list?.length ? <button type="button" onClick={() => openDraft(emptyDraft())} className="min-h-[44px] px-2 text-[13px] font-semibold text-brand-text">+ New</button> : undefined}
      footer={<GhostBtn onClick={() => openDraft(emptyDraft(true))}>Pay someone once</GhostBtn>}>
      <div className="flex flex-col gap-4 px-5 pt-5 pb-6">
        <SalariesCard open={open && !run} staff={staff} onPay={startSalaryRun} />
        {resuming && (
          <div className="flex items-center gap-2.5 rounded-2xl bg-card border border-card-border p-3.5 text-sm text-text-secondary">
            <Loader2 className="size-4 animate-spin text-brand-text shrink-0" /> {resuming}
          </div>
        )}
        {list === null ? (
          <><Skeleton className="h-[112px] rounded-3xl" /><Skeleton className="h-[160px] rounded-2xl" /></>
        ) : list.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <span className="size-12 rounded-full bg-brand/10 text-brand-text inline-flex items-center justify-center"><Users className="size-5" /></span>
            <p className="text-sm font-semibold text-text-primary">Pay your team in one tap</p>
            <p className="text-xs text-text-muted max-w-[270px]">Save your staff salary or a supplier once. Each time it's due, check the amounts and pay everyone together.</p>
            <div className="w-full max-w-[260px] mt-3"><PrimaryBtn onClick={() => openDraft(emptyDraft())}>Create a pay group</PrimaryBtn></div>
          </div>
        ) : (
          <>
            {next && (
              <div className="rounded-3xl bg-brand text-white p-4 flex flex-col gap-1">
                <p className="text-[12px] uppercase tracking-wider opacity-80">{daysToDue(next)! < 0 ? 'Overdue' : daysToDue(next) === 0 ? 'Due today' : 'Due this week'}</p>
                <div className="flex items-end justify-between gap-3">
                  <p className="text-[28px] font-bold tabular-nums leading-tight">{money(due.reduce((s, x) => s + payoutTotal(x.p), 0))}</p>
                  <button type="button" onClick={() => startRun(next)} className="shrink-0 min-h-[44px] px-4 rounded-full bg-white/15 text-[13px] font-semibold active:bg-white/25">Pay now</button>
                </div>
                <p className="text-xs opacity-85 truncate">
                  {next.name} · {people(next.recipients.length)} · {dayLabel(next.nextDue!)}{due.length > 1 ? ` · +${due.length - 1} more` : ''}
                </p>
              </div>
            )}
            {groups.length > 0 && <div>
              <p className="text-xs font-semibold text-text-secondary mb-2">Pay groups</p>
              <div className="rounded-2xl bg-card soft-card divide-y divide-border">
                {groups.map(p => {
                  const chip = dueChip(p)
                  return (
                    <div key={p.id} className="flex items-center gap-3 px-3.5 py-3">
                      <button type="button" className="flex-1 min-w-0 flex items-center gap-3 text-left" onClick={() => openDraft(draftOf(p))}>
                        <Avatar name={p.name} size="sm" />
                        <span className="min-w-0">
                          <span className="block text-[14px] font-semibold text-text-primary truncate">{p.name}</span>
                          <span className="block text-xs text-text-muted truncate">{people(p.recipients.length)} · {REPEATS.find(r => r.id === p.repeat)?.label}</span>
                        </span>
                      </button>
                      <div className="shrink-0 flex flex-col items-end gap-1">
                        <span className="text-[14px] font-semibold tabular-nums text-text-primary">{short(payoutTotal(p))}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[12px] font-semibold ${CHIP[chip.tone]}`}>{chip.text}</span>
                      </div>
                      <button type="button" onClick={() => startRun(p)}
                        className="shrink-0 min-h-[44px] px-4 rounded-xl bg-brand text-white text-[13px] font-semibold active:opacity-90">Pay</button>
                    </div>
                  )
                })}
              </div>
            </div>}
            {recent.length > 0 && (
              <div>
                <p className="text-xs font-semibold text-text-secondary mb-2">Recently paid</p>
                <div className="rounded-2xl bg-card border border-card-border divide-y divide-border">
                  {recent.map(p => (
                    <button key={p.id} type="button" onClick={() => openDraft(draftOf(p))} className="w-full flex items-center gap-3 px-3.5 py-3 min-h-[56px] text-left active:bg-border/20">
                      <span className="size-5 rounded-full bg-success text-white inline-flex items-center justify-center shrink-0"><Check className="size-3" strokeWidth={3.5} /></span>
                      <span className="flex-1 min-w-0">
                        <span className="block text-[13px] font-semibold text-text-primary truncate">{p.name}</span>
                        <span className="block text-xs text-text-muted truncate">Paid {dayLabel(p.lastPaidAt!)} · {people(p.recipients.length)}</span>
                      </span>
                      <span className="shrink-0 text-[13px] font-semibold tabular-nums text-text-primary">{short(payoutTotal(p))}</span>
                      <ChevronRight className="size-4 text-text-muted shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </BusinessScreen>
    </ScreenLevel.Provider>
    <ScreenLevel.Provider value={{ level: level + 1, covered }}>
      {lastRun.current && <RunScreen key={`run${lastRun.current.id}`} open={open && !!run} run={lastRun.current} onBack={() => { setRun(null); load() }} onEdit={lastRun.current.payoutId ? () => {
        const p = list?.find(x => x.id === run?.payoutId); if (!p) return
        setRun(null); openDraft(draftOf(p))
      } : undefined} />}
      {lastDraft.current && <DraftScreen key={`draft${lastDraft.current.key}`} open={open && !!draft} draft={lastDraft.current.draft} setDraft={setDraft} onDone={(saved, pay) => {
        setDraft(null)
        if (saved && pay) startRun({ id: saved.id, name: saved.name, recipients: saved.recipients, nextDue: saved.nextDue, repeat: saved.repeat })
        else load()
      }} onDelete={async id => {
        try { await deletePayout(id); setDraft(null); load() } catch (e) { toast(errorText(e, 'Could not delete'), 'error') }
      }} />}
    </ScreenLevel.Provider>
    </>
  )
}

const draftOf = (p: BusinessPayout): Draft => ({
  id: p.id, name: p.name, repeat: p.repeat, nextDue: p.nextDue ?? today(),
  rows: p.recipients.map(r => ({ to: r.to, name: r.to, avatar: null, amount: String(r.amount), label: r.label ?? '' })),
})

// ── Check this month's pay, send, done ───────────────────────────────────

function RunScreen({ open, run: initial, onBack, onEdit }: { open: boolean; run: Run; onBack: () => void; onEdit?: () => void }) {
  const navigate = useNavigate()
  const toast = useUIStore(s => s.showToastMessage)
  const balance = Number(useWalletStore(s => s.balance)) || 0
  const businessName = useMerchant().application?.businessName || ''
  const gate = usePasscodeGate()
  const [rows, setRows] = useState<RunRow[]>(initial.rows)
  const [phase, setPhase] = useState<Phase>({ kind: 'review' })
  useLeaveGuard(phase.kind === 'sending', 'Staff payment')
  // Phone: a person's amount is entered on the app's AmountKeypad sheet.
  const isDesktop = useMediaQuery(DESKTOP_QUERY)
  const [padKey, setPadKey] = useState<string | null>(null)
  const padRow = rows.find(r => r.key === padKey)

  // Who each saved person is now (name, photo, wallet).
  useEffect(() => {
    let live = true
    import('@/lib/arcService').then(m => m.warmArcRpc()).catch(() => {})
    initial.rows.forEach(r => {
      void resolvePayee(r.input).then(payee => {
        if (!live) return
        setRows(rs => rs.map(x => x.key === r.key ? { ...x, payee, state: payee ? 'ok' : 'missing' } : x))
      })
    })
    return () => { live = false }
  }, [initial])

  const chosen = rows.filter(r => r.on)
  // Back asks before throwing typed-in amounts away (29 Nov agent test).
  const [touched, setTouched] = useState(false)
  useDraftGuard(touched && phase.kind === 'review' && rows.some(r => r.on && !!r.amount), 'payment')
  const total = chosen.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const fee = batchFee(chosen.length)
  const checking = chosen.some(r => r.state === 'checking')
  const blocked = chosen.filter(r => r.state === 'missing' || r.state === 'refused')
  const badAmount = chosen.some(r => !(Number(r.amount) > 0))
  const notEnough = total + fee > balance + 1e-9
  const canPay = chosen.length > 0 && !checking && !blocked.length && !badAmount && !notEnough

  const pay = () => {
    if (!canPay) return
    gate.ask('Pay staff', `${money(total)} to ${people(chosen.length)}`, async code => {
      const startedAt = Date.now()
      setPhase({ kind: 'sending', status: 'Checking everyone can be paid…', startedAt })
      const recipients: BatchRecipient[] = chosen.map(r => ({ ...r.payee!, id: r.key, amount: Number(r.amount) }))
      try { await unlockSigner(code) } catch (e) { setPhase({ kind: 'failed', error: errorText(e, 'Wallet is locked') }); return }
      const prepared = prepareBatch(recipients)
      const refused = await findUnpayable(recipients)
      if (refused.size) {
        setRows(rs => rs.map(r => refused.has(r.key) ? { ...r, state: 'refused', why: refused.get(r.key) } : r))
        setPhase({ kind: 'review' })
        toast(refused.size === 1 ? "1 person can't be paid - untick them to continue" : `${refused.size} people can't be paid - untick them to continue`, 'error')
        return
      }
      // Salaries: each one recorded once paid (its slip; the period starts again tomorrow).
      const slips: SalarySlip[] = initial.salary ? chosen.filter(r => initial.salary![r.key]).map(r => {
        const s = initial.salary![r.key]
        return { staffUid: s.staffUid, kind: s.kind, amount: Number(r.amount), calc: s.calc }
      }) : []
      const afterPaid = async (tx: string | null) => {
        if (initial.payoutId) void markPayoutPaid(initial.payoutId, { log: false }).catch(() => {})
        // Activity log: every run (saved payouts, salaries, one-off), with what was really paid.
        void logBusiness('payout_paid', { target: initial.name, amount: total, meta: { people: chosen.length } })
        if (!(await writeSlips(slips, tx))) toast('Paid - but a salary slip could not be saved. Check Attendance before paying again.', 'error')
      }
      const outcome = await sendBatch(recipients, {
        purpose: initial.name, resumeKey: RESUME_KEY, prepared, payroll: { businessName },
        context: { ...(initial.payoutId ? { payoutId: initial.payoutId } : {}), ...(slips.length ? { salaries: slips } : {}) },
        onStatus: status => setPhase({ kind: 'sending', status, startedAt }),
        // Still confirming when shown, landed later: recorded then.
        onLatePaid: tx => { void afterPaid(tx).then(() => { load(); toast(`Your staff payment of ${money(total)} went through`, 'success') }) },
      })
      if (outcome.state === 'locked') { setPhase({ kind: 'review' }); return }
      if (outcome.state === 'failed') { setPhase({ kind: 'failed', error: outcome.error }); return }
      if (outcome.state === 'confirming') { setPhase({ kind: 'confirming', txHash: outcome.txHash }); return }
      await afterPaid(outcome.txHash)
      setPhase({ kind: 'done', paid: chosen, total, txHash: (outcome as { txHash?: string }).txHash ?? null,
        seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)), at: Date.now() })
    })
  }

  const setRow = (key: string, patch: Partial<RunRow>) => { setTouched(true); setRows(rs => rs.map(r => r.key === key ? { ...r, ...patch } : r)) }
  const name = (r: RunRow) => r.payee?.displayName || r.input
  const handle = (r: RunRow) => r.payee ? (r.payee.username.startsWith('0x') ? shortenAddress(r.payee.walletAddress) : `${r.payee.username.replace(/\.arc$/, '')}.arc`) : r.input

  const doneReceipt = (d: Extract<Phase, { kind: 'done' }>) => {
    const when = new Date(d.at).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
    const hash = d.txHash
    return (
      <SuccessReceipt promo page={{
        title: 'Payment successful', chip: 'Paid', onBack,
        // Share sends the same receipt as the payout's history card (15 Dec 2026).
        onShare: () => shareTxDetail({
          title: 'Payment details', status: 'success', amountLabel: `Total paid · ${people(d.paid.length)}`,
          amount: `$${d.total.toFixed(2)}`, unit: 'USDC',
          pill: { icon: 'bulk', text: initial.salary ? 'Staff payment' : 'Bulk payment' },
          recipients: d.paid.map(r => ({ name: name(r), amount: `$${Number(r.amount || 0).toFixed(2)}` })),
          steps: [], whenLabel: 'Paid at', when: receiptWhen(new Date(d.at)),
          hashes: hash ? [{ label: 'Transaction hash', hash }] : [],
          detailsTitle: 'Payment details',
          details: [
            { label: 'Status', value: 'Completed', tone: 'ok' },
            { label: 'Purpose', value: initial.name },
            { label: 'Network', value: 'Arc Testnet' },
            ...(hash ? [{ label: 'Explorer', value: 'View on ArcScan', href: `${ARC_EXPLORER}/tx/${hash}` }] : []),
          ],
        }),
        hero: { amount: <ReceiptAmount value={`-${d.total.toFixed(2)}`} unit="USDC" />, line: `Paid ${people(d.paid.length)} · ${initial.name}` },
        sections: (
          <div className="flex flex-col gap-2" style={{ marginTop: 12 }}>
            <p className="text-xs font-bold text-text-secondary">Paid to</p>
            <PayeeRows rows={d.paid} name={name} handle={handle} state="paid" />
            {initial.repeat !== 'none' && (
              <div className="flex items-center gap-2.5 rounded-2xl bg-card p-3.5 text-xs text-text-secondary">
                <CalendarClock className="size-4 text-brand-text shrink-0" /> Next one is due {initial.repeat === 'weekly' ? 'in a week' : 'next month'}. We'll remind you that morning.
              </div>
            )}
          </div>
        ),
      }}
        title="Payment successful" subtitle={`Paid ${people(d.paid.length)}`}
        pill={`Completed in ${d.seconds} Second${d.seconds === 1 ? '' : 's'}`}
        rows={[
          { label: 'Paid from', value: businessName || 'Your business' },
          { label: 'Payment', value: initial.name },
          { label: 'People', value: String(d.paid.length) },
          { label: 'Total', value: `${d.total.toFixed(2)} USDC` },
          ...(hash ? [{ label: 'Transaction Hash', value: `${hash.slice(0, 6)}…${hash.slice(-4)}`, onCopy: () => { void copyToClipboard(hash).then(ok => toast(ok ? 'Copied' : "Couldn't copy", ok ? 'success' : 'error')) } }] : []),
          { label: 'Time', value: when },
        ]}
        detailRows={[{ label: 'Network fee', value: `≈ $${fee.toFixed(3)}` }, { label: 'Network', value: 'Arc' }]}
        fullHash={hash || undefined}
        links={hash ? [{ title: 'View on ArcScan', explorer: 'ArcScan', hash, href: `${ARC_EXPLORER}/tx/${hash}` }] : undefined}
        onPrimary={onBack}
        actions={[
          { label: 'View in Paid out', onClick: () => navigate('/biz/payments?view=paidout') },
          { label: 'Done', onClick: onBack, primary: true },
        ]}
        revealed
      />
    )
  }

  // One screen for every phase (each its own step: review → sending → done /
  // failed, and back to the list), so a phase change pushes like any step.
  let screen: { title: string; back: () => void; step: string; footer?: ReactNode; action?: ReactNode; body: ReactNode }
  if (phase.kind === 'sending') {
    // The same step list as Swap: what's done, what's running (with a timer), what's next.
    const at = /Confirming/.test(phase.status) ? 3 : /Sending/.test(phase.status) ? 2 : /Connecting|balance|Preparing|signer/i.test(phase.status) ? 1 : 0
    const steps = [
      { label: 'Accounts checked', msg: at > 0 ? `All ${chosen.length} can be paid` : 'Checking each person can be paid' },
      { label: 'Approved on this phone', msg: at > 1 ? 'Passcode accepted' : 'Getting the payment ready' },
      { label: 'Payment sent', msg: at > 2 ? `One transaction to ${people(chosen.length)}` : 'Signing & sending to Arc' },
      { label: 'Arc confirmation', msg: 'Arc · ~1s blocks' },
    ]
    screen = { title: 'Paying', back: () => {}, step: 'sending', body: (
        <div className="flex flex-col gap-4 px-5 pt-6 pb-6">
          <div className="text-center">
            <p className="text-[34px] font-bold tabular-nums text-text-primary">{money(total)}</p>
            <p className="text-sm text-text-secondary">to {people(chosen.length)} · {initial.name}</p>
          </div>
          <PayoutSteps steps={steps} at={at} startedAt={phase.startedAt} />
          <p className="text-xs font-bold text-text-secondary mt-1">People in this payment</p>
          <PayeeRows rows={chosen} name={name} handle={handle} state="sending" />
          <p className="text-xs text-text-muted text-center">Keep this screen open. If the app closes, it checks how the payment ended when you come back.</p>
        </div>
    ) }
  } else if (phase.kind === 'done') {
    // Phone: the same full success page as Pay (drawn over this screen);
    // computer: the receipt card in the panel.
    screen = { title: 'Paid', back: onBack, step: 'done', footer: isDesktop ? undefined : undefined, body: isDesktop ? doneReceipt(phase) : <div className="h-[60vh]" aria-hidden /> }
  } else if (phase.kind === 'confirming') {
    // Sent, not confirmed yet: no way to pay again from here (it may still land).
    screen = { title: initial.name, back: onBack, step: 'failed',
      footer: <div className="flex flex-col gap-2"><PrimaryBtn onClick={onBack}>Done</PrimaryBtn></div>, body: (
        <div className="flex flex-col items-center gap-3 px-5 pt-10 pb-6 text-center">
          <span className="size-14 rounded-full bg-warning/10 text-warning inline-flex items-center justify-center"><Loader2 className="size-7 animate-spin" /></span>
          <p className="text-base font-semibold text-text-primary">Still confirming</p>
          <p className="text-sm text-text-secondary max-w-[300px]">{BATCH_STILL_CONFIRMING}</p>
          <a href={`${ARC_EXPLORER}/tx/${phase.txHash}`} target="_blank" rel="noopener noreferrer" className="text-sm font-semibold text-brand-text">View on the explorer</a>
        </div>
    ) }
  } else if (phase.kind === 'failed') {
    screen = { title: initial.name, back: onBack, step: 'failed',
      footer: <div className="flex flex-col gap-2"><PrimaryBtn onClick={() => setPhase({ kind: 'review' })}>Back to the list</PrimaryBtn></div>, body: (
        <div className="flex flex-col items-center gap-3 px-5 pt-10 pb-6 text-center">
          <span className="size-14 rounded-full bg-danger/10 text-danger inline-flex items-center justify-center"><AlertCircle className="size-7" /></span>
          <p className="text-base font-semibold text-text-primary">Nobody was paid</p>
          <p className="text-sm text-text-secondary max-w-[300px]">{phase.error}</p>
        </div>
    ) }
  } else {
    screen = { title: initial.name, back: onBack, step: '',
      action: onEdit ? <button type="button" onClick={onEdit} className="min-h-[36px] px-2 text-[13px] font-semibold text-brand-text">Edit group</button> : undefined,
      footer: <PrimaryBtn disabled={!canPay} onClick={pay}>
          {checking ? 'Checking accounts…' : chosen.length ? `Pay ${people(chosen.length)} · ${money(total)}` : 'Pick someone to pay'}
        </PrimaryBtn>, body: (
        <div className="flex flex-col gap-4 px-5 pt-5 pb-6">
          <p className="text-xs text-text-secondary">Untick anyone you're skipping, or change an amount for this time only. The saved group stays the same.</p>
          <div className="rounded-2xl bg-card border border-card-border divide-y divide-border">
            {rows.map(r => (
              <div key={r.key} className="flex items-center gap-3 px-3.5 py-3">
                <button type="button" role="checkbox" aria-checked={r.on} aria-label={`Pay ${name(r)}`} onClick={() => setRow(r.key, { on: !r.on })}
                  className={`shrink-0 size-6 rounded-lg border-2 inline-flex items-center justify-center ${r.on ? 'bg-brand border-brand text-white' : 'border-border'}`}>
                  {r.on && <Check className="size-3.5" strokeWidth={3.5} />}
                </button>
                <Avatar name={name(r)} src={r.payee?.avatarUrl ?? undefined} size="sm" />
                <span className="flex-1 min-w-0">
                  <span className={`block text-[14px] font-semibold truncate ${r.on ? 'text-text-primary' : 'text-text-muted line-through'}`}>{name(r)}</span>
                  <span className={`block text-xs truncate ${r.state === 'missing' || r.state === 'refused' ? 'text-danger font-medium' : 'text-text-muted'}`}>
                    {r.state === 'checking' ? 'Checking…' : r.state === 'missing' ? 'Account not found' : r.state === 'refused' ? r.why : [handle(r), r.label].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <AmountChip value={r.amount} ariaLabel={`Amount for ${name(r)}`} disabled={!r.on}
                  onChange={v => setRow(r.key, { amount: amountInput(v) })}
                  onTap={isDesktop ? undefined : () => { setPadKey(r.key); revealRow(`Amount for ${name(r)}`) }} editing={padKey === r.key} />
              </div>
            ))}
          </div>
          <div className="rounded-2xl bg-card soft-card p-3.5 flex flex-col gap-1.5 text-[13px]">
            <div className="flex justify-between text-text-secondary"><span>People</span><span className="font-semibold text-text-primary tabular-nums">{chosen.length}</span></div>
            <div className="flex justify-between text-text-secondary"><span>Network fee</span><span className="font-semibold text-text-primary tabular-nums">≈ ${fee.toFixed(3)}</span></div>
            <div className="flex justify-between text-text-secondary"><span>Your balance</span><span className={`font-semibold tabular-nums ${notEnough ? 'text-danger' : 'text-text-primary'}`}>{money(balance)}</span></div>
          </div>
          {notEnough && chosen.length > 0 && <p className="text-xs font-semibold text-danger">Not enough balance: this needs {money(total + fee)} with the fee.</p>}
          {badAmount && <p className="text-xs font-semibold text-danger">Everyone you're paying needs an amount.</p>}
          {blocked.length > 0 && <p className="text-xs font-semibold text-danger">Untick {blocked.length === 1 ? 'the person' : 'the people'} in red, or fix the group, to continue.</p>}
          <p className="flex items-center gap-1.5 text-xs text-text-muted"><ShieldCheck className="size-3.5" /> Everyone is paid together in one payment, or nobody is.</p>
        </div>
    ) }
  }

  return (
    <>
      <BusinessScreen open={open} title={screen.title} onBack={screen.back} step={screen.step} footer={screen.footer} action={screen.action}>
        {screen.body}
      </BusinessScreen>
      {!isDesktop && (
        <AmountKeypad open={open && phase.kind === 'review' && !!padRow?.on} value={padRow?.amount ?? ''} token="USDC" decimals={2} showMax={false} replaceOnFirstKey
          balance={balance} onChange={v => { if (padRow) setRow(padRow.key, { amount: amountInput(v) }) }} onClose={() => setPadKey(null)} />
      )}
      {gate.sheet}
      {/* Phone: the success page over the business screen, as after Pay. */}
      {open && !isDesktop && phase.kind === 'done' && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, background: 'var(--bg)', display: 'flex', flexDirection: 'column', overflowY: 'auto' }}>
          {doneReceipt(phase)}
        </div>, document.body)}
    </>
  )
}

// ── New / edit pay group ─────────────────────────────────────────────────

function DraftScreen({ open, draft, setDraft, onDone, onDelete }: {
  open: boolean; draft: Draft; setDraft: (d: Draft) => void
  onDone: (saved: BusinessPayout | null, pay: boolean) => void; onDelete: (id: string) => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const me = useAuthStore(s => s.user?.id)
  const [busy, setBusy] = useState(false)
  const [q, setQ] = useState('')
  const [found, setFound] = useState<DbUser[]>([])
  const [searching, setSearching] = useState(false)
  // Phone: a person's amount is entered on the app's AmountKeypad sheet.
  const isDesktop = useMediaQuery(DESKTOP_QUERY)
  const [padIdx, setPadIdx] = useState<number | null>(null)
  const padRow = padIdx != null ? draft.rows[padIdx] : undefined

  // Saved people show their name and photo, not just what was typed.
  useEffect(() => {
    let live = true
    draft.rows.forEach((r, i) => {
      if (r.name !== r.to) return
      void resolvePayee(r.to).then(p => {
        if (!live || !p) return
        setDraftRows(rows => rows.map((x, j) => j === i ? { ...x, name: p.displayName, avatar: p.avatarUrl ?? null } : x))
      })
    })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [draft.id])
  const setDraftRows = (f: (rows: DraftRow[]) => DraftRow[]) => setDraft({ ...draft, rows: f(draft.rows) })

  useEffect(() => {
    const t = q.trim()
    // A full username.arc is looked up exactly; part of a name (2+ letters)
    // lists matching people (6 Dec 2026) - each row shows the photo and
    // username, and nobody is added until it's tapped.
    const partial = !isFullUsername(t) && t.replace(/^@/, '').length >= 2
    if (!t || isValidAddress(t) || (!isFullUsername(t) && !partial)) { setFound([]); setSearching(false); return }
    setSearching(true)
    const h = setTimeout(() => {
      (partial ? searchPeopleDb(t) : searchUsersDb(t, me)).then(setFound).catch(() => setFound([])).finally(() => setSearching(false))
    }, 250)
    return () => clearTimeout(h)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [q])

  const has = (to: string) => draft.rows.some(r => r.to.toLowerCase() === to.toLowerCase())
  const add = (row: DraftRow) => {
    if (has(row.to)) { toast('Already in this group', 'info'); return }
    setDraft({ ...draft, rows: [...draft.rows, row] }); setQ(''); setFound([])
  }
  const setRow = (i: number, patch: Partial<DraftRow>) => setDraft({ ...draft, rows: draft.rows.map((r, j) => j === i ? { ...r, ...patch } : r) })

  const total = draft.rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const missingAmount = draft.rows.some(r => !(Number(r.amount) > 0))
  const canSave = draft.name.trim().length > 0 && draft.rows.length > 0 && !missingAmount && (draft.repeat === 'none' || !!draft.nextDue)
  const typedAddress = isValidAddress(q.trim()) ? q.trim() : null

  const save = async (pay: boolean) => {
    if (!canSave) return
    setBusy(true)
    try {
      const recipients: PayoutRecipient[] = draft.rows.map(r => ({ to: r.to.trim().replace(/^@/, ''), amount: Number(r.amount), ...(r.label.trim() ? { label: r.label.trim() } : {}) }))
      const saved = await savePayout({ id: draft.id, name: draft.name, recipients, repeat: draft.repeat, nextDue: draft.repeat === 'none' ? null : draft.nextDue || null })
      if (!pay) toast('Pay group saved', 'success')
      onDone(saved, pay)
    } catch (e) { toast(errorText(e, 'Could not save'), 'error') }
    setBusy(false)
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  const results = useMemo(() => found.filter(u => !has(u.username)).slice(0, 8), [found, draft.rows])

  return (
    <>
    <BusinessScreen open={open} title={draft.id ? (draft.repeat === 'none' ? 'One-time payment' : 'Edit pay group') : draft.repeat === 'none' ? 'Pay once' : 'New pay group'} onBack={() => onDone(null, false)} step="draft"
      footer={<div className="flex gap-2">
        <div className="flex-1"><GhostBtn disabled={busy || !canSave} onClick={() => save(false)}>Save</GhostBtn></div>
        <div className="flex-1"><PrimaryBtn disabled={busy || !canSave} onClick={() => save(true)}>{busy ? 'Saving…' : total > 0 ? `Pay ${short(total)}` : 'Pay now'}</PrimaryBtn></div>
      </div>}>
      <div className="flex flex-col gap-5 px-5 pt-5 pb-6">
        <Field label="Name"><TextInput value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} maxLength={60} placeholder="e.g. Staff salary, Milk supplier" /></Field>
        <Field label="Repeats"><ChipSelect options={REPEATS} value={draft.repeat} onChange={id => setDraft({ ...draft, repeat: id as PayoutRepeat })} /></Field>
        {draft.repeat !== 'none' && (
          <Field label="Next payment" hint="We remind you that morning">
            <TextInput type="date" value={draft.nextDue} min={today()} onChange={e => setDraft({ ...draft, nextDue: e.target.value })} />
          </Field>
        )}
        <Field label="Add a person" hint="Name, username.arc or wallet address">
          <div className="flex flex-col gap-2">
            <div className="flex">
              <SearchField wrap value={q} onChange={setQ} ariaLabel="Search people" placeholder={['Search name, username.arc or wallet', 'Search people']} />
            </div>
            {(results.length > 0 || typedAddress || searching) && (
              <div className="rounded-2xl bg-card border border-card-border divide-y divide-border">
                {searching && !results.length && <p className="px-3.5 py-3 text-xs text-text-muted">Searching…</p>}
                {results.map(u => (
                  <button key={u.id} type="button" onClick={() => add({ to: u.username, name: u.display_name || u.username, avatar: u.avatar_url, amount: '', label: '' })}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left active:bg-border/30">
                    <Avatar name={u.display_name || u.username} src={u.avatar_url ?? undefined} size="sm" />
                    <span className="flex-1 min-w-0"><span className="block text-[14px] font-semibold text-text-primary truncate">{u.display_name || u.username}</span><span className="block text-xs text-text-muted truncate">{u.username}.arc{u.public_country ? ` · ${countryFlag(u.public_country)}` : ''}{u.bio ? ` · ${u.bio}` : ''}</span></span>
                    <span className="px-2.5 py-1 rounded-full bg-brand/10 text-brand-text text-xs font-semibold">Add</span>
                  </button>
                ))}
                {typedAddress && (
                  <button type="button" onClick={() => add({ to: typedAddress, name: shortenAddress(typedAddress), avatar: null, amount: '', label: '' })}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left active:bg-border/30">
                    <Avatar name={typedAddress} size="sm" />
                    <span className="flex-1 min-w-0 text-[14px] font-semibold text-text-primary truncate">{shortenAddress(typedAddress)}</span>
                    <span className="px-2.5 py-1 rounded-full bg-brand/10 text-brand-text text-xs font-semibold">Add</span>
                  </button>
                )}
              </div>
            )}
            {(() => {
              const partial = !isFullUsername(q.trim()) && !/^0x/i.test(q.trim()) && q.trim().replace(/^@/, '').length >= 2
              const problem = typedAddress || found.length ? null
                : partial ? (searching ? null : { text: `No one called "${q.trim()}" - try their full username.arc`, tone: 'muted' as const })
                : pickerProblem(q, { searching, found: 0, self: false, allowAddress: true })
              return problem && <p className={`text-[12px] px-0.5 ${problem.tone === 'danger' ? 'text-danger font-semibold' : 'text-text-muted'}`} role={problem.tone === 'danger' ? 'alert' : undefined}>{problem.text}</p>
            })()}
          </div>
        </Field>
        <Field label={`In this group${draft.rows.length ? ` · ${draft.rows.length}` : ''}`} hint={draft.rows.length ? short(total) : undefined}>
          {draft.rows.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-5 text-center text-xs text-text-muted">Search above to add the people you pay.</p>
          ) : (
            <div className="rounded-2xl bg-card soft-card divide-y divide-border">
              {draft.rows.map((r, i) => (
                <div key={r.to} className="flex items-center gap-3 px-3.5 py-2.5">
                  <Avatar name={r.name} src={r.avatar ?? undefined} size="sm" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[14px] font-semibold text-text-primary truncate">{r.name}</span>
                    <input value={r.label} onChange={e => setRow(i, { label: e.target.value.slice(0, 30) })} placeholder="Role (optional)" aria-label={`Role for ${r.name}`}
                      className="w-full bg-transparent text-xs ![font-size:max(var(--fs-field,0px),0.75rem)] text-text-secondary placeholder:text-text-muted focus:outline-none" />
                  </span>
                  <AmountChip value={r.amount} ariaLabel={`Amount for ${r.name}`} onChange={v => setRow(i, { amount: amountInput(v) })}
                    onTap={isDesktop ? undefined : () => { (document.activeElement as HTMLElement | null)?.blur?.(); setPadIdx(i); revealRow(`Amount for ${r.name}`) }}
                    editing={padIdx === i} />
                  <button type="button" aria-label={`Remove ${r.name}`} onClick={() => setDraft({ ...draft, rows: draft.rows.filter((_, j) => j !== i) })}
                    className="shrink-0 size-9 inline-flex items-center justify-center rounded-xl text-text-muted active:bg-border/30">
                    <Trash2 className="size-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </Field>
        {missingAmount && draft.rows.length > 0 && <p className="-mt-2 text-xs font-semibold text-danger">Add an amount for everyone in the group.</p>}
        {draft.id && (
          <button type="button" onClick={() => onDelete(draft.id!)} disabled={busy} className="self-center min-h-[44px] px-4 text-sm font-semibold text-danger inline-flex items-center gap-1.5"><Trash2 className="size-4" /> Delete pay group</button>
        )}
      </div>
    </BusinessScreen>
    {!isDesktop && (
      <AmountKeypad open={open && !!padRow} value={padRow?.amount ?? ''} token="USDC" decimals={2} showMax={false} replaceOnFirstKey
        onChange={v => { if (padIdx != null && padRow) setRow(padIdx, { amount: amountInput(v) }) }} onClose={() => setPadIdx(null)} />
    )}
    </>
  )
}

// ── Paying: the Swap-style step list ─────────────────────────────────────
export function PayoutSteps({ steps, at, startedAt }: { steps: { label: string; msg: string }[]; at: number; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  const secs = Math.max(0, Math.floor((now - startedAt) / 1000))
  return (
    <div style={{ background: 'color-mix(in srgb, var(--text-primary) 3%, transparent)', border: '1px solid var(--border)', borderRadius: 16, padding: '16px 16px 16px 14px' }}>
      <StepList steps={steps.map((s, i) => ({
        key: s.label, title: s.label, sub: s.msg,
        state: i < at ? 'done' : i === at ? 'now' : 'todo',
        aside: i === at ? stepTimer(secs) : undefined,
      }))} />
    </div>
  )
}

/** Everyone in the payment: photo, name, handle · what it's for, amount, and Sending… / ✓ Paid. */
function PayeeRows({ rows, name, handle, state }: { rows: RunRow[]; name: (r: RunRow) => string; handle: (r: RunRow) => string; state: 'sending' | 'paid' }) {
  return (
    <div className="rounded-2xl bg-card divide-y divide-border">
      {rows.map(r => (
        <div key={r.key} className="flex items-center gap-3 px-3.5 py-3">
          <Avatar name={name(r)} src={r.payee?.avatarUrl ?? undefined} size="sm" />
          <span className="flex-1 min-w-0">
            <span className="block text-[14px] font-semibold text-text-primary truncate">{name(r)}</span>
            <span className="block text-[12px] text-text-secondary truncate">{[handle(r), r.label].filter(Boolean).join(' · ')}</span>
          </span>
          <span className="text-right shrink-0">
            <span className="block text-[14px] font-semibold tabular-nums text-text-primary">${Number(r.amount).toFixed(2)}</span>
            <span className={`block text-[12px] font-semibold ${state === 'paid' ? 'text-success' : 'text-text-muted'}`}>{state === 'paid' ? '✓ Paid' : 'Sending…'}</span>
          </span>
        </div>
      ))}
    </div>
  )
}
