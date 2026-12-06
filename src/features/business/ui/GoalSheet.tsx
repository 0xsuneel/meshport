/**
 * GoalSheet - Home → Daily sales goal (6 Dec 2026). A target for one day's
 * sales; Home shows how close today is. Only a number the owner picks: it
 * limits nothing.
 */
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { Sheet } from './primitives'
import { TextInput } from './RequestForm'
import { normalizeDecimalInput } from '@/lib/decimalInput'

export interface GoalSheetProps {
  open: boolean
  goal: number | null
  saving?: boolean
  /** Average day over the last weeks, for a suggestion ("$420"). */
  suggestions?: number[]
  onSave: (goal: number | null) => void
  onClose: () => void
}

export function GoalSheet({ open, goal, saving, suggestions = [], onSave, onClose }: GoalSheetProps) {
  const [v, setV] = useState('')
  useEffect(() => { if (open) setV(goal ? String(goal) : '') }, [open, goal])
  const n = Number(v)
  const ok = v.trim() !== '' && n > 0 && n <= 10_000_000
  const clean = (s: string) => normalizeDecimalInput(s).replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 10)
  return (
    <Sheet open={open} onClose={onClose}>
      <div className="flex flex-col px-5 pb-8 pt-2">
        <div className="flex items-center justify-between mb-1">
          <p className="text-[19px] font-bold text-text-primary">Daily sales goal</p>
          <button type="button" aria-label="Close" onClick={onClose}
            className="size-9 flex items-center justify-center rounded-xl text-text-muted hover:bg-border/40 transition-colors">
            <X className="size-4.5" />
          </button>
        </div>
        <p className="mb-4 text-[13px] text-text-muted">Home shows how close today is. It's only a target - payments are never stopped.</p>
        <label className="block">
          <span className="block mb-1.5 text-[12.5px] font-semibold text-text-secondary">Goal for a day ($)</span>
          <TextInput inputMode="decimal" autoFocus value={v} placeholder="500" onChange={e => setV(clean(e.target.value))} aria-label="Daily goal in dollars" />
        </label>
        {suggestions.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-3">
            {suggestions.map(s => (
              <button key={s} type="button" onClick={() => setV(String(s))}
                className={`min-h-[34px] px-3.5 rounded-full text-[13px] font-semibold border ${Number(v) === s ? 'bg-brand text-white border-transparent' : 'bg-card text-text-secondary border-border'}`}>
                ${s.toLocaleString()}
              </button>
            ))}
          </div>
        )}
        <button type="button" disabled={!ok || saving || n === goal} onClick={() => onSave(Math.round(n * 100) / 100)}
          className="mt-5 min-h-[48px] rounded-2xl bg-brand text-white text-[15px] font-semibold disabled:opacity-40">
          {saving ? 'Saving…' : 'Save goal'}
        </button>
        {goal != null && (
          <button type="button" disabled={saving} onClick={() => onSave(null)}
            className="mt-2 min-h-[44px] rounded-2xl text-[14px] font-semibold text-danger disabled:opacity-40">
            Remove goal
          </button>
        )}
      </div>
    </Sheet>
  )
}

/** Round suggestions from the average day: about the same, a bit more, a stretch. */
export function goalSuggestions(avgDay: number): number[] {
  if (!(avgDay > 0)) return [100, 250, 500]
  const step = avgDay < 50 ? 5 : avgDay < 500 ? 25 : avgDay < 5000 ? 100 : 1000
  const r = (x: number) => Math.max(step, Math.round(x / step) * step)
  return [...new Set([r(avgDay), r(avgDay * 1.25), r(avgDay * 1.5)])]
}
