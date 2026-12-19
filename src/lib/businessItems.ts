// Business → saved items: products and prices tapped into an itemised bill.
// Items used in a bill are remembered (business_items_remember). A product
// can carry its barcode: scanning it at the counter adds it to the bill.
import { supabase } from '@/lib/supabase'

export type ItemUnit = 'pc' | 'kg' | 'g' | 'l' | 'ml' | 'dozen' | 'pack' | 'box' | 'm'
export const UNITS: { id: ItemUnit; label: string }[] = [
  { id: 'pc', label: 'Piece' }, { id: 'kg', label: 'kg' }, { id: 'g', label: 'g' }, { id: 'l', label: 'Litre' }, { id: 'ml', label: 'ml' },
  { id: 'dozen', label: 'Dozen' }, { id: 'pack', label: 'Pack' }, { id: 'box', label: 'Box' }, { id: 'm', label: 'Metre' },
]
/** Low stock with no level set: at or under this many. */
export const DEFAULT_LOW_STOCK = 5

export type SavedItem = { id: string; name: string; price: number; barcode?: string | null
  /** Shop counter (19 Dec): unit sold by, purchase price, stock (null = not tracked) and its low level. */
  unit?: ItemUnit; costPrice?: number | null; stock?: number | null; lowStockAt?: number | null
  /** 19 Dec: the icon (an emoji) and group the owner chose (null: picked from the name), a service's minutes, a room's or ticket's capacity. */
  icon?: string | null; group?: string | null; durationMin?: number | null; capacity?: number | null }

const COLS = 'id, name, price, barcode, unit, cost_price, stock, low_stock_at, icon, item_group, duration_min, capacity'

const mapItem = (r: any): SavedItem => ({ id: r.id, name: r.name, price: Number(r.price), barcode: r.barcode ?? null,
  unit: (r.unit ?? 'pc') as ItemUnit, costPrice: r.cost_price == null ? null : Number(r.cost_price),
  stock: r.stock == null ? null : Number(r.stock), lowStockAt: r.low_stock_at == null ? null : Number(r.low_stock_at),
  icon: r.icon ?? null, group: r.item_group ?? null, durationMin: r.duration_min == null ? null : Number(r.duration_min), capacity: r.capacity == null ? null : Number(r.capacity) })

export async function listItems(): Promise<SavedItem[]> {
  if (import.meta.env.VITE_E2E === '1') {
    try { if (localStorage.getItem('meshport_e2e_business') === '1') return E2E_ITEMS } catch { /* storage off */ }
  }
  const { data, error } = await supabase.from('business_items').select(COLS)
    .order('used_count', { ascending: false }).order('name').limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []).map(mapItem)
}

/** Tracked, and at or under its low level. */
export const isLowStock = (i: SavedItem) => i.stock != null && i.stock <= (i.lowStockAt ?? DEFAULT_LOW_STOCK)
export const isOutOfStock = (i: SavedItem) => i.stock != null && i.stock <= 0

/** Add or edit a product (Products screen). */
export async function saveItem(i: { id?: string; name: string; price: number; costPrice: number | null; unit: ItemUnit; stock: number | null; lowStockAt: number | null; barcode?: string | null
  icon?: string | null; group?: string | null; durationMin?: number | null; capacity?: number | null }): Promise<SavedItem> {
  const name = i.name.trim().slice(0, 80)
  if (!name) throw new Error('Add a name')
  if (!(i.price >= 0)) throw new Error('Add a price')
  const row = { name, price: i.price, cost_price: i.costPrice, unit: i.unit, stock: i.stock, low_stock_at: i.lowStockAt,
    ...(i.barcode !== undefined ? { barcode: i.barcode ? cleanBarcode(i.barcode) : null } : {}),
    ...(i.icon !== undefined ? { icon: i.icon?.trim().slice(0, 16) || null } : {}),
    ...(i.group !== undefined ? { item_group: i.group?.trim().slice(0, 40) || null } : {}),
    ...(i.durationMin !== undefined ? { duration_min: i.durationMin && i.durationMin > 0 ? Math.round(i.durationMin) : null } : {}),
    ...(i.capacity !== undefined ? { capacity: i.capacity && i.capacity > 0 ? Math.round(i.capacity) : null } : {}),
    updated_at: new Date().toISOString() }
  const q = i.id ? supabase.from('business_items').update(row).eq('id', i.id) : supabase.from('business_items').insert(row)
  const { data, error } = await q.select(COLS).single()
  if (error) throw new Error(/duplicate|unique/i.test(error.message) ? (/barcode/i.test(error.message) ? 'Another product has that barcode' : `You already have a product called ${name}`) : error.message)
  return mapItem(data)
}

// ── Stock history (19 Dec) ─────────────────────────────────────────────────
export type StockReason = 'sale' | 'void' | 'delivery' | 'return' | 'spoiled' | 'count' | 'edit'
export const STOCK_REASON: Record<StockReason, string> = { sale: 'Sale', void: 'Voided sale', delivery: 'Delivery', return: 'Returned', spoiled: 'Spoiled or damaged', count: 'Count', edit: 'Edited' }
export type StockMove = { id: string; itemId: string; qty: number; stockAfter: number | null; reason: StockReason; note: string | null; unitCost: number | null; saleId: string | null; byUid: string | null; createdAt: string }

/** A delivery (+, with what you paid each), a return (+) or spoiled (−). Returns the new count. */
/** `owner`: a manager changing their business's stock (staff_item_stock_change checks the role). */
export async function changeStock(id: string, qty: number, reason: 'delivery' | 'return' | 'spoiled', note?: string | null, unitCost?: number | null, owner?: string): Promise<number> {
  const args = { p_id: id, p_qty: Math.abs(qty), p_reason: reason, p_note: note?.trim() || null, p_unit_cost: unitCost ?? null }
  const { data, error } = owner ? await supabase.rpc('staff_item_stock_change', { p_owner: owner, ...args }) : await supabase.rpc('business_item_stock_change', args)
  if (error) throw new Error(error.message.replace(/^.*?ERROR:\s*/, ''))
  return Number(data)
}
/** A stock count: what's really there (the difference is saved as a correction). */
export async function countStock(id: string, count: number, note?: string | null, owner?: string): Promise<number> {
  const args = { p_id: id, p_count: count, p_note: note?.trim() || null }
  const { data, error } = owner ? await supabase.rpc('staff_item_count', { p_owner: owner, ...args }) : await supabase.rpc('business_item_count', args)
  if (error) throw new Error(error.message.replace(/^.*?ERROR:\s*/, ''))
  return Number(data)
}
/** Staff (manager or cashier): the products and stock of the business they work for. */
export async function staffListItems(owner: string): Promise<SavedItem[]> {
  if (import.meta.env.VITE_E2E === '1') { try { if (localStorage.getItem('meshport_e2e_staff')) return E2E_ITEMS } catch { /* storage off */ } }
  const { data, error } = await supabase.rpc('staff_items', { p_owner: owner })
  if (error) throw new Error(error.message.replace(/^.*?ERROR:\s*/, ''))
  return ((data ?? []) as any[]).map(mapItem)
}
/** One product's stock changes, newest first; or the whole shop's since a date. */
export async function listStockMoves(p: { itemId?: string; since?: Date; limit?: number }): Promise<StockMove[]> {
  if (import.meta.env.VITE_E2E === '1') {
    try { if (localStorage.getItem('meshport_e2e_business') === '1') return E2E_MOVES.filter(m => !p.itemId || m.itemId === p.itemId) } catch { /* storage off */ }
  }
  let q = supabase.from('business_stock_moves').select('*').order('created_at', { ascending: false }).limit(p.limit ?? 200)
  if (p.itemId) q = q.eq('item_id', p.itemId)
  if (p.since) q = q.gte('created_at', p.since.toISOString())
  const { data, error } = await q
  if (error) throw new Error(error.message)
  return (data ?? []).map((r: any) => ({ id: r.id, itemId: r.item_id, qty: Number(r.qty), stockAfter: r.stock_after == null ? null : Number(r.stock_after), reason: r.reason,
    note: r.note ?? null, unitCost: r.unit_cost == null ? null : Number(r.unit_cost), saleId: r.sale_id ?? null, byUid: r.by_auth_uid ?? null, createdAt: r.created_at }))
}

/** What the tracked stock is worth at what you paid (items with no purchase price don't count). */
export const stockValue = (items: SavedItem[]) => Math.round(items.reduce((t, i) => t + (i.stock != null && i.costPrice != null ? i.stock * i.costPrice : 0), 0) * 100) / 100

/** Days the stock lasts at the pace of recent sales (null: no sales, or not tracked). */
export function daysLeft(item: SavedItem, moves: StockMove[], days = 14, now = Date.now()): number | null {
  if (item.stock == null) return null
  const since = now - days * 86_400_000
  const sold = -moves.filter(m => m.itemId === item.id && (m.reason === 'sale' || m.reason === 'void') && Date.parse(m.createdAt) >= since).reduce((t, m) => t + m.qty, 0)
  if (!(sold > 0)) return null
  return Math.floor(item.stock / (sold / days))
}

/** Add stock (a delivery) or take some off (negative). Returns the new count. */
export async function addStock(id: string, qty: number): Promise<number> {
  const { data, error } = await supabase.rpc('business_item_add_stock', { p_id: id, p_qty: qty })
  if (error) throw new Error(error.message.replace(/^.*?ERROR:\s*/, ''))
  return Number(data)
}

export async function rememberItems(items: { name: string; price: number }[]): Promise<void> {
  const list = items.filter(i => i.name.trim()).map(i => ({ name: i.name.trim(), price: i.price }))
  if (!list.length) return
  await supabase.rpc('business_items_remember', { p_items: list })
}

export async function deleteItem(id: string): Promise<void> {
  const { error } = await supabase.from('business_items').delete().eq('id', id)
  if (error) throw new Error(error.message)
}

/** A scanned code as stored: trimmed, at most 64 characters of what barcodes use. */
export function cleanBarcode(raw: string): string | null {
  const code = raw.trim()
  return /^[0-9A-Za-z\-.$/+% ]{3,64}$/.test(code) ? code : null
}

/** The saved item with this barcode, if any. */
export function itemForBarcode(items: SavedItem[], code: string): SavedItem | null {
  return items.find(i => i.barcode && i.barcode === code) ?? null
}

/** Saves a scanned product (a known name gets the barcode and new price). */
export async function saveBarcodeItem(name: string, price: number, barcode: string): Promise<SavedItem> {
  const { data, error } = await supabase.rpc('business_item_save_barcode', { p_name: name, p_price: price, p_barcode: barcode })
  if (error) throw new Error(error.message)
  const r = Array.isArray(data) ? data[0] : data
  if (!r) throw new Error('Could not save the item')
  return { id: r.id, name: r.name, price: Number(r.price), barcode: r.barcode ?? null }
}

// Test build only (VITE_E2E): a sample shop.
const E2E_ITEMS: SavedItem[] = [
  { id: 'i1', name: 'Mango', price: 2.4, unit: 'kg', costPrice: 1.7, stock: 25, lowStockAt: 5 },
  { id: 'i2', name: 'Banana', price: 0.9, unit: 'dozen', costPrice: 0.6, stock: 4, lowStockAt: 5 },
  { id: 'i3', name: 'Basmati Rice', price: 1.49, unit: 'kg', costPrice: 1.19, stock: 32, lowStockAt: 5 },
  { id: 'i4', name: 'Full Cream Milk', price: 0.65, unit: 'l', costPrice: 0.52, stock: 28, lowStockAt: 5 },
  { id: 'i5', name: 'Farm Eggs', price: 0.88, unit: 'dozen', costPrice: 0.7, stock: 3, lowStockAt: 5 },
  { id: 'i6', name: 'Brown Bread', price: 0.45, unit: 'pack', costPrice: 0.36, stock: 0, lowStockAt: null },
  { id: 'i7', name: 'Cupcake', price: 1.2, unit: 'pc', costPrice: null, stock: null, lowStockAt: null },
  { id: 'i8', name: 'House special mix', price: 3, unit: 'pack', costPrice: 2, stock: 12, lowStockAt: null, icon: '⭐', group: 'Specials' },
]
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
const E2E_MOVES: StockMove[] = [
  { id: 'm1', itemId: 'i1', qty: -2, stockAfter: 25, reason: 'sale', note: 'Sale #42', unitCost: null, saleId: 's42', byUid: null, createdAt: ago(1) },
  { id: 'm2', itemId: 'i1', qty: -4, stockAfter: 27, reason: 'sale', note: 'Sale #39', unitCost: null, saleId: 's39', byUid: null, createdAt: ago(6) },
  { id: 'm3', itemId: 'i1', qty: 20, stockAfter: 31, reason: 'delivery', note: 'Fresh Farms', unitCost: 1.7, saleId: null, byUid: null, createdAt: ago(11) },
  { id: 'm4', itemId: 'i1', qty: -1, stockAfter: 11, reason: 'spoiled', note: null, unitCost: null, saleId: null, byUid: null, createdAt: ago(30) },
  { id: 'm5', itemId: 'i1', qty: -1, stockAfter: 12, reason: 'count', note: 'Counted · was 13', unitCost: null, saleId: null, byUid: null, createdAt: ago(60) },
  { id: 'm6', itemId: 'i1', qty: -6, stockAfter: 13, reason: 'sale', note: 'Sale #30', unitCost: null, saleId: 's30', byUid: null, createdAt: ago(80) },
]
