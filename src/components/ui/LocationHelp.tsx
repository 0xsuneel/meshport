import { locationHelp, type LocationProblem } from '@/lib/myLocation'

/** Why "Use my location" didn't work and the steps to fix it. */
export function LocationHelp({ kind, className = '', alt = 'Or search below, or tap the map.' }: { kind: LocationProblem; className?: string; alt?: string }) {
  const h = locationHelp(kind)
  return (
    <div role="alert" className={`rounded-xl border border-warning/40 bg-warning/10 px-3 py-2.5 ${className}`}>
      <p className="text-[12.5px] font-semibold text-text-primary">{h.title}</p>
      {h.steps.length > 1
        ? <ol className="mt-1 list-decimal pl-4 text-[12px] text-text-secondary space-y-0.5">{h.steps.map(t => <li key={t}>{t}</li>)}</ol>
        : <p className="mt-0.5 text-[12px] text-text-secondary">{h.steps[0]}</p>}
      {kind !== 'unsupported' && alt && <p className="mt-1 text-[11.5px] text-text-muted">{alt}</p>}
    </div>
  )
}
