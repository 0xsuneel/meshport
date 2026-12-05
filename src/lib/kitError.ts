// Circle App Kit errors (Swap, Transfer, Bring, Unified Balance), read by
// their category instead of by guessing from the message text.
//
// A KitError carries `type` (BALANCE, LIQUIDITY, INPUT, RPC, NETWORK, ...),
// a numeric `code` and `recoverability`, and is often wrapped by viem /
// ethers or by our own code. kitErrorOf() finds it up to 6 causes deep.
// Duck-typed on purpose: the kit is loaded lazily and two copies of its
// KitError class can exist, so `instanceof` isn't reliable.
//
// Pattern from circlefin/arc-neobank lib/app-kit/core.ts (describeOperationError,
// readCauses, EXPECTED_REFUSALS).

export type KitErrorType =
  | 'INPUT' | 'BALANCE' | 'ONCHAIN' | 'RPC' | 'NETWORK' | 'RATE_LIMIT' | 'SERVICE' | 'LIQUIDITY' | 'UNKNOWN'

export type KitErrorLike = {
  type: KitErrorType
  code: number
  name: string
  message: string
  recoverability?: string
}

const TYPES = new Set<KitErrorType>(['INPUT', 'BALANCE', 'ONCHAIN', 'RPC', 'NETWORK', 'RATE_LIMIT', 'SERVICE', 'LIQUIDITY', 'UNKNOWN'])
const MAX_DEPTH = 6

/** The next error down: `cause`, or the kit's `cause.trace` / `cause.trace.rawError`. */
function causeOf(e: any): unknown {
  const c = e?.cause
  if (c == null) return null
  if (c instanceof Error || typeof c?.message === 'string') return c
  const t = c?.trace
  if (t?.rawError != null) return t.rawError
  if (t instanceof Error || typeof t?.message === 'string') return t
  return null
}

function isKitShaped(e: any): e is KitErrorLike {
  return !!e && typeof e === 'object' && typeof e.code === 'number' && TYPES.has(e.type) && typeof e.message === 'string'
}

/** The first App Kit error in the chain (the error itself or one of its causes), or null. */
export function kitErrorOf(err: unknown): KitErrorLike | null {
  let e: any = err
  for (let i = 0; i <= MAX_DEPTH && e; i++) {
    if (isKitShaped(e)) return e
    e = causeOf(e)
  }
  return null
}

/** The messages of the error's causes, outermost first (not the error's own message). */
export function causeMessages(err: unknown): string[] {
  const out: string[] = []
  let e: any = causeOf(err)
  for (let i = 0; i < MAX_DEPTH && e; i++) {
    const m = String(e?.shortMessage ?? e?.reason ?? e?.message ?? '').trim()
    if (m && !out.includes(m)) out.push(m)
    e = causeOf(e)
  }
  return out
}

const USER_CANCELLED_CODE = 1099 // INPUT_USER_CANCELLED

/** The person backed out (wallet popup closed / rejected). */
export function isUserCancel(err: unknown): boolean {
  let e: any = err
  for (let i = 0; i <= MAX_DEPTH && e; i++) {
    if (e?.name === 'UserRejectedRequestError' || e?.code === 4001 || e?.code === 'ACTION_REJECTED') return true
    if (isKitShaped(e) && e.code === USER_CANCELLED_CODE) return true
    e = causeOf(e)
  }
  return false
}

/**
 * Refusals that are the expected answer, not a bug: not enough balance or
 * liquidity, an invalid amount or route, or the person cancelling. These
 * are shown to the person but not reported to client_errors as crashes.
 */
export function isExpectedRefusal(err: unknown): boolean {
  if (isUserCancel(err)) return true
  const k = kitErrorOf(err)
  return !!k && (k.type === 'BALANCE' || k.type === 'LIQUIDITY' || k.type === 'INPUT')
}
