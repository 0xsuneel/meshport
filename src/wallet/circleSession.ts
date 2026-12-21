// src/wallet/circleSession.ts
//
// This device's Circle sign-in (Google), kept between visits. Small and
// free of the Circle SDK, so the app can check for it at start.
//
//   userToken + encryptionKey   the Circle session (14 days; renewed with
//                               refreshToken before it runs out)
//   deviceId / deviceToken      what Circle tied the Google sign-in to
//   address + walletId          the user's wallet (EVM-TESTNET: one address
//                               on every EVM chain)

export interface CircleSession {
  deviceId: string
  userToken: string
  encryptionKey: string
  refreshToken: string | null
  /** When userToken was issued (ms) - renewed after RENEW_AFTER_MS. */
  issuedAt: number
  address: string
  walletId: string
  /** The account's Circle Solana wallet (SOL-DEVNET), once created. */
  solana?: { address: string; walletId: string }
}

/** Kept only until Google sends the person back (see circle.ts). */
export interface CircleDeviceLogin {
  deviceId: string
  deviceToken: string
  deviceEncryptionKey: string
  startedAt: number
}

const SESSION_KEY = 'meshport_circle_v1'
const DEVICE_KEY = 'meshport_circle_device_v1'
export const RENEW_AFTER_MS = 7 * 24 * 3600_000
/** Circle ends a session 14 days after it was issued. */
export const SESSION_LIFETIME_MS = 14 * 24 * 3600_000

function read<T>(key: string): T | null {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) as T : null } catch { return null }
}
function write(key: string, v: unknown) {
  try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(v)) } catch { /* storage blocked */ }
}

function isSession(s: any): s is CircleSession {
  return !!s && typeof s.userToken === 'string' && typeof s.encryptionKey === 'string' && typeof s.deviceId === 'string'
    && typeof s.walletId === 'string' && /^0x[0-9a-f]{40}$/.test(s.address) && Number.isFinite(s.issuedAt)
}

export function loadCircleSession(): CircleSession | null {
  const s = read<CircleSession>(SESSION_KEY)
  return isSession(s) ? s : null
}
export function saveCircleSession(s: CircleSession | null) { write(SESSION_KEY, s) }

export function loadDeviceLogin(): CircleDeviceLogin | null {
  const d = read<CircleDeviceLogin>(DEVICE_KEY)
  return d && typeof d.deviceToken === 'string' && typeof d.deviceEncryptionKey === 'string' && typeof d.deviceId === 'string' ? d : null
}
export function saveDeviceLogin(d: CircleDeviceLogin | null) { write(DEVICE_KEY, d) }

/** Sign-out: forget the Circle session on this device. */
export function clearCircleSession() {
  write(SESSION_KEY, null); write(DEVICE_KEY, null)
}

export function sessionExpired(s: CircleSession, now = Date.now()): boolean {
  return now - s.issuedAt >= SESSION_LIFETIME_MS
}

/** Google just sent the person back here with a sign-in to finish. */
export function isGoogleReturn(hash = typeof location !== 'undefined' ? location.hash : ''): boolean {
  if (!/[#&]id_token=/.test(hash)) return false
  try { return localStorage.getItem('socialLoginProvider') === 'Google' } catch { return false }
}

export function isCircleConfigured(): boolean {
  return !!(import.meta.env.VITE_CIRCLE_APP_ID && import.meta.env.VITE_GOOGLE_CLIENT_ID)
}
