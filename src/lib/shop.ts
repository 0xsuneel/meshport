// A business's public shop identity, for Shop QR links (/paylink/<username>).
// shop_info returns nothing for personal accounts.
import { categoryLabel } from '@/lib/businessCategories'
import { supabase } from '@/lib/supabase'

export type ShopInfo = {
  businessName: string; username: string; storeId: string | null; storeName: string | null
  avatarUrl: string | null; verified: boolean
  /** What kind of business it is ("Restaurant / Café") - the store's own type, else the business's. */
  category: string | null
  /** The store's address, when the business added one. */
  address: string | null
  /** Merchant category code (ISO 18245) for that category, e.g. "5812". */
  mcc: string | null
  /** Phone / email / site the business chose to show customers. */
  contact: string | null
}

/** What a business is called to its customers (28 Nov,
 *  its Display Name - "your customers see this when they make payment"): its
 *  one reviewed display name, everywhere. A store is never the title. */
export function shopTitle(s: Pick<ShopInfo, 'businessName' | 'storeName'>): string {
  return s.businessName?.trim() || s.storeName?.trim() || ''
}

/** The line under a business's name: its category, and the store being
 *  paid when it's named differently - "Retail store · Sharma Jeneral Store".
 *  Never the username. */
export function shopSubline(s: Pick<ShopInfo, 'businessName' | 'storeName' | 'category'>): string {
  const title = shopTitle(s).trim().toLowerCase()
  const store = s.storeName?.trim() && s.storeName.trim().toLowerCase() !== title ? s.storeName.trim() : ''
  return [categoryLabel(s.category), store].filter(Boolean).join(' · ')
}

const shopCache = new Map<string, ShopInfo | null>()

/** The business behind a username (null for personal accounts). */
export async function getShopInfo(username: string, storeId: string | null): Promise<ShopInfo | null> {
  if (import.meta.env.VITE_E2E === '1') {
    try { if (localStorage.getItem('meshport_e2e_paylink') === '1') return { businessName: 'Sharma General Store', username, storeId: null, storeName: null, avatarUrl: null, verified: true, category: 'Grocery / Supermarket', address: null, mcc: '5411', contact: null } as ShopInfo } catch { /* storage off */ }
  }
  const key = `${username}|${storeId ?? ''}`
  if (shopCache.has(key)) return shopCache.get(key)!
  const { data, error } = await supabase.rpc('shop_info', { p_username: username, p_store: storeId })
  if (error) throw new Error(error.message)
  const r = Array.isArray(data) ? data[0] : data
  const info = r ? { businessName: r.business_name, username: r.username, storeId: r.store_id ?? null, storeName: r.store_name ?? null,
    avatarUrl: r.avatar_url ?? null, verified: !!r.verified, category: r.category ?? null, address: r.address ?? null, mcc: r.mcc ?? null, contact: r.contact ?? null } : null
  shopCache.set(key, info)
  return info
}


export type ShopLimits = { min: number | null; max: number | null }

/** The smallest / largest amount a customer may type on this shop's page. */
export async function getShopLimits(username: string): Promise<ShopLimits> {
  const { data } = await supabase.rpc('shop_limits', { p_username: username })
  const r = Array.isArray(data) ? data[0] : data
  return { min: r?.min_amount != null ? Number(r.min_amount) : null, max: r?.max_amount != null ? Number(r.max_amount) : null }
}

/** Owner: set (or clear with null) the limits for the Shop QR and payment link. */
export async function setShopLimits(min: number | null, max: number | null): Promise<void> {
  const { error } = await supabase.rpc('set_shop_limits', { p_min: min, p_max: max })
  if (error) throw new Error(error.message)
}

/** May customers on other networks pay this business straight into its Arc balance?
 *  (Business › Payment settings; on unless the owner turned it off.) */
export async function getDirectToArc(by: { username?: string | null; wallet?: string | null }): Promise<boolean> {
  const { data, error } = await supabase.rpc('shop_direct_arc', { p_username: by.username ?? null, p_wallet: by.wallet ?? null })
  if (error) return true
  return data !== false
}

/** Owner: turn "Receive straight on Arc" on or off. */
export async function setDirectToArc(on: boolean): Promise<void> {
  const { error } = await supabase.rpc('set_shop_direct_arc', { p_on: on })
  if (error) throw new Error(error.message)
}
