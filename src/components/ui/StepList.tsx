/**
 * StepList (7 Dec 2026) - the one checklist every flow uses, personal and
 * business: settlement, transfer, bring, swap, rewards, pay staff, cash out,
 * P2P and the "Process" on receipts. Same look everywhere:
 *
 *   done  solid green circle with a tick, the line below turns green
 *   now   solid brand circle with a spinner and a soft ring
 *   todo  grey circle with the step's number
 *   warn  amber "!" (taking longer, needs attention)
 *   fail  red ✕
 *
 * Each step: a title, an optional line under it, something on the right
 * (a time or a timer), a transaction link and anything extra (a button).
 */
import type { ReactNode } from 'react'
import { Check, ExternalLink, Loader2, X } from 'lucide-react'

export type StepState = 'done' | 'now' | 'todo' | 'warn' | 'fail'
export interface StepItem {
  key?: string
  title: ReactNode
  state: StepState
  sub?: ReactNode
  /** Right of the title: a time ("05:30 AM") or a running timer. */
  aside?: ReactNode
  link?: { hash: string; href?: string | null }
  /** Under the step: a button (Recover) or a note. */
  extra?: ReactNode
  /** Its number when earlier steps are hidden (folded). */
  n?: number
  /** Soft highlight (the step being tracked). */
  highlight?: boolean
}

const shortHash = (h: string) => (h.length > 14 ? `${h.slice(0, 6)}…${h.slice(-4)}` : h)

export function StepList({ steps, compact = false, className = '' }: { steps: StepItem[]; compact?: boolean; className?: string }) {
  return (
    <ol className={`relative ${className}`}>
      {steps.map((st, i) => {
        const last = i === steps.length - 1
        return (
          <li key={st.key ?? i} className={`relative flex gap-3 ${last ? '' : compact ? 'pb-3' : 'pb-3.5'}`}>
            {!last && <span aria-hidden className={`absolute left-[11px] top-6 bottom-0 w-0.5 ${st.state === 'done' ? 'bg-success' : 'bg-border'}`} />}
            <StepDot state={st.state} n={st.n ?? i + 1} />
            <div className={`flex-1 min-w-0 pt-0.5 ${st.highlight ? '-mt-1.5 -mb-1 rounded-xl bg-brand/[0.07] px-2.5 pt-2 pb-2' : ''}`}>
              <div className="flex items-baseline justify-between gap-2">
                <p className={`${compact ? 'text-[13.5px]' : 'text-[14px]'} ${st.state === 'todo' ? 'font-medium text-text-muted'
                  : st.state === 'warn' ? 'font-semibold text-warning' : st.state === 'fail' ? 'font-semibold text-danger' : 'font-semibold text-text-primary'}`}>{st.title}</p>
                {st.aside != null && st.aside !== '' && <span className="text-[11.5px] text-text-muted tabular-nums shrink-0">{st.aside}</span>}
              </div>
              {st.sub != null && st.sub !== '' && <p className={`text-[12.5px] mt-0.5 [overflow-wrap:anywhere] ${st.state === 'fail' ? 'text-danger' : 'text-text-muted'}`}>{st.sub}</p>}
              {st.link && (st.link.href
                ? <a href={st.link.href} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-[12px] font-semibold text-brand-text tabular-nums">{shortHash(st.link.hash)} <ExternalLink className="size-3" /></a>
                : <p className="mt-1 text-[12px] font-semibold text-text-secondary tabular-nums">{shortHash(st.link.hash)}</p>)}
              {st.extra}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** One step's circle - also for places that draw a single status mark.
 *  `still`: the current step of a form (the page you're on) - its number, no spinner. */
export function StepDot({ state, n, still = false }: { state: StepState; n?: number; still?: boolean }) {
  return (
    <span aria-hidden className={`relative z-[1] size-6 shrink-0 rounded-full flex items-center justify-center text-[11px] font-extrabold ${
      state === 'done' ? 'bg-success text-white' : state === 'now' ? 'bg-brand text-white ring-[5px] ring-brand/15'
      : state === 'warn' ? 'bg-warning text-white' : state === 'fail' ? 'bg-danger text-white' : 'bg-border/60 text-text-muted'}`}>
      {state === 'done' ? <Check className="size-3.5" strokeWidth={3} /> : state === 'now' ? (still ? n ?? '' : <Loader2 className="size-3.5 animate-spin" />)
        : state === 'warn' ? '!' : state === 'fail' ? <X className="size-3.5" strokeWidth={3} /> : n ?? ''}
    </span>
  )
}

/** "1:05" for a running step. */
export const stepTimer = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.max(0, secs) % 60).padStart(2, '0')}`
