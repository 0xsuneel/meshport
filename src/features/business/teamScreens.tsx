// Business → Stores & outlets, Staff & roles.
// Visuals from the Arc Studio kit in ./ui; data from lib/businessTeam.
import { saveStoreLocation } from '@/lib/shopExtras'
import type { StoreLocationValue } from './ui/StoreLocation'
import { PayFields, payDraftOf, payFromDraft, payProblem, type PayDraft } from './staffPayUi'
import { saveStaffPay } from '@/lib/staffPay'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useUIStore } from '@/store'
import { listStores, saveStore, uploadStoreLogo, deleteStore, setDefaultStore, listStaff, inviteStaff, updateStaff, removeStaff, approveStaff, seeDaysOf, type Store, type StaffMember, type StaffRole, type StoreTax, type SeeDays } from '@/lib/businessTeam'
import { JoinQrPanel, SeeDaysField } from './staffJoin'

const NO_TAX: StoreTax = { enabled: false, name: 'VAT', rate: 0, inclusive: false }
import { toCategory, useBizTerms, categoryLabel } from '@/lib/businessCategories'
import { useMerchant } from '@/lib/merchant'
import {
  BusinessScreen, StoresView, StoreForm, StaffView, StaffForm, Skeleton,
} from './ui'
import { errorText } from '@/lib/errorText'
import { useDraftGuard } from '@/lib/leaveGuard'

const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// ── Stores & outlets ─────────────────────────────────────────────────────


const NO_LOC: StoreLocationValue = { pin: null, visibility: 'exact', nearby: true }
const locOf = (s: Store) => { const loc: StoreLocationValue = { pin: s.lat != null && s.lng != null ? { lat: s.lat, lng: s.lng } : null, visibility: s.locationVisibility, nearby: s.showInNearby }; return { loc, locBefore: JSON.stringify(loc) } }
type Editing = { title: string; back: () => void } | null

function StoresBody({ open, onEditing, onChanged, onQr, paymentsByStore, addLockedNote, editFirst }: {
  addLockedNote?: string
  /** Open this store's form as soon as the list loads (Home's "Set your shop location"). */
  editFirst?: string | null
  open: boolean; onEditing: (e: Editing) => void; onChanged: (stores: Store[]) => void; onQr: (id: string) => void
  paymentsByStore: Map<string, { total: number; count: number }>
}) {
  const toast = useUIStore(s => s.showToastMessage)
  // A new store starts with the category the business applied with.
  const defaultType = toCategory(useMerchant().application?.businessType)
  const [stores, setStores] = useState<Store[] | null>(null)
  const [edit, setEdit] = useState<{ id?: string; name: string; type: string; address: string; taxId: string; logoUrl?: string | null; tax: StoreTax; billFooter: string; loc?: StoreLocationValue; locBefore?: string } | null>(null)
  const [logoBusy, setLogoBusy] = useState(false)
  const pickLogo = async (file: File) => {
    if (!edit) return
    setLogoBusy(true)
    try { const url = await uploadStoreLogo(file, edit.id ?? 'new'); setEdit(e => e ? { ...e, logoUrl: url } : e) }
    catch (e) { toast(errorText(e, 'Could not upload the logo'), 'error') }
    setLogoBusy(false)
  }
  const [busy, setBusy] = useState(false)
  const load = () => listStores().then(s => { setStores(s); onChanged(s) }).catch(() => setStores([]))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  useEffect(() => { if (open) void load(); else setEdit(null) }, [open])
  // Opening / closing a form tells the screen in the same render, so its
  // title and the form change together and the step push pictures the list
  // (an effect a render later showed the form first, then slid it in again).
  const changeEdit = (e: typeof edit) => { setEdit(e); onEditing(e ? { title: e.id ? 'Edit store' : 'New store', back: () => changeEdit(null) } : null) }

  const editStore = (id: string) => {
    const s = stores?.find(x => x.id === id)
    if (s) changeEdit({ id, name: s.name, type: toCategory(s.type ?? defaultType), address: s.address ?? '', taxId: s.taxId ?? '', logoUrl: s.logoUrl, tax: s.tax.rate ? s.tax : { ...NO_TAX, ...s.tax, name: s.tax.name === 'Tax' ? 'VAT' : s.tax.name }, billFooter: s.billFooter ?? '', ...locOf(s) })
  }
  // Opened from Home for one store: its form, once, when the list is in.
  const firstDone = useRef<string | null>(null)
  useEffect(() => {
    if (!open) { firstDone.current = null; return }
    if (editFirst && stores && firstDone.current !== editFirst) { firstDone.current = editFirst; editStore(editFirst) }
  }, [open, editFirst, stores]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!edit) return
    setBusy(true)
    try {
      const saved = await saveStore({ ...edit, isDefault: !edit.id && !(stores ?? []).length ? true : undefined })
      if (edit.loc && JSON.stringify(edit.loc) !== edit.locBefore) await saveStoreLocation(saved.id, edit.loc.pin, edit.loc.visibility, edit.loc.nearby !== false)
      // A new store name is checked before customers see it (like the business name).
      if (saved.nameInReview || saved.logoInReview) toast(`Saved - customers see the new ${saved.nameInReview && saved.logoInReview ? 'name and logo' : saved.nameInReview ? 'store name' : 'logo'} once MeshPort approves it`, 'info')
      changeEdit(null); await load()
    }
    catch (e) { toast(errorText(e, 'Could not save'), 'error') }
    setBusy(false)
  }
  const remove = async () => {
    if (!edit?.id) return
    setBusy(true)
    try { await deleteStore(edit.id); changeEdit(null); await load() } catch (e) { toast(errorText(e, 'Could not delete'), 'error') }
    setBusy(false)
  }

  return (
      <div className="px-5 pt-4 pb-6">
        {edit ? (
          <StoreForm name={edit.name} onName={v => setEdit({ ...edit, name: v })} type={edit.type} onType={v => setEdit({ ...edit, type: v })}
            address={edit.address} onAddress={v => setEdit(e => e && { ...e, address: v })} taxId={edit.taxId} onTaxId={v => setEdit({ ...edit, taxId: v })}
            logoUrl={edit.logoUrl ?? null} onLogo={pickLogo} onRemoveLogo={() => setEdit({ ...edit, logoUrl: null })} logoBusy={logoBusy}
            busy={busy || logoBusy} onSave={save}
            location={{ value: edit.loc ?? NO_LOC, onChange: v => setEdit(e => e && { ...e, loc: v }) }}
            bills={{ tax: edit.tax, onTax: t => setEdit({ ...edit, tax: t }), footer: edit.billFooter, onFooter: v => setEdit({ ...edit, billFooter: v }) }}
            onDelete={edit.id ? remove : undefined} onCancel={() => changeEdit(null)} />
        ) : stores === null ? <Skeleton className="h-40 w-full" /> : (
          <StoresView stores={stores.map(s => {
            const p = paymentsByStore.get(s.id)
            return { id: s.id, name: s.name, type: s.type ? categoryLabel(s.type) : 'Store', address: s.address ?? undefined, taxId: s.taxId ?? undefined, isDefault: s.isDefault, nameInReview: s.nameInReview, publicName: s.publicName, logoUrl: s.logoUrl, logoInReview: s.logoInReview,
              payments: p ? `${money(p.total)} · ${p.count} payment${p.count === 1 ? '' : 's'}` : 'No payments yet' }
          })}
            onAdd={() => changeEdit({ name: '', type: defaultType, address: '', taxId: '', tax: NO_TAX, billFooter: '' })}
            onEdit={editStore}
            onSetPrimary={async id => { try { await setDefaultStore(id); await load(); toast('Main store updated', 'success') } catch (e) { toast(errorText(e, 'Could not update'), 'error') } }}
            onQr={onQr} addLockedNote={addLockedNote} />
        )}
      </div>
  )
}

// ── Staff & roles ────────────────────────────────────────────────────────

function StaffBody({ open, onEditing, stores }: { open: boolean; onEditing: (e: Editing) => void; stores: Store[] }) {
  const terms = useBizTerms()
  const toast = useUIStore(s => s.showToastMessage)
  const [staff, setStaff] = useState<StaffMember[] | null>(null)
  const [edit, setEdit] = useState<{ id?: string; username: string; role: StaffRole; store: string; pay: PayDraft; seeDays: SeeDays | null } | null>(null)
  const [joinQr, setJoinQr] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // Back asks before throwing a filled-in invite away (29 Nov agent test).
  useDraftGuard(!!edit && !edit.id && (!!edit.username.trim() || !!edit.pay?.amount), 'invite')
  const load = () => listStaff().then(setStaff).catch(() => setStaff([]))
  useEffect(() => { if (open) void load(); else { setEdit(null); setJoinQr(false) } }, [open])
  const changeEdit = (e: typeof edit) => { setEdit(e); onEditing(e ? { title: e.id ? 'Edit staff' : 'Invite staff', back: () => changeEdit(null) } : null) }
  const showJoinQr = (on: boolean) => { setJoinQr(on); onEditing(on ? { title: 'Join by QR', back: () => showJoinQr(false) } : null); if (!on) void load() }
  const storeName = useMemo(() => new Map(stores.map(s => [s.id, s.name])), [stores])

  const save = async () => {
    if (!edit) return
    const bad = payProblem(edit.pay)
    if (bad) { setError(bad); return }
    setBusy(true); setError(undefined)
    try {
      if (edit.id) await updateStaff(edit.id, edit.role, edit.store || null, edit.seeDays)
      else await inviteStaff(edit.username, edit.role, edit.store || null)
      // Their pay (29 Nov): on the staff row, found by username after an invite.
      const rowId = edit.id ?? (await listStaff()).find(m => m.username.toLowerCase() === edit.username.trim().toLowerCase().replace(/^@/, '').replace(/\.arc$/, ''))?.id
      if (rowId) await saveStaffPay(rowId, payFromDraft(edit.pay))
      // A new invite's history window (only when changed from the role's usual).
      if (!edit.id && rowId && edit.seeDays !== null) await updateStaff(rowId, edit.role, edit.store || null, edit.seeDays)
      toast(edit.id ? 'Saved' : 'Invite sent', 'success'); changeEdit(null); await load()
    } catch (e) { setError(errorText(e, 'Could not save')) }
    setBusy(false)
  }

  return (
      <div className="px-5 pt-4 pb-6">
        {joinQr ? (
          <JoinQrPanel stores={stores} storeLabel={`All ${terms.stores.toLowerCase()}`} onDone={() => showJoinQr(false)} onChanged={() => void load()} />
        ) : edit ? (
          <StaffForm checkUser={!edit.id} username={edit.username} onUsername={v => setEdit({ ...edit, username: v })} role={edit.role} onRole={r => setEdit({ ...edit, role: r })}
            stores={[{ id: '', name: `All ${terms.stores.toLowerCase()}` }, ...stores.map(s => ({ id: s.id, name: s.name }))]} store={edit.store} onStore={v => setEdit({ ...edit, store: v })}
            busy={busy} error={error} onSave={save} onCancel={() => changeEdit(null)}
            extra={<>
              <SeeDaysField value={seeDaysOf(edit.role, edit.seeDays)} onChange={d => setEdit({ ...edit, seeDays: d })} />
              <PayFields value={edit.pay} onChange={pay => setEdit({ ...edit, pay })} />
            </>} />
        ) : staff === null ? <Skeleton className="h-40 w-full" /> : (
          <StaffView staff={staff.map(m => ({ id: m.id, name: `${m.username}.arc`, role: m.role, status: m.status, store: m.storeId ? storeName.get(m.storeId) : undefined }))}
            onInvite={() => { setError(undefined); changeEdit({ username: '', role: 'cashier', store: '', pay: payDraftOf(), seeDays: null }) }}
            onEdit={id => { const m = staff.find(x => x.id === id); if (m) { setError(undefined); changeEdit({ id, username: m.username, role: m.role, store: m.storeId ?? '', pay: payDraftOf(m.pay), seeDays: m.seeDays ?? null }) } }}
            onRemove={async id => { try { await removeStaff(id); await load() } catch (e) { toast(errorText(e, 'Could not remove'), 'error') } }}
            onJoinQr={() => showJoinQr(true)}
            onApprove={async id => { try { await approveStaff(id); toast('Approved - they can start work now', 'success'); await load() } catch (e) { toast(errorText(e, 'Could not approve'), 'error') } }}
            onDecline={async id => { try { await removeStaff(id); await load() } catch (e) { toast(errorText(e, 'Could not remove'), 'error') } }} />
        )}
      </div>
  )
}

// ── Stores & staff (one screen) ──────────────────────────────────────────

export function TeamScreen({ open, onBack, stores, onChanged, onQr, paymentsByStore, canAddStores = true, onAttendance, editStore }: {
  /** Open straight on this store's form. */
  editStore?: string | null
  /** Stores are opened once the business is approved */
  canAddStores?: boolean
  /** Staff → Attendance (check-ins and payment alerts for staff). */
  onAttendance?: () => void
  open: boolean; onBack: () => void; stores: Store[]; onChanged: (stores: Store[]) => void; onQr: (id: string) => void
  paymentsByStore: Map<string, { total: number; count: number }>
}) {
  const terms = useBizTerms()
  const [view, setView] = useState<'stores' | 'staff'>('stores')
  const [editing, setEditing] = useState<Editing>(null)
  useEffect(() => { if (!open) { setView('stores'); setEditing(null) } }, [open])
  return (
    <BusinessScreen open={open} title={editing?.title ?? `${terms.stores} & staff`} onBack={editing?.back ?? onBack} step={editing?.title ?? ''}>
      {!editing && (
        <div className="px-5 pt-4">
          <div className="flex p-1 rounded-2xl bg-surface border border-card-border" role="tablist" aria-label="Stores or staff">
            {([['stores', terms.stores], ['staff', 'Staff']] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}
                className={`flex-1 min-h-[40px] rounded-xl text-sm font-semibold transition-colors ${view === id ? 'bg-card text-text-primary shadow-sm' : 'text-text-muted'}`}>
                {label}
              </button>
            ))}
          </div>
          {view === 'staff' && onAttendance && (
            <button type="button" onClick={onAttendance}
              className="mt-3 w-full flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-left active:bg-border/20">
              <span className="flex-1 min-w-0"><span className="block text-sm font-semibold text-text-primary">Attendance</span>
                <span className="block text-xs text-text-muted">Approve attendance and overtime · salary from days</span></span>
              <span aria-hidden className="text-text-muted">›</span>
            </button>
          )}
        </div>
      )}
      {view === 'stores'
        ? <StoresBody open={open} onEditing={setEditing} onChanged={onChanged} onQr={onQr} paymentsByStore={paymentsByStore} editFirst={editStore}
            addLockedNote={canAddStores ? undefined : 'You can add stores once your business is approved'} />
        : <StaffBody open={open} onEditing={setEditing} stores={stores} />}
    </BusinessScreen>
  )
}

