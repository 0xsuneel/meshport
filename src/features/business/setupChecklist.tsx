// Business Home → Getting started (19 Dec): a short checklist for a new
// business, in its own words (add your first product / dish / service…).
// Steps tick themselves from real data; the card goes once all are done or
// the owner hides it.
import { useState } from 'react'
import { Check, ChevronRight, X } from 'lucide-react'

export type SetupStep = { id: string; label: string; hint: string; done: boolean; onClick: () => void }

const HIDE_KEY = 'meshport_biz_setup_hidden'

export function SetupChecklist({ steps }: { steps: SetupStep[] }) {
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(HIDE_KEY) === '1' } catch { return false } })
  const done = steps.filter(s => s.done).length
  if (hidden || done === steps.length) return null
  const hide = () => { try { localStorage.setItem(HIDE_KEY, '1') } catch { /* storage off */ } setHidden(true) }
  return (
    <section className="mx-5 rounded-[20px] bg-card border border-card-border p-4" aria-label="Getting started">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[16px] font-bold text-text-primary">Getting started</p>
        <span className="flex items-center gap-2">
          <span className="text-[12px] font-bold text-text-muted tabular-nums">{done} of {steps.length}</span>
          <button type="button" onClick={hide} aria-label="Hide getting started" className="size-7 grid place-items-center rounded-full text-text-muted active:bg-border/40"><X className="size-4" /></button>
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-border/60 mt-2 mb-2 overflow-hidden"><div className="h-full rounded-full bg-brand" style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <div className="flex flex-col">
        {steps.map(s => (
          <button key={s.id} type="button" onClick={s.onClick} disabled={s.done} className="flex items-center gap-3 py-2 text-left disabled:opacity-60">
            <span className={`size-6 shrink-0 rounded-full grid place-items-center border-2 ${s.done ? 'bg-brand border-brand text-white' : 'border-border'}`}>{s.done && <Check className="size-3.5" strokeWidth={3} />}</span>
            <span className="flex-1 min-w-0">
              <span className={`block text-[14px] font-semibold ${s.done ? 'line-through text-text-muted' : 'text-text-primary'}`}>{s.label}</span>
              {!s.done && <span className="block text-[12px] text-text-muted">{s.hint}</span>}
            </span>
            {!s.done && <ChevronRight className="size-4 text-text-muted" />}
          </button>
        ))}
      </div>
    </section>
  )
}
