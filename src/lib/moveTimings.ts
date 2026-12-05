// lib/moveTimings.ts
//
// How long each step of one Transfer, Bring or Swap took on this device -
// passcode, wallet open, quote, signature, send, attestation, mint / arrival -
// saved once per move to Supabase (move_timings), so a slow move shows which
// step was slow instead of only its total. Never blocks or fails a move: every
// write is fire-and-forget, and a missing table / offline device just drops it.
//
//   const t = startMoveTimer('transfer', { route: 'cctp', chain: 'Ethereum_Sepolia', token: 'USDC' })
//   t.mark('passcode') ... t.mark('burn') ...
//   t.finish({ ok: true, txHash })
//
// steps: { name: ms since start }, in the order reached; a step reached twice
// keeps its first time.

export type MoveKind = 'transfer' | 'bring' | 'swap'

export interface MoveTimer {
  /** Time `step` (ms since start) the first time it's reached. */
  mark(step: string): void
  /** Save it (once). Later calls do nothing. */
  finish(p: { ok: boolean; error?: string; txHash?: string; /** true when the move itself ended (its own success or error), not the screen closing */ outcome?: boolean }): void
  readonly finished: boolean
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

/** Pure: the row a finished timer saves (tested on its own). */
export function timingRow(p: {
  kind: MoveKind; wallet: string; route?: string; chain?: string; token?: string
  steps: Record<string, number>; totalMs: number; ok: boolean; error?: string; txHash?: string; version?: string
}) {
  return {
    wallet_address: p.wallet.toLowerCase(),
    kind: p.kind,
    route: p.route ?? null,
    chain: p.chain ?? null,
    token: p.token ?? 'USDC',
    tx_hash: p.txHash ?? null,
    ok: p.ok,
    error: p.error ? p.error.slice(0, 400) : null, // the message, then ' | ' and the underlying error when there is one
    total_ms: Math.round(p.totalMs),
    steps: Object.fromEntries(Object.entries(p.steps).map(([k, v]) => [k, Math.round(v)])),
    app_version: p.version ?? null,
  }
}

/**
 * A move that ended (unfinished) long after its last step: the screen was left
 * open - a cctpx transfer reached "approve" at 2.9 s and was saved 4.4 days
 * later as total_ms 382,715,766 (and one at 229,691,300) when the tab finally
 * closed. The wait is not the move's time: the total stops at the last step,
 * the wait is kept as `left_open_ms`, and the error says so. A move that ends
 * with a real outcome (success or an error from the move) keeps its total.
 */
export const LEFT_OPEN_MS = 15 * 60_000
export function settleLeftOpen(p: { steps: Record<string, number>; totalMs: number; ok: boolean; error?: string; outcome: boolean }):
  { steps: Record<string, number>; totalMs: number; error?: string } {
  if (p.ok || p.outcome) return { steps: p.steps, totalMs: p.totalMs, error: p.error }
  const last = Math.max(0, ...Object.values(p.steps))
  const idle = p.totalMs - last
  if (idle <= LEFT_OPEN_MS) return { steps: p.steps, totalMs: p.totalMs, error: p.error }
  const h = idle / 3_600_000
  const left = h >= 1 ? `${h.toFixed(1)} h` : `${Math.round(idle / 60_000)} min`
  return { steps: { ...p.steps, left_open_ms: idle }, totalMs: last, error: `${p.error ?? 'unfinished'} (screen left open ${left} after the last step)` }
}

export function startMoveTimer(kind: MoveKind, info: { route?: string; chain?: string; token?: string } = {}): MoveTimer {
  const t0 = now()
  const steps: Record<string, number> = {}
  let done = false
  return {
    get finished() { return done },
    mark(step) {
      if (done || step in steps) return
      steps[step] = now() - t0
    },
    finish({ ok, error: rawError, txHash, outcome = true }) {
      if (done) return
      done = true
      const settled = settleLeftOpen({ steps, totalMs: now() - t0, ok, error: rawError, outcome })
      const totalMs = settled.totalMs
      const error = settled.error
      Object.assign(steps, settled.steps)
      void (async () => {
        try {
          const [{ useAuthStore }, { supabase }] = await Promise.all([import('@/store'), import('./supabase')])
          const wallet = useAuthStore.getState().walletAddress
          if (!wallet) return
          // Which build ran it: a phone on a weak connection can open the
          // stored older copy (sw.ts), so a failure is tied to its code.
          const version = (typeof __MP_BUILD__ === 'string' && __MP_BUILD__) || (import.meta.env.VITE_APP_VERSION as string | undefined) || undefined
          await supabase.from('move_timings').insert(timingRow({ kind, wallet, ...info, steps, totalMs, ok, error, txHash, version }))
        } catch { /* timings are best-effort */ }
      })()
    },
  }
}

/** `closed`: the move had already stopped without an outcome - saved as a closed screen. */
export type MoveOutcome = { ok: boolean; error?: string; txHash?: string; mark?: string; closed?: boolean }

/**
 * The screen closed while its move was still running (5 Dec 2026): a Transfer
 * keeps going after the screen goes, and a Bring is finished by Circle /
 * MeshPort's server. Saving "screen closed" at once counted moves that went
 * through as failures. Instead, `check` is asked every `everyMs` for the
 * move's real outcome (null: not yet), up to `maxWaitMs`. If the app itself
 * goes away first (the tab closes) or the wait runs out, `closedError` is
 * saved as before - as a closed screen, not a move failure.
 */
export function finishWhenSettled(
  timer: MoveTimer | null | undefined,
  check: () => MoveOutcome | null | Promise<MoveOutcome | null>,
  opts: { closedError: string; maxWaitMs?: number; everyMs?: number },
): void {
  if (!timer || timer.finished) return
  const t = timer
  const startedAt = Date.now()
  const maxWait = opts.maxWaitMs ?? 20 * 60_000
  let busy = false
  const closed = () => end({ ok: false, error: opts.closedError }, false)
  function end(o: MoveOutcome, outcome = true) {
    if (iv) clearInterval(iv)
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', closed)
    if (t.finished) return
    if (o.mark) t.mark(o.mark)
    t.finish({ ok: o.ok, error: o.error, txHash: o.txHash, outcome })
  }
  const tick = async () => {
    if (busy || t.finished) return
    if (Date.now() - startedAt > maxWait) { closed(); return }
    busy = true
    try {
      const o = await check()
      if (o) end(o, !o.closed)
    } catch { /* try again next tick */ } finally { busy = false }
  }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', closed)
  // Set before anything can call end(): tick() and pagehide only run later.
  const iv = setInterval(() => { void tick() }, opts.everyMs ?? 2_000)
  void tick()
}
