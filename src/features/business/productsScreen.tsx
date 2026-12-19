// Business → Products (19 Dec): the shop's products with selling price,
// purchase price, unit and stock. +Stock for a delivery, a Low stock filter,
// and stock that goes down by itself when a counter sale is recorded.
import { useMemo, useState } from 'react'
import { Plus, Trash2, Package, PackagePlus, Pencil } from 'lucide-react'
import { SearchField } from '@/components/ui/SearchField'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { addStock, deleteItem, isLowStock, isOutOfStock, saveItem, UNITS, DEFAULT_LOW_STOCK, type ItemUnit, type SavedItem } from '@/lib/businessItems'
import { usd, qtyText, UNIT_LABEL } from '@/lib/counterSales'
import { BusinessScreen, ListSkeleton } from './ui'
import { card, input, fieldLabel, tint, RED, GREEN, Primary, Chips, MoneyField, Empty, decimalText, num } from './counterUi'

type Form = { id?: string; name: string; price: string; cost: string; unit: ItemUnit; track: boolean; stock: string; low: string; barcode: string }
const blank: Form = { name: '', price: '', cost: '', unit: 'pc', track: true, stock: '', low: '', barcode: '' }
const formOf = (i: SavedItem): Form => ({ id: i.id, name: i.name, price: String(i.price), cost: i.costPrice == null ? '' : String(i.costPrice),
  unit: i.unit ?? 'pc', track: i.stock != null, stock: i.stock == null ? '' : String(i.stock), low: i.lowStockAt == null ? '' : String(i.lowStockAt), barcode: i.barcode ?? '' })

export function StockBadge({ item }: { item: SavedItem }) {
  if (item.stock == null) return null
  const out = isOutOfStock(item), low = isLowStock(item)
  return (
    <span className="inline-flex items-center h-5 px-2 rounded-full text-[11px] font-bold tabular-nums"
      style={out ? { background: 'color-mix(in srgb, var(--danger) 14%, transparent)', color: RED }
        : low ? { background: 'color-mix(in srgb, var(--warning, #b7791f) 16%, transparent)', color: 'var(--warning-text, #b7791f)' }
        : { background: 'color-mix(in srgb, var(--success, #1d8b6f) 14%, transparent)', color: GREEN }}>
      {out ? 'Out of stock' : `Stock ${qtyText(item.stock, item.unit ?? 'pc')}`}
    </span>
  )
}

export function ProductsScreen({ open, onBack, items, loading, onChanged }: {
  open: boolean; onBack: () => void; items: SavedItem[]; loading: boolean; onChanged: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [view, setView] = useState<{ k: 'list' } | { k: 'edit' } | { k: 'stock'; id: string }>({ k: 'list' })
  const [form, setForm] = useState<Form>(blank)
  const [stockQty, setStockQty] = useState('')
  const [busy, setBusy] = useState(false)
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<'all' | 'low'>('all')
  const lowCount = items.filter(isLowStock).length
  const shown = useMemo(() => {
    const q = find.trim().toLowerCase()
    return items.filter(i => (filter === 'all' || isLowStock(i)) && (!q || i.name.toLowerCase().includes(q) || (i.barcode ?? '').includes(q)))
  }, [items, find, filter])
  const stockItem = view.k === 'stock' ? items.find(i => i.id === view.id) ?? null : null
  const back = () => view.k === 'list' ? onBack() : setView({ k: 'list' })
  const set = (p: Partial<Form>) => setForm(f => ({ ...f, ...p }))

  const save = async () => {
    setBusy(true)
    try {
      await saveItem({ id: form.id, name: form.name, price: num(form.price), costPrice: form.cost.trim() ? num(form.cost) : null, unit: form.unit,
        stock: form.track ? num(form.stock) : null, lowStockAt: form.track && form.low.trim() ? num(form.low) : null, barcode: form.barcode.trim() || null })
      onChanged(); setView({ k: 'list' }); toast(form.id ? 'Product saved' : 'Product added', 'success')
    } catch (e) { toast(errorText(e, 'Could not save the product'), 'error') } finally { setBusy(false) }
  }
  const saveStock = async (sign: 1 | -1) => {
    if (!stockItem) return
    setBusy(true)
    try {
      const n = await addStock(stockItem.id, sign * num(stockQty))
      onChanged(); setView({ k: 'list' }); setStockQty('')
      toast(`${stockItem.name}: stock ${qtyText(n, stockItem.unit ?? 'pc')}`, 'success')
    } catch (e) { toast(errorText(e, 'Could not update stock'), 'error') } finally { setBusy(false) }
  }
  const remove = async (i: SavedItem) => {
    if (!window.confirm(`Delete ${i.name}?`)) return
    try { await deleteItem(i.id); onChanged() } catch (e) { toast(errorText(e, 'Could not delete'), 'error') }
  }

  const margin = num(form.price) > 0 && form.cost.trim() ? num(form.price) - num(form.cost) : null
  const title = view.k === 'edit' ? (form.id ? 'Edit product' : 'Add product') : view.k === 'stock' ? 'Add stock' : 'Products'
  return (
    <BusinessScreen open={open} title={title} onBack={back} step={view.k === 'list' ? '' : view.k}
      footer={view.k === 'list' ? <Primary onClick={() => { setForm(blank); setView({ k: 'edit' }) }}><span className="inline-flex items-center gap-1.5"><Plus className="size-4" /> Add product</span></Primary>
        : view.k === 'edit' ? <Primary busy={busy} disabled={!form.name.trim() || !(num(form.price) > 0)} onClick={() => void save()}>{form.id ? 'Save' : 'Add product'}</Primary>
        : <div className="grid grid-cols-2 gap-2.5">
            <Primary tone="quiet" busy={busy} disabled={!(num(stockQty) > 0)} onClick={() => void saveStock(-1)}>Take off</Primary>
            <Primary busy={busy} disabled={!(num(stockQty) > 0)} onClick={() => void saveStock(1)}>Add stock</Primary>
          </div>}>
      {view.k === 'list' && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          {items.length > 0 && <SearchField value={find} onChange={setFind} ariaLabel="Search products" placeholder={['Search products', 'Search']} />}
          {items.length > 0 && (
            <Chips<'all' | 'low'> size="sm" value={filter} onPick={setFilter} options={[{ id: 'all', label: `All · ${items.length}` }, { id: 'low', label: `Low stock · ${lowCount}` }]} />
          )}
          {loading && !items.length ? <ListSkeleton rows={4} /> : items.length === 0 ? (
            <Empty icon={<Package className="size-5" />} title="No products yet" hint="Add what you sell with its price and stock. Sales take it out of stock." />
          ) : shown.length === 0 ? (
            <p className="text-[13px] text-text-muted px-0.5">{filter === 'low' ? 'Nothing is low on stock.' : `No product called "${find.trim()}".`}</p>
          ) : (
            <div className={`${card} overflow-hidden divide-y divide-border`}>
              {shown.map((i, n) => (
                <div key={i.id} className="flex items-center gap-3 px-4 py-3">
                  <button type="button" onClick={() => { setForm(formOf(i)); setView({ k: 'edit' }) }} className="flex-1 min-w-0 flex items-center gap-3 text-left">
                    <span className="size-10 rounded-xl inline-flex items-center justify-center font-extrabold shrink-0" style={tint(n)}>{(i.name.trim()[0] || '?').toUpperCase()}</span>
                    <span className="min-w-0">
                      <span className="block text-[15px] font-semibold text-text-primary truncate">{i.name}</span>
                      <span className="block text-[12px] text-text-muted truncate">{usd(i.price)}/{UNIT_LABEL[i.unit ?? 'pc']}{i.costPrice != null ? ` · Cost ${usd(i.costPrice)}` : ''}</span>
                      <span className="block mt-1"><StockBadge item={i} /></span>
                    </span>
                  </button>
                  <button type="button" onClick={() => { setStockQty(''); setView({ k: 'stock', id: i.id }) }}
                    className="h-8 px-2.5 rounded-full border border-border bg-surface text-[12px] font-bold text-brand-text inline-flex items-center gap-1 shrink-0"><PackagePlus className="size-3.5" /> Stock</button>
                  <button type="button" aria-label={`Delete ${i.name}`} onClick={() => void remove(i)} className="text-text-muted shrink-0"><Trash2 className="size-4" /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {view.k === 'edit' && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div><span className={fieldLabel}>Name</span><input className={input} value={form.name} maxLength={80} placeholder="e.g. Basmati rice" aria-label="Name" onChange={e => set({ name: e.target.value })} /></div>
          <div><span className={fieldLabel}>Sold by</span><Chips size="sm" value={form.unit} onPick={unit => set({ unit })} options={UNITS} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><span className={fieldLabel}>Selling price</span><MoneyField label="Selling price" value={form.price} onChange={price => set({ price })} /></div>
            <div><span className={fieldLabel}>Purchase price <span className="font-normal text-text-muted">(opt.)</span></span><MoneyField label="Purchase price" value={form.cost} onChange={cost => set({ cost })} /></div>
          </div>
          {margin != null && <p className="text-[12px] px-0.5 -mt-2" style={{ color: margin >= 0 ? GREEN : RED }}>{margin >= 0 ? 'Profit' : 'Loss'} {usd(Math.abs(margin))} per {UNIT_LABEL[form.unit]}</p>}
          <label className="flex items-center justify-between gap-3 px-0.5">
            <span><span className="block text-[14px] font-semibold text-text-primary">Track stock</span><span className="block text-[12px] text-text-muted">Sales take it out of stock</span></span>
            <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={form.track} onChange={e => set({ track: e.target.checked })} />
          </label>
          {form.track && (
            <div className="grid grid-cols-2 gap-3">
              <div><span className={fieldLabel}>{form.id ? 'In stock' : 'Opening stock'}</span>
                <input className={input} value={form.stock} inputMode="decimal" placeholder="0" aria-label="Stock" onChange={e => set({ stock: decimalText(e.target.value, 3) })} /></div>
              <div><span className={fieldLabel}>Low at</span>
                <input className={input} value={form.low} inputMode="decimal" placeholder={String(DEFAULT_LOW_STOCK)} aria-label="Low stock level" onChange={e => set({ low: decimalText(e.target.value, 3) })} /></div>
            </div>
          )}
          <div><span className={fieldLabel}>Barcode <span className="font-normal text-text-muted">(optional)</span></span>
            <input className={input} value={form.barcode} maxLength={64} placeholder="Scan or type" aria-label="Barcode" onChange={e => set({ barcode: e.target.value })} /></div>
        </div>
      )}

      {stockItem && view.k === 'stock' && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div className={`${card} px-4 py-3.5 flex items-center gap-3`}>
            <Pencil className="size-4 text-text-muted" />
            <span className="flex-1 min-w-0"><span className="block text-[15px] font-semibold truncate">{stockItem.name}</span>
              <span className="block text-[12px] text-text-muted">{stockItem.stock == null ? 'Stock not tracked yet' : `Now ${qtyText(stockItem.stock, stockItem.unit ?? 'pc')}`}</span></span>
          </div>
          <div><span className={fieldLabel}>How much ({UNIT_LABEL[stockItem.unit ?? 'pc']})</span>
            <input autoFocus className={`${input} !h-14 !text-[22px] font-extrabold tabular-nums`} value={stockQty} inputMode="decimal" placeholder="0" aria-label="Quantity"
              onChange={e => setStockQty(decimalText(e.target.value, 3))} /></div>
          {stockItem.stock != null && num(stockQty) > 0 && (
            <p className="text-[13px] text-text-muted px-0.5">After adding: {qtyText(stockItem.stock + num(stockQty), stockItem.unit ?? 'pc')}</p>
          )}
        </div>
      )}
    </BusinessScreen>
  )
}
