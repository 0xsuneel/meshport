/**
 * MeshPort Security Utils
 * - hashPasscode / verifyPasscode: the 6-digit app-lock passcode, used for
 *   every account to lock the app UI and gate sensitive actions (send,
 *   reveal seed, export key).
 * The app never holds a wallet key: signing belongs to the wallet provider.
 *
 * IMPORTANT: Salt is embedded in the stored hash string so it works across
 * devices and after localStorage clears.
 * Format: "v2:<base64-salt>:<base64-hash>"
 */

import { noteUserConfirmed, closeSigning } from '@/wallet/signingConsent'

const PBKDF2_ITERATIONS = 100000
// Current records ("v3"): 600,000 iterations - the OWASP figure for
// PBKDF2-SHA256. Native WebCrypto keeps it fast on phones.
const PBKDF2_ITERATIONS_V3 = 600000
const VERIFY_PLAINTEXT = 'meshport-passcode-verify-v2'

// ─── Derive key from passcode + salt ─────────────────────────────────────────
async function deriveKey(passcode: string, salt: Uint8Array<ArrayBuffer>, usage: KeyUsage[], iterations: number = PBKDF2_ITERATIONS): Promise<CryptoKey> {
  const enc = new TextEncoder()
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(passcode), { name: 'PBKDF2' }, false, ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    usage
  )
}

// In chunks: spreading a whole buffer into String.fromCharCode throws past
// ~65 KB in V8 ("Maximum call stack size exceeded").
export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

export function fromBase64(str: string): Uint8Array<ArrayBuffer> {
  const bin = atob(str)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

// ─── Hash passcode - salt embedded in output string ───────────────────────────
// Output format: "v2:<base64-16-byte-salt>:<base64-ciphertext>"
// This makes the hash self-contained and portable across devices.
export async function hashPasscode(passcode: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await deriveKey(passcode, salt, ['encrypt'], PBKDF2_ITERATIONS_V3)
  const iv = new Uint8Array(12) // fixed IV - deterministic for same key
  const enc = new TextEncoder()
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(VERIFY_PLAINTEXT)
  )
  const hash = `v3:${toBase64(salt)}:${toBase64(new Uint8Array(ciphertext))}`
  // Made from this very passcode: the first payment approval after setting it
  // needn't stretch it another 600,000 times (memory only, as after unlock).
  await markPasscodeVerified(passcode, hash)
  return hash
}

// ─── Brute-force lockout for the app-lock passcode ───────────────────────────
// /cso finding: verifyPasscode() had no attempt limiting at all - a script
// with devtools/localStorage access could exhaust all 10^6 six-digit codes
// well within an hour (each PBKDF2-100k check is single-digit milliseconds).
// State is per-device (localStorage), same threat model as the passcode hash
// itself: this stops a scripted brute force, not someone who has already
// fully compromised the device.
const LOCKOUT_KEY = 'meshport_passcode_lockout'
const LOCKOUT_THRESHOLD = 5          // failures allowed before the first lockout
const LOCKOUT_BASE_MS = 30_000       // 30s, doubling per subsequent lockout
const LOCKOUT_MAX_MS = 15 * 60_000   // capped at 15 minutes

interface LockoutState { failCount: number; lockedUntil: number }

function readLockoutState(): LockoutState {
  try {
    const raw = localStorage.getItem(LOCKOUT_KEY)
    if (!raw) return { failCount: 0, lockedUntil: 0 }
    const parsed = JSON.parse(raw)
    return { failCount: Number(parsed.failCount) || 0, lockedUntil: Number(parsed.lockedUntil) || 0 }
  } catch { return { failCount: 0, lockedUntil: 0 } }
}
function writeLockoutState(state: LockoutState): void {
  try { localStorage.setItem(LOCKOUT_KEY, JSON.stringify(state)) } catch { /* storage blocked */ }
}

/** Milliseconds remaining before the next passcode attempt is allowed (0 if not locked). */
export function getPasscodeLockoutRemainingMs(): number {
  const { lockedUntil } = readLockoutState()
  return Math.max(0, lockedUntil - Date.now())
}

/**
 * Clears the passcode lockout. Callers must only invoke this after a
 * check at least as strong as the passcode itself - e.g. a successful
 * platform biometric assertion (Face ID / fingerprint), which recovers the
 * real passcode via a device-bound credential rather than guessing it, and
 * so isn't subject to the brute-force threat this lockout defends against.
 * Never call this from a passcode-guessing path.
 */
export function clearPasscodeLockout(): void {
  writeLockoutState({ failCount: 0, lockedUntil: 0 })
}

// ─── Passcodes already verified in this app session ──────────────────────────
// The real check stretches the passcode 600,000 times on purpose (PBKDF2) -
// about a second on a phone, which made every payment approval feel slow.
// Once a passcode has passed that check, later checks of the SAME passcode
// against the SAME stored hash in this page session are answered from
// memory. Memory only (never stored), keyed by a SHA-256 tag rather than the
// passcode itself, and cleared whenever the app locks or signs out - so the
// first check after unlocking is always the full one (or a biometric
// assertion, see markPasscodeVerified).
const verifiedThisSession = new Set<string>()

async function sessionTag(passcode: string, storedHash: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${storedHash}\n${passcode}`))
  return toBase64(new Uint8Array(digest))
}

/**
 * Records that `passcode` is known to match `storedHash` for this session.
 * Called by verifyPasscode itself, and by the biometric unlock when a
 * successful Face ID / fingerprint check recovered a passcode already
 * confirmed against this exact stored hash (a check at least as strong as
 * typing it, as with clearPasscodeLockout).
 */
export async function markPasscodeVerified(passcode: string, storedHash: string): Promise<void> {
  if (!passcode || !storedHash) return
  verifiedThisSession.add(await sessionTag(passcode, storedHash))
  // The person just confirmed: the wallet may sign for a while
  // (wallet/signingConsent.ts).
  noteUserConfirmed()
}

/** True when this exact passcode already passed for this stored hash this session. */
export async function isPasscodeVerifiedThisSession(passcode: string, storedHash: string): Promise<boolean> {
  if (!passcode || !storedHash || verifiedThisSession.size === 0) return false
  return verifiedThisSession.has(await sessionTag(passcode, storedHash))
}

/** Forget every session verification (lock, sign-out). */
export function forgetVerifiedPasscodes(): void {
  verifiedThisSession.clear()
  closeSigning()
}

// ─── Verify passcode against stored hash ─────────────────────────────────────
export async function verifyPasscode(passcode: string, storedHash: string): Promise<boolean> {
  const lockout = readLockoutState()
  if (lockout.lockedUntil > Date.now()) return false

  if (await isPasscodeVerifiedThisSession(passcode, storedHash)) {
    if (lockout.failCount) writeLockoutState({ failCount: 0, lockedUntil: 0 })
    noteUserConfirmed()
    return true
  }

  const result = await verifyPasscodeUnthrottled(passcode, storedHash)
  if (result) await markPasscodeVerified(passcode, storedHash)

  if (result) {
    writeLockoutState({ failCount: 0, lockedUntil: 0 })
  } else {
    const failCount = lockout.failCount + 1
    let lockedUntil = 0
    if (failCount >= LOCKOUT_THRESHOLD) {
      const lockoutsPast = failCount - LOCKOUT_THRESHOLD
      const durationMs = Math.min(LOCKOUT_BASE_MS * 2 ** lockoutsPast, LOCKOUT_MAX_MS)
      lockedUntil = Date.now() + durationMs
    }
    writeLockoutState({ failCount, lockedUntil })
  }
  return result
}

async function verifyPasscodeUnthrottled(passcode: string, storedHash: string): Promise<boolean> {
  // Only the current format (v3, 600k rounds) - older ones (the passcode
  // itself, 100k rounds, a page-storage salt) are refused: those accounts set
  // a new passcode by signing in again.
  if (!storedHash.startsWith('v3:')) return false
  try {
    const parts = storedHash.split(':')
    if (parts.length !== 3) return false
    const salt = fromBase64(parts[1])
    const key = await deriveKey(passcode, salt, ['encrypt'], PBKDF2_ITERATIONS_V3)
    const iv = new Uint8Array(12)
    const expected = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(VERIFY_PLAINTEXT))
    return toBase64(new Uint8Array(expected)) === parts[2]
  } catch (e) {
    console.error('[Security] verifyPasscode error:', e)
    return false
  }
}
