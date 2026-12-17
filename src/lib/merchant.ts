// src/lib/merchant.ts
//
// Merchant accounts. Only business accounts (chosen at sign-up) apply - the
// database refuses applications from personal accounts; an admin approves
// or rejects it (Admin → Merchants). Only an APPROVED
// application turns on the merchant flow:
//   • Multichain Hub: "Bring Funds" becomes "Other chains" (UB and CCTP chains)
//   • USDC on other chains waits there until the merchant taps Claim All
//   • those claims show as "Payment received" with the chain + address
// Everyone else - no application, pending, rejected or revoked - keeps the
// normal flow exactly as it is.
//
// Identity (user id, wallet, username) is filled in by the database from the
// signed-in session, never from this client. Status only changes via admins.

import { useSyncExternalStore } from 'react'
import { setRegisteredBusinessName } from './orderLabels'
import { deviceTimeZone } from './localCurrency'
import { supabase } from './supabase'
import { subscribeWithRetry } from './chatService'
import { useAuthStore } from '@/store'
import { businessTabFor, accountHintFor } from './businessTab'
import { getChosenKind } from './onchainNames'

export type MerchantStatus = 'none' | 'pending' | 'approved' | 'rejected' | 'revoked'

export type MerchantApplication = {
  id: string
  businessName: string
  businessType: string | null
  contact: string | null
  description: string | null
  status: Exclude<MerchantStatus, 'none'>
  reviewNote: string | null
  reviewedAt: string | null
  createdAt: string
  walletAddress: string | null
  username: string | null
  /** GST, VAT, EIN, ABN, business licence… as typed (upper-cased). */
  registrationNumber: string | null
  documents: BusinessDoc[]
}

/** A file the applicant attached for the admin (private bucket). */
export type BusinessDocKind = 'id' | 'shop_photo' | 'registration' | 'other'
export type BusinessDoc = { path: string; kind: BusinessDocKind; name: string }
export const BUSINESS_DOC_KINDS: Array<{ id: BusinessDocKind; label: string }> = [
  { id: 'id', label: 'Owner ID' }, { id: 'shop_photo', label: 'Shop photo' },
  { id: 'registration', label: 'Registration' }, { id: 'other', label: 'Other' },
]
const DOCS_BUCKET = 'business-docs'
const DOC_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }
export const MAX_BUSINESS_DOCS = 5
export const MAX_BUSINESS_DOC_BYTES = 5 * 1024 * 1024

type State = {
  loaded: boolean; status: MerchantStatus; application: MerchantApplication | null
  /** Chosen at sign-up. Business accounts get the Business tab at once; the
   *  merchant application (with its reason) can be completed later. */
  accountType: 'personal' | 'business'; storeName: string | null
  /** An approved business's new name waiting for MeshPort's review (customers
   *  keep seeing storeName until it's approved). */
  pendingName: string | null
  /** Phone / email / site the business shows on its Shop QR page and receipts. */
  shopContact: string | null
}

let state: State = { loaded: false, status: 'none', application: null, accountType: 'personal', storeName: null, pendingName: null, shopContact: null }
const listeners = new Set<() => void>()
const emit = () => listeners.forEach(l => l())
const set = (s: State) => { state = s; if (s.loaded) setRegisteredBusinessName(s.storeName || s.application?.businessName); emit(); if (s.loaded) rememberHint(s.status === 'approved', s.accountType === 'business') }

// Display hint only: the last known "is a merchant" for this wallet, so the
// screen opens with the right labels (Cross-chain Transfer / Manage money) instead of
// flashing the normal ones for a moment after a reload. The real status
// from the server replaces it as soon as it loads; isMerchantNow() (used by
// non-UI code) never reads the hint.
const HINT_KEY = 'meshport_merchant_hint'
function currentWallet(): string {
  try { return (useAuthStore.getState().walletAddress || '').toLowerCase() } catch { return '' }
}
function rememberHint(approved: boolean, business: boolean) {
  try {
    const w = currentWallet()
    if (w) localStorage.setItem(HINT_KEY, JSON.stringify({ w, approved, business }))
  } catch { /* storage unavailable */ }
}
/** Last known merchant status for this wallet, or null when there is none
 *  (first load on this device). `business` is null in hints written before
 *  the account type was remembered. */
export function readMerchantHint(): { approved: boolean; business: boolean | null } | null {
  let stored: { w?: unknown; approved?: unknown; business?: unknown } | null = null
  try { stored = JSON.parse(localStorage.getItem(HINT_KEY) || 'null') } catch { /* storage unavailable */ }
  return accountHintFor(stored, currentWallet(), getChosenKind())
}
function readHint(): boolean {
  return readMerchantHint()?.approved === true
}

function mapRow(r: any): MerchantApplication {
  return {
    id: r.id, businessName: r.business_name, businessType: r.business_type ?? null,
    contact: r.contact ?? null, description: r.description ?? null, status: r.status,
    reviewNote: r.review_note ?? null, reviewedAt: r.reviewed_at ?? null, createdAt: r.created_at,
    walletAddress: r.wallet_address ?? null, username: r.username ?? null,
    registrationNumber: r.registration_number ?? null,
    documents: Array.isArray(r.documents) ? r.documents.filter((d: any) => d?.path).map((d: any) => ({ path: d.path, kind: d.kind, name: d.name || 'Document' })) : [],
  }
}

async function authUid(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.user?.id ?? null
}

let loading: Promise<void> | null = null
let channel: (() => void) | null = null
let channelUid: string | null = null
// Right after a sign-in the account's new login id may not be linked to its
// merchant rows for a moment (the database does it when the users row gets
// the new login) - so a "no application" answer is re-checked once shortly
// after, and again whenever a new session signs in.
let recheckedUid: string | null = null
// A failed load (network) keeps the last known state - never "personal" - and
// is retried a few times with backoff.
let failures = 0
// Each load gets a number; only the newest may write. A load that started on
// the anonymous session and ends after the account's own session took over
// would otherwise overwrite "business" with "personal".
let gen = 0
// Session not linked to an account yet (no profile) - re-checked a few times.
let unlinkedTries = 0
try {
  supabase.auth?.onAuthStateChange?.(event => {
    if (event === 'SIGNED_IN') {
      setTimeout(() => { loading = null; void refreshMerchant() }, 1500)
    }
  })
} catch { /* no auth client (tests) */ }
// This session was just linked to the account (wallet-signed) - merchant rows
// follow the link, so load again.
try {
  window.addEventListener('meshport:session-bound', () => { loading = null; void refreshMerchant() })
} catch { /* no window */ }

function lookAgainUnlinked(p: Promise<void>) {
  unlinkedTries++
  const wait = unlinkedTries <= 6 ? 1500 : unlinkedTries <= 30 ? 10_000 : 0
  if (wait) setTimeout(() => { if (loading === p) loading = null; void refreshMerchant() }, wait)
}

/** Loads (or reloads) this user's latest application. */
export function refreshMerchant(): Promise<void> {
  if (loading) return loading
  const mine = ++gen
  const p: Promise<void> = (async () => {
    try {
      // Test builds only (vite --mode e2e): a business account without the
      // database, so the business screens can be checked in a browser. In a
      // normal build VITE_E2E is undefined and this is removed.
      if (import.meta.env.VITE_E2E === '1') {
        try {
          if (localStorage.getItem('meshport_e2e_business') === '1') {
            set({ loaded: true, status: 'approved', application: null, accountType: 'business', storeName: 'Sharma General Store', pendingName: null, shopContact: null })
            return
          }
        } catch { /* storage off */ }
      }
      const uid = await authUid()
      // Signed out: personal. A wallet that is signed in but has no session
      // for a moment (one being replaced) is "not known yet" - see below.
      if (!uid && !currentWallet()) { set({ loaded: true, status: 'none', application: null, accountType: 'personal', storeName: null, pendingName: null, shopContact: null }); return }
      if (!uid) { lookAgainUnlinked(p); return }
      const [{ data, error }, { data: meRows, error: meErr }] = await Promise.all([
        supabase.from('merchant_applications').select('*').eq('auth_uid', uid).order('created_at', { ascending: false }).limit(1),
        // Own profile via RPC - users.auth_uid isn't readable from the app.
        supabase.rpc('my_profile'),
      ])
      if (error || meErr) throw error || meErr
      const me = (Array.isArray(meRows) ? meRows[0] : meRows) as { account_type?: string | null; store_name?: string | null } | null | undefined
      if (mine !== gen || (await authUid()) !== uid) return
      failures = 0
      // A signed-in wallet whose session isn't linked to its account yet
      // (still the anonymous one) has no profile: that is "not known yet",
      // not "personal". Keep the last known state and look again shortly.
      // It used to give up after 6 tries (~9 s) and call the account
      // "personal" - and remember that on this device - so a business whose
      // session was linked a little later opened the personal app (17 Dec
      // 2026). It never guesses now: the type known from sign-in stays.
      if (!me && currentWallet()) { lookAgainUnlinked(p); return }
      if (me) unlinkedTries = 0
      const app = data?.[0] ? mapRow(data[0]) : null
      const accountType = me?.account_type === 'business' ? 'business' as const : 'personal' as const
      // A name change waiting for review - only an approved business has one.
      let pendingName: string | null = null
      let shopContact: string | null = null
      if (accountType === 'business' && app?.status === 'approved') {
        const [{ data: nm }, { data: contact }] = await Promise.all([supabase.rpc('my_business_name'), supabase.rpc('my_shop_contact')])
        if (mine !== gen) return
        const row = (Array.isArray(nm) ? nm[0] : nm) as { pending_name?: string | null } | null | undefined
        pendingName = row?.pending_name ?? null
        shopContact = typeof contact === 'string' && contact ? contact : null
      }
      set({ loaded: true, status: app?.status ?? 'none', application: app, accountType, storeName: me?.store_name ?? null, pendingName, shopContact })
      if (accountType === 'business' || app) syncTimeZone()
      if (!app && recheckedUid !== uid) {
        recheckedUid = uid
        setTimeout(() => { loading = null; void refreshMerchant() }, 3000)
      }
      // Live: an admin's decision shows up without a refresh.
      if (channelUid !== uid) {
        channel?.()
        channelUid = uid
        const reload = () => { loading = null; void refreshMerchant() }
        channel = subscribeWithRetry(supabase, `merchant-app-${uid}`, c => c
          .on('postgres_changes', { event: '*', schema: 'public', table: 'merchant_applications', filter: `auth_uid=eq.${uid}` }, reload),
          { onReconnect: reload })
      }
    } catch {
      if (mine !== gen) return
      const wait = failures < 4 ? 1000 * 2 ** failures++ : 30_000
      setTimeout(() => { loading = null; void refreshMerchant() }, wait)
    } finally {
      if (loading === p) loading = null
    }
  })()
  loading = p
  return p
}

// A business's days (bill due dates, reminders, the cashier's "today")
// follow its own time zone - MeshPort is used in every country. The phone's
// zone is sent once, and again only when it changes (travel, a new phone).
const TZ_KEY = 'meshport_tz_synced'
function syncTimeZone() {
  const tz = deviceTimeZone()
  const key = `${currentWallet()}|${tz}`
  try { if (localStorage.getItem(TZ_KEY) === key) return } catch { /* storage unavailable */ }
  void supabase.rpc('set_my_time_zone', { p_tz: tz }).then(({ error }) => {
    if (!error) { try { localStorage.setItem(TZ_KEY, key) } catch { /* storage unavailable */ } }
  })
}

/**
 * The account's type is known as it signs in: picked on the sign-in screen,
 * and read from its own row when it enters (or set by a new business's
 * sign-up). Saved for this wallet at once, and anything loaded before -
 * the signed-out screen's "personal", or a load still running for the
 * session before - is dropped, so Home, the tabs and every screen open in
 * this mode, not the other one first. The server's answer follows.
 */
export function primeAccountKind(kind: 'personal' | 'business') {
  const w = currentWallet()
  const business = kind === 'business'
  const prev = readMerchantHint()
  try {
    if (w) localStorage.setItem(HINT_KEY, JSON.stringify({ w, approved: business && prev?.approved === true, business }))
  } catch { /* storage unavailable */ }
  channel?.(); channel = null; channelUid = null
  gen++; loading = null; unlinkedTries = 0
  set({ loaded: false, status: 'none', application: null, accountType: 'personal', storeName: null, pendingName: null, shopContact: null })
  void refreshMerchant()
}

/** Clears cached merchant state (sign-out). */
export function resetMerchant() {
  channel?.(); channel = null; channelUid = null
  gen++; loading = null; unlinkedTries = 0
  set({ loaded: false, status: 'none', application: null, accountType: 'personal', storeName: null, pendingName: null, shopContact: null })
}

/** True only for an approved merchant. Safe to call from non-React code. */
export function isMerchantNow(): boolean {
  return state.status === 'approved'
}

/** True for any business/merchant account (business sign-up, or an approved
 *  merchant). Business accounts don't earn transaction rewards, so this gates
 *  reward awarding/notifications. Falls back to the cached hint before the
 *  server state has loaded. Safe to call from non-React code. */
export function isBusinessAccountNow(): boolean {
  if (state.loaded) return state.accountType === 'business' || state.status === 'approved'
  const hint = readMerchantHint()
  return hint?.business === true || hint?.approved === true
}

/**
 * A claim from another chain by an approved merchant moves customer payments
 * to Arc - shown as "Cross-chain payment received". New rows carry metadata.merchant
 * (tagged server-side when written); rows written before that tag existed
 * are recognised by date: made on another chain after the approval.
 */
export function isMerchantClaim(p: { metadata?: any; createdAt?: string; sourceChain?: string }): boolean {
  if (p.metadata?.merchant) return true
  // Business accounts: every claim from another chain is a settlement.
  if (state.accountType === 'business') return !!p.sourceChain && p.sourceChain !== 'Arc_Testnet'
  const approvedAt = state.status === 'approved' ? state.application?.reviewedAt : null
  if (!approvedAt || !p.createdAt || !p.sourceChain || p.sourceChain === 'Arc_Testnet') return false
  return new Date(p.createdAt).getTime() >= new Date(approvedAt).getTime()
}

function subscribe(cb: () => void) {
  listeners.add(cb)
  if (!state.loaded) void refreshMerchant()
  return () => { listeners.delete(cb) }
}
const getSnapshot = () => state
/** Current merchant state (non-React code). */
export function getMerchantState(): Readonly<State> { return state }
/** Subscribe to merchant state changes (non-React code). Starts a load. */
export function subscribeMerchant(cb: () => void): () => void { return subscribe(cb) }

/** Personal or business, for the Admin Panel's per-account chain switches
 *  (featureFilters.ts) - the same rule as isBusinessAccountNow. */
export function currentAccountKind(): 'personal' | 'business' {
  return isBusinessAccountNow() ? 'business' : 'personal'
}
export function useAccountKind(): 'personal' | 'business' {
  const s = useSyncExternalStore(subscribe, getSnapshot)
  if (s.loaded) return s.accountType === 'business' || s.status === 'approved' ? 'business' : 'personal'
  const hint = readMerchantHint()
  return hint?.business === true || hint?.approved === true ? 'business' : 'personal'
}

export function useMerchant(): State & { isMerchant: boolean; refresh: () => Promise<void> } {
  const s = useSyncExternalStore(subscribe, getSnapshot)
  return { ...s, isMerchant: s.loaded ? s.status === 'approved' : readHint(), refresh: refreshMerchant }
}

/** Business → the business's display name (empty clears it). Once the
 *  business is approved a new name is reviewed first (`pending`): customers
 *  keep seeing the current one until MeshPort approves it. Clearing it, or
 *  going back to the approved name, applies at once. */
export async function setBusinessName(name: string): Promise<{ pending: boolean }> {
  const { data, error } = await supabase.rpc('set_business_name', { p_name: name })
  if (error) throw new Error(error.message)
  await refreshMerchant()
  return { pending: data == null && name.trim() !== '' }
}

/** The contact shown on the Shop QR page and receipts (empty removes it). */
export async function setShopContact(contact: string): Promise<void> {
  const { error } = await supabase.rpc('set_shop_contact', { p_contact: contact })
  if (error) throw new Error(error.message)
  await refreshMerchant()
}

/** Uploads one application document into the signed-in login's own folder.
 *  The database checks the file is there when the application is sent. */
export async function uploadBusinessDoc(file: File, kind: BusinessDocKind): Promise<BusinessDoc> {
  const ext = DOC_TYPES[file.type]
  if (!ext) throw new Error('Use a photo (JPG, PNG, WebP) or a PDF')
  if (file.size > MAX_BUSINESS_DOC_BYTES) throw new Error('Each file can be up to 5 MB')
  const uid = await authUid()
  if (!uid) throw new Error('Sign in again to upload')
  const path = `${uid}/${crypto.randomUUID()}.${ext}`
  const { error } = await supabase.storage.from(DOCS_BUCKET).upload(path, file, { upsert: false, contentType: file.type })
  if (error) throw new Error(error.message)
  return { path, kind, name: file.name.slice(0, 120) || 'Document' }
}

/** Removes a document picked by mistake (only allowed before it's sent). */
export async function removeBusinessDoc(path: string): Promise<void> {
  await supabase.storage.from(DOCS_BUCKET).remove([path])
}

/** Short-lived link to open an application document (owner or admin). */
export async function businessDocUrl(path: string, asAdmin = false): Promise<string> {
  const db = asAdmin ? (await import('./adminDb')).adminDb : supabase
  const { data, error } = await db.storage.from(DOCS_BUCKET).createSignedUrl(path, 300)
  if (error || !data?.signedUrl) throw new Error(error?.message || 'Could not open the document')
  return data.signedUrl
}

export async function applyForMerchant(p: {
  businessName: string; businessType?: string; contact?: string; description?: string
  registrationNumber?: string; documents?: BusinessDoc[]
}): Promise<void> {
  const name = p.businessName.trim()
  if (name.length < 2) throw new Error('Enter your business name')
  if ((p.description ?? '').trim().length < 10) throw new Error('Tell us why you need a business account')
  if (!p.documents?.length) throw new Error('Add at least one document - an ID or a photo of your shop')
  const { error } = await supabase.from('merchant_applications').insert({
    business_name: name.slice(0, 80),
    business_type: p.businessType?.trim().slice(0, 60) || null,
    contact:       p.contact?.trim().slice(0, 120) || null,
    description:   p.description?.trim().slice(0, 500) || null,
    registration_number: p.registrationNumber?.trim().slice(0, 40) || null,
    documents:     p.documents.slice(0, MAX_BUSINESS_DOCS).map(d => ({ path: d.path, kind: d.kind, name: d.name })),
  })
  if (error) {
    if (/merchant_applications_one_open|duplicate/i.test(error.message)) throw new Error('You already have an application under review.')
    throw new Error(error.message)
  }
  await refreshMerchant()
}

// ── Admin ───────────────────────────────────────────────────────────────────
// The admin panel's own sign-in (lib/adminDb), never the app's wallet sign-in.
export async function adminListMerchantApplications(): Promise<MerchantApplication[]> {
  const { adminDb } = await import('./adminDb')
  const { data, error } = await adminDb.from('merchant_applications').select('*').order('created_at', { ascending: false }).limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []).map(mapRow)
}

export type BusinessNameChange = {
  userId: string; username: string; currentName: string | null; approvedName: string | null
  pendingName: string; pendingSince: string
}
/** Approved businesses' new names waiting for review. */
export async function adminListBusinessNameChanges(): Promise<BusinessNameChange[]> {
  const { adminDb } = await import('./adminDb')
  const { data, error } = await adminDb.rpc('admin_business_name_changes')
  if (error) throw new Error(error.message)
  return ((data ?? []) as any[]).map(r => ({ userId: r.user_id, username: r.username, currentName: r.current_name ?? null,
    approvedName: r.approved_name ?? null, pendingName: r.pending_name, pendingSince: r.pending_since }))
}
/** Approve (customers see it) or reject (the current name stays) a new name. */
export async function adminReviewBusinessName(userId: string, approve: boolean, note: string | null): Promise<void> {
  const { adminDb } = await import('./adminDb')
  const { error } = await adminDb.rpc('admin_review_business_name', { p_user: userId, p_approve: approve, p_note: note })
  if (error) throw new Error(error.message)
}

export type ChatReport = {
  id: string; reportedId: string; reportedUsername: string; reportedName: string | null; reportedIsBusiness: boolean
  reporterUsername: string | null; reason: string; note: string | null; createdAt: string; reporters30d: number; flagged: boolean
}
/** Open reports (Contact info → Report); flagged = 3+ different people in 30 days. */
export async function adminListChatReports(): Promise<ChatReport[]> {
  const { adminDb } = await import('./adminDb')
  const { data, error } = await adminDb.rpc('admin_chat_reports', { p_include_handled: false })
  if (error) throw new Error(error.message)
  return ((data ?? []) as any[]).map(r => ({ id: r.id, reportedId: r.reported_id, reportedUsername: r.reported_username,
    reportedName: r.reported_name ?? null, reportedIsBusiness: !!r.reported_is_business, reporterUsername: r.reporter_username ?? null,
    reason: r.reason, note: r.note ?? null, createdAt: r.created_at, reporters30d: Number(r.reporters_30d) || 0, flagged: !!r.flagged }))
}
export async function adminHandleChatReport(id: string): Promise<void> {
  const { adminDb } = await import('./adminDb')
  const { error } = await adminDb.rpc('admin_handle_chat_report', { p_id: id })
  if (error) throw new Error(error.message)
}

export type StoreNameChange = {
  storeId: string; username: string | null; businessName: string | null; currentPublic: string | null
  pendingName: string; pendingSince: string
}
/** Store (branch) names waiting for review before customers see them. */
export async function adminListStoreNameChanges(): Promise<StoreNameChange[]> {
  const { adminDb } = await import('./adminDb')
  const { data, error } = await adminDb.rpc('admin_store_name_changes')
  if (error) throw new Error(error.message)
  return ((data ?? []) as any[]).map(r => ({ storeId: r.store_id, username: r.username ?? null, businessName: r.business_name ?? null,
    currentPublic: r.current_public ?? null, pendingName: r.pending_name, pendingSince: r.pending_since }))
}
export type StoreLogoChange = {
  storeId: string; username: string | null; businessName: string | null; storeName: string | null
  currentLogo: string | null; pendingLogo: string; pendingSince: string
}
/** Store logos waiting for review before customers see them. */
export async function adminListStoreLogoChanges(): Promise<StoreLogoChange[]> {
  const { adminDb } = await import('./adminDb')
  const { data, error } = await adminDb.rpc('admin_store_logo_changes')
  if (error) throw new Error(error.message)
  return ((data ?? []) as any[]).map(r => ({ storeId: r.store_id, username: r.username ?? null, businessName: r.business_name ?? null,
    storeName: r.store_name ?? null, currentLogo: r.current_logo ?? null, pendingLogo: r.pending_logo, pendingSince: r.pending_since }))
}
export async function adminReviewStoreLogo(storeId: string, approve: boolean, note: string | null): Promise<void> {
  const { adminDb } = await import('./adminDb')
  const { error } = await adminDb.rpc('admin_review_store_logo', { p_store: storeId, p_approve: approve, p_note: note })
  if (error) throw new Error(error.message)
}

export async function adminReviewStoreName(storeId: string, approve: boolean, note: string | null): Promise<void> {
  const { adminDb } = await import('./adminDb')
  const { error } = await adminDb.rpc('admin_review_store_name', { p_store: storeId, p_approve: approve, p_note: note })
  if (error) throw new Error(error.message)
}

export async function adminReviewMerchant(id: string, status: 'approved' | 'rejected' | 'revoked', note: string | null, reviewer: string): Promise<void> {
  const { adminDb } = await import('./adminDb')
  const { error } = await adminDb.from('merchant_applications')
    .update({ status, review_note: note?.trim() || null, reviewed_by: reviewer })
    .eq('id', id)
  if (error) throw new Error(error.message)
}

/** Business accounts see the Multichain Hub as "Cross-chain Transfer" - their
 *  money from other chains is settled in the Business tab (label only). */
export function hubLabel(label: string, isMerchant: boolean): string {
  if (!isMerchant) return label
  return label === 'Multichain Hub' ? 'Cross-chain Transfer' : label === 'Insights' ? 'Business Insights' : label
}

/** Business tab instead of Rewards: every business account (from sign-up,
 *  approved or not yet), and older merchants who applied as personal users. */
export function useBusinessTab(): boolean {
  const s = useMerchant()
  return businessTabFor(s, s.loaded ? null : readMerchantHint())
}

export function useHubLabel(): (label: string) => string {
  const business = useBusinessTab()
  return (label: string) => hubLabel(label, business)
}
