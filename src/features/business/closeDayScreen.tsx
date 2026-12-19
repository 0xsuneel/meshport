// Business → Close the day (19 Dec): the day's money in by method, count the
// cash drawer against what it should hold, save it, and share the summary.
// One close per store per day (closing again replaces it); past closes below.
import { useEffect, useMemo, useState } from 'react'
import { MessageCircle, Copy, CheckCircle2 } from 'lucide-react'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { copyToClipboard } from '@/lib/utils'
import { appLocale } from '@/lib/appLocale'
import { usd, type Sale } from '@/lib/counterSales'
import type { LedgerEntry } from '@/lib/businessLedger'
import { closeSummary, closeText, cashDifference, expectedCash, dayKey, listDayCloses, saveDayClose, type DayClose } from '@/lib/dayClose'
import { BusinessScreen } from './ui'
import { card, fieldLabel, input, RED, GREEN, Primary, Chips, MoneyField, num } from './counterUi'

const OPENING_KEY = 'meshport_biz_opening_cash'

export function CloseDayScreen({ open, onBack, business, storeId, sales, entries, usdc }: {
  open: boolean; onBack: () => void; business: string; storeId: string | null
  sales: Sale[]; entries: LedgerEntry[]; usdc: { amount: number; createdAt: string }[]
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [which, setWhich] = useState<'today' | 'yesterday'>('today')
  const [opening, setOpening] = useState('')
  const [counted, setCounted] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [closes, setCloses] = useState<DayClose[]>([])
  const [saved, setSaved] = useState<DayClose | null>(null)
  useEffect(() => {
    if (!open) { setSaved(null); setCounted(''); setNote(''); setWhich('today'); return }
    try { setOpening(localStorage.getItem(OPENING_KEY) ?? '') } catch { /* storage off */ }
    listDayCloses().then(setCloses).catch(() => setCloses([]))
  }, [open])

  const date = useMemo(() => { const d = new Date(); if (which === 'yesterday') d.setDate(d.getDate() - 1); return d }, [which])
  const day = dayKey(date)
  const dayLabel = date.toLocaleDateString(appLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
  const summary = useMemo(() => closeSummary({ day, sales, entries, usdc }), [day, sales, entries, usdc])
  const exp = expectedCash(num(opening), summary)
  const diff = counted.trim() ? cashDifference(num(counted), exp) : null
  const already = closes.find(c => c.day === day && c.storeId === storeId)
  const text = (c: DayClose | null) => closeText({ business, dayLabel, summary: c?.summary ?? summary, opening: c?.openingCash ?? num(opening), counted: c?.countedCash ?? num(counted), note: c?.note ?? note })

  const save = async () => {
    setBusy(true)
    try {
      const c = await saveDayClose({ storeId, day, opening: num(opening), counted: num(counted), note, summary })
      try { localStorage.setItem(OPENING_KEY, opening) } catch { /* storage off */ }
      setSaved(c); setCloses(cs => [c, ...cs.filter(x => !(x.day === c.day && x.storeId === c.storeId))])
      toast('Day closed', 'success')
    } catch (e) { toast(errorText(e, 'Could not close the day'), 'error') } finally { setBusy(false) }
  }
  const share = (c: DayClose | null) => window.open(`https://wa.me/?text=${encodeURIComponent(text(c))}`, '_blank')
  const copy = async (c: DayClose | null) => { const ok = await copyToClipboard(text(c)); toast(ok ? 'Summary copied' : 'Could not copy', ok ? 'success' : 'error') }

  const rows: [string, number, string?][] = ([
    ['Cash', summary.cash], ['Card', summary.card], ['USDC', summary.usdc, summary.usdcCount ? `${summary.usdcCount} payment${summary.usdcCount === 1 ? '' : 's'}` : undefined],
    ['Other', summary.other], ['Credit repaid', summary.recovered, 'not a sale'],
  ] as [string, number, string?][]).filter(r => r[1] > 0)

  return (
    <BusinessScreen open={open} title="Close the day" onBack={onBack} step={saved ? 'done' : ''}
      footer={saved ? <Primary onClick={onBack}>Done</Primary>
        : <Primary busy={busy} disabled={counted.trim() === ''} onClick={() => void save()}>{already ? 'Close again' : 'Close the day'}</Primary>}>
      {saved ? (
        <div className="px-5 pt-6 pb-6 flex flex-col items-center text-center gap-3">
          <CheckCircle2 className="size-12" style={{ color: GREEN }} />
          <p className="text-[20px] font-extrabold">{dayLabel} closed</p>
          <p className="text-[14px] text-text-secondary">Money in {usd(saved.summary.takings)} · drawer {cashDifference(saved.countedCash, saved.expectedCash) === 0 ? 'matches' : cashDifference(saved.countedCash, saved.expectedCash) < 0 ? `short ${usd(-cashDifference(saved.countedCash, saved.expectedCash))}` : `over ${usd(cashDifference(saved.countedCash, saved.expectedCash))}`}</p>
          <pre className={`${card} w-full text-left whitespace-pre-wrap text-[13px] leading-relaxed px-4 py-3 font-sans`}>{text(saved)}</pre>
          <div className="grid grid-cols-2 gap-2 w-full">
            <button type="button" onClick={() => share(saved)} className="h-11 rounded-2xl border border-border bg-card inline-flex items-center justify-center gap-2 text-[14px] font-semibold"><MessageCircle className="size-4" /> WhatsApp</button>
            <button type="button" onClick={() => void copy(saved)} className="h-11 rounded-2xl border border-border bg-card inline-flex items-center justify-center gap-2 text-[14px] font-semibold"><Copy className="size-4" /> Copy</button>
          </div>
        </div>
      ) : (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-4">
          <Chips<'today' | 'yesterday'> size="sm" value={which} onPick={setWhich} options={[{ id: 'today', label: 'Today' }, { id: 'yesterday', label: 'Yesterday' }]} />
          {already && <p className="text-[13px] px-0.5 text-text-muted">{dayLabel} was closed at {new Date(already.createdAt).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit' })}. Closing again replaces it.</p>}
          <div className={`${card} p-4`}>
            <p className="text-[12px] text-text-muted">Money in · {dayLabel}</p>
            <p className="text-[28px] font-extrabold tabular-nums">{usd(summary.takings)}</p>
            <p className="text-[12px] text-text-muted">{summary.count} counter sale{summary.count === 1 ? '' : 's'}{summary.profit && !summary.profitPartial ? ` · profit ${usd(summary.profit)}` : ''}</p>
            {rows.length > 0 && <div className="mt-3 pt-3 border-t border-border flex flex-col gap-1.5">
              {rows.map(([l, v, h]) => (
                <div key={l} className="flex justify-between text-[14px]"><span className="text-text-secondary">{l}{h && <span className="text-text-muted text-[12px]"> · {h}</span>}</span><span className="font-bold tabular-nums">{usd(v)}</span></div>
              ))}
            </div>}
            {summary.credit > 0 && <p className="mt-2 text-[12px]" style={{ color: 'var(--warning-text, #b7791f)' }}>Sold on credit {usd(summary.credit)} - not money in yet</p>}
          </div>

          <p className="text-base font-bold -mb-2">Cash drawer</p>
          <div className="grid grid-cols-2 gap-3">
            <div><span className={fieldLabel}>Opening cash</span><MoneyField label="Opening cash" value={opening} onChange={setOpening} /></div>
            <div><span className={fieldLabel}>Should be</span><div className={`${input} flex items-center font-bold tabular-nums bg-transparent`}>{usd(exp)}</div></div>
          </div>
          <div><span className={fieldLabel}>Cash you counted</span><MoneyField big label="Cash counted" value={counted} onChange={setCounted} /></div>
          {diff != null && (
            <p className="text-[14px] font-bold px-0.5" style={{ color: diff === 0 ? GREEN : RED }}>
              {diff === 0 ? 'Matches ✓' : diff < 0 ? `Short ${usd(-diff)}` : `Over ${usd(diff)}`}
            </p>
          )}
          <div><span className={fieldLabel}>Note <span className="font-normal text-text-muted">(optional)</span></span>
            <input className={input} value={note} maxLength={280} placeholder={diff && diff < 0 ? 'e.g. Paid the milkman $2 cash' : ''} aria-label="Note" onChange={e => setNote(e.target.value)} /></div>

          {closes.filter(c => c.storeId === storeId).length > 0 && (
            <div>
              <p className="text-base font-bold mb-2">Past closes</p>
              <div className={`${card} overflow-hidden divide-y divide-border`}>
                {closes.filter(c => c.storeId === storeId).slice(0, 10).map(c => {
                  const d = cashDifference(c.countedCash, c.expectedCash)
                  return (
                    <button key={c.id} type="button" onClick={() => share(c)} className="w-full flex items-center gap-3 px-4 py-3 text-left">
                      <span className="flex-1 min-w-0"><span className="block text-[14px] font-semibold">{new Date(`${c.day}T12:00:00`).toLocaleDateString(appLocale(), { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                        <span className="block text-[12px] text-text-muted">Money in {usd(c.summary.takings)} · tap to share</span></span>
                      <span className="text-[13px] font-bold tabular-nums" style={{ color: d === 0 ? GREEN : RED }}>{d === 0 ? 'Matched' : d < 0 ? `−${usd(-d)}` : `+${usd(d)}`}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </BusinessScreen>
  )
}
