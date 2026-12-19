// Business → scan to add (19 Dec): a barcode's product name from the free,
// public Open Food Facts lists (food, then beauty, then other products).
// They give the name, brand and size - never a price (every shop sets its
// own). Only the barcode is sent; nothing about the shop.
//
// Selling price: suggested from the purchase price and a margin.

export type FoundProduct = { name: string; brand: string | null; size: string | null }

const SOURCES = ['https://world.openfoodfacts.org', 'https://world.openbeautyfacts.org', 'https://world.openproductsfacts.org']
const FIELDS = 'product_name,product_name_en,brands,quantity'
const cache = new Map<string, FoundProduct | null>()

/** "Amul Taaza Toned Milk" + "Amul" + "500 ml" → "Amul Taaza Toned Milk 500 ml" (the brand once, the size once). */
export function productNameFrom(p: { product_name?: string; product_name_en?: string; brands?: string; quantity?: string }): FoundProduct | null {
  const base = (p.product_name_en || p.product_name || '').replace(/\s+/g, ' ').trim()
  if (!base) return null
  const brand = (p.brands ?? '').split(',')[0].replace(/\s+/g, ' ').trim() || null
  const size = (p.quantity ?? '').replace(/\s+/g, ' ').trim() || null
  let name = brand && !base.toLowerCase().includes(brand.toLowerCase()) ? `${brand} ${base}` : base
  if (size && !name.toLowerCase().replace(/\s/g, '').includes(size.toLowerCase().replace(/\s/g, ''))) name = `${name} ${size}`
  return { name: name.slice(0, 80), brand, size }
}

async function fromSource(base: string, code: string, signal: AbortSignal): Promise<FoundProduct | null> {
  const r = await fetch(`${base}/api/v2/product/${encodeURIComponent(code)}.json?fields=${FIELDS}`, { signal, headers: { Accept: 'application/json' } })
  if (!r.ok) return null
  const j = await r.json()
  return j?.status === 1 && j.product ? productNameFrom(j.product) : null
}

/** The product for a barcode, or null (not listed, offline, or too slow). */
export async function lookupBarcode(code: string, timeoutMs = 5000): Promise<FoundProduct | null> {
  const c = code.replace(/\D/g, '')
  if (c.length < 8) return null
  if (import.meta.env.VITE_E2E === '1') return E2E_FOUND[c] ?? null
  if (cache.has(c)) return cache.get(c)!
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    for (const s of SOURCES) {
      const found = await fromSource(s, c, ctl.signal).catch(() => null)
      if (found) { cache.set(c, found); return found }
      if (ctl.signal.aborted) return null
    }
    cache.set(c, null)
    return null
  } finally { clearTimeout(t) }
}

/** The selling price for a margin on the purchase price, rounded up to a tidy amount (…x9 or …x5 cents above $1). */
export function priceForMargin(cost: number, marginPct: number): number {
  if (!(cost > 0)) return 0
  const raw = cost * (1 + marginPct / 100)
  if (raw < 1) return Math.ceil(raw * 100) / 100
  const cents = Math.ceil(raw * 100)
  // Round up to the next 5 cents, then to .x9 / .x5 style endings people expect.
  return Math.ceil(cents / 5) * 5 / 100
}

export const MARGINS = [10, 20, 30] as const

const E2E_FOUND: Record<string, FoundProduct> = {
  '8901262150125': { name: 'Amul Taaza Toned Milk 500 ml', brand: 'Amul', size: '500 ml' },
  '5449000000996': { name: 'Coca-Cola 330 ml', brand: 'Coca-Cola', size: '330 ml' },
}
