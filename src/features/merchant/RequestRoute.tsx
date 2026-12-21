// "How to receive" + "Valid for", shown right in the form (Receive → Request
// and Business → Charge): two cards - a pay link anyone can open, or a
// MeshPort user it goes to - then the expiry chips.
import type { ReactNode } from 'react'
import { Check, Link2, AtSign } from 'lucide-react'
import { SheetLabel, SheetChips } from '@/components/ui/ActionSheet'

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
          {icon}
        </span>
        <span className="flex-1 min-w-0 truncate text-[14px] font-bold text-text-primary">{title}</span>
        {on && (
          <span className="flex items-center justify-center rounded-full flex-shrink-0" style={{ width: 18, height: 18, background: 'var(--brand)', color: '#fff' }}>
            <Check className="size-3" strokeWidth={3} />
          </span>
        )}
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
      {mode === 'user' && user}
      <div><SheetLabel>Valid for</SheetLabel><SheetChips<V> label="Valid for" options={validFor} value={valid} onChange={onValid} /></div>
    </>
  )
}
