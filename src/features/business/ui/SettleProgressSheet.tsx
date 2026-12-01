/**
 * SettleProgressSheet - a settlement (Settle all, or moving one network).
 *
 * Moving one network: the amount and its route, then 4 steps on a line -
 * you approved it, sent from the network (time, fee, transaction link),
 * Circle is confirming, credited to the Arc balance.
 *
 * Settle all: one total with a bar per network, the overall steps (balances
 * checked, sent from N networks, arriving on Arc "1 of 3", complete), and a
 * card per network that opens to its own steps.
 *
 * When it ends: the app's success check, the total added to the Arc
 * balance, the sum per network minus fees, and why a network was left out
 * (its money never left it), with a button to settle it now.
 *
 * A network that left its chain but didn't arrive (failed, or much slower
 * than usual) gets Recover right here: settlement recovery stays on the
 * settlement, it never sends the business to the transfer Recover page.
 */
import React from 'react'
import { X, Loader2, AlertCircle, ArrowRight, ReceiptText, LifeBuoy, Check, Copy, ChevronDown, ExternalLink } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { useUIStore } from '@/store'
import { motion } from 'framer-motion'
import type { SettleProgressRow } from './types'
import { Sheet, ChainLogo, PrimaryBtn, GhostBtn } from './primitives'
import { rowLine, rowProgress, summarize, usd, networkSteps, singleSteps, overallSteps, type Step } from './settleView'

export interface SettleProgressSheetProps {
  open: boolean
  running: boolean
  rows: SettleProgressRow[]
  onClose: () => void
  onRetryFailed: () => void
  onTrack: (id: string) => void
  /** Settlement record: overrides the heading. */
  title?: string
  subtitle?: string
  /** Settlement ID shown under the heading (STL-…). */
  code?: string
  /** The record's own totals, when it has them (the server's sum). */
  totals?: { expected: number; arrived: number; fees: number }
  /** Transfers that landed on Arc (one per network). */
  arcTransfers?: number
  /** Once it has ended: open the settlement's receipt. */
  onReceipt?: () => void
  /** Settle the skipped networks again (their money is still on them). */
  onSettleSkipped?: () => void
  /** Finish a network that left its chain but didn't arrive. */
  onRecover?: (id: string) => void
  /** When the settlement started (its first step). */
  startedAt?: string | null
}

const shortHash = (h: string) => (h.length > 14 ? `${h.slice(0, 6)}…${h.slice(-4)}` : h)

/** Steps on a line: green tick when done, a spinning ring for the current one, grey to come, amber when stuck. */
function Steps({ steps, row, onRecover }: { steps: Step[]; row?: SettleProgressRow; onRecover?: (id: string) => void }) {
  return (
    <ol className="relative">
      {steps.map((st, i) => {
        const last = i === steps.length - 1
        return (
          <li key={st.title + i} className={`relative flex gap-3 ${last ? '' : 'pb-3.5'}`}>
            {!last && <span aria-hidden className={`absolute left-[11px] top-6 bottom-0 w-0.5 ${st.state === 'done' ? 'bg-success' : 'bg-border'}`} />}
            <span aria-hidden className={`relative z-[1] size-6 shrink-0 rounded-full flex items-center justify-center text-[11px] font-extrabold ${
              st.state === 'done' ? 'bg-success text-white' : st.state === 'now' ? 'bg-brand text-white ring-[5px] ring-brand/15'
              : st.state === 'warn' ? 'bg-warning text-white' : 'bg-border/60 text-text-muted'}`}>
              {st.state === 'done' ? <Check className="size-3.5" strokeWidth={3} /> : st.state === 'now' ? <Loader2 className="size-3.5 animate-spin" />
                : st.state === 'warn' ? '!' : i + 1}
            </span>
            <div className="flex-1 min-w-0 pt-0.5">
              <div className="flex items-baseline justify-between gap-2">
                <p className={`text-[14px] ${st.state === 'todo' ? 'font-medium text-text-muted' : st.state === 'warn' ? 'font-semibold text-warning' : 'font-semibold text-text-primary'}`}>{st.title}</p>
                {st.aside && <span className="text-[11.5px] text-text-muted tabular-nums shrink-0">{st.aside}</span>}
              </div>
              {st.sub && <p className="text-[12.5px] text-text-muted mt-0.5">{st.sub}</p>}
              {st.link && (st.link.href
                ? <a href={st.link.href} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-[12px] font-semibold text-brand-text tabular-nums">{shortHash(st.link.hash)} <ExternalLink className="size-3" /></a>
                : <p className="mt-1 text-[12px] font-semibold text-text-secondary tabular-nums">{shortHash(st.link.hash)}</p>)}
              {st.recover && row && onRecover && (
                <div className="mt-2 flex flex-col gap-1.5">
                  <button type="button" onClick={() => onRecover(row.id)} disabled={row.recover?.busy} aria-label={`Recover ${row.label}`}
                    className="self-start inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-brand text-white text-[12.5px] font-semibold disabled:opacity-60">
                    {row.recover?.busy ? <Loader2 className="size-3.5 animate-spin" /> : <LifeBuoy className="size-3.5" />}
                    {row.recover?.busy ? 'Checking…' : 'Recover'}
                  </button>
                  {row.recover?.text && (
                    <p className={`text-[12px] ${row.recover.tone === 'ok' ? 'text-success' : row.recover.tone === 'bad' ? 'text-danger' : 'text-text-secondary'}`}>{row.recover.text}</p>
                  )}
                </div>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

/** A network of Settle all: one line, and its own steps when opened (open by itself when it needs attention). */
function NetworkCard({ row, onRecover }: { row: SettleProgressRow; onRecover?: (id: string) => void }) {
  const attention = row.stage === 'failed' || !!row.stuck
  const [open, setOpen] = React.useState(attention)
  React.useEffect(() => { if (attention) setOpen(true) }, [attention])
  const arrived = row.stage === 'arrived'
  const skipped = row.stage === 'skipped'
  return (
    <div className={`mt-2 rounded-2xl border px-3 py-2.5 ${open && !skipped ? 'border-brand/50 bg-brand/[0.03]' : 'border-border'}`}>
      <button type="button" disabled={skipped} onClick={() => setOpen(o => !o)} aria-expanded={open} aria-label={`${row.label} steps`}
        className="w-full flex items-center gap-2.5 text-left">
        <ChainLogo src={row.logo} label={row.label} size={32} />
        <span className="flex-1 min-w-0">
          <span className="block text-[14.5px] font-semibold text-text-primary">{row.label}</span>
          <span className={`block text-[12px] mt-px ${arrived ? 'text-success' : attention ? 'text-warning' : 'text-text-muted'}`}>
            {arrived && <Check className="inline size-3 -mt-0.5 mr-1" strokeWidth={3} />}{rowLine(row)}
          </span>
        </span>
        <span className="text-right shrink-0">
          <span className="block text-[14.5px] font-semibold tabular-nums text-text-primary">{arrived ? usd(row.arrived ?? row.value ?? 0) : row.amount}</span>
          {skipped && <span className="block text-[11px] text-text-muted">still on {row.label}</span>}
        </span>
        {!skipped && <ChevronDown className={`size-4 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`} />}
      </button>
      {open && !skipped && (
        <div className="mt-3 pt-3 border-t border-dashed border-border">
          <Steps steps={networkSteps(row)} row={row} onRecover={onRecover} />
        </div>
      )}
    </div>
  )
}

/** The settlement ID with a copy button (the business quotes it to support or searches by it). */
function CopyId({ code, onBand }: { code: string; onBand?: boolean }) {
  const [copied, setCopied] = React.useState(false)
  const copy = async () => {
    const ok = await copyToClipboard(code)
    useUIStore.getState().showToastMessage(ok ? 'Settlement ID copied' : 'Could not copy', ok ? 'success' : 'error')
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1500) }
  }
  const Icon = copied ? Check : Copy
  return (
    <button type="button" onClick={() => { void copy() }} aria-label={`Copy settlement ID ${code}`}
      className={`inline-flex items-center justify-center rounded-full ${onBand ? 'size-6 text-white' : 'size-6 text-brand-text bg-brand/10'}`}
      style={onBand ? { background: 'rgba(255,255,255,.18)' } : undefined}>
      <Icon className="size-3.5" />
    </button>
  )
}

function Bar({ rows }: { rows: SettleProgressRow[] }) {
  const moved = rows.filter(r => r.stage !== 'skipped')
  return (
    <div className="flex gap-[3px] h-2 my-3" aria-hidden>
      {moved.map(r => {
        const p = rowProgress(r)
        const bad = r.stage === 'failed' || r.stuck
        return (
          <span key={r.id} className="relative overflow-hidden rounded-full bg-brand/15" style={{ flex: Math.max(r.value ?? 1, 0.01) }}>
            <motion.span className={`absolute inset-y-0 left-0 rounded-full ${p >= 1 ? 'bg-success' : bad ? 'bg-warning' : 'bg-brand'}`}
              initial={{ width: 0 }} animate={{ width: `${bad && p < 0.2 ? 20 : p * 100}%` }} transition={{ duration: 0.5, ease: 'easeOut' }} />
          </span>
        )
      })}
    </div>
  )
}

export function SettleProgressSheet({
  open, running, rows, onClose, onRetryFailed, title, code, totals, arcTransfers,
  onReceipt, onSettleSkipped, onRecover, startedAt,
}: SettleProgressSheetProps) {
  const s = summarize(rows)
  const expected = totals?.expected ?? s.expected
  const arrived = totals?.arrived ?? s.arrived
  const fees = totals?.fees ?? s.fees
  const ended = !running && s.finished
  const skipped = s.groups.skipped
  const attention = s.groups.attention
  // Failed before leaving (nothing to recover): settle again instead.
  const retryable = attention.filter(r => r.stage === 'failed' && !r.leftNetwork)
  const nothing = ended && s.done === 0
  // Moving one network: its own steps instead of the Settle all layout.
  const single = rows.length === 1 && rows[0].stage !== 'skipped' ? rows[0] : null

  return (
    <Sheet open={open} onClose={onClose} height="full">
      {!ended && (
        <div className="flex items-start justify-between px-5 pt-1.5 pb-3 shrink-0">
          <div className="min-w-0">
            <p className="text-base font-semibold text-text-primary">{title ?? 'Moving to your Arc balance'}</p>
            {code && (
              <p className="flex items-center gap-1.5 text-[11px] text-text-muted mt-0.5 font-mono tracking-wide">{code}<CopyId code={code} /></p>
            )}
          </div>
          <button type="button" aria-label="Close settlement" onClick={onClose}
            className="size-9 flex items-center justify-center rounded-xl text-text-muted hover:bg-border/40 transition-colors">
            <X className="size-4.5" />
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-5 pb-4">
        {!ended ? (
          <>
            {single ? (
              <>
                {/* One network: the amount and its route, then its steps */}
                <div className="rounded-[20px] bg-brand/10 p-[18px]">
                  <p className="text-[12.5px] text-text-secondary">Moving to your Arc balance</p>
                  <p className="mt-0.5 text-[32px] leading-tight font-bold tracking-tight tabular-nums text-text-primary">
                    {usd(single.value ?? 0)} <span className="text-[15px] font-semibold text-text-secondary">USDC</span>
                  </p>
                  <div className="flex items-center gap-2.5 mt-3 text-[13px] text-text-secondary">
                    <ChainLogo src={single.logo} label={single.label} size={22} />{single.label}
                    <span aria-hidden className="flex-1 h-0.5 bg-[repeating-linear-gradient(90deg,var(--brand)_0_6px,transparent_6px_11px)]" />
                    <span className="inline-flex items-center justify-center size-[22px] rounded-full bg-brand text-white text-[10px] font-bold">A</span>Arc
                  </div>
                </div>
                <p className="text-[12px] font-bold uppercase tracking-wide text-text-secondary mt-4 mb-2">Steps</p>
                <Steps steps={singleSteps(single, startedAt)} row={single} onRecover={onRecover} />
              </>
            ) : (
              <>
                {/* One total, the bar with a piece per network */}
                <div className="rounded-[20px] bg-brand/10 p-[18px]">
                  <p className="text-[12.5px] text-text-secondary">Arrived so far</p>
                  <p className="mt-0.5 text-[32px] leading-tight font-bold tracking-tight tabular-nums text-text-primary">
                    {usd(arrived)} <span className="text-[15px] font-semibold text-text-secondary">of {usd(expected)}</span>
                  </p>
                  <Bar rows={rows} />
                  <div className="flex justify-between text-[12.5px] text-text-secondary">
                    <span>{s.done} of {s.networks} network{s.networks === 1 ? '' : 's'} done</span>
                    <span>{attention.length ? `${attention.length} need${attention.length === 1 ? 's' : ''} attention` : 'Usually a few minutes'}</span>
                  </div>
                </div>
                <p className="text-[12px] font-bold uppercase tracking-wide text-text-secondary mt-4 mb-2">Steps</p>
                <Steps steps={overallSteps(rows, startedAt, { expected, arrived })} />
                <p className="text-[12px] font-bold uppercase tracking-wide text-text-secondary mt-5 mb-0.5">Networks · tap for steps</p>
                {[...attention, ...s.groups.moving, ...s.groups.arrived, ...skipped].map(r => <NetworkCard key={r.id} row={r} onRecover={onRecover} />)}
              </>
            )}
            <p className="text-[12px] text-text-muted text-center mt-5">You can close this. We'll tell you when it's {single ? 'in' : 'all in'}.</p>
          </>
        ) : (
          <>
            {/* The app's success band: teal gradient, the white check with two
                slow pulses, white text - the same as every success screen. */}
            <style>{`.st-pulse{position:absolute;inset:0;border-radius:50%;background:rgba(255,255,255,.22);animation:stPulse 2.8s cubic-bezier(.2,.6,.3,1) infinite;pointer-events:none}@keyframes stPulse{from{transform:scale(1);opacity:.9}to{transform:scale(1.75);opacity:0}}@media (prefers-reduced-motion: reduce){.st-pulse{animation:none;transform:scale(1.58);opacity:.35}.st-pulse+.st-pulse{display:none}}`}</style>
            <div className={`relative -mx-5 px-5 pt-7 text-center text-white rounded-t-[22px] ${s.groups.arrived.length ? 'pb-[66px]' : 'pb-8 mb-2'}`}
              style={{ background: nothing
                ? 'linear-gradient(180deg, color-mix(in srgb, var(--warning) 75%, #fff) 0%, var(--warning) 58%, color-mix(in srgb, var(--warning) 72%, black) 100%)'
                : 'linear-gradient(180deg, color-mix(in srgb, var(--brand) 70%, #3FD0B8) 0%, var(--brand) 58%, color-mix(in srgb, var(--brand) 72%, black) 100%)' }}>
              <button type="button" aria-label="Close settlement" onClick={onClose}
                className="absolute right-3.5 top-3 size-[38px] rounded-full flex items-center justify-center text-white" style={{ background: 'rgba(255,255,255,.16)' }}>
                <X className="size-4.5" />
              </button>
              <div className="relative mx-auto size-[58px]">
                <span aria-hidden className="st-pulse" /><span aria-hidden className="st-pulse" style={{ animationDelay: '1.4s' }} />
                <motion.div initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.32, ease: [0.32, 0.72, 0, 1] }}
                  className="relative size-[58px] rounded-full bg-white flex items-center justify-center" style={{ boxShadow: '0 0 0 8px rgba(255,255,255,.14)' }}>
                  {nothing ? <AlertCircle className="size-7" style={{ color: 'var(--warning)' }} /> : (
                    <svg viewBox="0 0 24 24" width="50%" height="50%" fill="none" stroke="var(--brand)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
                      <motion.polyline points="20 6 9 17 4 12" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.5, delay: 0.2 }} />
                    </svg>
                  )}
                </motion.div>
              </div>
              <p className="mt-5 text-[21px] font-extrabold tracking-[-0.3px]">{nothing ? 'Nothing was moved' : 'Added to your Arc balance'}</p>
              <p className="mt-1 text-[40px] leading-tight font-extrabold tracking-tight tabular-nums">{nothing ? usd(0) : usd(arrived)}</p>
              {code && (
                <span className="inline-flex items-center gap-2 mt-3 pl-3 pr-1.5 py-1.5 rounded-full text-[12px] font-bold font-mono tracking-wide" style={{ background: 'rgba(0,0,0,.18)' }}>
                  {code}{arcTransfers ? ` · ${arcTransfers} transfer${arcTransfers === 1 ? '' : 's'} on Arc` : ''}
                  <CopyId code={code} onBand />
                </span>
              )}
            </div>

            {/* The sum: each network, the fees, the total - over the band's lower edge, like the receipt card */}
            {s.groups.arrived.length > 0 && (
              <div className="relative -mt-12 rounded-2xl bg-card border border-card-border shadow-[0_6px_20px_rgba(0,0,0,.08)] px-3.5 py-1.5">
                {s.groups.arrived.map(r => (
                  <div key={r.id} className="flex items-center justify-between py-[7px] text-[13.5px]">
                    <span className="flex items-center gap-2 text-text-primary"><ChainLogo src={r.logo} label={r.label} size={20} />{r.label}</span>
                    <span className="tabular-nums text-text-primary">{usd(r.arrived ?? r.value ?? 0)}</span>
                  </div>
                ))}
                {fees > 0 && (
                  <div className="flex justify-between py-[7px] text-[13.5px] text-text-muted"><span>Fees</span><span className="tabular-nums">−{usd(fees)}</span></div>
                )}
                <div className="flex justify-between pt-2.5 pb-[7px] mt-0.5 border-t border-dashed border-border text-[13.5px] font-bold text-text-primary">
                  <span>Total on Arc</span><span className="tabular-nums">{usd(arrived)}</span>
                </div>
              </div>
            )}

            {attention.length > 0 && (
              <>
                <p className="text-[12px] font-bold uppercase tracking-wide text-text-secondary mt-4 mb-0.5">Needs attention · {attention.length}</p>
                {attention.map(r => <NetworkCard key={r.id} row={r} onRecover={onRecover} />)}
              </>
            )}

            {/* Why a network was left out - its money never left it */}
            {skipped.map(r => (
              <div key={r.id} className="mt-3 rounded-2xl bg-warning/10 px-3.5 py-3 text-[12.5px] leading-relaxed text-text-secondary">
                <b className="text-text-primary">{r.label} · {r.amount} not moved.</b> {r.message ?? ''} Your {r.amount} is safe on {r.label}.
              </div>
            ))}
            {nothing && !skipped.length && !attention.length && (
              <p className="text-[12.5px] text-text-muted text-center">Your funds are still on their networks.</p>
            )}
          </>
        )}
      </div>

      <div className="shrink-0 px-5 pb-6 pt-3 border-t border-border flex flex-col gap-2">
        {ended && skipped.length > 0 && onSettleSkipped && (
          <PrimaryBtn onClick={onSettleSkipped}>
            {skipped.length === 1 ? `Settle ${skipped[0].label} now` : `Settle ${skipped.length} networks now`}
          </PrimaryBtn>
        )}
        {!running && retryable.length > 0 && (
          <PrimaryBtn onClick={onRetryFailed}>
            <span className="flex items-center justify-center gap-2">Try {retryable.length === 1 ? retryable[0].label : `${retryable.length} networks`} again <ArrowRight className="size-4" /></span>
          </PrimaryBtn>
        )}
        <div className="flex gap-2">
          {ended && onReceipt && (
            <GhostBtn onClick={onReceipt} className="flex-1">
              <span className="flex items-center justify-center gap-2"><ReceiptText className="size-4" /> Receipt</span>
            </GhostBtn>
          )}
          <GhostBtn onClick={onClose} className="flex-1">{ended ? 'Done' : 'Close'}</GhostBtn>
        </div>
      </div>
    </Sheet>
  )
}
