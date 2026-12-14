// kit.tsx - the new UI's building blocks (docs/UI_REDESIGN_PLAN.md, Phase 2).
//
// Every redesigned screen is put together from these, so cards, rows and
// tiles look the same everywhere. Rules for this file and anything built
// from it: type sizes only from the mp- scale (text-mp-cap … text-mp-display),
// radii only rounded-mp-ctl / -row / -card, colours only theme tokens (no hex),
// so dark mode and any brand change apply in one place (index.css).
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import clsx from 'clsx'

/** A white card on the page: 20px corners, 20px padding (16 on phones). */
export function Card({ children, className, as: Tag = 'section', ...rest }: {
  children: ReactNode; className?: string; as?: 'section' | 'div' | 'aside'
} & React.HTMLAttributes<HTMLElement>) {
  return (
    <Tag {...rest} className={clsx('bg-card rounded-mp-card p-4 lg:p-5 flex flex-col', className)}>
      {children}
    </Tag>
  )
}

/** "Title ........ View all" - the one header every card uses. */
export function SectionHeader({ title, action, to, onAction }: {
  title: ReactNode; action?: string; to?: string; onAction?: () => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 pb-3">
      <h2 className="m-0 text-mp-title font-semibold text-text-primary">{title}</h2>
      {action && (to
        ? <Link to={to} className="text-mp-sm font-semibold text-brand-text min-h-[44px] flex items-center">{action}</Link>
        : <button type="button" onClick={onAction} className="text-mp-sm font-semibold text-brand-text min-h-[44px] bg-transparent border-0 p-0 cursor-pointer">{action}</button>)}
    </div>
  )
}

/** Round icon well + label: Home's shortcuts and the More grid. */
export function ActionTile({ icon, label, to, onClick, badge }: {
  icon: ReactNode; label: string; to?: string; onClick?: () => void; badge?: number
}) {
  const body = (
    <>
      <span className="relative w-12 h-12 rounded-mp-row flex items-center justify-center"
        style={{ background: 'var(--tile-mint)', color: 'var(--tile-mint-ink)' }}>
        {icon}
        {!!badge && badge > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-danger text-white text-mp-cap font-semibold flex items-center justify-center">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </span>
      <span className="text-mp-cap lg:text-mp-sm text-text-primary text-center leading-tight">{label}</span>
    </>
  )
  const cls = 'flex flex-col items-center gap-1.5 py-1 min-w-0 bg-transparent border-0 cursor-pointer no-underline'
  return to ? <Link to={to} className={cls}>{body}</Link> : <button type="button" onClick={onClick} className={cls}>{body}</button>
}

/** Grid of ActionTiles, four across (six on desktop). */
export function TileGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-4 lg:grid-cols-6 gap-x-1 gap-y-3">{children}</div>
}

/** One list row: leading avatar/icon, title + subtitle, optional pill, trailing amount. */
export function ListRow({ leading, title, subtitle, pill, trailing, trailingSub, onClick, to }: {
  leading?: ReactNode; title: ReactNode; subtitle?: ReactNode; pill?: ReactNode
  trailing?: ReactNode; trailingSub?: ReactNode; onClick?: () => void; to?: string
}) {
  const body = (
    <>
      {leading && <span className="shrink-0 flex">{leading}</span>}
      <span className="flex-1 min-w-0 text-left">
        <span className="block text-mp-body font-semibold text-text-primary truncate">{title}</span>
        {subtitle && <span className="block text-mp-sm text-text-secondary truncate">{subtitle}</span>}
      </span>
      {pill}
      {(trailing || trailingSub) && (
        <span className="text-right shrink-0">
          {trailing && <span className="block text-mp-body font-semibold">{trailing}</span>}
          {trailingSub && <span className="block text-mp-cap text-text-secondary">{trailingSub}</span>}
        </span>
      )}
    </>
  )
  const cls = 'flex items-center gap-3 min-h-[64px] w-full border-0 border-t border-solid border-border first:border-t-0 bg-transparent p-0 text-text-primary no-underline'
  if (to) return <Link to={to} className={cls}>{body}</Link>
  if (onClick) return <button type="button" onClick={onClick} className={clsx(cls, 'cursor-pointer')}>{body}</button>
  return <div className={cls}>{body}</div>
}

/** Initials circle in one of four soft tints, picked from the name. */
export function InitialsAvatar({ name, size = 40 }: { name: string; size?: number }) {
  const tints = [['--tile-mint', '--tile-mint-ink'], ['--tile-sky', '--tile-sky-ink'], ['--tile-peach', '--tile-peach-ink'], ['--tile-butter', '--tile-butter-ink']]
  let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0
  const [bg, fg] = tints[h % tints.length]
  const ini = name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?'
  return (
    <span aria-hidden="true" className="rounded-full flex items-center justify-center font-semibold text-mp-sm shrink-0"
      style={{ width: size, height: size, background: `var(${bg})`, color: `var(${fg})` }}>{ini}</span>
  )
}

/** Status shown only when it matters (Pending, Failed) - completed rows carry none. */
export function StatusPill({ tone, children }: { tone: 'pending' | 'failed' | 'done'; children: ReactNode }) {
  const tones = {
    pending: 'bg-warning/15 text-warning',
    failed: 'bg-danger/10 text-danger',
    done: 'bg-success/10 text-success',
  }
  return <span className={clsx('text-mp-cap font-semibold rounded-mp-ctl px-2.5 py-1 shrink-0', tones[tone])}>{children}</span>
}

/** A small note inside a form, dismissible - replaces permanent warning banners. */
export function InlineNotice({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  return (
    <div role="note" className="flex items-start gap-2.5 rounded-mp-ctl px-3.5 py-3 text-mp-sm text-text-secondary"
      style={{ background: 'var(--soft-well)' }}>
      <span className="flex-1">{children}</span>
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label="Dismiss"
          className="bg-transparent border-0 p-0 min-w-[24px] text-text-muted cursor-pointer text-mp-body">✕</button>
      )}
    </div>
  )
}

/** Page title row for the new screens. */
export function PageTitle({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 min-h-[44px]">
      <h1 className="m-0 flex-1 text-mp-h2 lg:text-mp-h1 font-bold tracking-tight text-text-primary">{children}</h1>
      {actions}
    </div>
  )
}
