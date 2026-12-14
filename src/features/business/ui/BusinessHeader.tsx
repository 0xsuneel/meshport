/**
 * BusinessHeader — top bar of the merchant screen.
 * Shows store name, .arc handle, verification badge, and voice toggle.
 */
import React, { useState } from 'react'
import { Mic, MicOff, ShieldCheck, Clock, ChevronDown, Bell, Copy, Check } from 'lucide-react'
import { copyToClipboard, midShortenAddress } from '@/lib/utils'
import { useUIStore } from '@/store'

export type VerificationStatus = 'verified' | 'review' | 'unverified'

export interface BusinessHeaderProps {
  storeName: string
  handle: string             // e.g. "sharma.arc"
  status: VerificationStatus
  voiceOn: boolean
  onVoice: () => void
  /** Optional — shows a chevron next to the store name for multi-store switching. */
  onSwitchStore?: () => void
  /** Active outlet, shown before the handle ("MG Road · chai.arc") */
  outlet?: string | null
  /** Name the initials tile is made from (the business), when the title shows a store */
  avatarName?: string
  /** The business logo (profile photo) */
  avatarUrl?: string
  /** Desktop: a page title like the other desktop pages (the top bar already
   *  shows the account's avatar and name). */
  desktop?: boolean
  /** Phone Home (27 Nov): on the teal band - white text, with the bell. */
  onBand?: boolean
  onBell?: () => void
  bellDot?: boolean
  /** The business wallet address - shown short under the name, tap to copy. */
  address?: string | null
}

export function BusinessHeader({
  storeName,
  handle,
  status,
  voiceOn,
  onVoice,
  onSwitchStore,
  outlet,
  avatarName,
  avatarUrl,
  desktop = false,
  onBand = false,
  onBell,
  bellDot = false,
  address,
}: BusinessHeaderProps) {
  const initials = (avatarName ?? storeName).split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || 'B'

  // Same look as Home's header: round avatar with a brand ring, name + a
  // small second line, round outlined icon buttons on the right.
  const roundBtn = 'inline-flex items-center justify-center size-[38px] rounded-full shrink-0 active:scale-95 transition-transform'
  const roundStyle = { background: 'color-mix(in srgb, var(--text-primary) 6%, transparent)', border: '1px solid color-mix(in srgb, var(--text-primary) 15%, transparent)' }
  // Personal Home's header chips: glass fill, a hairline edge.
  const chipStyle = { background: 'var(--glass-fill)', border: '1px solid var(--glass-edge)', boxShadow: 'var(--glass-chip)', width: 44, height: 44 }
  // On the band: voice and the bell share one darker-teal pill, like Home's search + bell.
  const buttons = onBand ? (
    <div className="flex items-center gap-0.5 shrink-0 h-[38px] px-1 rounded-full" style={{ background: 'var(--home-pill)' }}>
      <button type="button" aria-label={voiceOn ? 'Voice alerts on' : 'Voice alerts off'} onClick={onVoice} className="inline-flex items-center justify-center size-[34px] rounded-full active:scale-95">
        {voiceOn ? <Mic className="size-5 text-white" /> : <MicOff className="size-5 text-white/70" />}
      </button>
      <span aria-hidden className="w-px h-4" style={{ background: 'rgba(255,255,255,0.25)' }} />
      <button type="button" aria-label="Notifications" onClick={onBell} className="relative inline-flex items-center justify-center size-[34px] rounded-full active:scale-95">
        <Bell className="size-5 text-white" />
        {bellDot && <span className="absolute top-[7px] right-[8px] size-1.5 rounded-full" style={{ background: 'var(--danger)' }} />}
      </button>
    </div>
  ) : (
    <div className="flex items-center gap-2 shrink-0">
      <button type="button" aria-label={voiceOn ? 'Voice alerts on' : 'Voice alerts off'} onClick={onVoice}
        className={roundBtn} style={onBell ? chipStyle : roundStyle}>
        {voiceOn ? <Mic className="size-5 text-brand-text" /> : <MicOff className="size-5 text-text-secondary" />}
      </button>
      {/* Phone Home (15 Dec 2026): the bell as a chip like personal Home's. */}
      {onBell && (
        <button type="button" aria-label="Notifications" onClick={onBell} className={`relative ${roundBtn}`} style={chipStyle}>
          <Bell className="size-5 text-brand-text" />
          {bellDot && <span className="absolute top-[9px] right-[10px] size-1.5 rounded-full" style={{ background: 'var(--danger)' }} />}
        </button>
      )}
    </div>
  )
  if (desktop) return (
    <header className="flex items-center gap-3 px-5 pb-4">
      <div className="flex-1 min-w-0">
        <h1 className="text-xl font-bold text-text-primary leading-tight">Business</h1>
        <button type="button" onClick={onSwitchStore} disabled={!onSwitchStore}
          className="flex items-center gap-1 mt-1 max-w-full text-left text-[13px] text-text-secondary disabled:cursor-default">
          <span className="font-semibold truncate">{storeName}</span>
          {status === 'verified' && <ShieldCheck className="size-3.5 text-brand-text shrink-0" aria-label="Verified" />}
          {status === 'review' && <Clock className="size-3.5 text-warning shrink-0" aria-label="Under review" />}
          {onSwitchStore && <ChevronDown className="size-3.5 text-text-muted shrink-0" />}
          {outlet && <span className="text-text-muted truncate">· {outlet}</span>}
        </button>
        <span className="flex items-center gap-3 mt-1 min-w-0">
          {storeName !== handle && <CopyChip text={handle} value={handle} what="Username" onBand={false} />}
          {address && <CopyChip text={midShortenAddress(address)} value={address} what="Address" onBand={false} />}
        </span>
      </div>
      {buttons}
    </header>
  )
  return (
    <header className={`mp-glass-header ${onBand ? 'mp-on-band' : ''} sticky top-0 z-20 flex items-center gap-3 px-5 pb-3`}
      style={{ paddingTop: 'calc(var(--safe-top) + var(--home-header-gap, 14px))', ...(onBand ? { ['--frost-tint' as string]: 'var(--home-band-top)' } : null) }}>
      <div className="flex-1 min-w-0 flex items-center gap-2.5">
        <button type="button" onClick={onSwitchStore} disabled={!onSwitchStore} tabIndex={-1} aria-hidden
          className="shrink-0 rounded-full p-[2px] bg-brand disabled:cursor-default" style={{ width: 47, height: 47, ...(onBand ? { background: 'var(--header-subtext)' } : null) }}>
          {avatarUrl
            ? <img decoding="async" src={avatarUrl.split('?')[0]} alt="" className="w-full h-full rounded-full object-cover" />
            : <span className="flex items-center justify-center w-full h-full rounded-full bg-brand text-white text-[17px] font-bold">
                {initials.slice(0, 1)}
              </span>}
        </button>
        <span className="min-w-0 flex flex-col">
          <button type="button" onClick={onSwitchStore} disabled={!onSwitchStore}
            aria-label={onSwitchStore ? `Switch store, now ${storeName}` : undefined}
            className="flex items-center gap-1 min-w-0 text-left disabled:cursor-default">
            <span className={`text-[15px] font-bold truncate ${onBand ? 'text-white' : 'text-text-primary'}`} style={{ letterSpacing: '-0.3px' }}>{storeName}</span>
            {status === 'verified' && <ShieldCheck className={`size-4 shrink-0 ${onBand ? '' : 'text-brand-text'}`} style={onBand ? { color: '#C9D3E0' } : undefined} aria-label="Verified" />}
            {status === 'review' && <Clock className="size-3.5 text-warning shrink-0" aria-label="Under review" />}
            {onSwitchStore && <ChevronDown className={`size-4 shrink-0 ${onBand ? 'text-white/80' : 'text-text-muted'}`} />}
          </button>
          {/* Username and wallet address, each tap to copy. */}
          <span className={`flex items-center gap-2 mt-0.5 min-w-0 text-[12px] ${onBand ? '' : 'text-link'}`} style={onBand ? { color: 'var(--home-band-sub)' } : undefined}>
            {outlet && <span className="truncate shrink-0 max-w-[40%]">{outlet} ·</span>}
            {storeName !== handle
              ? <CopyChip text={handle} value={handle} what="Username" onBand={onBand} />
              : !address && <span>Business account</span>}
            {address && <CopyChip text={midShortenAddress(address)} value={address} what="Address" onBand={onBand} />}
          </span>
        </span>
      </div>

      {buttons}
    </header>
  )
}

/** Small "text + copy icon" button: copies `value`, shows a tick and a toast. */
function CopyChip({ text, value, what, onBand, mono = true }: { text: string; value: string; what: string; onBand: boolean; mono?: boolean }) {
  const [done, setDone] = useState(false)
  const toast = useUIStore(s => s.showToastMessage)
  const color = onBand ? 'var(--home-band-sub)' : undefined
  return (
    <button type="button" aria-label={`Copy ${what.toLowerCase()}`}
      onClick={async (e) => {
        e.stopPropagation()
        const ok = await copyToClipboard(value)
        toast(ok ? `${what} copied` : `Could not copy ${what.toLowerCase()}`, ok ? 'success' : 'error')
        if (ok) { setDone(true); setTimeout(() => setDone(false), 1500) }
      }}
      className={`mp-hit inline-flex items-center gap-1 min-w-0 text-[12px] ${onBand ? '' : 'text-link'}`}
      style={{ ...(mono ? { fontFamily: 'monospace' } : null), color }}>
      <span className="truncate">{text}</span>
      {done ? <Check data-tick className="size-3 shrink-0 text-success" /> : <Copy className="size-3 shrink-0" style={{ color }} />}
    </button>
  )
}
