// Business → Shop counter: the small pieces Products, New sale and Counter
// sales share (cards, inputs, chips, the money field, the +/- stepper).
import type { ReactNode } from 'react'
import { Minus, Plus } from 'lucide-react'
import { normalizeDecimalInput } from '@/lib/decimalInput'

export const card = 'rounded-[20px] bg-card border border-card-border'
export const input = 'w-full h-12 px-4 rounded-2xl bg-card border border-border text-[15px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40'
export const fieldLabel = 'block text-[13px] font-semibold text-text-secondary mb-1.5 px-0.5'
export const TINTS = ['butter', 'peach', 'sky', 'mint'] as const
export const tint = (i: number) => ({ background: `var(--tile-${TINTS[i % 4]})`, color: `var(--tile-${TINTS[i % 4]}-ink)` })
export const RED = 'var(--danger-text, var(--danger))'
export const GREEN = 'var(--success-text, #1d8b6f)'

/** Digits and one dot, at most `places` decimals. */
export const decimalText = (v: string, places = 2) =>
  normalizeDecimalInput(v).replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').replace(new RegExp(`^(\\d*\\.\\d{0,${places}}).*$`), '$1').slice(0, 12)
export const num = (v: string) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

export function Primary({ children, onClick, busy, disabled, tone, busyText = 'Saving…' }: {
  children: ReactNode; onClick: () => void; busy?: boolean; disabled?: boolean; tone?: 'credit' | 'paid' | 'quiet'; busyText?: string
}) {
  const style = tone === 'credit' ? { background: 'color-mix(in srgb, var(--danger) 14%, transparent)', color: RED }
    : tone === 'paid' ? { background: 'color-mix(in srgb, var(--success, #1d8b6f) 16%, transparent)', color: GREEN }
    : tone === 'quiet' ? { background: 'var(--surface)', color: 'var(--text-primary)', border: '1px solid var(--border)' } : undefined
  return <button type="button" onClick={onClick} disabled={busy || disabled} style={style}
    className={`w-full h-12 rounded-2xl text-[15px] font-bold disabled:opacity-50 active:opacity-90 ${tone ? '' : 'bg-brand text-white'}`}>{busy ? busyText : children}</button>
}

export function Chips<T extends string>({ value, options, onPick, size = 'md' }: { value: T | null; options: { id: T; label: string }[]; onPick: (id: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map(o => (
        <button key={o.id} type="button" onClick={() => onPick(o.id)} aria-pressed={value === o.id}
          className={`${size === 'sm' ? 'h-8 px-3 text-[13px]' : 'h-9 px-3.5 text-[14px]'} rounded-full font-semibold border transition-colors ${value === o.id ? 'bg-brand text-white border-brand' : 'bg-surface text-text-secondary border-border'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A dollar amount field. */
export function MoneyField({ value, onChange, label, big, autoFocus, placeholder = '0.00', trailing }: {
  value: string; onChange: (v: string) => void; label: string; big?: boolean; autoFocus?: boolean; placeholder?: string; trailing?: ReactNode
}) {
  return (
    <div className="relative">
      <span className={`absolute left-4 top-1/2 -translate-y-1/2 font-bold text-text-muted ${big ? 'text-[20px]' : 'text-[15px]'}`}>$</span>
      <input autoFocus={autoFocus} className={`${input} ${big ? '!h-14 pl-9 !text-[22px] font-extrabold' : 'pl-8'} tabular-nums ${trailing ? 'pr-20' : ''}`} value={value}
        inputMode="decimal" placeholder={placeholder} aria-label={label} onChange={e => onChange(decimalText(e.target.value))} />
      {trailing && <span className="absolute right-2 top-1/2 -translate-y-1/2">{trailing}</span>}
    </div>
  )
}

export function Stepper({ qty, onChange, label, step = 1 }: { qty: number; onChange: (q: number) => void; label: string; step?: number }) {
  const btn = 'size-8 inline-flex items-center justify-center rounded-full bg-surface border border-border text-text-primary active:opacity-70'
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className={btn} aria-label={`One less ${label}`} onClick={() => onChange(Math.max(0, Number((qty - step).toFixed(3))))}><Minus className="size-4" /></button>
      <span className="min-w-[2ch] text-center text-[15px] font-extrabold tabular-nums">{Number(qty.toFixed(3))}</span>
      <button type="button" className={btn} aria-label={`One more ${label}`} onClick={() => onChange(Number((qty + step).toFixed(3)))}><Plus className="size-4" /></button>
    </span>
  )
}

export function Empty({ icon, title, hint }: { icon: ReactNode; title: string; hint?: string }) {
  return (
    <div className={`${card} px-6 py-8 text-center`}>
      <span className="inline-flex size-11 items-center justify-center rounded-2xl bg-surface border border-border mb-3 text-text-muted">{icon}</span>
      <p className="text-sm font-medium text-text-secondary">{title}</p>
      {hint && <p className="text-xs text-text-muted mt-1">{hint}</p>}
    </div>
  )
}
