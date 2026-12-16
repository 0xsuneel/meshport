// What a finished move really paid the receiver, asked again until it is
// known - success screens show what arrived, not the figure quoted before
// sending (the same rule as business refunds: the number on screen is the one
// on chain).
import { useEffect, useRef, useState } from 'react'

/** Asks `lookup` until it answers, `live()` turns false, or the tries run out. */
export async function pollUntil<T>(lookup: () => Promise<T | null>, live: () => boolean = () => true, intervalMs = 3000, tries = 40): Promise<T | null> {
  for (let i = 0; i < tries && live(); i++) {
    const found = await lookup().catch(() => null)
    if (found != null) return found
    if (i < tries - 1) await new Promise(r => setTimeout(r, intervalMs))
  }
  return null
}

/** pollUntil for one move (`key`); null until known, or while there is nothing to ask (`key` null). */
export function useArrived<T>(key: string | null, lookup: () => Promise<T | null>): T | null {
  const [found, setFound] = useState<{ key: string; value: T } | null>(null)
  const ask = useRef(lookup)
  useEffect(() => { ask.current = lookup })
  useEffect(() => {
    if (!key) return
    let live = true
    void pollUntil(() => ask.current(), () => live).then(value => { if (live && value != null) setFound({ key, value }) })
    return () => { live = false }
  }, [key])
  return found && found.key === key ? found.value : null
}
