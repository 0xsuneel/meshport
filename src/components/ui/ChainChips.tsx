// One sliding row of chain chips - the Transfer Funds page's chain picker
// (17 Dec 2026), shared by every page that picks a chain: Transfer, the pay
// pages behind request, charge, bill and shop links, and a business's
// Wallet QR. Slide and tap to switch; the picked chip is filled. The picked
// chip is kept in view, and a plain mouse wheel slides the row sideways so
// desktop users can reach every chain too.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'

export type ChainChip = {
  id: string
  label: string
  /** A logo URL, or a ready logo (Transfer's own logo component). */
  logo: string | ReactNode
  /** A small word after the name (e.g. "MeshPort" on Arc). */
  tag?: string
}

const LOGO = 24

function ChipLogo({ src }: { src: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <img decoding="async" src={failed ? '/logos/chains/_fallback.svg' : src} alt="" width={LOGO} height={LOGO}
      style={{ width: LOGO, height: LOGO, borderRadius: LOGO * 0.3125, objectFit: 'cover', display: 'block', flexShrink: 0 }}
      onError={() => setFailed(true)} />
  )
}

export function ChainChips({ chains, selected, onSelect, ariaLabel, style, before }: {
  chains: ChainChip[]
  selected: string
  onSelect: (id: string) => void
  ariaLabel: string
  /** The row's own box (margins, padding, a top border...). */
  style?: CSSProperties
  /** Shown at the start of the row, e.g. a "checking chains" line. */
  before?: ReactNode
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  // Keep the picked chip in view (it can sit off-screen when it was
  // restored or set from elsewhere).
  useEffect(() => {
    const row = rowRef.current
    const el = row?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (!row || !el) return
    const left = el.offsetLeft - row.offsetLeft, right = left + el.offsetWidth
    if (left < row.scrollLeft || right > row.scrollLeft + row.clientWidth) row.scrollTo({ left: Math.max(0, left - 20), behavior: 'smooth' })
  }, [selected])
  // A vertical mouse wheel over the row slides it sideways.
  useEffect(() => {
    const row = rowRef.current
    if (!row) return
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      const max = row.scrollWidth - row.clientWidth
      if (max <= 0) return
      const next = Math.min(max, Math.max(0, row.scrollLeft + e.deltaY))
      if (next === row.scrollLeft) return
      e.preventDefault()
      row.scrollLeft = next
    }
    row.addEventListener('wheel', onWheel, { passive: false })
    return () => row.removeEventListener('wheel', onWheel)
  }, [])
  return (
    <div ref={rowRef} role="radiogroup" aria-label={ariaLabel}
      style={{ display: 'flex', gap: 8, overflowX: 'auto', scrollbarWidth: 'none', ...style }}>
      {before}
      {chains.map(c => {
        const on = c.id === selected
        return (
          <button key={c.id} type="button" role="radio" aria-checked={on} onClick={() => onSelect(c.id)}
            className="active:scale-[.97] transition-transform"
            style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 7, height: 34, padding: '0 12px 0 5px', borderRadius: 999, cursor: 'pointer',
              fontSize: 14, fontWeight: on ? 700 : 600, whiteSpace: 'nowrap',
              background: on ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 5%, transparent)',
              color: on ? '#fff' : 'var(--text-primary)', border: on ? '1px solid var(--brand)' : '1px solid var(--border)' }}>
            {typeof c.logo === 'string' ? <ChipLogo src={c.logo} /> : c.logo}
            {c.label}
            {c.tag && <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.75 }}>{c.tag}</span>}
          </button>
        )
      })}
    </div>
  )
}
