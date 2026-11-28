/**
 * SetupBanner — dismissible top-of-page call-to-action strip.
 * Shown until the business is approved (tone='brand') or if there's an issue (warning/danger).
 */
import React from 'react'
import { AlertCircle, ArrowRight, BadgeCheck, Clock } from 'lucide-react'

export type BannerTone = 'brand' | 'warning' | 'danger'

export interface SetupBannerProps {
  tone: BannerTone
  title: string
  text: string
  action: string
  onAction: () => void
}

// A solid card (29 Nov): it sits on Business Home's teal header, where a
// see-through tint disappeared. The tone shows in the icon square.
const toneStyles: Record<BannerTone, { tile: string; ink: string; Icon: React.ElementType }> = {
  brand:   { tile: 'var(--tile-mint)', ink: 'var(--tile-mint-ink)', Icon: BadgeCheck },
  warning: { tile: 'var(--tile-butter)', ink: 'var(--tile-butter-ink)', Icon: Clock },
  danger:  { tile: 'color-mix(in srgb, var(--danger) 14%, var(--card))', ink: 'var(--danger)', Icon: AlertCircle },
}

export function SetupBanner({ tone, title, text, action, onAction }: SetupBannerProps) {
  const s = toneStyles[tone]
  return (
    <div className="mx-5 mt-3 rounded-[20px] bg-card soft-card p-4">
      <div className="flex items-start gap-3">
        <span className="inline-flex items-center justify-center size-10 rounded-[12px] shrink-0" style={{ background: s.tile, color: s.ink }}>
          <s.Icon className="size-5" />
        </span>
        <div className="flex-1 min-w-0">
          <p className="text-[15px] font-bold text-text-primary">{title}</p>
          <p className="mt-0.5 text-[13px] leading-snug text-text-secondary">{text}</p>
        </div>
      </div>
      <button type="button" onClick={onAction}
        className="mt-3.5 w-full h-11 flex items-center justify-center gap-1.5 rounded-2xl bg-brand text-white text-[14px] font-bold active:opacity-90">
        {action}
        <ArrowRight className="size-4" />
      </button>
    </div>
  )
}
