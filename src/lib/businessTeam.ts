// Business → Stores & outlets, and Staff & roles.
//
// Stores: the owner's outlets (business_stores). Requests made for a store
// carry its id, so Business can show one store's payments at a time.
// Staff: users the owner invited as cashier or manager (business_staff).
// Staff create requests that pay the owner through staff_create_request and
// read the owner's payments through staff_payments; refunds, settlements and
// cash out stay with the owner (their key signs them).
import { mapPay, type StaffPay } from '@/lib/staffPay'
import { supabase } from '@/lib/supabase'
import { mapIntent, type MerchantIntent, type MerchantPayment, type InvoiceItem } from '@/lib/merchantPay'
import type { MerchantRefund } from '@/lib/merchantRefunds'

/** `name` is the owner's own label; customers see `publicName` (null until
 *  MeshPort has reviewed it - they see just the business name then).
 *  `nameInReview`: a new name is waiting for that review. */
export type Store = { id: string; name: string; publicName: string | null; nameInReview: boolean
  /** The owner's logo for this store, what customers see (after review), and whether a new one is waiting. */
  logoUrl: string | null; publicLogoUrl: string | null; logoInReview: boolean; type: string | null; address: string | null; taxId: string | null; isDefault: boolean; createdAt: string
  /** Bills from this store: tax (name, rate, prices include it) and a footer note. */
  tax: StoreTax; billFooter: string | null
  /** The shop's pin (6 Dec) and what customers see of it. */
  lat: number | null; lng: number | null; locationVisibility: 'exact' | 'area' | 'hidden'
  /** On the Nearby map (7 Dec) - on unless the owner turns it off. */
  showInNearby: boolean }
export type StoreTax = { enabled: boolean; name: string; rate: number; inclusive: boolean }
export type StaffRole = 'cashier' | 'manager'
/** 'requested': they scanned the join QR and wait for the owner (6 Dec). */
export type StaffStatus = 'invited' | 'active' | 'requested'
/** How far back a staff member sees payments: 1 today, 7 / 30 days, 0 all time (null: cashier today, manager all). */
export type SeeDays = 0 | 1 | 7 | 30
export const seeDaysOf = (role: StaffRole, d: SeeDays | null | undefined): SeeDays => d ?? (role === 'manager' ? 0 : 1)
export type StaffMember = { id: string; username: string; role: StaffRole; status: StaffStatus; storeId: string | null; createdAt: string; authUid?: string | null; paymentAlerts?: boolean
  seeDays?: SeeDays | null
  /** Their pay (29 Nov): monthly / weekly / daily, offs, shift, overtime. */
  pay?: StaffPay }
export type Membership = { id: string; ownerAuthUid: string; ownerName: string; ownerUsername: string; role: StaffRole; status: StaffStatus; storeId: string | null; storeName: string | null; storePublicName: string | null }

const mapStore = (r: any): Store => ({ id: r.id, name: r.name, publicName: r.public_name ?? null, nameInReview: !!r.name_review_since, logoUrl: r.logo_url ?? null, publicLogoUrl: r.public_logo_url ?? null, logoInReview: !!r.logo_review_since, type: r.type ?? null, address: r.address ?? null, taxId: r.tax_id ?? null, isDefault: !!r.is_default, createdAt: r.created_at,
  tax: { enabled: !!r.tax_enabled && Number(r.tax_rate) > 0, name: r.tax_name || 'Tax', rate: Number(r.tax_rate) || 0, inclusive: !!r.tax_inclusive },
  billFooter: r.bill_footer ?? null,
  lat: r.lat ?? null, lng: r.lng ?? null, locationVisibility: r.location_visibility === 'area' || r.location_visibility === 'hidden' ? r.location_visibility : 'exact',
  showInNearby: r.show_in_nearby !== false })
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }

async function myUid(): Promise<string | null> {
  const { data } = await supabase.auth.getSession()
  return data.session?.user?.id ?? null
}

// ── Stores ──────────────────────────────────────────────────────────────
export async function listStores(): Promise<Store[]> {
  const uid = await myUid()
  if (!uid) return []
  const { data, error } = await supabase.from('business_stores').select('*').eq('owner_auth_uid', uid).order('created_at')
  fail(error)
  return (data ?? []).map(mapStore)
}

export async function saveStore(s: { id?: string; name: string; type?: string; address?: string; taxId?: string; isDefault?: boolean; logoUrl?: string | null; tax?: StoreTax; billFooter?: string }): Promise<Store> {
  const name = s.name.trim()
  if (name.length < 2) throw new Error('Enter the store name')
  const row = { name: name.slice(0, 60), type: s.type || null, address: s.address?.trim().slice(0, 160) || null,
    ...(s.taxId !== undefined ? { tax_id: s.taxId.trim().toUpperCase().slice(0, 40) || null } : {}),
    ...(s.isDefault !== undefined ? { is_default: s.isDefault } : {}),
    ...(s.logoUrl !== undefined ? { logo_url: s.logoUrl } : {}),
    ...(s.tax ? { tax_enabled: s.tax.enabled && s.tax.rate > 0, tax_name: s.tax.name.trim().slice(0, 20) || null,
      tax_rate: Math.min(100, Math.max(0, s.tax.rate)) || null, tax_inclusive: s.tax.inclusive } : {}),
    ...(s.billFooter !== undefined ? { bill_footer: s.billFooter.trim().slice(0, 200) || null } : {}) }
  const q = s.id ? supabase.from('business_stores').update(row).eq('id', s.id) : supabase.from('business_stores').insert(row)
  const { data, error } = await q.select('*').single()
  fail(error)
  return mapStore(data)
}

/** Uploads a store's logo (squared to 512 px) and returns its public URL. */
export async function uploadStoreLogo(file: File, storeKey: string): Promise<string> {
  if (!/^image\//.test(file.type)) throw new Error('Pick an image (JPG, PNG or WebP)')
  if (file.size > 15 * 1024 * 1024) throw new Error('Image too large - up to 15 MB')
  const { compressImage } = await import('@/lib/imageCompress')
  const small = await compressImage(file)
  const name = `store-logos/${storeKey.replace(/[^A-Za-z0-9-]/g, '')}_${Date.now()}.jpg`
  const { error } = await supabase.storage.from('attachments').upload(name, small, { cacheControl: '31536000', upsert: false, contentType: 'image/jpeg' })
  fail(error)
  return `${supabase.storage.from('attachments').getPublicUrl(name).data.publicUrl}?t=${Date.now()}`
}

export async function deleteStore(id: string): Promise<void> {
  const { error } = await supabase.from('business_stores').delete().eq('id', id)
  fail(error)
}

/** Make `id` the business's main (default) store - clears the old default. */
export async function setDefaultStore(id: string): Promise<void> {
  const { error } = await supabase.rpc('business_set_default_store', { p_id: id })
  fail(error)
}

/** Which store this device is working as (null = all stores). */
const ACTIVE_KEY = 'meshport_business_store'
export function activeStoreId(): string | null { try { return localStorage.getItem(ACTIVE_KEY) } catch { return null } }
export function setActiveStoreId(id: string | null) { try { id ? localStorage.setItem(ACTIVE_KEY, id) : localStorage.removeItem(ACTIVE_KEY) } catch { /* storage off */ } }

// ── Staff (owner side) ─────────────────────────────────────────────────
export async function listStaff(): Promise<StaffMember[]> {
  const uid = await myUid()
  if (!uid) return []
  const { data, error } = await supabase.from('business_staff').select('*').eq('owner_auth_uid', uid).order('created_at')
  fail(error)
  return (data ?? []).map((r: any) => ({ id: r.id, username: r.staff_username, role: r.role, status: r.status, storeId: r.store_id ?? null, createdAt: r.created_at, authUid: r.staff_auth_uid ?? null, paymentAlerts: !!r.payment_alerts, seeDays: r.see_days ?? null, pay: mapPay(r) }))
}

export async function inviteStaff(username: string, role: StaffRole, storeId: string | null): Promise<void> {
  const { error } = await supabase.rpc('business_staff_invite', { p_username: username, p_role: role, p_store: storeId })
  fail(error)
}

export async function updateStaff(id: string, role: StaffRole, storeId: string | null, seeDays?: SeeDays | null): Promise<void> {
  const { error } = await supabase.from('business_staff').update({ role, store_id: storeId, ...(seeDays !== undefined ? { see_days: seeDays } : {}) }).eq('id', id)
  fail(error)
}

/** A join QR's code (valid 10 minutes; a new one replaces the old). */
export async function staffJoinCode(role: StaffRole, storeId: string | null): Promise<{ code: string; expiresAt: string }> {
  const { data, error } = await supabase.rpc('business_staff_join_code', { p_role: role, p_store: storeId })
  fail(error)
  return data as { code: string; expiresAt: string }
}

/** The link inside the join QR. */
export const staffJoinUrl = (origin: string, code: string) => `${origin}/staff/join/${code}`
/** The code in a scanned join link, or null. */
export function staffJoinCodeIn(text: string): string | null {
  return /\/staff\/join\/([a-f0-9]{12})(?:[/?#]|$)/i.exec(text.trim())?.[1]?.toLowerCase() ?? null
}

/** Staff side: ask to join the business behind a join code. */
export async function requestToJoin(code: string): Promise<{ shop: string; role: StaffRole }> {
  const { data, error } = await supabase.rpc('business_staff_request_join', { p_code: code })
  fail(error)
  return data as { shop: string; role: StaffRole }
}

/** Owner: let someone who asked to join in. Saying no is removeStaff. */
export async function approveStaff(id: string): Promise<void> {
  const { error } = await supabase.rpc('business_staff_approve', { p_id: id })
  fail(error)
}

export async function removeStaff(id: string): Promise<void> {
  const { error } = await supabase.from('business_staff').delete().eq('id', id)
  fail(error)
}

// ── Staff (staff side) ─────────────────────────────────────────────────
export async function myMemberships(): Promise<Membership[]> {
  const { data, error } = await supabase.rpc('business_staff_memberships')
  if (error) return []
  return (data ?? []).map((r: any) => ({ id: r.id, ownerAuthUid: r.owner_auth_uid, ownerName: r.owner_name, ownerUsername: r.owner_username,
    role: r.role, status: r.status, storeId: r.store_id ?? null, storeName: r.store_name ?? null, storePublicName: r.store_public_name ?? null }))
}

export async function acceptInvite(id: string): Promise<void> {
  const { error } = await supabase.rpc('business_staff_accept', { p_id: id })
  fail(error)
}

/** Take back a join request (before the owner approves it). */
export async function cancelJoinRequest(id: string): Promise<void> {
  const { error } = await supabase.from('business_staff').delete().eq('id', id).eq('status', 'requested')
  fail(error)
}

/** Turn an invite down: it is removed and the owner is told (business_staff_decline). */
export async function declineInvite(id: string): Promise<void> {
  const { error } = await supabase.rpc('business_staff_decline', { p_id: id })
  fail(error)
}

export async function staffCreateRequest(owner: string, p: { amount: number; note?: string; expiresInMinutes?: number | null; storeId?: string | null; items?: InvoiceItem[]; customer?: string
  /** A bill's tax, discount and someone not on MeshPort - as on the owner's own bill. */
  taxPercent?: number; taxName?: string | null; taxInclusive?: boolean
  discountType?: 'percent' | 'amount' | null; discountValue?: number
  billToName?: string | null; billToContact?: string | null }): Promise<MerchantIntent> {
  const bill = staffBillDetails(p)
  const { data, error } = await supabase.rpc('staff_create_request', {
    p_owner: owner, p_amount: Number(p.amount.toFixed(6)), p_note: p.note ?? null, p_expires_minutes: p.expiresInMinutes ?? 0,
    p_store: p.storeId ?? null, p_items: p.items?.length ? p.items : null, p_customer: p.customer?.replace(/^@/, '') || null,
    // Only sent when the bill has any (the server checks and works them out).
    ...(bill ? { p_bill: bill } : {}),
  })
  fail(error)
  const r = data as any
  return { id: r.id, code: r.code, orderNumber: r.order_number ?? null, amount: Number(r.requested_amount), received: Number(r.received_amount), note: r.note,
    customerUsername: r.customer_username, customerWallet: null, status: r.status, sourceChain: null, paymentMethod: null, createdAt: r.created_at,
    expiresAt: r.expires_at, paidAt: null, kind: r.kind === 'invoice' ? 'invoice' : 'request', items: r.items ?? null,
    completedByMerchant: false, completedNote: null, storeId: r.store_id ?? null }
}

/** A staff bill's tax, discount and "Bill to", as the server takes them (null: none). */
export function staffBillDetails(p: { items?: InvoiceItem[]; customer?: string; taxPercent?: number; taxName?: string | null; taxInclusive?: boolean
  discountType?: 'percent' | 'amount' | null; discountValue?: number; billToName?: string | null; billToContact?: string | null }): Record<string, unknown> | null {
  if (!p.items?.length) return null
  const tax = p.taxPercent && p.taxPercent > 0 ? Math.min(100, p.taxPercent) : 0
  const b: Record<string, unknown> = {
    ...(tax ? { tax_percent: tax, tax_name: p.taxName?.trim().slice(0, 20) || null, tax_inclusive: !!p.taxInclusive } : {}),
    ...(p.discountType && p.discountValue && p.discountValue > 0 ? { discount_type: p.discountType, discount_value: p.discountValue } : {}),
    ...(!p.customer?.trim() && p.billToName?.trim() ? { bill_to_name: p.billToName.trim().slice(0, 80), bill_to_contact: p.billToContact?.trim().slice(0, 120) || null } : {}),
  }
  return Object.keys(b).length ? b : null
}

/** A manager's Requests: the business's requests and bills for their store
 *  (staff_intents - managers only). Unpaid Shop QR orders left out, as for the owner. */
export async function staffIntents(owner: string): Promise<MerchantIntent[]> {
  const { data, error } = await supabase.rpc('staff_intents', { p_owner: owner, p_limit: 500 })
  fail(error)
  return ((data ?? []) as any[]).map(mapIntent).filter(i => i.via !== 'shop_qr' || i.received > 0)
}

/** Refunds on a manager's store's payments, for their statement (managers only). */
export async function staffRefunds(owner: string): Promise<MerchantRefund[]> {
  const { data, error } = await supabase.rpc('staff_refunds', { p_owner: owner })
  fail(error)
  return ((data ?? []) as any[]).map(r => ({ id: r.id, paymentId: r.payment_id ?? `rcpt_${r.receipt_id}`, amount: Number(r.amount), reason: r.reason ?? '',
    txHash: r.tx_hash, createdAt: r.created_at, chain: r.refund_chain ?? 'Arc_Testnet', route: r.route ?? 'contract' }))
}

/** Payments to the business's username or address in the last 15 minutes
 *  (28 Nov): they count for the business, not a store, but every store's
 *  staff see them so a cashier can confirm one. Never in a store's totals. */
export async function staffBusinessPayments(owner: string): Promise<MerchantPayment[]> {
  const { data, error } = await supabase.rpc('staff_business_payments', { p_owner: owner })
  fail(error)
  return (data ?? []).map((r: any) => ({ id: r.id, intentId: '', chain: r.source_chain, txHash: r.tx_hash, from: r.from_address, amount: Number(r.amount),
    method: '', status: 'confirmed', customerUsername: r.customer_username, createdAt: r.created_at, orderNumber: null, matchedBy: null,
    late: false, screenFlag: null }))
}

export async function staffPayments(owner: string): Promise<MerchantPayment[]> {
  const { data, error } = await supabase.rpc('staff_payments', { p_owner: owner, p_limit: 500 })
  fail(error)
  return (data ?? []).map((r: any) => ({ id: r.id, intentId: r.intent_id, chain: r.source_chain, txHash: r.tx_hash, from: r.from_address, amount: Number(r.amount),
    method: '', status: r.status, customerUsername: r.customer_username, createdAt: r.created_at, orderNumber: r.order_number ?? null, matchedBy: null,
    late: r.late === true, screenFlag: r.screen_flag ?? null }))
}
