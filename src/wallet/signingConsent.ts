// src/wallet/signingConsent.ts
//
// The wallet signs only right after the person did something.
//
// Circle's own confirmation screens are off (docs/WALLET.md), so nothing on
// Circle's side stops app code from signing on its own. This gate sits in
// front of every Circle signature (circle.ts sign()) and refuses one unless:
//
//   - the person just tapped or typed in the page (a real, trusted browser
//     event - page code can't fake one): open for TAP_MS, or
//   - they just passed the passcode or Face ID / fingerprint step: open for
//     CONFIRMED_MS, long enough for a cross-chain move that waits on a chain
//     between its signatures.
//
// A flow that keeps signing stays open a little longer after each signature
// (EXTEND_MS), up to MAX_CHAIN_MS after the tap that started it.
//
// Two kinds of signature need no step:
//   - MeshPort's own sign-in and chat-key messages (fixed text, move nothing);
//   - inside backgroundSigning(), the one kind of signature that job names
//     (a contract address, a typed-data domain, an exact message): reviewed
//     jobs that only bring the person's own money back to them (a finished
//     Unified Balance withdrawal, releasing an abandoned P2P trade) or
//     register their own username. Anything else still needs a step.
//
// This guards against MeshPort's own code signing by itself. It is not a
// defence against code injected into the page: only Circle's confirmation
// screen, which runs in Circle's frame, is.

export const TAP_MS = 60_000
export const CONFIRMED_MS = 30 * 60_000
export const EXTEND_MS = 2 * 60_000
export const MAX_CHAIN_MS = 10 * 60_000

export class SigningNotConfirmedError extends Error {
  constructor() {
    super('Tap to confirm this again - nothing was signed.')
    this.name = 'SigningNotConfirmedError'
  }
}

export type SignKind = 'sign-transaction' | 'sign-typed-data' | 'sign-message'
export interface SignRequest { kind: SignKind; payload: { transaction?: unknown; data?: unknown; message?: unknown } }
/** Which signatures a background job may make. */
export type BackgroundMatch = (req: SignRequest) => boolean

let now = () => Date.now()
let openUntil = 0
let chainCap = 0
const background = new Set<BackgroundMatch>()

/** The person tapped or typed (a trusted browser event). */
export function noteUserGesture(): void {
  const t = now()
  if (t + TAP_MS > openUntil) openUntil = t + TAP_MS
  chainCap = Math.max(chainCap, t + MAX_CHAIN_MS)
}

/** The person passed the passcode or biometric step. */
export function noteUserConfirmed(): void {
  const t = now()
  openUntil = Math.max(openUntil, t + CONFIRMED_MS)
  chainCap = Math.max(chainCap, t + CONFIRMED_MS)
}

/** App lock or sign-out: nothing signs until the person acts again. */
export function closeSigning(): void {
  openUntil = 0
  chainCap = 0
}

/**
 * Runs `job` as reviewed background work (see the top of this file): while
 * it runs, signatures that `match` accepts need no step.
 */
export async function backgroundSigning<T>(match: BackgroundMatch, job: () => Promise<T>): Promise<T> {
  const m: BackgroundMatch = req => { try { return match(req) } catch { return false } }
  background.add(m)
  try { return await job() } finally { background.delete(m) }
}

const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '')
const parse = (v: unknown): any => (typeof v === 'string' ? JSON.parse(v) : v)

/** A transaction sent to one of `addresses`. */
export function transactionTo(...addresses: string[]): BackgroundMatch {
  const to = new Set(addresses.filter(Boolean).map(a => a.toLowerCase()))
  return req => req.kind === 'sign-transaction' && to.has(lower(parse(req.payload.transaction)?.to))
}

/** A transaction to `to` with exactly this calldata. */
export function transactionCall(to: string, data: string): BackgroundMatch {
  return req => {
    if (req.kind !== 'sign-transaction') return false
    const tx = parse(req.payload.transaction)
    return lower(tx?.to) === to.toLowerCase() && lower(tx?.data) === data.toLowerCase()
  }
}

/** Typed data for this EIP-712 domain name and primary type. */
export function typedData(domainName: string, primaryType: string): BackgroundMatch {
  return req => {
    if (req.kind !== 'sign-typed-data') return false
    const d = parse(req.payload.data)
    return d?.domain?.name === domainName && d?.primaryType === primaryType
  }
}

/** Exactly this message (hex). */
export function exactMessage(hex: string): BackgroundMatch {
  return req => req.kind === 'sign-message' && lower(req.payload.message) === hex.toLowerCase()
}

const FREE_MESSAGES = ['MeshPort sign-in\n', 'MeshPort chat key\n']

function hexToText(hex: string): string | null {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(hex)) return null
  try {
    const bytes = new Uint8Array((hex.length - 2) / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16)
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch { return null }
}

/** One of MeshPort's own sign-in or chat-key messages (hex-encoded). */
export function isFreeMessage(hex: string): boolean {
  const text = hexToText(hex)
  return !!text && FREE_MESSAGES.some(p => text.startsWith(p))
}

/**
 * Throws SigningNotConfirmedError unless this signature may go ahead.
 * An allowed signature keeps a running flow open a little longer.
 */
export function assertSigningAllowed(kind: SignKind, payload: SignRequest['payload']): void {
  if (kind === 'sign-message' && typeof payload.message === 'string' && isFreeMessage(payload.message)) return
  for (const m of background) if (m({ kind, payload })) return
  const t = now()
  if (t >= openUntil) throw new SigningNotConfirmedError()
  openUntil = Math.max(openUntil, Math.min(t + EXTEND_MS, chainCap))
}

let listening = false
/** Watch for the person's taps and key presses. Called once, when the wallet opens. */
export function listenForGestures(target: Pick<EventTarget, 'addEventListener'> | undefined = typeof window !== 'undefined' ? window : undefined): void {
  if (listening || !target) return
  listening = true
  const onEvent = (e: Event) => { if (e.isTrusted) noteUserGesture() }
  for (const type of ['pointerup', 'touchend', 'keydown', 'click']) {
    target.addEventListener(type, onEvent, { capture: true, passive: true } as AddEventListenerOptions)
  }
}

export const __test = {
  setNow(fn: () => number) { now = fn },
  reset() { openUntil = 0; chainCap = 0; background.clear(); now = () => Date.now(); listening = false },
}
