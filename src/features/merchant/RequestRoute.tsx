// "How to receive" + "Valid for", shown right in the form (Receive → Request
// and Business → Charge): two cards - a pay link anyone can open, or a
// MeshPort user it goes to - then the expiry chips, then (for a user) the
// username box.
import type { ReactNode } from 'react'
import { Check, Link2, AtSign } from 'lucide-react'
import { SheetLabel } from '@/components/ui/ActionSheet'

export type RequestRouteMode = 'link' | 'user'

function Card({ on, icon, title, sub, onClick }: { on: boolean; icon: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onClick}
      className="flex-1 min-w-0 text-left rounded-[14px] px-3 py-2"
      style={{ border: `1.5px solid ${on ? 'var(--brand-text)' : 'var(--border)'}`, cursor: 'pointer',
        background: on ? 'color-mix(in srgb, var(--brand) 9%, transparent)' : 'var(--bg)' }}>
      <span className="flex items-center gap-2">
        <span className="flex items-center justify-center rounded-full flex-shrink-0"
          style={{ width: 24, height: 24, background: on ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 7%, transparent)', color: on ? '#fff' : 'var(--text-secondary)' }}>
          {/* Picked: a tick in its place (room for the title on small phones). */}
          {on ? <Check className="size-3.5" strokeWidth={3} /> : icon}
        </span>
        <span className="flex-1 min-w-0 truncate text-[14px] font-bold text-text-primary">{title}</span>
      </span>
      <span className="block text-[12px] leading-snug text-text-secondary mt-1">{sub}</span>
    </button>
  )
}

export function RequestRoute<V extends string>({ mode, onMode, linkSub, userTitle = 'Username', userSub, user, validFor, valid, onValid }: {
  mode: RequestRouteMode
  onMode: (m: RequestRouteMode) => void
  /** Under "Pay link". */
  linkSub: string
  userTitle?: string
  userSub: string
  /** The username box, shown under the cards while "user" is picked. */
  user: ReactNode
  validFor: readonly { id: V; label: string }[]
  valid: V
  onValid: (v: V) => void
}) {
  return (
    <>
      <div>
        <SheetLabel>How to receive</SheetLabel>
        <div role="radiogroup" aria-label="How to receive" className="flex gap-2">
          <Card on={mode === 'link'} icon={<Link2 className="size-3.5" />} title="Pay link" sub={linkSub} onClick={() => onMode('link')} />
          <Card on={mode === 'user'} icon={<AtSign className="size-3.5" />} title={userTitle} sub={userSub} onClick={() => onMode('user')} />
        </div>
      </div>
      <div>
        <SheetLabel>Valid for</SheetLabel>
        {/* One row (the sheet's chips wrap); scrolls sideways on narrow phones. */}
        <div role="radiogroup" aria-label="Valid for" className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-5 px-5">
          {validFor.map(d => {
            const on = valid === d.id
            return (
              <button key={d.id} type="button" role="radio" aria-checked={on} onClick={() => onValid(d.id)}
                className="shrink-0 px-3 rounded-full text-[13px] font-semibold whitespace-nowrap"
                style={{ height: 32, border: `1px solid ${on ? 'var(--brand-text)' : 'var(--border)'}`, cursor: 'pointer',
                  background: on ? 'color-mix(in srgb, var(--brand) 12%, transparent)' : 'var(--bg)', color: on ? 'var(--brand-text)' : 'var(--text-secondary)' }}>
                {d.label}
              </button>
            )
          })}
        </div>
      </div>
      {/* Last, so the chips stay in view and its search results open below it. */}
      {mode === 'user' && user}
    </>
  )
}
