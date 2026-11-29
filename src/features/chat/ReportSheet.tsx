// Report a business (Contact info → Report). Goes to MeshPort's admins
// (chat_report); "Block too" is on by default.
import { useEffect, useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { ActionSheet } from '@/components/ui/ActionSheet'
import { REPORT_REASONS, reportUser, type ReportReason } from '@/lib/privacy'

export function ReportSheet({ open, onClose, onDone, isDesktop, name, otherId }: {
  open: boolean
  onClose: () => void
  /** Sent; `blocked`: they were blocked too. */
  onDone: (blocked: boolean) => void
  isDesktop?: boolean
  name: string
  otherId: string | null
}) {
  const [reason, setReason] = useState<ReportReason | null>(null)
  const [note, setNote] = useState('')
  const [alsoBlock, setAlsoBlock] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { if (open) { setReason(null); setNote(''); setAlsoBlock(true); setError(null) } }, [open])

  const send = async () => {
    if (!reason || !otherId || busy) return
    setBusy(true); setError(null)
    try { await reportUser(otherId, reason, note, alsoBlock); onDone(alsoBlock) }
    catch { setError("Couldn't send the report - try again") }
    finally { setBusy(false) }
  }

  return (
    <ActionSheet open={open} onClose={onClose} isDesktop={isDesktop} fixed zIndex={75}>
      <div className="px-5 pb-5 overflow-y-auto" style={{ paddingBottom: 'calc(var(--safe-bottom) + 20px)' }}>
        <h2 className="text-[18px] font-bold text-text-primary mt-1">Report {name}</h2>
        <p className="text-[13px] text-text-secondary mt-1 mb-4">MeshPort reviews every report. {name} isn't told who reported it.</p>
        <div className="flex flex-col gap-2">
          {REPORT_REASONS.map(r => {
            const on = reason === r.key
            return (
              <button key={r.key} onClick={() => setReason(r.key)}
                className="w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl text-left active:scale-[0.99] transition-transform"
                style={{ background: on ? 'color-mix(in srgb, var(--brand) 10%, transparent)' : 'color-mix(in srgb, var(--text-primary) 4%, transparent)',
                  border: `1px solid ${on ? 'color-mix(in srgb, var(--brand) 40%, transparent)' : 'color-mix(in srgb, var(--text-primary) 8%, transparent)'}` }}>
                <span className="flex-1 text-[15px] font-semibold text-text-primary">{r.label}</span>
                <span className="w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0"
                  style={{ border: on ? 'none' : '1.5px solid var(--border)', background: on ? 'var(--brand)' : 'transparent' }}>
                  {on && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3} />}
                </span>
              </button>
            )
          })}
        </div>
        <textarea value={note} onChange={e => setNote(e.target.value.slice(0, 500))} rows={3}
          placeholder="What happened? (optional)"
          className="w-full mt-3 px-4 py-3 rounded-2xl text-[15px] text-text-primary bg-transparent resize-none outline-none"
          style={{ border: '1px solid var(--border)' }} />
        <button onClick={() => setAlsoBlock(b => !b)} className="w-full flex items-center gap-3 mt-3 py-2 text-left">
          <span className="w-5 h-5 rounded-md flex items-center justify-center flex-shrink-0"
            style={{ border: alsoBlock ? 'none' : '1.5px solid var(--border)', background: alsoBlock ? 'var(--brand)' : 'transparent' }}>
            {alsoBlock && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3} />}
          </span>
          <span className="text-[14px] text-text-primary">Block {name} too</span>
        </button>
        {error && <p className="text-[13px] mt-2" style={{ color: 'var(--danger-text)' }}>{error}</p>}
        <button onClick={() => { void send() }} disabled={!reason || busy}
          className="w-full mt-4 py-3.5 rounded-2xl font-semibold text-white flex items-center justify-center gap-2 active:scale-[.98] transition-transform"
          style={{ background: 'var(--danger)', opacity: !reason || busy ? 0.5 : 1 }}>
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} Send report
        </button>
      </div>
    </ActionSheet>
  )
}
