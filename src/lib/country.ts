// Where the person lives (6 Dec 2026) - step 1 of country-aware features.
// The person picks it (prefilled from where they're signing in from, else
// the phone's region); it's kept in user_country, readable only by them
// (supabase/migrations/20261206061255_user_country.sql). The sign-in's IP
// country is recorded by the server alone (api/_lib/geo.ts).
import { supabase } from './supabase'
import { localeRegion } from './localCurrency'

// ISO 3166-1 alpha-2, every assigned code.
export const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT ' +
  'MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG ' +
  'UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ')
const CODES = new Set(COUNTRY_CODES)

export function isCountryCode(v: unknown): v is string {
  return typeof v === 'string' && CODES.has(v)
}

let names: Intl.DisplayNames | null | undefined
/** "IN" → "India" (in the phone's language); the code when names aren't available. */
export function countryName(code: string): string {
  if (names === undefined) {
    try { names = new Intl.DisplayNames(undefined, { type: 'region' }) } catch { names = null }
  }
  try { return names?.of(code) || code } catch { return code }
}

/** A flag from the code ("IN" → 🇮🇳). */
export function countryFlag(code: string): string {
  return /^[A-Z]{2}$/.test(code) ? String.fromCodePoint(...[...code].map(c => 0x1f1e6 + c.charCodeAt(0) - 65)) : ''
}

/** Every country, sorted by name, the suggested one first. */
export function countryOptions(first?: string | null): { code: string; name: string }[] {
  const list = COUNTRY_CODES.map(code => ({ code, name: countryName(code) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  if (!first || !CODES.has(first)) return list
  return [list.find(c => c.code === first)!, ...list.filter(c => c.code !== first)]
}

/** Typing "ind" finds India, Indonesia… by name or code. */
export function filterCountries(list: { code: string; name: string }[], q: string): { code: string; name: string }[] {
  const s = q.trim().toLowerCase()
  if (!s) return list
  return list.filter(c => c.name.toLowerCase().includes(s) || c.code.toLowerCase() === s)
}

// ── Reading and saving ───────────────────────────────────────────────────

const KEY = 'mp:country'
/** The country saved on this device (instant, before the server answers). */
export function savedCountry(): string | null {
  try { const v = localStorage.getItem(KEY); return isCountryCode(v) ? v : null } catch { return null }
}
function remember(code: string | null) {
  try { if (code) localStorage.setItem(KEY, code); else localStorage.removeItem(KEY) } catch { /* private mode */ }
}

/**
 * The person's chosen country, or null if the server has none for this
 * session. Null is only final once the session is linked to the account
 * (accountSeesCountry): right after signing in again it isn't yet, the
 * server sees no account, and the saved country looked missing - the
 * picker came up on every re-login (9 Dec). So null doesn't clear the copy
 * kept on this device; forgetSavedCountry does, once that's certain.
 */
export async function fetchMyCountry(): Promise<string | null> {
  const { data, error } = await supabase.rpc('my_country')
  if (error) throw error
  const row = (Array.isArray(data) ? data[0] : data) as { country?: string | null } | undefined
  const c = isCountryCode(row?.country) ? row!.country! : null
  if (c) remember(c)
  return c
}

/** Whether this session is linked to the account, so the server can see its country. */
export async function accountSeesCountry(userId: string | null | undefined): Promise<boolean> {
  if (!userId || userId.startsWith('usr_')) return false
  const { data, error } = await supabase.rpc('session_owns_user', { p_user_id: userId })
  return !error && data === true
}

/** The account really has no country: drop this device's copy. */
export function forgetSavedCountry(): void { remember(null) }

export async function saveMyCountry(code: string): Promise<void> {
  if (!isCountryCode(code)) throw new Error('invalid country')
  const { error } = await supabase.rpc('set_my_country', { p_country: code })
  if (error) throw error
  remember(code)
}

/** Whether your country shows on your profile (on unless you turned it off). */
export async function fetchShowCountry(): Promise<boolean> {
  const { data, error } = await supabase.rpc('my_country')
  if (error) throw error
  const row = (Array.isArray(data) ? data[0] : data) as { show_country?: boolean | null } | undefined
  return row?.show_country !== false
}

export async function saveShowCountry(show: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_show_country', { p_show: show })
  if (error) throw error
}

/** A first guess: where this request comes from, else the phone's region. */
export async function guessCountry(): Promise<string | null> {
  try {
    const r = await fetch('/api/geo', { cache: 'no-store' })
    const j = await r.json() as { country?: string | null }
    if (isCountryCode(j.country)) return j.country
  } catch { /* offline / local dev */ }
  const loc = localeRegion(typeof navigator !== 'undefined' ? (navigator.languages?.[0] || navigator.language) : null)
  return isCountryCode(loc) ? loc : null
}

let reported = false
/** Tell the server where this session signs in from (once per app open). */
export async function reportSignInCountry(): Promise<void> {
  if (reported) return
  reported = true
  try {
    const { data } = await supabase.auth.getSession()
    const token = data.session?.access_token
    if (!token) { reported = false; return }
    await fetch('/api/geo', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
  } catch { reported = false }
}
