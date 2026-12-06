/**
 * StoreSwitcher — bottom-sheet body listing stores with a switch action.
 * StoresView — list of stores with Add / Edit / QR actions.
 * StoreForm — create/edit form for a store.
 */
import { StoreLocationField } from './StoreLocation'
import { categoryPath } from '@/lib/businessCategories'
import { CategoryPicker } from '@/features/merchant/CategoryPicker'
import { ActionSheet } from '@/components/ui/ActionSheet'
import React from 'react'
import { Store, QrCode, Pencil, Plus, Loader2, ChevronDown, Trash2, CheckCircle2, LayoutGrid, Lock, Star, User } from 'lucide-react'
import { normalizeDecimalInput } from '@/lib/decimalInput'

// ─── StoreSwitcher ────────────────────────────────────────────────────────────

export interface SwitcherStore {
  id: string
  name: string
  handle: string
  active: boolean
  /** The "All stores" row - totals for every store, not a store itself */
  all?: boolean
  /** A business's Personal row (payments to the account, not a store) */
  personal?: boolean
}

export interface StoreSwitcherProps {
  stores: SwitcherStore[]
  onSwitch: (id: string) => void
  onManage?: () => void
}

export function StoreSwitcher({ stores, onSwitch, onManage }: StoreSwitcherProps) {
  return (
    <div className="flex flex-col gap-1">
      {stores.map(store => (
        <button
          key={store.id}
          type="button"
          onClick={() => onSwitch(store.id)}
          className={[
            'flex items-center gap-3 px-4 py-3.5 rounded-2xl transition text-left',
            store.active ? 'bg-brand/10' : 'hover:bg-card',
          ].join(' ')}
        >
          <span className={[
            'size-9 rounded-xl flex items-center justify-center shrink-0',
            store.active ? 'bg-brand text-white' : 'bg-card border border-border text-text-muted',
          ].join(' ')}>
            {store.all ? <LayoutGrid className="size-4.5" /> : store.personal ? <User className="size-4.5" /> : <Store className="size-4.5" />}
          </span>
          <div className="flex-1 min-w-0">
            <p className={`text-sm font-semibold truncate ${store.active ? 'text-brand-text' : 'text-text-primary'}`}>
              {store.name}
            </p>
            <p className="text-xs text-text-muted truncate">{store.handle}</p>
          </div>
          {store.active && <CheckCircle2 className="size-5 text-brand-text shrink-0" />}
        </button>
      ))}

      {onManage && <div className="pt-2 border-t border-border mt-1">
        <button
          type="button"
          onClick={onManage}
          className="w-full h-11 text-sm text-text-secondary font-medium hover:text-text-primary transition-colors"
        >
          Manage all stores
        </button>
      </div>}
    </div>
  )
}

// ─── StoresView ───────────────────────────────────────────────────────────────

export interface StoreEntry {
  id: string
  name: string
  type: string
  address?: string
  taxId?: string
  isDefault: boolean
  payments: string   // "$1,240 · 32 payments"
  /** A new name waiting for MeshPort's review; customers see publicName (or the business name). */
  nameInReview?: boolean
  /** The store's logo (the owner's), and whether a new one waits for review. */
  logoUrl?: string | null
  logoInReview?: boolean
  publicName?: string | null
}

export interface StoresViewProps {
  stores: StoreEntry[]
  onAdd: () => void
  onEdit: (id: string) => void
  onQr: (id: string) => void
  /** Make a store the main (default) one. Omitted → no "Make main" button. */
  onSetPrimary?: (id: string) => void
  /** Set when stores can't be added yet (business not approved) */
  addLockedNote?: string
}

export function StoresView({ stores, onAdd, onEdit, onQr, onSetPrimary, addLockedNote }: StoresViewProps) {
  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      {stores.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-16 text-center">
          <Store className="size-10 text-text-muted" />
          <p className="text-text-secondary font-medium">No stores yet</p>
          <p className="text-sm text-text-muted">
            {addLockedNote ? 'Your shops and outlets show here.' : 'Add a shop or outlet. Each one gets its own QR, and its payments are counted separately.'}
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {stores.map(store => (
            <div
              key={store.id}
              className="bg-card border border-card-border rounded-2xl p-4 flex flex-col gap-3"
            >
              <div className="flex items-start gap-3">
                {store.logoUrl
                  ? <img src={store.logoUrl} alt="" className="size-10 rounded-xl object-cover shrink-0 border border-border" />
                  : (
                    <span className="size-10 rounded-xl bg-brand/10 text-brand-text flex items-center justify-center shrink-0">
                      <Store className="size-5" />
                    </span>
                  )}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold text-text-primary truncate">{store.name}</p>
                    {store.isDefault && (
                      <span className="px-1.5 py-0.5 rounded bg-brand/10 text-brand-text text-[11px] font-bold">
                        Main
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-muted mt-0.5">{store.type}</p>
                  {store.logoInReview && (
                    <p className="text-xs text-warning-text mt-0.5">New logo in review - customers see it once it's approved</p>
                  )}
                  {store.nameInReview && (
                    <p className="text-xs text-warning-text mt-0.5">
                      Name in review - customers see {store.publicName ? `“${store.publicName}”` : 'your business name'} until it’s approved
                    </p>
                  )}
                  {store.address && (
                    <p className="text-xs text-text-muted truncate mt-0.5">{store.address}</p>
                  )}
                  {store.taxId && (
                    <p className="text-xs text-text-muted truncate mt-0.5">Tax ID · {store.taxId}</p>
                  )}
                  <p className="text-xs text-text-secondary mt-1 tabular-nums">{store.payments}</p>
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  aria-label={`Show QR for ${store.name}`}
                  onClick={() => onQr(store.id)}
                  className="flex-1 h-10 rounded-xl bg-brand/10 text-brand-text text-sm font-medium flex items-center justify-center gap-2 hover:bg-brand/15 transition-colors"
                >
                  <QrCode className="size-4" />
                  QR code
                </button>
                <button
                  type="button"
                  aria-label={`Edit ${store.name}`}
                  onClick={() => onEdit(store.id)}
                  className="h-10 w-10 rounded-xl border border-border text-text-secondary flex items-center justify-center hover:bg-border/30 transition-colors"
                >
                  <Pencil className="size-4" />
                </button>
              </div>

              {onSetPrimary && !store.isDefault && stores.length > 1 && (
                <button
                  type="button"
                  aria-label={`Make ${store.name} the main store`}
                  onClick={() => onSetPrimary(store.id)}
                  className="mp-hit-y h-9 rounded-xl border border-border text-text-secondary text-sm font-medium flex items-center justify-center gap-2 hover:bg-border/30 transition-colors"
                >
                  <Star className="size-4" />
                  Make main
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {addLockedNote ? (
        <p className="flex items-center justify-center gap-2 rounded-2xl bg-surface border border-border px-4 py-3 text-sm text-text-secondary text-center">
          <Lock className="size-4 shrink-0" /> {addLockedNote}
        </p>
      ) : <button
        type="button"
        onClick={onAdd}
        className="w-full h-12 rounded-2xl border border-dashed border-border text-text-secondary text-sm font-medium flex items-center justify-center gap-2 hover:border-brand/40 hover:text-brand-text transition"
      >
        <Plus className="size-4.5" />
        Add store
      </button>}
    </div>
  )
}

// ─── StoreForm ────────────────────────────────────────────────────────────────

export interface StoreFormProps {
  name: string
  onName: (v: string) => void
  type: string
  onType: (v: string) => void
  address: string
  onAddress: (v: string) => void
  taxId: string
  onTaxId: (v: string) => void
  /** The store's logo: its URL, and a picked file to upload. */
  logoUrl?: string | null
  onLogo?: (file: File) => void
  onRemoveLogo?: () => void
  logoBusy?: boolean
  busy?: boolean
  onSave: () => void
  onDelete?: () => void
  onCancel: () => void
  /** The shop's pin on the map and who sees it (6 Dec). */
  location?: { value: import('./StoreLocation').StoreLocationValue; onChange: (v: import('./StoreLocation').StoreLocationValue) => void }
  /** Bills from this store: tax set once (name, rate, prices include it) and a footer note. */
  bills?: {
    tax: { enabled: boolean; name: string; rate: number; inclusive: boolean }
    onTax: (t: { enabled: boolean; name: string; rate: number; inclusive: boolean }) => void
    footer: string
    onFooter: (v: string) => void
  }
}

const BILL_TAX_NAMES = ['VAT', 'GST', 'Sales tax'] as const

function BillSettings({ tax, onTax, footer, onFooter }: NonNullable<StoreFormProps['bills']>) {
  const [rate, setRate] = React.useState(tax.rate ? String(tax.rate) : '')
  const custom = !BILL_TAX_NAMES.includes(tax.name as typeof BILL_TAX_NAMES[number])
  const toggle = (on: boolean, label: string, onClick: () => void) => (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick}
      className="relative inline-flex items-center h-7 w-12 rounded-full shrink-0 transition-colors" style={{ background: on ? 'var(--brand)' : 'var(--border)' }}>
      <span className="absolute size-5 rounded-full bg-white shadow transition-transform" style={{ transform: `translateX(${on ? 24 : 4}px)` }} />
    </button>
  )
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs text-text-muted font-medium">Bills from this store</span>
      <div className="rounded-2xl bg-card border border-card-border divide-y divide-border">
        <div className="flex items-center gap-3 px-4 py-3">
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold text-text-primary">Charge tax</span>
            <span className="block text-[11px] text-text-muted">Filled in on every bill - you can still change it on one bill</span>
          </span>
          {toggle(tax.enabled, 'Charge tax', () => onTax({ ...tax, enabled: !tax.enabled }))}
        </div>
        {tax.enabled && <>
          <div className="px-4 py-3 flex flex-col gap-2">
            <span className="text-[11px] text-text-muted font-medium">Tax name</span>
            <div className="flex flex-wrap gap-1.5">
              {BILL_TAX_NAMES.map(n => (
                <button key={n} type="button" onClick={() => onTax({ ...tax, name: n })}
                  className="mp-hit-y h-8 px-3 rounded-full text-[13px] font-semibold border"
                  style={{ borderColor: 'var(--border)', background: tax.name === n ? 'var(--brand)' : 'var(--bg)', color: tax.name === n ? '#fff' : 'var(--text-secondary)' }}>{n}</button>
              ))}
              <input value={custom && tax.name !== 'Tax' ? tax.name : ''} onChange={e => onTax({ ...tax, name: e.target.value.slice(0, 20) || 'Tax' })}
                placeholder="Other…" aria-label="Other tax name"
                className="h-8 w-28 px-3 rounded-full border border-border bg-bg text-[13px] text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40" />
            </div>
          </div>
          <div className="px-4 py-3 flex items-center gap-2">
            <span className="text-[11px] text-text-muted font-medium mr-auto">Rate</span>
            <input value={rate} inputMode="decimal" aria-label="Tax rate" placeholder="0"
              onChange={e => { const v = normalizeDecimalInput(e.target.value).replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 6); setRate(v); onTax({ ...tax, rate: Math.min(100, Number(v) || 0) }) }}
              className="w-24 h-10 px-3 rounded-xl border border-border bg-bg text-right text-sm font-semibold tabular-nums text-text-primary focus:outline-none focus:ring-2 focus:ring-brand/40" />
            <span className="text-sm text-text-muted">%</span>
          </div>
          <div className="flex items-center gap-3 px-4 py-3">
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-semibold text-text-primary">Prices include tax</span>
              <span className="block text-[11px] text-text-muted">{tax.inclusive ? 'On: the tax is already in your item prices' : 'Off: tax is added on top of item prices'}</span>
            </span>
            {toggle(tax.inclusive, 'Prices include tax', () => onTax({ ...tax, inclusive: !tax.inclusive }))}
          </div>
        </>}
      </div>
      <label className="flex flex-col gap-1.5 mt-2">
        <span className="text-xs text-text-muted font-medium">Footer note on bills <span className="normal-case font-normal opacity-60">(optional)</span></span>
        <input type="text" value={footer} onChange={e => onFooter(e.target.value.slice(0, 200))} maxLength={200}
          placeholder="e.g. Thank you! Payment due within 7 days."
          className="h-12 px-4 rounded-2xl bg-card border border-border text-text-primary text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40" />
      </label>
    </div>
  )
}

export function StoreForm({
  name, onName, type, onType, address, onAddress, taxId, onTaxId,
  logoUrl, onLogo, onRemoveLogo, logoBusy, busy, onSave, onDelete, onCancel, bills, location,
}: StoreFormProps) {
  const pick = React.useRef<HTMLInputElement>(null)
  const [picking, setPicking] = React.useState(false)
  return (
    <div className="flex flex-col gap-4">
      {onLogo && (
        <div className="flex items-center gap-3">
          {logoUrl
            ? <img src={logoUrl} alt="" className="size-14 rounded-2xl object-cover border border-border" />
            : <span className="size-14 rounded-2xl bg-brand/10 text-brand-text flex items-center justify-center"><Store className="size-6" /></span>}
          <span className="flex-1 min-w-0">
            <span className="block text-sm font-semibold text-text-primary">Store logo</span>
            <span className="block text-[11px] text-text-muted">On this store's QR page and receipts, once MeshPort checks it. Without one, your business photo shows.</span>
          </span>
          <input ref={pick} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) onLogo(f); e.target.value = '' }} />
          <div className="flex flex-col gap-1 shrink-0">
            <button type="button" onClick={() => pick.current?.click()} disabled={logoBusy}
              className="mp-hit-y min-h-[36px] px-3 rounded-full border border-border text-[13px] font-semibold text-text-primary disabled:opacity-50">
              {logoBusy ? <Loader2 className="size-4 animate-spin" /> : logoUrl ? 'Change' : 'Add'}
            </button>
            {logoUrl && onRemoveLogo && (
              <button type="button" onClick={onRemoveLogo} disabled={logoBusy} className="text-[12px] text-danger-text font-semibold">Remove</button>
            )}
          </div>
        </div>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="text-xs text-text-muted font-medium">Store name</span>
        <input
          type="text"
          value={name}
          onChange={e => onName(e.target.value)}
          placeholder="e.g. Sharma General Store"
          className="h-12 px-4 rounded-2xl bg-card border border-border text-text-primary text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40"
        />
      </label>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-text-muted font-medium">Category</span>
        <button type="button" onClick={() => setPicking(true)}
          className="w-full h-12 pl-4 pr-10 rounded-2xl bg-card border border-border text-left text-text-primary text-sm relative active:bg-border/20">
          <span className="block truncate">{categoryPath(type) || 'Pick a category'}</span>
          <ChevronDown className="absolute right-3 top-1/2 -translate-y-1/2 size-4 text-text-muted pointer-events-none" />
        </button>
        <ActionSheet open={picking} onClose={() => setPicking(false)} id="store-category">
          <div className="px-4 pt-2 pb-5 flex flex-col gap-3">
            <p className="text-base font-bold text-text-primary px-1">Business category &amp; sub-category</p>
            <CategoryPicker value={type} onChange={v => { onType(v); setPicking(false) }} height={420} />
          </div>
        </ActionSheet>
        <span className="text-[11px] text-text-muted">Customers see it on this store's QR page and receipts; it also sets the words MeshPort uses here.</span>
      </div>

      {!location && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs text-text-muted font-medium">Address <span className="normal-case font-normal opacity-60">(optional)</span></span>
          <input
            type="text"
            value={address}
            onChange={e => onAddress(e.target.value)}
            placeholder="Street, area, city - customers see it on your Shop QR page"
            className="h-12 px-4 rounded-2xl bg-card border border-border text-text-primary text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40"
          />
        </label>
      )}

      {location && <StoreLocationField value={location.value} onChange={location.onChange} address={address} onAddress={onAddress} />}

      <label className="flex flex-col gap-1.5">
        <span className="text-xs text-text-muted font-medium">Tax / registration no. <span className="normal-case font-normal opacity-60">(optional)</span></span>
        <input
          type="text"
          value={taxId}
          onChange={e => onTaxId(e.target.value)}
          maxLength={40}
          placeholder="GST, VAT, EIN, ABN…"
          className="h-12 px-4 rounded-2xl bg-card border border-border text-text-primary text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40"
        />
        <span className="text-xs text-text-muted">This store's own tax number — leave empty to use the business's.</span>
      </label>

      {bills && <BillSettings {...bills} />}

      <div className="flex gap-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 h-12 rounded-2xl border border-border text-text-secondary text-sm font-medium hover:bg-border/20 transition-colors"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={busy || !name.trim()}
          className="flex-1 h-12 rounded-2xl bg-brand text-white font-semibold text-sm disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {busy && <Loader2 className="size-4 animate-spin" />}
          Save store
        </button>
      </div>

      {onDelete && (
        <button
          type="button"
          onClick={onDelete}
          className="w-full h-11 rounded-2xl text-danger text-sm font-medium flex items-center justify-center gap-2 hover:bg-danger/5 transition-colors"
        >
          <Trash2 className="size-4" />
          Delete store
        </button>
      )}
    </div>
  )
}
