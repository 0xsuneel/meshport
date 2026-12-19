// Business → Check a QR and Limits & charges (Attendance: staffPayUi.tsx)
// (28 Nov). The credit book is part of Customers (ledgerPanel.tsx, 19 Dec).
import { useEffect, useRef, useState } from 'react'
import { ScanLine, ShieldCheck, ShieldAlert, ImagePlus } from 'lucide-react'
import jsQR from 'jsqr'
import { checkQr, type QrCheck } from '@/lib/qrCheck'
import { nativeQrDetector, detectNative, decodeJsqr, centreSquare } from '@/lib/qrDecode'
import { CROSS_CHAIN_FEE, SWAP_FEE, MERCHANT_FEE } from '@/lib/feePolicy'
import type { Counter } from '@/lib/businessCounters'
import { BusinessScreen, Skeleton } from './ui'

const usd = (n: number) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const card = 'rounded-[20px] bg-card border border-card-border'
function Primary({ children, onClick, busy, disabled, tone }: { children: React.ReactNode; onClick: () => void; busy?: boolean; disabled?: boolean; tone?: 'credit' | 'paid' }) {
  const style = tone === 'credit' ? { background: 'color-mix(in srgb, var(--danger) 14%, transparent)', color: 'var(--danger-text, var(--danger))' }
    : tone === 'paid' ? { background: 'color-mix(in srgb, var(--success, #1d8b6f) 16%, transparent)', color: 'var(--success-text, #1d8b6f)' } : undefined
  return <button type="button" onClick={onClick} disabled={busy || disabled} style={style}
    className={`w-full h-12 rounded-2xl text-[15px] font-bold disabled:opacity-50 active:opacity-90 ${tone ? '' : 'bg-brand text-white'}`}>{busy ? 'Saving…' : children}</button>
}

// ── Check a QR ──────────────────────────────────────────────────────────────
export function CheckQrScreen({ open, onBack, me, counters, storeName, onPrint }: {
  open: boolean; onBack: () => void; me: { username: string; wallet: string | null }; counters: Counter[]; storeName: string
  /** Print your own QR (a replacement sticker). */ onPrint: () => void
}) {
  const [result, setResult] = useState<QrCheck | null>(null)
  const [camError, setCamError] = useState<string | null>(null)
  const video = useRef<HTMLVideoElement>(null)
  const file = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!open || result) return
    let stop = false, stream: MediaStream | null = null, timer = 0
    const canvas = document.createElement('canvas'); const ctx = canvas.getContext('2d', { willReadFrequently: true })
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' } } })
        if (stop) { stream.getTracks().forEach(t => t.stop()); return }
        const v = video.current!; v.srcObject = stream; await v.play().catch(() => {})
        const native = await nativeQrDetector()
        const tick = async () => {
          if (stop) return
          let text: string | null = null
          try {
            if (v.videoWidth) text = native ? await detectNative(native, v) : ctx ? decodeJsqr(ctx, v, v.videoWidth, v.videoHeight, 640, centreSquare(v.videoWidth, v.videoHeight)) : null
          } catch { /* next frame */ }
          if (text) { setResult(checkQr(text, me)); return }
          timer = window.setTimeout(() => void tick(), 180)
        }
        void tick()
      } catch { setCamError("Can't use the camera - allow it in your phone's settings, or upload a photo of the QR.") }
    })()
    return () => { stop = true; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()) }
  }, [open, result]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!open) { setResult(null); setCamError(null) } }, [open])

  const fromPhoto = async (f: File) => {
    const img = await createImageBitmap(f)
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
    const ctx = c.getContext('2d')!; ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height)
    const text = jsQR(d.data, d.width, d.height, { inversionAttempts: 'attemptBoth' })?.data
    setResult(text ? checkQr(text, me) : { verdict: 'unknown', text: 'No QR found in that photo' })
  }
  const counterName = result?.verdict === 'yours' && result.counterId ? counters.find(c => c.id === result.counterId)?.name : null
  return (
    <BusinessScreen open={open} title="Check a QR" onBack={result ? () => setResult(null) : onBack} step={result ? 'result' : ''}
      footer={result ? (result.verdict === 'not_yours'
        ? <div className="grid grid-cols-2 gap-2.5"><button type="button" onClick={() => setResult(null)} className={`${card} h-12 text-[15px] font-bold`}>Scan another</button><Primary onClick={onPrint}>Print my QR</Primary></div>
        : <button type="button" onClick={() => setResult(null)} className={`${card} w-full h-12 text-[15px] font-bold`}>Scan another</button>) : undefined}>
      {!result && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          <p className="text-[13px] text-text-muted px-0.5">Point at the QR at your counter. Someone could cover it with theirs - check it now and then.</p>
          <div className="relative rounded-[22px] overflow-hidden bg-black aspect-square">
            {camError ? <p className="absolute inset-0 flex items-center justify-center text-center px-6 text-[14px] text-white/80">{camError}</p>
              : <video ref={video} playsInline muted className="absolute inset-0 w-full h-full object-cover" />}
            <div className="absolute inset-[18%] rounded-3xl border-[3px] border-white/85 pointer-events-none" />
            <ScanLine className="absolute left-1/2 top-3 -translate-x-1/2 size-6 text-white/80" />
          </div>
          <input ref={file} type="file" accept="image/*" className="hidden" onChange={e => { const f = e.target.files?.[0]; if (f) void fromPhoto(f); e.target.value = '' }} />
          <button type="button" onClick={() => file.current?.click()} className={`${card} h-12 inline-flex items-center justify-center gap-2 text-[14px] font-semibold`}><ImagePlus className="size-4 text-brand-text" /> Upload a photo of the QR</button>
        </div>
      )}
      {result && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          <div className={`${card} px-5 py-7 text-center`}>
            <span className="inline-flex size-[72px] rounded-full items-center justify-center mb-3"
              style={result.verdict === 'yours' ? { background: 'color-mix(in srgb, var(--success, #1d8b6f) 16%, transparent)', color: 'var(--success-text, #1d8b6f)' } : { background: 'color-mix(in srgb, var(--danger) 14%, transparent)', color: 'var(--danger-text, var(--danger))' }}>
              {result.verdict === 'yours' ? <ShieldCheck className="size-9" /> : <ShieldAlert className="size-9" />}
            </span>
            <p className="text-[20px] font-extrabold text-text-primary">{result.verdict === 'yours' ? 'This is your QR' : result.verdict === 'not_yours' ? 'Not your QR' : "Not a payment QR"}</p>
            <p className="text-[14px] text-text-muted mt-1">{result.verdict === 'yours' ? `Payments go to ${storeName}${counterName ? ` · ${counterName}` : ''}` : result.verdict === 'not_yours' ? 'Money paid to this QR goes to someone else' : 'It doesn\'t pay anyone on MeshPort'}</p>
          </div>
          {result.verdict !== 'unknown' && (
            <div className={`${card} divide-y divide-border text-[14px]`}>
              <div className="flex justify-between px-4 py-3"><span className="text-text-muted">Pays</span><b style={result.verdict === 'not_yours' ? { color: 'var(--danger-text, var(--danger))' } : undefined}>{result.verdict === 'yours' ? `${me.username.replace(/\.arc$/i, '')}.arc` : result.pays}</b></div>
              <div className="flex justify-between px-4 py-3"><span className="text-text-muted">Type</span><b>{result.verdict === 'yours' ? { shop: 'Shop QR', counter: 'Counter QR', link: 'Payment link', wallet: 'Your wallet address' }[result.kind] : result.kind === 'wallet' ? 'Plain wallet address' : 'Another MeshPort shop'}</b></div>
              {counterName && <div className="flex justify-between px-4 py-3"><span className="text-text-muted">Counter</span><b>{counterName}</b></div>}
            </div>
          )}
          {result.verdict === 'not_yours' && <p className="text-[13px] text-text-muted px-0.5">Take it down and put your own QR up.</p>}
        </div>
      )}
    </BusinessScreen>
  )
}


// ── Limits & charges ────────────────────────────────────────────────────────
const pct = (bps: number) => `${(bps / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
export function LimitsScreen({ open, onBack, shopLimits, onEditShopLimits, monthCharges, loading = false }: {
  open: boolean; onBack: () => void
  /** The Shop QR limits are still loading (a placeholder, not "Any amount"). */
  loading?: boolean
  shopLimits: { min: number | null; max: number | null }
  onEditShopLimits?: () => void
  /** Payment charges this month (after any returned on refunds), e.g. "$0.42". */
  monthCharges?: string
}) {
  const range = shopLimits.min != null && shopLimits.max != null ? `${usd(shopLimits.min)} – ${usd(shopLimits.max)}`
    : shopLimits.min != null ? `From ${usd(shopLimits.min)}` : shopLimits.max != null ? `Up to ${usd(shopLimits.max)}` : 'Any amount'
  const row = (k: string, v: React.ReactNode) => <div className="flex justify-between gap-4 px-4 py-3 text-[14px]"><span className="text-text-muted">{k}</span><b className="text-right">{v}</b></div>
  return (
    <BusinessScreen open={open} title="Limits & charges" onBack={onBack}>
      <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
        {monthCharges && (
          <div className={`${card} px-4 py-3.5`}>
            <p className="text-[13px] text-text-muted">Payment charges this month</p>
            <p className="text-[22px] font-bold tabular-nums text-text-primary">{monthCharges}</p>
            <p className="text-[12px] text-text-muted">Taken from each payment as it arrives · shown on every payment</p>
          </div>
        )}
        <p className="text-[13px] font-semibold text-text-secondary px-0.5">What MeshPort charges</p>
        <div className={`${card} divide-y divide-border`}>
          {row('Payments you take - Shop QR, Charge, Bill, links', `${pct(MERCHANT_FEE.bps)} · max ${usd(MERCHANT_FEE.capUsd)} · returned if you refund`)}
          {row('Plain transfers to your wallet', 'No fee')}
          {row('Moving money from other networks', `${pct(CROSS_CHAIN_FEE.bps)} · min ${usd(CROSS_CHAIN_FEE.minUsd)}, max ${usd(CROSS_CHAIN_FEE.capUsd)}`)}
          {row('Swap USDC ⇄ EURC', `${pct(SWAP_FEE.bps)} · max ${usd(SWAP_FEE.capUsd)}`)}
          {row('Cash out to your bank', "The partner's fee, shown before you confirm")}
        </div>
        <p className="text-[13px] font-semibold text-text-secondary px-0.5 mt-1">Payment limits</p>
        <div className={`${card} divide-y divide-border`}>
          {row('Largest single payment', '$100,000')}
          {row('Shop QR payments', onEditShopLimits ? <button type="button" onClick={onEditShopLimits} className="text-brand-text font-bold">{loading ? <Skeleton className="h-4 w-24 inline-block" /> : range} · Edit</button> : range)}
          {row('Shop QR orders open at once', '30')}
        </div>
        <p className="text-[12px] text-text-muted px-0.5">Network gas on Arc is paid in USDC and is a fraction of a cent.</p>
      </div>
    </BusinessScreen>
  )
}
