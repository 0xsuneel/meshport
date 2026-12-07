/**
 * Asking for location the way apps do (7 Dec 2026).
 *
 * 1. MeshPort's own screen first: why it's needed, "Allow" / "Not now".
 * 2. "Allow" opens the phone's own permission pop-up (the browser's, or in the
 *    Play Store app, Android's "Allow MeshPort to access this device's location?").
 * 3. If it was turned off before, a website can't show that pop-up again - only
 *    the person can switch it back on - so the screen says exactly where, with
 *    "Try again". If the phone's Location is off, it says that instead.
 * Already allowed: no screen at all, the location just comes.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, MapPin, ShieldCheck } from 'lucide-react'
import { ActionSheet } from './ActionSheet'
import { getMyLocation, locationDiagnostics, locationHelp, problemOf, type LatLngAcc, type LocationProblem } from '@/lib/myLocation'

type Mode = 'ask' | 'waiting' | LocationProblem
export type AskOptions = { why: string; precise?: boolean; maxAgeMs?: number }

async function permissionState(): Promise<PermissionState | 'unknown'> {
  try { return (await navigator.permissions?.query({ name: 'geolocation' as PermissionName }))?.state ?? 'unknown' } catch { return 'unknown' }
}

/** `ask(...)` resolves with the location, or null if the person chose not to share it. Render `sheet` once. */
export function useLocationAsk() {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<Mode>('ask')
  const [opts, setOpts] = useState<AskOptions>({ why: '' })
  const done = useRef<((v: LatLngAcc | null) => void) | null>(null)

  const finish = (v: LatLngAcc | null) => { setOpen(false); const d = done.current; done.current = null; d?.(v) }
  const tryNow = async (o: AskOptions) => {
    setMode('waiting')
    try { finish(await getMyLocation({ precise: o.precise ?? true, maxAgeMs: o.maxAgeMs ?? 0 })) }
    catch (e) { setMode(problemOf(e)); setOpen(true) }
  }

  const ask = useCallback(async (o: AskOptions): Promise<LatLngAcc | null> => {
    done.current?.(null)
    const p = new Promise<LatLngAcc | null>(res => { done.current = res })
    setOpts(o)
    const st = await permissionState()
    if (st === 'granted') { void tryNow(o) } // like apps: once allowed, no more questions
    else { setMode(st === 'denied' ? 'blocked' : 'ask'); setOpen(true) }
    return p
    // eslint-disable-next-line react-hooks/exhaustive-deps -- tryNow only uses setters
  }, [])
  useEffect(() => () => { done.current?.(null) }, [])

  const sheet = (
    <ActionSheet open={open} onClose={() => finish(null)} id="location-ask" fixed>
      <LocationAskBody mode={mode} why={opts.why} onAllow={() => void tryNow(opts)} onLater={() => finish(null)} />
    </ActionSheet>
  )
  return { ask, sheet, busy: open && mode === 'waiting' }
}

export function LocationAskBody({ mode, why, onAllow, onLater }: { mode: Mode; why: string; onAllow: () => void; onLater: () => void }) {
  const [diag, setDiag] = useState('')
  useEffect(() => { if (mode === 'blocked') locationDiagnostics().then(setDiag).catch(() => {}) }, [mode])
  const asking = mode === 'ask' || mode === 'waiting'
  const help = asking ? null : locationHelp(mode)
  return (
    <div className="px-5 pt-3 pb-6 flex flex-col items-center text-center">
      <span className={`size-16 rounded-full flex items-center justify-center ${asking ? 'bg-[#2f7cf6]/10 text-[#2f7cf6]' : 'bg-warning/15 text-warning'}`}>
        <MapPin className="size-8" strokeWidth={2.2} />
      </span>
      <h2 className="mt-4 text-[19px] font-bold text-text-primary">{asking ? 'Allow MeshPort to use your location?' : help!.title}</h2>
      {asking ? (
        <>
          <p className="mt-2 text-[14px] text-text-secondary">{why}</p>
          <p className="mt-3 inline-flex items-center gap-1.5 text-[12.5px] text-text-muted"><ShieldCheck className="size-4" /> Only used for this. Never shown to anyone else.</p>
          <p className="mt-4 text-[12.5px] text-text-muted">Your phone will ask next - tap <span className="font-semibold text-text-primary">Allow</span> there too.</p>
        </>
      ) : help!.steps.length === 1 ? (
        <p className="mt-2 text-[14px] text-text-secondary">{help!.steps[0]}</p>
      ) : (
        <ol className="mt-3 w-full text-left list-decimal pl-5 text-[13.5px] text-text-secondary space-y-1.5">
          {help!.steps.map(t => <li key={t}>{t}</li>)}
          {mode === 'blocked' && <li>Still not working? Open meshport.xyz in Chrome - some browsers (like Via) don't pass the location on.</li>}
        </ol>
      )}
      <button type="button" onClick={onAllow} disabled={mode === 'waiting'}
        className="mt-6 w-full h-12 rounded-2xl bg-brand text-white text-[15px] font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-70">
        {mode === 'waiting' ? <><Loader2 className="size-5 animate-spin" /> Finding you…</> : asking ? 'Allow' : 'Try again'}
      </button>
      <button type="button" onClick={onLater} className="mt-2 w-full h-11 rounded-2xl text-[14px] font-semibold text-text-secondary">Not now</button>
      {diag && <p className="mt-2 text-[10.5px] text-text-muted/80 font-mono">{diag}</p>}
    </div>
  )
}
