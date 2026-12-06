// Business → Reviews, and Offers & notices (6 Dec 2026).
//  ReviewsScreen - customers' ratings: reply to one, or report it to MeshPort.
//  OffersScreen  - short messages customers see on the shop page and pay screen,
//                  between two dates; pause, resume or delete them.
import { useEffect, useMemo, useState } from 'react'
import { ExternalLink, Flag, Gift, Loader2, Megaphone, MessageSquareReply, PartyPopper, Pause, Play, Plus, Trash2, Star } from 'lucide-react'
import { BusinessScreen } from './ui/BusinessScreen'
import { Skeleton } from '@/components/ui/Skeleton'
import { Avatar } from '@/components/ui/Avatar'
import { Stars } from '@/features/shop/shopBits'
import { listMyBusinessReviews, replyToReview, reportReview, listMyOffers, saveOffer, setOfferPaused, deleteOffer, offerState, starsBreakdown,
  type OwnerReview, type ShopOffer, type OfferKind, type OfferState } from '@/lib/shopExtras'
import { errorText } from '@/lib/errorText'
import { useUIStore } from '@/store'

const card = 'rounded-[20px] bg-surface soft-card'
const dateText = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

// ── Reviews ──────────────────────────────────────────────────────────────

export function ReviewsScreen({ open, onBack, handle }: { open: boolean; onBack: () => void; handle: string }) {
  const toast = useUIStore(s => s.showToastMessage)
  const [list, setList] = useState<OwnerReview[] | null>(null)
  const [filter, setFilter] = useState<'all' | 'unanswered' | 'low'>('all')
  const [replying, setReplying] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [reporting, setReporting] = useState<string | null>(null)
  const [reason, setReason] = useState('')
  const load = () => listMyBusinessReviews().then(setList).catch(e => { setList([]); toast(errorText(e, 'Could not load reviews'), 'error') })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- on open
  useEffect(() => { if (open) void load(); else { setReplying(null); setReporting(null) } }, [open])

  const shown = (list ?? []).filter(r => !r.hidden)
  const avg = shown.length ? shown.reduce((s, r) => s + r.stars, 0) / shown.length : 0
  const bars = starsBreakdown(shown)
  const rows = useMemo(() => (list ?? []).filter(r => filter === 'all' || (filter === 'unanswered' ? !r.reply : r.stars <= 2)), [list, filter])
  const user = handle.replace(/\.arc$/i, '').replace(/^@/, '')

  const sendReply = async (id: string) => {
    setBusy(true)
    try { await replyToReview(id, text); toast(text.trim() ? 'Reply posted - the customer is told' : 'Reply removed', 'success'); setReplying(null); await load() }
    catch (e) { toast(errorText(e, 'Could not reply'), 'error') }
    setBusy(false)
  }
  const sendReport = async (id: string) => {
    setBusy(true)
    try { await reportReview(id, reason); toast('Reported - MeshPort will check it', 'success'); setReporting(null); setReason(''); await load() }
    catch (e) { toast(errorText(e, 'Could not report'), 'error') }
    setBusy(false)
  }

  return (
    <BusinessScreen open={open} title="Reviews" onBack={onBack}>
      <div className="px-5 pt-4 pb-8 flex flex-col gap-4">
        <div className={`${card} p-4`}>
          {list === null ? <Skeleton className="h-20 w-full rounded-xl" /> : (
            <div className="flex items-center gap-4">
              <div className="text-center shrink-0 w-24">
                <p className="text-[34px] font-bold leading-none text-text-primary tabular-nums">{shown.length ? avg.toFixed(1) : '–'}</p>
                <Stars value={avg} size={12} className="mt-1" />
                <p className="mt-0.5 text-[11.5px] text-text-muted">{shown.length} review{shown.length === 1 ? '' : 's'}</p>
              </div>
              <div className="flex-1 flex flex-col gap-1">
                {bars.map((n, i) => (
                  <div key={i} className="flex items-center gap-2 text-[11px] text-text-muted tabular-nums">
                    <span className="w-2">{5 - i}</span>
                    <span className="flex-1 h-1.5 rounded-full bg-border/60 overflow-hidden"><span className="block h-full rounded-full bg-amber-500" style={{ width: `${shown.length ? (n / shown.length) * 100 : 0}%` }} /></span>
                    <span className="w-5 text-right">{n}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          <a href={`/shop/${encodeURIComponent(user)}`} target="_blank" rel="noreferrer"
            className="mt-3 min-h-[40px] rounded-xl border border-border text-[13px] font-semibold text-text-secondary inline-flex w-full items-center justify-center gap-1.5">
            <ExternalLink className="size-4" /> See your shop page
          </a>
        </div>

        <p className="text-[12.5px] text-text-muted px-1">Only customers who paid you with MeshPort can rate you, once each. Your reply shows under their review. Report a review that's abusive or fake - it stays up until MeshPort checks it.</p>

        <div className="flex gap-2" role="tablist" aria-label="Show">
          {([['all', 'All'], ['unanswered', 'No reply yet'], ['low', '1-2 stars']] as const).map(([id, label]) => (
            <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => setFilter(id)}
              className={`min-h-[34px] px-3.5 rounded-full text-[13px] font-semibold border ${filter === id ? 'bg-brand text-white border-transparent' : 'bg-card text-text-secondary border-border'}`}>{label}</button>
          ))}
        </div>

        {list === null ? <Skeleton className="h-32 w-full rounded-[20px]" /> : rows.length === 0 ? (
          <div className={`${card} p-6 text-center`}>
            <Star className="size-8 mx-auto text-text-muted" />
            <p className="mt-2 text-[14px] font-semibold text-text-primary">{list.length ? 'Nothing here' : 'No reviews yet'}</p>
            <p className="text-[12.5px] text-text-muted">{list.length ? 'Try another filter.' : 'After paying you, customers are asked to rate your shop.'}</p>
          </div>
        ) : (
          <ul className={`${card} divide-y divide-border overflow-hidden`}>
            {rows.map(r => (
              <li key={r.id} className="p-4">
                <div className="flex items-center gap-2.5">
                  <Avatar name={r.username} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-semibold text-text-primary truncate">{r.username}.arc</p>
                    <p className="text-[11.5px] text-text-muted inline-flex items-center gap-1.5"><Stars value={r.stars} size={11} /> {dateText(r.at)}</p>
                  </div>
                  {r.hidden ? <span className="text-[11px] font-semibold text-danger">Hidden by MeshPort</span>
                    : r.reported ? <span className="text-[11px] font-semibold text-warning">Reported</span> : null}
                </div>
                {r.comment && <p className="mt-2 text-[13.5px] text-text-secondary whitespace-pre-line break-words">{r.comment}</p>}
                {r.reply && replying !== r.id && (
                  <div className="mt-2 ml-2 pl-3 border-l-2 border-border">
                    <p className="text-[11.5px] font-semibold text-text-muted">Your reply</p>
                    <p className="text-[13px] text-text-secondary whitespace-pre-line break-words">{r.reply}</p>
                  </div>
                )}
                {replying === r.id ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <textarea autoFocus value={text} onChange={e => setText(e.target.value.slice(0, 280))} rows={3} placeholder="Thank them, or say what you'll change"
                      aria-label="Reply" className="w-full rounded-xl bg-card border border-border px-3 py-2.5 text-sm text-text-primary ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40 resize-none" />
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setReplying(null)} className="flex-1 min-h-[40px] rounded-xl border border-border text-[13px] font-semibold text-text-secondary">Cancel</button>
                      <button type="button" disabled={busy || (!text.trim() && !r.reply)} onClick={() => sendReply(r.id)}
                        className="flex-1 min-h-[40px] rounded-xl bg-brand text-white text-[13px] font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-1.5">
                        {busy && <Loader2 className="size-4 animate-spin" />}{text.trim() ? 'Post reply' : 'Remove reply'}
                      </button>
                    </div>
                  </div>
                ) : reporting === r.id ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <input autoFocus value={reason} onChange={e => setReason(e.target.value.slice(0, 200))} placeholder="Why? e.g. never a customer, abusive words"
                      aria-label="Reason" className="h-10 px-3 rounded-xl bg-card border border-border text-sm text-text-primary ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40" />
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setReporting(null)} className="flex-1 min-h-[40px] rounded-xl border border-border text-[13px] font-semibold text-text-secondary">Cancel</button>
                      <button type="button" disabled={busy} onClick={() => sendReport(r.id)}
                        className="flex-1 min-h-[40px] rounded-xl bg-danger text-white text-[13px] font-semibold disabled:opacity-40">Report</button>
                    </div>
                  </div>
                ) : (
                  <div className="mt-2.5 flex gap-2">
                    <button type="button" onClick={() => { setReplying(r.id); setReporting(null); setText(r.reply ?? '') }}
                      className="min-h-[34px] px-3 rounded-full bg-brand/10 text-brand-text text-[12.5px] font-semibold inline-flex items-center gap-1.5">
                      <MessageSquareReply className="size-3.5" /> {r.reply ? 'Edit reply' : 'Reply'}
                    </button>
                    {!r.reported && !r.hidden && (
                      <button type="button" onClick={() => { setReporting(r.id); setReplying(null) }}
                        className="min-h-[34px] px-3 rounded-full border border-border text-text-muted text-[12.5px] font-semibold inline-flex items-center gap-1.5">
                        <Flag className="size-3.5" /> Report
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </BusinessScreen>
  )
}

// ── Offers & notices ─────────────────────────────────────────────────────

const KINDS: { id: OfferKind; label: string; icon: typeof Gift; example: string }[] = [
  { id: 'offer', label: 'Offer', icon: Gift, example: '10% off every Sunday' },
  { id: 'notice', label: 'Notice', icon: Megaphone, example: 'Closed on 25 Dec' },
  { id: 'wish', label: 'Wishes', icon: PartyPopper, example: 'Happy Diwali to all our customers!' },
]
const STATE: Record<OfferState, { label: string; cls: string }> = {
  live: { label: 'Showing', cls: 'text-success' }, scheduled: { label: 'Starts later', cls: 'text-brand-text' },
  paused: { label: 'Paused', cls: 'text-warning' }, ended: { label: 'Ended', cls: 'text-text-muted' },
}
const toLocalInput = (iso: string) => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10) }
const fromLocalDate = (v: string, end = false) => { const [y, m, d] = v.split('-').map(Number); return new Date(y, m - 1, d, end ? 23 : 0, end ? 59 : 0, end ? 59 : 0).toISOString() }

type Draft = { id?: string; kind: OfferKind; text: string; storeId: string | null; start: string; end: string }

export function OffersScreen({ open, onBack, stores }: { open: boolean; onBack: () => void; stores: { id: string; name: string }[] }) {
  const toast = useUIStore(s => s.showToastMessage)
  const [armed, setArmed] = useState<string | null>(null)
  const [list, setList] = useState<ShopOffer[] | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const load = () => listMyOffers().then(setList).catch(e => { setList([]); toast(errorText(e, 'Could not load'), 'error') })
  // eslint-disable-next-line react-hooks/exhaustive-deps -- on open
  useEffect(() => { if (open) void load(); else setDraft(null) }, [open])

  const today = toLocalInput(new Date().toISOString())
  const newDraft = (): Draft => ({ kind: 'offer', text: '', storeId: null, start: today, end: toLocalInput(new Date(Date.now() + 7 * 86_400_000).toISOString()) })
  const save = async () => {
    if (!draft) return
    setBusy(true)
    try {
      const startsAt = draft.start === today && !draft.id ? new Date().toISOString() : fromLocalDate(draft.start)
      await saveOffer({ id: draft.id, kind: draft.kind, text: draft.text, storeId: draft.storeId, startsAt, endsAt: draft.end ? fromLocalDate(draft.end, true) : null })
      toast(draft.id ? 'Saved' : 'Posted - customers see it on your shop page and pay screen', 'success'); setDraft(null); await load()
    } catch (e) { toast(errorText(e, 'Could not save'), 'error') }
    setBusy(false)
  }
  const act = async (fn: () => Promise<void>, ok: string) => { try { await fn(); toast(ok, 'success'); await load() } catch (e) { toast(errorText(e, 'Could not save'), 'error') } }
  const storeName = (id: string | null) => id ? stores.find(s => s.id === id)?.name ?? 'A store' : stores.length > 1 ? 'All stores' : null
  const endErr = draft && draft.end && draft.end < draft.start ? 'The end date is before the start' : null

  return (
    <BusinessScreen open={open} title={draft ? (draft.id ? 'Edit message' : 'New message') : 'Offers & notices'} onBack={draft ? () => setDraft(null) : onBack}>
      <div className="px-5 pt-4 pb-8 flex flex-col gap-4">
        {draft ? (
          <>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Kind">
              {KINDS.map(k => (
                <button key={k.id} type="button" role="radio" aria-checked={draft.kind === k.id} onClick={() => setDraft({ ...draft, kind: k.id })}
                  className={`min-h-[64px] rounded-2xl border flex flex-col items-center justify-center gap-1 text-[13px] font-semibold ${draft.kind === k.id ? 'border-brand bg-brand/5 text-brand-text' : 'border-border bg-card text-text-secondary'}`}>
                  <k.icon className="size-5" /> {k.label}
                </button>
              ))}
            </div>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs text-text-muted font-medium">Message</span>
              <textarea autoFocus rows={2} value={draft.text} onChange={e => setDraft({ ...draft, text: e.target.value.slice(0, 140) })}
                placeholder={KINDS.find(k => k.id === draft.kind)?.example}
                className="w-full rounded-2xl bg-card border border-border px-4 py-3 text-sm text-text-primary ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40 resize-none" />
              <span className="text-[11px] text-text-muted text-right tabular-nums">{draft.text.length}/140</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1.5"><span className="text-xs text-text-muted font-medium">Starts</span>
                <input type="date" value={draft.start} min={draft.id ? undefined : today} onChange={e => setDraft({ ...draft, start: e.target.value || today })}
                  className="h-12 px-3 rounded-2xl bg-card border border-border text-sm text-text-primary" /></label>
              <label className="flex flex-col gap-1.5"><span className="text-xs text-text-muted font-medium">Ends</span>
                <input type="date" value={draft.end} min={draft.start} onChange={e => setDraft({ ...draft, end: e.target.value })}
                  className="h-12 px-3 rounded-2xl bg-card border border-border text-sm text-text-primary" /></label>
            </div>
            {stores.length > 1 && (
              <label className="flex flex-col gap-1.5"><span className="text-xs text-text-muted font-medium">Show at</span>
                <select value={draft.storeId ?? ''} onChange={e => setDraft({ ...draft, storeId: e.target.value || null })}
                  className="h-12 px-3 rounded-2xl bg-card border border-border text-sm text-text-primary">
                  <option value="">All stores</option>
                  {stores.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select></label>
            )}
            {endErr && <p className="text-[12.5px] font-semibold text-danger">{endErr}</p>}
            <p className="text-[12px] text-text-muted">Customers see it on your shop page and when they pay you - it's information only; any discount you give at the counter.</p>
            <button type="button" onClick={save} disabled={busy || draft.text.trim().length < 2 || !!endErr}
              className="min-h-[48px] rounded-2xl bg-brand text-white text-[15px] font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-2">
              {busy && <Loader2 className="size-4 animate-spin" />}{draft.id ? 'Save' : 'Post'}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={() => setDraft(newDraft())}
              className="min-h-[48px] rounded-2xl bg-brand text-white text-[15px] font-semibold inline-flex items-center justify-center gap-2">
              <Plus className="size-4.5" /> New offer or notice
            </button>
            {list === null ? <Skeleton className="h-32 w-full rounded-[20px]" /> : list.length === 0 ? (
              <div className={`${card} p-6 text-center`}>
                <Gift className="size-8 mx-auto text-text-muted" />
                <p className="mt-2 text-[14px] font-semibold text-text-primary">Tell customers what's new</p>
                <p className="text-[12.5px] text-text-muted">A weekend offer, a holiday notice or festival wishes - shown on your shop page and pay screen for the dates you pick. Up to 5 show at once.</p>
              </div>
            ) : (
              <ul className={`${card} divide-y divide-border overflow-hidden`}>
                {list.map(o => {
                  const st = offerState(o), K = KINDS.find(k => k.id === o.kind) ?? KINDS[0]
                  return (
                    <li key={o.id} className="p-4">
                      <div className="flex items-start gap-3">
                        <span className="size-9 rounded-xl bg-brand/10 text-brand-text flex items-center justify-center shrink-0"><K.icon className="size-4.5" /></span>
                        <button type="button" onClick={() => setDraft({ id: o.id, kind: o.kind, text: o.text, storeId: o.storeId, start: toLocalInput(o.startsAt), end: o.endsAt ? toLocalInput(o.endsAt) : '' })}
                          className="min-w-0 flex-1 text-left" aria-label={`Edit: ${o.text}`}>
                          <p className="text-[14px] font-semibold text-text-primary break-words">{o.text}</p>
                          <p className="text-[12px] text-text-muted">
                            <span className={`font-semibold ${STATE[st].cls}`}>{STATE[st].label}</span>
                            {' · '}{dateText(o.startsAt)}{o.endsAt ? ` – ${dateText(o.endsAt)}` : ' onwards'}{storeName(o.storeId) ? ` · ${storeName(o.storeId)}` : ''}
                          </p>
                        </button>
                      </div>
                      {st !== 'ended' ? (
                        <div className="mt-2.5 flex gap-2 pl-12">
                          <button type="button" onClick={() => act(() => setOfferPaused(o.id, !o.paused), o.paused ? 'Showing again' : 'Paused - customers no longer see it')}
                            className="min-h-[34px] px-3 rounded-full border border-border text-[12.5px] font-semibold text-text-secondary inline-flex items-center gap-1.5">
                            {o.paused ? <><Play className="size-3.5" /> Resume</> : <><Pause className="size-3.5" /> Pause</>}
                          </button>
                          <button type="button" onClick={() => { if (armed === o.id) { setArmed(null); void act(() => deleteOffer(o.id), 'Deleted') } else setArmed(o.id) }}
                            className={`min-h-[34px] px-3 rounded-full border text-[12.5px] font-semibold inline-flex items-center gap-1.5 ${armed === o.id ? 'bg-danger text-white border-transparent' : 'border-border text-danger'}`}>
                            <Trash2 className="size-3.5" /> {armed === o.id ? 'Tap again to delete' : 'Delete'}
                          </button>
                        </div>
                      ) : (
                        <div className="mt-2.5 flex gap-2 pl-12">
                          <button type="button" onClick={() => setDraft({ kind: o.kind, text: o.text, storeId: o.storeId, start: today, end: toLocalInput(new Date(Date.now() + 7 * 86_400_000).toISOString()) })}
                            className="min-h-[34px] px-3 rounded-full border border-border text-[12.5px] font-semibold text-text-secondary">Post again</button>
                          <button type="button" onClick={() => void act(() => deleteOffer(o.id), 'Deleted')}
                            className="min-h-[34px] px-3 rounded-full border border-border text-[12.5px] font-semibold text-danger">Delete</button>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </>
        )}
      </div>
    </BusinessScreen>
  )
}
