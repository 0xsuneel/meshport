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
  unit?: ItemUnit; costPrice?: number | null; stock?: number | null; lowStockAt?: number | null }

const mapItem = (r: any): SavedItem => ({ id: r.id, name: r.name, price: Number(r.price), barcode: r.barcode ?? null,
  unit: (r.unit ?? 'pc') as ItemUnit, costPrice: r.cost_price == null ? null : Number(r.cost_price),
  stock: r.stock == null ? null : Number(r.stock), lowStockAt: r.low_stock_at == null ? null : Number(r.low_stock_at) })

export async function listItems(): Promise<SavedItem[]> {
  const { data, error } = await supabase.from('business_items').select('id, name, price, barcode, unit, cost_price, stock, low_stock_at')
    .order('used_count', { ascending: false }).order('name').limit(500)
  if (error) throw new Error(error.message)
  return (data ?? []).map(mapItem)
}

/** Tracked, and at or under its low level. */
export const isLowStock = (i: SavedItem) => i.stock != null && i.stock <= (i.lowStockAt ?? DEFAULT_LOW_STOCK)
export const isOutOfStock = (i: SavedItem) => i.stock != null && i.stock <= 0

/** Add or edit a product (Products screen). */
export async function saveItem(i: { id?: string; name: string; price: number; costPrice: number | null; unit: ItemUnit; stock: number | null; lowStockAt: number | null; barcode?: string | null }): Promise<SavedItem> {
  const name = i.name.trim().slice(0, 80)
  if (!name) throw new Error('Add a name')
  if (!(i.price >= 0)) throw new Error('Add a price')
  const row = { name, price: i.price, cost_price: i.costPrice, unit: i.unit, stock: i.stock, low_stock_at: i.lowStockAt,
    ...(i.barcode !== undefined ? { barcode: i.barcode ? cleanBarcode(i.barcode) : null } : {}), updated_at: new Date().toISOString() }
  const q = i.id ? supabase.from('business_items').update(row).eq('id', i.id) : supabase.from('business_items').insert(row)
  const { data, error } = await q.select('id, name, price, barcode, unit, cost_price, stock, low_stock_at').single()
  if (error) throw new Error(/duplicate|unique/i.test(error.message) ? (/barcode/i.test(error.message) ? 'Another product has that barcode' : `You already have a product called ${name}`) : error.message)
  return mapItem(data)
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
