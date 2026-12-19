// Business → catalogue (19 Dec): what the business sells, named by its model -
// Products (shop), Menu (food), Services (appointments, invoices), Rooms &
// tickets (bookings) or Plans (recurring).
//
//   * Icons and groups come from the name (Mango → 🥭, Fruits, kg); the owner
//     can pick another icon or group.
//   * Stock (on by default for shops only): value, Low and Out filters, and
//     each product's history - sales, voids, deliveries, returns, spoiled
//     and counts, with when and the running count.
import { useEffect, useMemo, useState } from 'react'
import { Plus, Trash2, Package, PackagePlus, ClipboardCheck, Undo2, Ban, Pencil, ScanBarcode } from 'lucide-react'
import { BarcodeScanner } from '@/features/merchant/BarcodeScanner'
import { lookupBarcode, priceForMargin, MARGINS } from '@/lib/productLookup'
import { SearchField } from '@/components/ui/SearchField'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { itemForBarcode, changeStock, countStock, deleteItem, isLowStock, isOutOfStock, listStockMoves, saveItem, stockValue, daysLeft, UNITS, DEFAULT_LOW_STOCK, STOCK_REASON,
  type ItemUnit, type SavedItem, type StockMove } from '@/lib/businessItems'
import { usd, qtyText, UNIT_LABEL } from '@/lib/counterSales'
import { guessProduct, iconChoices, iconOf, groupOf, matchesProduct } from '@/lib/productIcons'
import { useBusinessModel } from '@/lib/businessModels'
import { appLocale } from '@/lib/appLocale'
import { BusinessScreen, ListSkeleton } from './ui'
import { card, input, fieldLabel, tint, RED, GREEN, Primary, Chips, MoneyField, Empty, decimalText, num } from './counterUi'

type Form = { id?: string; name: string; price: string; cost: string; unit: ItemUnit; track: boolean; stock: string; low: string; barcode: string
  icon: string; group: string; duration: string; capacity: string
  /** The owner picked the icon / group / unit (the name's guess no longer changes it). */
  own: { icon: boolean; group: boolean; unit: boolean } }
const blankForm = (track: boolean): Form => ({ name: '', price: '', cost: '', unit: 'pc', track, stock: '', low: '', barcode: '', icon: '', group: '', duration: '', capacity: '',
  own: { icon: false, group: false, unit: false } })
const formOf = (i: SavedItem): Form => ({ id: i.id, name: i.name, price: String(i.price), cost: i.costPrice == null ? '' : String(i.costPrice),
  unit: i.unit ?? 'pc', track: i.stock != null, stock: i.stock == null ? '' : String(i.stock), low: i.lowStockAt == null ? '' : String(i.lowStockAt), barcode: i.barcode ?? '',
  icon: i.icon ?? '', group: i.group ?? '', duration: i.durationMin == null ? '' : String(i.durationMin), capacity: i.capacity == null ? '' : String(i.capacity),
  own: { icon: !!i.icon, group: !!i.group, unit: true } })

/** A product's icon: its emoji, else its first letter on a tint. */
export function ItemIcon({ item, i = 0, size = 40 }: { item: { name: string; icon?: string | null }; i?: number; size?: number }) {
  const e = iconOf(item)
  return (
    <span className="rounded-xl inline-flex items-center justify-center font-extrabold shrink-0" style={{ ...tint(i), width: size, height: size, fontSize: e ? size * 0.5 : size * 0.4 }} aria-hidden>
      {e ?? (item.name.trim()[0] || '?').toUpperCase()}
    </span>
  )
}

export function StockBadge({ item }: { item: SavedItem }) {
  if (item.stock == null) return null
  const out = isOutOfStock(item), low = isLowStock(item)
  return (
    <span className="inline-flex items-center h-5 px-2 rounded-full text-[11px] font-bold tabular-nums"
      style={out ? { background: 'color-mix(in srgb, var(--danger) 14%, transparent)', color: RED }
        : low ? { background: 'color-mix(in srgb, var(--warning, #b7791f) 16%, transparent)', color: 'var(--warning-text, #b7791f)' }
        : { background: 'color-mix(in srgb, var(--success, #1d8b6f) 14%, transparent)', color: GREEN }}>
      {out ? 'Out of stock' : `${low ? 'Low · ' : ''}${qtyText(item.stock, item.unit ?? 'pc')}`}
    </span>
  )
}

type View = { k: 'list' } | { k: 'edit' } | { k: 'item'; id: string } | { k: 'move'; id: string; reason: 'delivery' | 'return' | 'spoiled' | 'count' }
type Filter = 'all' | 'low' | 'out'

export function ProductsScreen({ open, onBack, items, loading, onChanged, staff }: {
  open: boolean; onBack: () => void; items: SavedItem[]; loading: boolean; onChanged: () => void
  /** Staff mode (19 Dec): no adding, editing or deleting; a manager can take deliveries and count, a cashier only sees stock. */
  staff?: { owner: string; manager: boolean }
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const model = useBusinessModel()
  const [view, setView] = useState<View>({ k: 'list' })
  const [form, setForm] = useState<Form>(() => blankForm(model.stock))
  const [qty, setQty] = useState('')
  const [cost, setCost] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [find, setFind] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [moves, setMoves] = useState<StockMove[]>([])
  // Scan to add (19 Dec): the barcode, and the name from the public product lists.
  const [scanOpen, setScanOpen] = useState(false)
  const [found, setFound] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null })
  useEffect(() => { if (!open) { setView({ k: 'list' }); setFind('') } }, [open])

  const tracked = items.filter(i => i.stock != null)
  const lowCount = items.filter(i => isLowStock(i) && !isOutOfStock(i)).length
  const outCount = items.filter(isOutOfStock).length
  const value = stockValue(items)
  const shown = useMemo(() => items.filter(i => (filter === 'all' || (filter === 'out' ? isOutOfStock(i) : isLowStock(i) && !isOutOfStock(i))) && matchesProduct({ ...i, group: groupOf(i) }, find)), [items, find, filter])
  // Grouped (Fruits, Dairy…), groups A–Z with "Other" last.
  const groups = useMemo(() => {
    const m = new Map<string, SavedItem[]>()
    for (const i of shown) { const g = groupOf(i); m.set(g, [...(m.get(g) ?? []), i]) }
    return [...m.entries()].sort((a, b) => (a[0] === 'Other' ? 1 : b[0] === 'Other' ? -1 : a[0].localeCompare(b[0])))
  }, [shown])
  // Staff can't read the stock history (the owner's).
  const isStaff = !!staff
  const current = view.k === 'item' || view.k === 'move' ? items.find(i => i.id === view.id) ?? null : null
  useEffect(() => {
    if (view.k !== 'item' || isStaff) return
    listStockMoves({ itemId: view.id, limit: 100 }).then(setMoves).catch(() => setMoves([]))
  }, [view, isStaff])

  const back = () => view.k === 'list' ? onBack() : view.k === 'move' ? setView({ k: 'item', id: view.id }) : setView({ k: 'list' })
  const set = (p: Partial<Form>) => setForm(f => ({ ...f, ...p }))
  // Typing a name fills the icon, group and unit the owner hasn't chosen.
  const setName = (name: string) => setForm(f => {
    const g = guessProduct(name)
    return { ...f, name, icon: f.own.icon ? f.icon : g?.icon ?? '', group: f.own.group ? f.group : g?.group ?? '', unit: f.own.unit || f.id ? f.unit : g?.unit ?? f.unit }
  })

  const onScanned = (code: string) => {
    setScanOpen(false)
    const have = itemForBarcode(items, code)
    if (have && have.id !== form.id) { toast(`${have.name} is already in your ${model.catalogue.toLowerCase()}`, 'info'); setView({ k: 'item', id: have.id }); return }
    set({ barcode: code })
    if (form.name.trim()) return
    setFound({ busy: true, text: null })
    void lookupBarcode(code).then(f => {
      // A packed product (it has a size, e.g. 500 ml) is sold by the piece, not by the litre.
      if (f) { setName(f.name); if (f.size) setForm(x => x.own.unit ? x : { ...x, unit: 'pc' }); setFound({ busy: false, text: 'Name from the barcode - check it, then add your price' }) }
      else setFound({ busy: false, text: 'Not in the public product list - type its name' })
    })
  }
  const save = async () => {
    setBusy(true)
    try {
      const g = guessProduct(form.name)
      await saveItem({ id: form.id, name: form.name, price: num(form.price), costPrice: form.cost.trim() ? num(form.cost) : null, unit: form.unit,
        stock: form.track ? num(form.stock) : null, lowStockAt: form.track && form.low.trim() ? num(form.low) : null, barcode: form.barcode.trim() || null,
        // Saved only when it differs from what the name gives (a renamed product keeps following its name).
        icon: form.icon && form.icon !== g?.icon ? form.icon : null, group: form.group.trim() && form.group.trim() !== g?.group ? form.group.trim() : null,
        durationMin: model.duration && form.duration.trim() ? num(form.duration) : null, capacity: model.capacity && form.capacity.trim() ? num(form.capacity) : null })
      onChanged(); setView({ k: 'list' }); toast(form.id ? 'Saved' : `${form.name.trim()} added`, 'success')
    } catch (e) { toast(errorText(e, 'Could not save'), 'error') } finally { setBusy(false) }
  }
  const saveMove = async () => {
    if (view.k !== 'move' || !current) return
    setBusy(true)
    try {
      const n = view.reason === 'count' ? await countStock(current.id, num(qty), note, staff?.owner)
        : await changeStock(current.id, num(qty), view.reason, note, view.reason === 'delivery' && cost.trim() ? num(cost) : null, staff?.owner)
      onChanged(); setView({ k: 'item', id: current.id })
      toast(`${current.name}: ${qtyText(n, current.unit ?? 'pc')} in stock`, 'success')
    } catch (e) { toast(errorText(e, 'Could not update stock'), 'error') } finally { setBusy(false) }
  }
  const remove = async (i: SavedItem) => {
    if (!window.confirm(`Delete ${i.name}? Past sales keep it.`)) return
    try { await deleteItem(i.id); onChanged(); setView({ k: 'list' }) } catch (e) { toast(errorText(e, 'Could not delete'), 'error') }
  }
  const startMove = (id: string, reason: 'delivery' | 'return' | 'spoiled' | 'count') => {
    const it = items.find(i => i.id === id)
    setQty(reason === 'count' && it?.stock != null ? String(it.stock) : ''); setCost(it?.costPrice != null ? String(it.costPrice) : ''); setNote('')
    setView({ k: 'move', id, reason })
  }

  const margin = num(form.price) > 0 && form.cost.trim() ? num(form.price) - num(form.cost) : null
  const one = model.item[0].toUpperCase() + model.item.slice(1)
  const moveTitle = { delivery: 'Delivery', return: 'Returned', spoiled: 'Spoiled or damaged', count: 'Count stock' } as const
  const title = view.k === 'edit' ? (form.id ? `Edit ${model.item}` : `Add ${model.item}`) : view.k === 'move' ? moveTitle[view.reason] : current?.name ?? model.catalogue
  const choices = iconChoices(form.name, model.id)
  const day = (iso: string) => new Date(iso).toLocaleString(appLocale(), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const soldToday = current ? -moves.filter(m => (m.reason === 'sale' || m.reason === 'void') && Date.parse(m.createdAt) >= new Date().setHours(0, 0, 0, 0)).reduce((t, m) => t + m.qty, 0) : 0
  const lasts = current ? daysLeft(current, moves) : null

  return (
    <BusinessScreen open={open} title={title} onBack={back} step={view.k === 'list' ? '' : view.k}
      footer={view.k === 'list' && staff ? undefined : view.k === 'list' ? <Primary onClick={() => { setForm(blankForm(model.stock)); setFound({ busy: false, text: null }); setView({ k: 'edit' }) }}><span className="inline-flex items-center gap-1.5"><Plus className="size-4" /> Add {model.item}</span></Primary>
        : view.k === 'edit' ? <Primary busy={busy} disabled={!form.name.trim() || !(num(form.price) > 0)} onClick={() => void save()}>{form.id ? 'Save' : `Add ${model.item}`}</Primary>
        : view.k === 'move' ? <Primary busy={busy} disabled={view.reason === 'count' ? qty.trim() === '' : !(num(qty) > 0)} onClick={() => void saveMove()}>{view.reason === 'count' ? 'Save count' : 'Save'}</Primary>
        : undefined}>
      {view.k === 'list' && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          {tracked.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {([['Stock value', value > 0 ? usd(value) : '—', ''], ['Low', String(lowCount), lowCount ? 'var(--warning-text, #b7791f)' : ''], ['Out', String(outCount), outCount ? RED : '']] as const).map(([l, v, c]) => (
                <div key={l} className={`${card} px-3 py-2.5`}><p className="text-[11px] text-text-muted">{l}</p><p className="text-[16px] font-extrabold tabular-nums" style={c ? { color: c } : undefined}>{v}</p></div>
              ))}
            </div>
          )}
          {items.length > 0 && <SearchField value={find} onChange={setFind} ariaLabel={`Search ${model.catalogue.toLowerCase()}`} placeholder={[`Search ${model.catalogue.toLowerCase()}, group or barcode`, 'Search']} />}
          {tracked.length > 0 && (
            <Chips<Filter> size="sm" value={filter} onPick={setFilter} options={[{ id: 'all', label: `All · ${items.length}` }, { id: 'low', label: `Low · ${lowCount}` }, { id: 'out', label: `Out · ${outCount}` }]} />
          )}
          {loading && !items.length ? <ListSkeleton rows={4} /> : items.length === 0 ? (
            <Empty icon={<Package className="size-5" />} title={`No ${model.catalogue.toLowerCase()} yet`}
              hint={`Add what you sell with its price${model.stock ? ' and stock. Sales take it out of stock' : ''}. Type a name and its icon is picked for you.`} />
          ) : shown.length === 0 ? (
            <p className="text-[13px] text-text-muted px-0.5">{filter === 'out' ? 'Nothing is out of stock.' : filter === 'low' ? 'Nothing is low on stock.' : `Nothing called "${find.trim()}".`}</p>
          ) : groups.map(([g, list]) => (
            <div key={g}>
              <p className="flex justify-between px-1 pb-1.5 text-[12px] font-bold uppercase tracking-wide text-text-muted"><span>{g}</span><span>{list.length}</span></p>
              <div className={`${card} overflow-hidden divide-y divide-border`}>
                {list.map((i, n) => (
                  <button key={i.id} type="button" onClick={() => setView({ k: 'item', id: i.id })} className="w-full flex items-center gap-3 px-4 py-3 text-left active:bg-border/20">
                    <ItemIcon item={i} i={n} />
                    <span className="flex-1 min-w-0">
                      <span className="block text-[15px] font-semibold text-text-primary truncate">{i.name}</span>
                      <span className="block text-[12px] text-text-muted truncate">{usd(i.price)}{model.duration && i.durationMin ? ` · ${i.durationMin} min` : `/${UNIT_LABEL[i.unit ?? 'pc']}`}{model.capacity && i.capacity ? ` · ${i.capacity} available` : ''}{i.costPrice != null ? ` · Cost ${usd(i.costPrice)}` : ''}</span>
                    </span>
                    {i.stock != null ? <StockBadge item={i} /> : model.stock ? <span className="text-[11px] font-bold text-text-muted">Not counted</span> : null}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {view.k === 'item' && current && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div className={`${card} p-4 flex items-center gap-3`}>
            <ItemIcon item={current} size={52} />
            <span className="flex-1 min-w-0">
              <span className="block text-[16px] font-bold truncate">{current.name}</span>
              <span className="block text-[12px] text-text-muted">{groupOf(current)} · {usd(current.price)}/{UNIT_LABEL[current.unit ?? 'pc']}{current.costPrice != null ? ` · bought at ${usd(current.costPrice)}` : ''}</span>
            </span>
            {!staff && <button type="button" onClick={() => { setForm(formOf(current)); setView({ k: 'edit' }) }} className="shrink-0 inline-flex items-center gap-1 h-9 px-3 rounded-full border border-border text-[13px] font-semibold"><Pencil className="size-3.5" /> Edit</button>}
          </div>
          {current.stock != null ? (
            <>
              <div className="grid grid-cols-3 gap-2">
                {([['In stock', qtyText(current.stock, current.unit ?? 'pc')], ['Sold today', soldToday > 0 ? qtyText(soldToday, current.unit ?? 'pc') : '0'], ['Lasts', lasts == null ? '—' : `${lasts} day${lasts === 1 ? '' : 's'}`]] as const).map(([l, v]) => (
                  <div key={l} className={`${card} px-3 py-2.5`}><p className="text-[11px] text-text-muted">{l}</p><p className="text-[16px] font-extrabold tabular-nums">{v}</p></div>
                ))}
              </div>
              {(!staff || staff.manager) && <div className="grid grid-cols-4 gap-2">
                {([['delivery', 'Delivery', PackagePlus], ['count', 'Count', ClipboardCheck], ['return', 'Returned', Undo2], ['spoiled', 'Spoiled', Ban]] as const).map(([r, l, Icon]) => (
                  <button key={r} type="button" onClick={() => startMove(current.id, r)} className={`${card} py-2.5 flex flex-col items-center gap-1 text-[12px] font-semibold active:opacity-80`}>
                    <Icon className="size-5 text-brand-text" />{l}
                  </button>
                ))}
              </div>}
              {!staff && <div>
                <p className="text-base font-bold text-text-primary mb-2">Stock history</p>
                {moves.length === 0 ? <p className="text-[13px] text-text-muted px-0.5">Every sale, delivery and count shows here.</p> : (
                  <div className={`${card} overflow-hidden divide-y divide-border`}>
                    {moves.map(m => (
                      <div key={m.id} className="flex items-center gap-3 px-4 py-3">
                        <span className="flex-1 min-w-0">
                          <span className="block text-[14px] font-semibold truncate">{m.reason === 'sale' || m.reason === 'void' ? m.note ?? STOCK_REASON[m.reason] : `${STOCK_REASON[m.reason]}${m.note ? ` · ${m.note}` : ''}`}</span>
                          <span className="block text-[12px] text-text-muted">{day(m.createdAt)}{m.unitCost != null ? ` · ${usd(m.unitCost)} each` : ''}</span>
                        </span>
                        <span className="text-right">
                          <span className="block text-[14px] font-extrabold tabular-nums" style={{ color: m.qty > 0 ? GREEN : m.qty < 0 ? RED : undefined }}>{m.qty > 0 ? '+' : m.qty < 0 ? '−' : ''}{qtyText(Math.abs(m.qty), current.unit ?? 'pc')}</span>
                          {m.stockAfter != null && <span className="block text-[11px] text-text-muted tabular-nums">{qtyText(m.stockAfter, current.unit ?? 'pc')}</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>}
            </>
          ) : (
            <div className={`${card} px-4 py-3.5 text-[13px] text-text-secondary`}>
              Stock isn't counted for this {model.item}.{!staff && <> <button type="button" className="font-bold text-brand-text" onClick={() => { setForm({ ...formOf(current), track: true }); setView({ k: 'edit' }) }}>Count it</button></>}
            </div>
          )}
          {!staff && <button type="button" onClick={() => void remove(current)} className="self-start inline-flex items-center gap-1.5 text-[14px] font-semibold text-danger"><Trash2 className="size-4" /> Delete {current.name}</button>}
        </div>
      )}

      {view.k === 'move' && current && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div className={`${card} px-4 py-3 flex items-center gap-3`}>
            <ItemIcon item={current} size={36} />
            <span className="flex-1 min-w-0"><span className="block text-[15px] font-semibold truncate">{current.name}</span>
              <span className="block text-[12px] text-text-muted">Now {qtyText(current.stock ?? 0, current.unit ?? 'pc')}</span></span>
          </div>
          <div><span className={fieldLabel}>{view.reason === 'count' ? `How many are there (${UNIT_LABEL[current.unit ?? 'pc']})` : `How much (${UNIT_LABEL[current.unit ?? 'pc']})`}</span>
            <input autoFocus className={`${input} !h-14 !text-[22px] font-extrabold tabular-nums`} value={qty} inputMode="decimal" placeholder="0" aria-label="Quantity"
              onChange={e => setQty(decimalText(e.target.value, 3))} /></div>
          {view.reason === 'delivery' && <div><span className={fieldLabel}>Purchase price each <span className="font-normal text-text-muted">(optional)</span></span><MoneyField label="Purchase price each" value={cost} onChange={setCost} /></div>}
          <div><span className={fieldLabel}>{view.reason === 'delivery' ? 'From' : 'Note'} <span className="font-normal text-text-muted">(optional)</span></span>
            <input className={input} value={note} maxLength={140} placeholder={view.reason === 'delivery' ? 'e.g. Fresh Farms' : view.reason === 'spoiled' ? 'e.g. Went bad' : ''} aria-label="Note" onChange={e => setNote(e.target.value)} /></div>
          {qty.trim() !== '' && (
            <p className="text-[13px] text-text-muted px-0.5">{view.reason === 'count'
              ? (num(qty) === (current.stock ?? 0) ? 'Same as the app - saved as checked.' : `${num(qty) > (current.stock ?? 0) ? '+' : '−'}${qtyText(Math.abs(num(qty) - (current.stock ?? 0)), current.unit ?? 'pc')} correction, with your name.`)
              : `After: ${qtyText(Math.max(0, (current.stock ?? 0) + (view.reason === 'spoiled' ? -1 : 1) * num(qty)), current.unit ?? 'pc')}`}</p>
          )}
        </div>
      )}

      {view.k === 'edit' && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          {model.stock && !form.id && !form.barcode && (
            <button type="button" onClick={() => setScanOpen(true)} className={`${card} h-12 inline-flex items-center justify-center gap-2 text-[14px] font-bold text-brand-text active:opacity-80`}>
              <ScanBarcode className="size-5" /> Scan barcode
            </button>
          )}
          <div><span className={fieldLabel}>Name</span><input autoFocus={!form.id && !model.stock} className={input} value={form.name} maxLength={80} placeholder={found.busy ? 'Looking up the name…' : model.example} aria-label="Name" onChange={e => setName(e.target.value)} />
            {found.text && <p className="text-[12px] text-text-muted mt-1 px-0.5">{found.text}</p>}</div>
          <div>
            <span className={fieldLabel}>Icon {form.name.trim() && !form.own.icon && guessProduct(form.name) && <span className="font-normal text-text-muted">· picked from the name</span>}</span>
            <div className="flex gap-2 flex-wrap">
              {choices.map(e => (
                <button key={e} type="button" aria-pressed={form.icon === e} aria-label={`Icon ${e}`} onClick={() => setForm(f => ({ ...f, icon: e, own: { ...f.own, icon: true } }))}
                  className={`size-11 rounded-xl text-[22px] flex items-center justify-center border ${form.icon === e ? 'border-brand bg-brand/10 border-2' : 'border-border bg-card'}`}>{e}</button>
              ))}
              <button type="button" aria-pressed={!form.icon} onClick={() => setForm(f => ({ ...f, icon: '', own: { ...f.own, icon: true } }))}
                className={`h-11 px-3 rounded-xl text-[13px] font-bold border ${!form.icon ? 'border-brand bg-brand/10 border-2' : 'border-border bg-card'}`}>{(form.name.trim()[0] || 'A').toUpperCase()}</button>
            </div>
          </div>
          <div><span className={fieldLabel}>Group</span>
            <input className={input} value={form.group} maxLength={40} placeholder="e.g. Fruits" aria-label="Group" list="item-groups" onChange={e => setForm(f => ({ ...f, group: e.target.value, own: { ...f.own, group: true } }))} />
            <datalist id="item-groups">{[...new Set(items.map(groupOf))].map(g => <option key={g} value={g} />)}</datalist></div>
          {!model.duration && !model.capacity && <div><span className={fieldLabel}>Sold by</span><Chips size="sm" value={form.unit} onPick={unit => setForm(f => ({ ...f, unit, own: { ...f.own, unit: true } }))} options={UNITS} /></div>}
          <div className="grid grid-cols-2 gap-3">
            <div><span className={fieldLabel}>{model.duration || model.capacity ? 'Price' : 'Selling price'}</span><MoneyField label={model.duration || model.capacity ? 'Price' : 'Selling price'} value={form.price} onChange={price => set({ price })} /></div>
            {model.duration ? <div><span className={fieldLabel}>Minutes</span><input className={input} value={form.duration} inputMode="numeric" placeholder="30" aria-label="Minutes" onChange={e => set({ duration: e.target.value.replace(/\D/g, '').slice(0, 4) })} /></div>
              : model.capacity ? <div><span className={fieldLabel}>How many</span><input className={input} value={form.capacity} inputMode="numeric" placeholder="e.g. 10 rooms" aria-label="Capacity" onChange={e => set({ capacity: e.target.value.replace(/\D/g, '').slice(0, 6) })} /></div>
              : <div><span className={fieldLabel}>Purchase price <span className="font-normal text-text-muted">(opt.)</span></span><MoneyField label="Purchase price" value={form.cost} onChange={c => set({ cost: c })} /></div>}
          </div>
          {/* Selling price from the purchase price (19 Dec): tap a margin. */}
          {num(form.cost) > 0 && !model.duration && !model.capacity && (
            <div className="flex items-center gap-2 flex-wrap -mt-2 px-0.5">
              <span className="text-[12px] text-text-muted">Sell at</span>
              {MARGINS.map(m => { const p = priceForMargin(num(form.cost), m); return (
                <button key={m} type="button" aria-pressed={num(form.price) === p} onClick={() => set({ price: p.toFixed(2) })}
                  className={`h-8 px-3 rounded-full border text-[12px] font-bold tabular-nums ${num(form.price) === p ? 'border-brand bg-brand/10 text-brand-text' : 'border-border bg-card'}`}>{usd(p)} · +{m}%</button>
              ) })}
            </div>
          )}
          {margin != null && !model.duration && !model.capacity && <p className="text-[12px] px-0.5 -mt-2" style={{ color: margin >= 0 ? GREEN : RED }}>{margin >= 0 ? 'Profit' : 'Loss'} {usd(Math.abs(margin))} per {UNIT_LABEL[form.unit]}</p>}
          <label className="flex items-center justify-between gap-3 px-0.5">
            <span><span className="block text-[14px] font-semibold text-text-primary">Count stock</span><span className="block text-[12px] text-text-muted">{model.stock ? 'Sales take it out of stock' : `For ${model.catalogue.toLowerCase()} you also sell as goods`}</span></span>
            <input type="checkbox" className="size-5 accent-[var(--brand)]" checked={form.track} onChange={e => set({ track: e.target.checked })} />
          </label>
          {form.track && (
            <div className="grid grid-cols-2 gap-3">
              <div><span className={fieldLabel}>{form.id ? 'In stock' : 'Starting stock'}</span>
                <input className={input} value={form.stock} inputMode="decimal" placeholder="0" aria-label="Stock" onChange={e => set({ stock: decimalText(e.target.value, 3) })} /></div>
              <div><span className={fieldLabel}>Warn me at</span>
                <input className={input} value={form.low} inputMode="decimal" placeholder={String(DEFAULT_LOW_STOCK)} aria-label="Low stock level" onChange={e => set({ low: decimalText(e.target.value, 3) })} /></div>
            </div>
          )}
          {form.track && form.id && <p className="text-[12px] text-text-muted -mt-2 px-0.5">Changing the number here is saved as an edit. Use Delivery or Count on the {model.item} for a clearer history.</p>}
          {model.stock && <div><span className={fieldLabel}>Barcode <span className="font-normal text-text-muted">(optional)</span></span>
            <div className="flex gap-2"><input className={input} value={form.barcode} maxLength={64} placeholder="Scan or type" aria-label="Barcode" onChange={e => set({ barcode: e.target.value })} />
              <button type="button" aria-label="Scan barcode" onClick={() => setScanOpen(true)} className="shrink-0 size-12 rounded-2xl border border-border bg-card grid place-items-center text-brand-text"><ScanBarcode className="size-5" /></button></div></div>}
          {!form.id && <p className="text-[12px] text-text-muted px-0.5">{one}s are listed in New sale{model.stock ? ' and Stock' : ''}.</p>}
        </div>
      )}
      <BarcodeScanner open={scanOpen} items={items} onClose={() => setScanOpen(false)} onCode={onScanned}
        onAdd={() => {}} onSaveNew={() => Promise.reject(new Error('Not here'))} />
    </BusinessScreen>
  )
}
