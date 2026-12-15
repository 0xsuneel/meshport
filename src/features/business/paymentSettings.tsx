// Business → Payment settings (15 Dec 2026). One switch for now: whether a
// customer paying from another network may send it straight into the
// business's Arc balance through Circle (the "Into Arc balance" choice on the
// pay page). Off: customers only pay on their own network, and the business
// settles it to Arc as before.
import { BusinessScreen } from './ui/BusinessScreen'
import { AlertSwitch } from './ui/VoiceSheet'
import { Skeleton } from '@/components/ui/Skeleton'

const card = 'rounded-[20px] bg-card border border-card-border'

export function PaymentSettingsScreen({ open, onBack, directToArc, onDirectToArc, loading = false, saving = false }: {
  open: boolean; onBack: () => void
  /** Customers on other networks may pay straight into the Arc balance. */
  directToArc: boolean
  onDirectToArc: (on: boolean) => void
  loading?: boolean
  saving?: boolean
}) {
  return (
    <BusinessScreen open={open} title="Payment settings" onBack={onBack}>
      <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
        <p className="text-[13px] font-semibold text-text-secondary px-0.5">Payments from other networks</p>
        <div className={card}>
          <div className="flex items-center gap-3 px-4 py-3.5">
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-semibold text-text-primary">Receive straight on Arc</p>
              <p className="text-[13px] text-text-muted mt-0.5 leading-snug">
                Customers paying from Base, Ethereum and other networks can send it straight into your Arc balance. Nothing to settle later.
              </p>
            </div>
            {loading ? <Skeleton className="h-7 w-12 rounded-full" />
              : <AlertSwitch on={directToArc} label="Receive straight on Arc" disabled={saving} onClick={() => onDirectToArc(!directToArc)} />}
          </div>
          <div className="border-t border-border px-4 py-3 text-[13px] text-text-muted leading-snug">
            {directToArc
              ? <>Customers choose <b className="text-text-secondary">Into Arc balance</b> when they pay. They pay Circle&apos;s small fee (about $0.02); you get the full amount.</>
              : <>Off: customers pay on their own network, and the money waits there until it&apos;s settled to Arc.</>}
          </div>
        </div>
        <p className="text-[12px] text-text-muted px-0.5">Payments on Arc itself always arrive straight in your Arc balance.</p>
      </div>
    </BusinessScreen>
  )
}
