// Business → Members (19 Dec, recurring businesses): who is on which plan,
// when they next pay, and Charge due - each due plan goes into the member's
// credit book (Customers → Owes you), where reminders and pay links work.
import { useEffect, useMemo, useState } from 'react'
import { Repeat, Plus, Trash2 } from 'lucide-react'
import { useUIStore } from '@/store'
import { errorText } from '@/lib/errorText'
import { appLocale } from '@/lib/appLocale'
import { usd } from '@/lib/counterSales'
import type { SavedItem } from '@/lib/businessItems'
import type { LedgerCustomer } from '@/lib/businessLedger'
import { chargeDuePlans, dueMembers, dueTotal, listPlanMembers, monthlyValue, removePlanMember, savePlanMember, type PlanMember } from '@/lib/plans'
import { BusinessScreen, ListSkeleton } from './ui'
import { card, input, fieldLabel, RED, Primary, Chips, MoneyField, Empty, num } from './counterUi'

const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export function PlansScreen({ open, onBack, items, customers, onCharged, onCustomers }: {
  open: boolean; onBack: () => void; items: SavedItem[]; customers: LedgerCustomer[]
  /** After Charge due: reload the credit book. */ onCharged: () => void
  /** No customers yet: add them first. */ onCustomers: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [list, setList] = useState<PlanMember[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [f, setF] = useState({ customerId: '', itemId: '', name: '', amount: '', every: 'month' as 'week' | 'month', first: todayStr() })
  const [busy, setBusy] = useState(false)
  const reload = () => listPlanMembers().then(setList).catch(() => setList([]))
  useEffect(() => { if (open) reload(); else setAdding(false) }, [open])

  const due = useMemo(() => dueMembers(list ?? []), [list])
  const nameOf = (id: string) => customers.find(c => c.id === id)?.name ?? 'Customer'
  const charge = async () => {
    if (!window.confirm(`Charge ${due.length} due plan${due.length === 1 ? '' : 's'} (${usd(dueTotal(list ?? []))})? Each goes into the member's credit book.`)) return
    setBusy(true)
    try { const n = await chargeDuePlans(); reload(); onCharged(); toast(`${n} plan${n === 1 ? '' : 's'} charged · remind them from Customers → Owes you`, 'success') }
    catch (e) { toast(errorText(e, 'Could not charge'), 'error') } finally { setBusy(false) }
  }
  const save = async () => {
    setBusy(true)
    try {
      await savePlanMember({ customerId: f.customerId, itemId: f.itemId || null, planName: f.name, amount: num(f.amount), every: f.every, nextDue: f.first })
      reload(); setAdding(false); toast(`${nameOf(f.customerId)} added`, 'success')
    } catch (e) { toast(errorText(e, 'Could not save'), 'error') } finally { setBusy(false) }
  }
  const remove = async (m: PlanMember) => {
    if (!window.confirm(`Take ${nameOf(m.customerId)} off ${m.planName}? What they already owe stays.`)) return
    try { await removePlanMember(m.id); reload() } catch (e) { toast(errorText(e, 'Could not remove'), 'error') }
  }
  const pickPlan = (it: SavedItem) => setF(x => ({ ...x, itemId: it.id, name: it.name, amount: String(it.price) }))
  const fmt = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })

  return (
    <BusinessScreen open={open} title={adding ? 'Add member' : 'Members'} step={adding ? 'add' : ''} onBack={() => adding ? setAdding(false) : onBack()}
      footer={adding ? <Primary busy={busy} disabled={!f.customerId || !f.name.trim() || !(num(f.amount) > 0) || !f.first} onClick={() => void save()}>Add member</Primary>
        : due.length > 0 ? <Primary busy={busy} busyText="Charging…" onClick={() => void charge()}>Charge due · {usd(dueTotal(list ?? []))}</Primary>
        : <Primary onClick={() => customers.length ? setAdding(true) : onCustomers()}><span className="inline-flex items-center gap-1.5"><Plus className="size-4" /> Add member</span></Primary>}>
      {!adding && (
        <div className="px-5 pt-1 pb-6 flex flex-col gap-3">
          {(list?.length ?? 0) > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {([['Members', String(list!.filter(m => m.active).length), ''], ['A month', usd(monthlyValue(list!)), ''], ['Due now', String(due.length), due.length ? RED : '']] as const).map(([l, v, c]) => (
                <div key={l} className={`${card} px-3 py-2.5`}><p className="text-[11px] text-text-muted">{l}</p><p className="text-[16px] font-extrabold tabular-nums" style={c ? { color: c } : undefined}>{v}</p></div>
              ))}
            </div>
          )}
          {list === null ? <ListSkeleton rows={3} /> : list.length === 0 ? (
            <Empty icon={<Repeat className="size-5" />} title="No members yet" hint="Add who pays you every week or month - fees, rent, memberships. Charge due puts it in their credit book." />
          ) : (
            <div className={`${card} overflow-hidden divide-y divide-border`}>
              {list.map(m => {
                const isDue = due.includes(m)
                return (
                  <div key={m.id} className="flex items-center gap-3 px-4 py-3">
                    <span className="flex-1 min-w-0">
                      <span className="block text-[15px] font-semibold truncate">{nameOf(m.customerId)}</span>
                      <span className="block text-[12px] text-text-muted truncate">{m.planName} · {usd(m.amount)}/{m.every}</span>
                    </span>
                    <span className="text-right">
                      <span className="block text-[12px] font-bold" style={{ color: isDue ? RED : undefined }}>{isDue ? 'Due' : 'Next'} {fmt(m.nextDue)}</span>
                      {m.lastChargedOn && <span className="block text-[11px] text-text-muted">Charged {fmt(m.lastChargedOn)}</span>}
                    </span>
                    <button type="button" aria-label={`Remove ${nameOf(m.customerId)}`} onClick={() => void remove(m)} className="size-8 grid place-items-center rounded-full text-text-muted"><Trash2 className="size-4" /></button>
                  </div>
                )
              })}
            </div>
          )}
          {due.length > 0 && <button type="button" onClick={() => setAdding(true)} className="self-start inline-flex items-center gap-1 text-[14px] font-bold text-brand-text"><Plus className="size-4" /> Add member</button>}
        </div>
      )}
      {adding && (
        <div className="px-5 pt-2 pb-6 flex flex-col gap-4">
          <div><span className={fieldLabel}>Customer</span>
            <select className={input} value={f.customerId} aria-label="Customer" onChange={e => setF({ ...f, customerId: e.target.value })}>
              <option value="">Pick a customer</option>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select></div>
          {items.length > 0 && <div><span className={fieldLabel}>Plan</span>
            <Chips size="sm" value={f.itemId || null} onPick={id => { const it = items.find(i => i.id === id); if (it) pickPlan(it) }} options={items.map(i => ({ id: i.id, label: `${i.name} · ${usd(i.price)}` }))} /></div>}
          <div className="grid grid-cols-2 gap-3">
            <div><span className={fieldLabel}>Name</span><input className={input} value={f.name} maxLength={80} placeholder="e.g. Monthly fee" aria-label="Plan name" onChange={e => setF({ ...f, name: e.target.value, itemId: '' })} /></div>
            <div><span className={fieldLabel}>Amount</span><MoneyField label="Amount" value={f.amount} onChange={amount => setF({ ...f, amount })} /></div>
          </div>
          <div><span className={fieldLabel}>Every</span><Chips size="sm" value={f.every} onPick={every => setF({ ...f, every })} options={[{ id: 'month', label: 'Month' }, { id: 'week', label: 'Week' }]} /></div>
          <div><span className={fieldLabel}>First due</span><input type="date" className={input} value={f.first} aria-label="First due" onChange={e => setF({ ...f, first: e.target.value })} /></div>
        </div>
      )}
    </BusinessScreen>
  )
}
