// Circle's official logo mark (public/logos/circle.png, from Circle's brand
// kit: a blue-green-purple gradient ring on a transparent background). The
// gradient reads on both the light and the dark theme, so the mark is never
// recoloured; only the "circle" wordmark follows the theme's text colour.
// Shown where the wallet Circle provides is set up or opened.
const CIRCLE_SRC = '/logos/circle.png'

/** Circle's mark (decorative: the label sits next to it or on the tile). */
export function CircleMark({ className = '' }: { className?: string }) {
  return <img src={CIRCLE_SRC} alt="" aria-hidden="true" draggable={false} className={`select-none ${className}`} />
}

/**
 * Circle's mark on a tile the size of the MeshPort logo tile. The tile takes
 * the theme's card colour and border, so it sits right in light and dark.
 */
export function CircleTile({ className = '' }: { className?: string }) {
  return (
    <span role="img" aria-label="Circle" className={`shadow-elevation-2 inline-flex items-center justify-center bg-surface ${className}`}
      style={{ borderRadius: '23%', border: '1px solid var(--border)' }}>
      <CircleMark className="w-[62%] h-[62%]" />
    </span>
  )
}

/**
 * "Protected by (mark) circle" - one quiet line at the bottom of sign-in and
 * wallet set-up, like a wallet provider's own footer: small mark, bold
 * lowercase wordmark (Circle writes its name in lower case).
 */
export function ProtectedByCircle({ className = '' }: { className?: string }) {
  return (
    <p className={`flex items-center justify-center gap-2 text-text-muted ${className}`}>
      <span className="text-[13px]">Protected by</span>
      <span className="inline-flex items-center gap-1.5 text-text-primary">
        <CircleMark className="w-[18px] h-[18px]" />
        <span className="text-[17px] font-bold tracking-tight leading-none">circle</span>
      </span>
    </p>
  )
}
