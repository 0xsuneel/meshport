// src/wallet/circle.ts
//
// Circle user-controlled wallet, signed in with Google. Loaded only when a
// wallet has to be opened or a sign-in finished (the Circle SDK is ~50 kB).
//
// HOW SIGNING WORKS
//   The key is split between the user's device and Circle (2-of-2 MPC);
//   neither MeshPort nor Circle can sign alone. For each signature MeshPort's
//   server asks Circle for a "challenge" (api/_lib/circleUser.ts), and this
//   browser completes it with the user's session (userToken +
//   encryptionKey, which only this device holds).
//
// ONE CONFIRMATION
//   Circle's own confirmation screens are turned off in the Circle console
//   (Configurator → Wallet Security Settings → Confirmation UIs), and Google
//   sign-in has no Circle PIN. So a challenge completes without any Circle
//   screen, and the person confirms each payment once: MeshPort's own
//   passcode or biometric step, which every money move already asks for.
//   A swap's approve + swap, or a settlement across several chains, signs
//   several times behind that single confirmation. (If the console setting
//   is left on, Circle shows its screen for each signature - it still works.)
//
//   With Circle's screens off, nothing on Circle's side stops app code from
//   signing by itself, so every signature first passes signingConsent.ts:
//   it needs a real tap, or the passcode / biometric step, just before.
//
// SAFETY CHECKS
//   Each signature is checked here before use: a signed transaction must be
//   exactly the one asked for, signed by this wallet; a message or typed-data
//   signature must recover to this wallet. Anything else is refused.

import {
  getTypesForEIP712Domain, parseTransaction, recoverMessageAddress, recoverTransactionAddress,
  recoverTypedDataAddress, serializeTypedData, stringToHex, toHex, type Hex,
} from 'viem'
import { toAccount } from 'viem/accounts'
import type { W3SSdk } from '@circle-fin/w3s-pw-web-sdk'
import type { WalletAccount } from './account'
import { assertSigningAllowed, listenForGestures, type SignKind } from './signingConsent'
import {
  loadCircleSession, saveCircleSession, loadDeviceLogin, saveDeviceLogin, sessionExpired, isGoogleReturn,
  RENEW_AFTER_MS, SESSION_LIFETIME_MS, type CircleSession, type CircleDeviceLogin,
} from './circleSession'

const WALLET_CHAIN = 'EVM-TESTNET'
const SOLANA_WALLET_CHAIN = 'SOL-DEVNET'
const API = '/api/circle-wallet'

export class CircleSessionExpiredError extends Error {
  constructor() { super('Your Google sign-in has ended. Sign in with Google again to pay and sign.'); this.name = 'CircleSessionExpiredError' }
}

// ── Server calls ────────────────────────────────────────────────────────────
async function api<T = any>(body: Record<string, unknown>): Promise<T> {
  const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) {
    if (j?.code === 155104 || r.status === 401) throw new CircleSessionExpiredError()
    throw new Error(j?.error || `Couldn’t reach Circle (${r.status}) - try again.`)
  }
  return j as T
}

// ── The SDK (one per page) ──────────────────────────────────────────────────
type LoginResult = { userToken: string; encryptionKey: string; refreshToken?: string }
let loginWaiter: { resolve: (r: LoginResult) => void; reject: (e: Error) => void } | null = null
let sdkPromise: Promise<W3SSdk> | null = null
/** True once Circle's session is open (so a signature doesn't wait for it). */
let sdkReady = false

/** Where Google sends the person back (register it as a redirect URI in Google Cloud). */
export function googleRedirectUri(): string {
  return `${location.origin}/auth/google`
}

function sdkConfigs(login: CircleDeviceLogin | null) {
  return {
    appSettings: { appId: String(import.meta.env.VITE_CIRCLE_APP_ID || '') },
    loginConfigs: {
      deviceToken: login?.deviceToken ?? '',
      deviceEncryptionKey: login?.deviceEncryptionKey ?? '',
      google: { clientId: String(import.meta.env.VITE_GOOGLE_CLIENT_ID || ''), redirectUri: googleRedirectUri(), selectAccountPrompt: true },
    },
  }
}

function onLoginComplete(error: any, result: any) {
  const w = loginWaiter
  loginWaiter = null
  if (!w) return
  if (error || !result?.userToken || !result?.encryptionKey) w.reject(new Error(error?.message || 'Google sign-in didn’t finish - try again.'))
  else w.resolve({ userToken: result.userToken, encryptionKey: result.encryptionKey, refreshToken: result.refreshToken })
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms)
    p.then(v => { clearTimeout(t); resolve(v) }, e => { clearTimeout(t); reject(e) })
  })
}

// The SDK drives one hidden frame: a device-id request started while it checks
// Google's answer would replace that check, so the two never overlap.
let basePromise: Promise<W3SSdk> | null = null
function sdkBase(): Promise<W3SSdk> {
  basePromise ??= import('@circle-fin/w3s-pw-web-sdk')
    .then(({ W3SSdk }) => new W3SSdk(sdkConfigs(loadDeviceLogin()) as any, onLoginComplete))
    .catch(e => { basePromise = null; throw e })
  return basePromise
}

/** The SDK with its Circle session open (challenges fail silently without it). */
function sdk(): Promise<W3SSdk> {
  sdkPromise ??= sdkBase()
    .then(async s => {
      await withTimeout(s.getDeviceId(), 20_000, 'Couldn’t reach Circle - check your connection and try again.')
      sdkReady = true
      return s
    })
    .catch(e => { sdkPromise = null; sdkReady = false; throw e })
  return sdkPromise
}

// Challenges run one at a time: the SDK reports to one callback.
let queue: Promise<unknown> = Promise.resolve()
function runChallenge(auth: { userToken: string; encryptionKey: string }, challengeId: string): Promise<any> {
  const run = queue.catch(() => {}).then(async () => {
    const s = await sdk()
    s.setAuthentication({ userToken: auth.userToken, encryptionKey: auth.encryptionKey })
    return new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Circle didn’t answer in time - try again.')), 120_000)
      s.execute(challengeId, (error: any, result: any) => {
        clearTimeout(t)
        if (error) {
          if (error.code === 155104) reject(new CircleSessionExpiredError())
          else reject(new Error(error.message || 'Circle couldn’t sign - try again.'))
        } else resolve(result)
      })
    })
  })
  queue = run.catch(() => {})
  return run
}

// ── Google sign-in ──────────────────────────────────────────────────────────
/** Sends the person to Google. The page leaves; finishGoogleLogin runs when it comes back. */
// Everything Google sign-in needs before it can leave the page: Circle's SDK,
// this device's id and a device token. Started when the sign-in screen opens
// (prepareGoogleLogin), so tapping Continue with Google only has to leave -
// it took several seconds when all of it ran after the tap (9 Dec).
const PREPARED_FOR_MS = 5 * 60_000
let prepared: { at: number; p: Promise<CircleDeviceLogin> } | null = null
function deviceLogin(): Promise<CircleDeviceLogin> {
  if (prepared && Date.now() - prepared.at < PREPARED_FOR_MS) return prepared.p
  const p = (async () => {
    const s = await sdk()
    const deviceId = await s.getDeviceId()
    const { deviceToken, deviceEncryptionKey } = await api<{ deviceToken: string; deviceEncryptionKey: string }>({ action: 'device-token', deviceId })
    return { deviceId, deviceToken, deviceEncryptionKey, startedAt: Date.now() }
  })()
  prepared = { at: Date.now(), p }
  p.catch(() => { if (prepared?.p === p) prepared = null })
  return p
}

/** Get Google sign-in ready while the sign-in screen is open. Never throws. */
export function prepareGoogleLogin(): void {
  if (loginWaiter || isGoogleReturn()) return
  void deviceLogin().catch(() => {})
}

export async function startGoogleLogin(): Promise<void> {
  const s = await sdk()
  const login: CircleDeviceLogin = { ...(await deviceLogin()), startedAt: Date.now() }
  // Each prepared login is used once.
  prepared = null
  saveDeviceLogin(login)
  s.updateConfigs(sdkConfigs(login) as any, onLoginComplete)
  await s.performLogin('Google' as any)
}

/** Waits between the wallet checks after the first (which has none), then the last one repeats. */
const WALLET_POLL_WAITS_MS = [500, 1000, 1500]

interface CircleWallet { id: string; address: string; blockchain: string }

/** The wallet this account signs with: created on the first sign-in. */
async function setUpWallet(auth: { userToken: string; encryptionKey: string }): Promise<{ address: string; walletId: string }> {
  for (let round = 0; round < 3; round++) {
    const r = await api<{ wallets: CircleWallet[]; challengeId?: string | null }>({ action: 'setup', userToken: auth.userToken })
    const ready = r.wallets.find(w => w.blockchain === WALLET_CHAIN)
    if (ready) return { address: ready.address.toLowerCase(), walletId: ready.id }
    if (r.challengeId) await runChallenge(auth, r.challengeId)
    // Circle creates the wallet a moment after the challenge: look straight
    // away, then wait a little longer between each look.
    for (let i = 0; i < 15; i++) {
      if (i > 0) await new Promise(res => setTimeout(res, WALLET_POLL_WAITS_MS[Math.min(i - 1, WALLET_POLL_WAITS_MS.length - 1)]))
      const { wallets } = await api<{ wallets: CircleWallet[] }>({ action: 'wallets', userToken: auth.userToken })
      const w = wallets.find(x => x.blockchain === WALLET_CHAIN)
      if (w) return { address: w.address.toLowerCase(), walletId: w.id }
      if (wallets.length > 0) break // another chain first: setup adds this one
    }
  }
  throw new Error('Circle didn’t finish creating your wallet - try signing in again.')
}

/**
 * Finishes the Google sign-in on the page Google sent the person back to:
 * the Circle session, the wallet (created the first time), saved on this device.
 */
export async function finishGoogleLogin(): Promise<{ address: string; account: WalletAccount }> {
  const login = loadDeviceLogin()
  if (!login) throw new Error('This sign-in has expired - tap Continue with Google again.')
  const result = new Promise<LoginResult>((resolve, reject) => { loginWaiter = { resolve, reject } })
  // Making the SDK reads Google's answer from the address bar and checks it with
  // Circle; nothing else may use the SDK's frame until that check answers.
  await sdkBase()
  const r = await withTimeout(result, 45_000, 'Google sign-in didn’t finish - try again.')
  saveDeviceLogin(null)
  const wallet = await setUpWallet(r)
  const session: CircleSession = {
    deviceId: login.deviceId, userToken: r.userToken, encryptionKey: r.encryptionKey,
    refreshToken: r.refreshToken ?? null, issuedAt: Date.now(), ...wallet,
  }
  saveCircleSession(session)
  void connectCircleSolana(session.address)
  return { address: session.address, account: circleAccount(session.address) }
}

// ── The session, kept fresh ─────────────────────────────────────────────────
// A session past RENEW_AFTER_MS is renewed in the background: signing doesn't
// wait for it. Circle may stop accepting the old userToken once a new one is
// issued, so:
//   - a signature that starts just after a renewal began (under 2 s) waits for
//     it and uses the new session;
//   - one that fails with "session ended" (155104) because a renewal finished
//     meanwhile is asked for again, once, with the new session.
let renewing: { p: Promise<CircleSession>; at: number } | null = null
/** How many renewals have finished (a signature compares it before and after). */
let renewals = 0
/** Within this long of the end, signing waits for the renewal. */
const AWAIT_RENEW_WITHIN_MS = 3600_000
/** A renewal that began this recently is waited for by a signature that arrives meanwhile. */
const JOIN_RENEW_WITHIN_MS = 2000

async function freshSession(address: string): Promise<CircleSession> {
  const s = loadCircleSession()
  if (!s || s.address !== address.toLowerCase()) throw new CircleSessionExpiredError()
  if (sessionExpired(s)) throw new CircleSessionExpiredError()
  const age = Date.now() - s.issuedAt
  if (age < RENEW_AFTER_MS || !s.refreshToken) return s
  const joining = renewing !== null // another signature already started it
  if (!renewing) {
    const p = api<{ userToken: string; encryptionKey: string | null; refreshToken: string }>(
      { action: 'refresh', userToken: s.userToken, refreshToken: s.refreshToken, deviceId: s.deviceId },
    ).then(r => {
      const next: CircleSession = { ...s, userToken: r.userToken, encryptionKey: r.encryptionKey || s.encryptionKey, refreshToken: r.refreshToken, issuedAt: Date.now() }
      saveCircleSession(next)
      renewals++
      return next
    }).catch(() => s) // still valid for now; renewal is tried again next time
      .finally(() => { renewing = null })
    renewing = { p, at: Date.now() }
  }
  // The last hour waits for the new session, so it can't end under the signature.
  if (SESSION_LIFETIME_MS - age <= AWAIT_RENEW_WITHIN_MS) return renewing!.p
  // Otherwise: sign now with this session (renewing in the background), unless a
  // renewal began moments ago - then use its new session.
  if (joining && Date.now() - renewing!.at < JOIN_RENEW_WITHIN_MS) return renewing!.p
  return s
}

async function sign(address: string, action: SignKind, payload: Record<string, unknown>): Promise<any> {
  // Refused (nothing asked of Circle) unless the person just acted. Once per
  // user action: a retry below doesn't ask again.
  assertSigningAllowed(action, payload)
  try {
    const t0 = performance.now()
    const wasWarm = sdkReady
    const renewalsBefore = renewals
    const s = await freshSession(address)
    const t1 = performance.now()
    // Open Circle's session while the server asks for the challenge, not after.
    void sdk().catch(() => {})
    // One try: a new challenge for this payload, then the browser runs it.
    const attempt = async (session: CircleSession) => {
      const { challengeId } = await api<{ challengeId: string | null }>({ action, userToken: session.userToken, walletId: session.walletId, ...payload })
      if (!challengeId) throw new Error('Circle didn’t start the signature - try again.')
      const t2 = performance.now()
      const out = await runChallenge(session, challengeId)
      return { out, ask: t2 - t1, circle: performance.now() - t2 }
    }
    let done: { out: any; ask: number; circle: number }
    try {
      done = await attempt(s)
    } catch (e) {
      // Only "session ended", only if a renewal finished meanwhile (the old
      // token may be what Circle just refused), only with a different token,
      // and only once. A signature that completed is never asked for again.
      const again = e instanceof CircleSessionExpiredError && renewals > renewalsBefore ? loadCircleSession() : null
      if (!again || again.address !== address.toLowerCase() || sessionExpired(again) || again.userToken === s.userToken) throw e
      done = await attempt(again)
    }
    // Where a slow signature's time went (lib/perfTrace, the payment's line).
    if (action === 'sign-transaction') {
      void import('@/lib/perfTrace').then(m => m.noteSignParts({ session: t1 - t0, ask: done.ask, circle: done.circle, ...(lastPingMs == null ? {} : { ping: lastPingMs }), warm: wasWarm })).catch(() => {})
    }
    return done.out
  } catch (e) {
    // The Google sign-in ended: the bar at the top offers signing in again.
    if (e instanceof CircleSessionExpiredError) void noteSessionEnded(address)
    throw e
  }
}

async function noteSessionEnded(address: string) {
  try {
    const { useAuthStore, useUIStore } = await import('@/store')
    const s = useAuthStore.getState()
    if (s.walletAddress?.toLowerCase() !== address.toLowerCase()) return
    s.setWallet(s.walletAddress, null)
    useUIStore.getState().setWalletRecoveryNeeded(true)
  } catch { /* store not loaded */ }
}

// ── Transactions in Circle's shape ──────────────────────────────────────────
/** The JSON transaction Circle signs (EIP-1559 fees; a legacy gasPrice is sent as both). */
export function circleTxObject(tx: any): Record<string, unknown> {
  const maxFee = tx.maxFeePerGas ?? tx.gasPrice
  const tip = tx.maxPriorityFeePerGas ?? tx.gasPrice ?? maxFee
  if (tx.chainId == null || tx.nonce == null || tx.gas == null || maxFee == null) throw new Error('This transaction is missing its chain, nonce, gas or fee')
  return {
    nonce: Number(tx.nonce),
    ...(tx.to ? { to: tx.to } : {}),
    value: BigInt(tx.value ?? 0n).toString(),
    data: tx.data ?? '0x',
    gas: BigInt(tx.gas).toString(),
    maxFeePerGas: BigInt(maxFee).toString(),
    maxPriorityFeePerGas: BigInt(tip).toString(),
    chainId: Number(tx.chainId),
  }
}

/** The signed transaction is exactly what was asked for, signed by `address` - or throws. */
export async function checkSigned(signed: Hex, asked: Record<string, any>, address: string): Promise<void> {
  const p: any = parseTransaction(signed)
  const from = (await recoverTransactionAddress({ serializedTransaction: signed as any })).toLowerCase()
  const same = (a: unknown, b: unknown) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()
  const ok = from === address.toLowerCase()
    && Number(p.chainId) === Number(asked.chainId)
    && Number(p.nonce) === Number(asked.nonce)
    && same(p.to, asked.to)
    && BigInt(p.value ?? 0n) === BigInt(asked.value)
    && same(p.data ?? '0x', asked.data ?? '0x')
    && BigInt(p.gas) === BigInt(asked.gas)
    && BigInt(p.maxFeePerGas ?? p.gasPrice) === BigInt(asked.maxFeePerGas)
  if (!ok) throw new Error('Circle returned a transaction that doesn’t match - nothing was sent.')
}

const jsonSafe = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x))

/** The Circle wallet at `address` as the app's WalletAccount. */
export function circleAccount(address: string): WalletAccount {
  listenForGestures()
  const addr = address.toLowerCase() as Hex
  const account = toAccount({
    address: addr,
    async signMessage({ message }) {
      const hex: Hex = typeof message === 'string' ? stringToHex(message)
        : typeof message.raw === 'string' ? message.raw : toHex(message.raw)
      const r = await sign(addr, 'sign-message', { message: hex })
      const signature = r?.data?.signature as Hex | undefined
      if (!signature) throw new Error('Circle returned no signature')
      const by = await recoverMessageAddress({ message: { raw: hex }, signature })
      if (by.toLowerCase() !== addr) throw new Error('Circle signed with a different wallet - refused.')
      return signature
    },
    async signTypedData(td: any) {
      const { EIP712Domain: _drop, ...types } = td.types ?? {}
      const full = { domain: td.domain ?? {}, message: td.message, primaryType: td.primaryType, types: { EIP712Domain: getTypesForEIP712Domain({ domain: td.domain ?? {} }), ...types } }
      const r = await sign(addr, 'sign-typed-data', { data: serializeTypedData(full as any) })
      const signature = r?.data?.signature as Hex | undefined
      if (!signature) throw new Error('Circle returned no signature')
      const by = await recoverTypedDataAddress({ ...td, signature } as any)
      if (by.toLowerCase() !== addr) throw new Error('Circle signed with a different wallet - refused.')
      return signature
    },
    async signTransaction(tx: any) {
      const asked = circleTxObject(tx)
      const r = await sign(addr, 'sign-transaction', { transaction: jsonSafe(asked) })
      const signed = String(r?.data?.signedTransaction ?? '') as Hex
      if (!/^0x[0-9a-fA-F]+$/.test(signed)) throw new Error('Circle returned no signed transaction')
      await checkSigned(signed, asked, addr)
      return signed
    },
  })
  return Object.assign(account, { meshportWallet: true as const, circleWallet: true as const }) as WalletAccount
}

/** This device's saved Circle wallet for `address`, or null (sign in with Google again). */
export function openCircleWallet(address: string): WalletAccount | null {
  const s = loadCircleSession()
  if (!s || s.address !== address.toLowerCase() || sessionExpired(s)) return null
  warmCircle()
  warmCircleSigning() // wakes /api/circle-wallet too (once per 30 s)
  void connectCircleSolana(s.address)
  return circleAccount(s.address)
}

// ── The Solana wallet (docs/SOLANA.md) ──────────────────────────────────────
// A second Circle wallet on SOL-DEVNET (its own address), created once and
// kept with the session. Handed to wallet/solana.ts, which turns on every
// Solana screen (Transfer to Solana, Bring from Solana, Solana receive, pay
// links). Signing goes through sign() like any other: the signing gate, then
// a Circle challenge. Circle signs a copy with no signatures on it and only
// its checked signature is put into the transaction (solanaWire.ts).
let solanaConnecting: Promise<void> | null = null
/** Hand this account's Circle Solana wallet to the app, creating it the first time. Never throws. */
export function connectCircleSolana(address: string): Promise<void> {
  if (!solanaConnecting) {
    const steps = { at: 'start' }
    const started = performance.now()
    const log = (ok: boolean, error?: string) => void import('@/lib/walletEvents')
      .then(m => m.logWalletEvent({ event: 'solana', ok, ms: performance.now() - started, detail: steps.at, ...(error ? { error: error.slice(0, 300) } : {}) }))
      .catch(() => {})
    solanaConnecting = connectSolana(address.toLowerCase(), steps)
      .then(connected => { if (steps.at !== 'kept') log(connected) })
      .catch(e => { log(false, e instanceof Error ? e.message : String(e)) /* tried again next time the wallet opens */ })
      .finally(() => { solanaConnecting = null })
  }
  return solanaConnecting
}

/** `steps.at`: how far it got (reported with the outcome, wallet_events). */
async function connectSolana(address: string, steps: { at: string }): Promise<boolean> {
  const s = loadCircleSession()
  if (!s || s.address !== address || sessionExpired(s)) { steps.at = 'no-session'; return false }
  const { setSolanaWallet } = await import('./solana')
  if (s.solana) { steps.at = 'kept'; setSolanaWallet(circleSolanaWallet(address, s.solana)); return true }
  const found = await setUpSolanaWallet(s, steps)
  if (!found) return false
  const now = loadCircleSession()
  if (!now || now.address !== address) { steps.at = 'signed-out'; return false }
  saveCircleSession({ ...now, solana: found })
  setSolanaWallet(circleSolanaWallet(address, found))
  steps.at = 'connected'
  return true
}

async function setUpSolanaWallet(auth: { userToken: string; encryptionKey: string }, steps: { at: string } = { at: '' }): Promise<{ address: string; walletId: string } | null> {
  steps.at = 'setup'
  const r = await api<{ wallet: CircleWallet | null; challengeId?: string | null }>({ action: 'setup-solana', userToken: auth.userToken })
  if (r.wallet) return { address: r.wallet.address, walletId: r.wallet.id }
  if (!r.challengeId) { steps.at = 'no-challenge'; return null }
  steps.at = 'challenge'
  await runChallenge(auth, r.challengeId)
  steps.at = 'poll'
  for (let i = 0; i < 15; i++) {
    await new Promise(res => setTimeout(res, WALLET_POLL_WAITS_MS[Math.min(i, WALLET_POLL_WAITS_MS.length - 1)]))
    const { wallets } = await api<{ wallets: CircleWallet[] }>({ action: 'wallets', userToken: auth.userToken })
    const w = wallets.find(x => x.blockchain === SOLANA_WALLET_CHAIN)
    if (w) return { address: w.address, walletId: w.id }
  }
  return null
}

/** The Circle Solana wallet as wallet/solana.ts wants it. Exported for tests. */
export function circleSolanaWallet(evmAddress: string, sol: { address: string; walletId: string }) {
  return {
    address: sol.address,
    async signTransaction(wire: Uint8Array): Promise<Uint8Array> {
      const { withoutSignatures, mergeOwnerSignature, withSignature, toBase64, fromBase64, base58Decode } = await import('./solanaWire')
      const r = await sign(evmAddress, 'sign-transaction', { rawTransaction: toBase64(withoutSignatures(wire)), walletId: sol.walletId })
      const signedTx = r?.data?.signedTransaction
      if (typeof signedTx === 'string' && signedTx) return mergeOwnerSignature(wire, fromBase64(signedTx), sol.address)
      const signature = r?.data?.signature
      if (typeof signature === 'string' && signature) return withSignature(wire, sol.address, base58Decode(signature))
      throw new Error('Circle returned no signed Solana transaction')
    },
  }
}

/**
 * Opens Circle's session ahead of the first signature, as soon as the wallet
 * opens, so a payment doesn't wait for it. Never on the page Google sends the
 * person back to: there the SDK's frame is checking the Google answer.
 */
let warmed = false
function warmCircle() {
  if (warmed || loginWaiter || isGoogleReturn()) return
  warmed = true
  void sdk().catch(() => { warmed = false })
}

/**
 * A pay screen opened: wake the signing path (Circle's frame, and our
 * /api/circle-wallet with a no-op ping) so the payment's signature doesn't
 * start cold. Nothing is signed or sent. Never throws.
 */
let lastSigningWarm = 0
/** How long the last ping took, round trip (ms); reported with a signature's timing. */
let lastPingMs: number | null = null
export function warmCircleSigning(): void {
  if (loginWaiter || isGoogleReturn()) return
  // Once per 30 s is plenty (every passcode pad calls this as it opens).
  if (Date.now() - lastSigningWarm < 30_000) return
  lastSigningWarm = Date.now()
  void sdk().catch(() => {})
  const p0 = performance.now()
  void api({ action: 'ping' }).then(() => { lastPingMs = performance.now() - p0 }).catch(() => {})
}

export const __test = { setUpWallet, runChallenge, freshSession }
