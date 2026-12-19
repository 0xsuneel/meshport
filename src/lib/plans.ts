// Business → Plans (19 Dec): customers on a plan (school fees, rent, gym
// membership) pay an amount every week or month. Charging what's due puts it
// in their credit book (Customers → Owes you), where reminders and pay links
// already work.
import { supabase } from '@/lib/supabase'

export type PlanMember = { id: string; customerId: string; itemId: string | null; planName: string; amount: number
  every: 'week' | 'month'; nextDue: string; active: boolean; lastChargedOn: string | null }

const mapMember = (r: any): PlanMember => ({ id: r.id, customerId: r.customer_id, itemId: r.item_id ?? null, planName: r.plan_name, amount: Number(r.amount),
  every: r.every, nextDue: r.next_due, active: !!r.active, lastChargedOn: r.last_charged_on ?? null })

const e2e = () => { try { return import.meta.env.VITE_E2E === '1' && localStorage.getItem('meshport_e2e_business') === '1' } catch { return false } }
const fail = (e: { message: string } | null) => { if (e) throw new Error(e.message.replace(/^.*?ERROR:\s*/, '')) }

export async function listPlanMembers(): Promise<PlanMember[]> {
  if (e2e()) return e2eMembers
  const { data, error } = await supabase.from('business_plan_members').select('*').order('next_due').limit(1000)
  fail(error)
  return (data ?? []).map(mapMember)
}

export async function savePlanMember(m: Omit<PlanMember, 'id' | 'lastChargedOn' | 'active'> & { id?: string; active?: boolean }): Promise<void> {
  const row = { customer_id: m.customerId, item_id: m.itemId, plan_name: m.planName.trim(), amount: m.amount, every: m.every, next_due: m.nextDue, active: m.active ?? true }
  if (e2e()) { const x = mapMember({ ...row, id: m.id ?? `m${Date.now()}` }); e2eMembers = [...e2eMembers.filter(y => y.id !== x.id), x]; return }
  const { error } = m.id ? await supabase.from('business_plan_members').update(row).eq('id', m.id) : await supabase.from('business_plan_members').insert(row)
  fail(error)
}

export async function removePlanMember(id: string): Promise<void> {
  if (e2e()) { e2eMembers = e2eMembers.filter(m => m.id !== id); return }
  const { error } = await supabase.from('business_plan_members').delete().eq('id', id)
  fail(error)
}

/** Charge every plan due today or earlier; returns how many were charged. */
export async function chargeDuePlans(): Promise<number> {
  if (e2e()) {
    const due = dueMembers(e2eMembers)
    e2eMembers = e2eMembers.map(m => due.includes(m) ? { ...m, lastChargedOn: m.nextDue, nextDue: nextDate(m.nextDue, m.every) } : m)
    return due.length
  }
  const { data, error } = await supabase.rpc('business_plans_charge_due')
  fail(error)
  return Number(data) || 0
}

// ── Pure helpers ───────────────────────────────────────────────────────────
const today = (now = new Date()) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

/** The due date one period on (a month keeps the day, as Postgres does: Jan 31 → Feb 28). */
export function nextDate(day: string, every: 'week' | 'month'): string {
  const [y, m, d] = day.split('-').map(Number)
  if (every === 'week') return today(new Date(y, m - 1, d + 7))
  const last = new Date(y, m + 1, 0).getDate()
  return today(new Date(y, m, Math.min(d, last)))
}

export const dueMembers = (list: PlanMember[], now = new Date()) => list.filter(m => m.active && m.nextDue <= today(now))
export const dueTotal = (list: PlanMember[], now = new Date()) => Math.round(dueMembers(list, now).reduce((t, m) => t + m.amount, 0) * 100) / 100
/** What the plans bring in a month (weekly × 52 / 12). */
export const monthlyValue = (list: PlanMember[]) => Math.round(list.filter(m => m.active).reduce((t, m) => t + (m.every === 'week' ? m.amount * 52 / 12 : m.amount), 0) * 100) / 100

const day = (offset: number) => { const d = new Date(); d.setDate(d.getDate() + offset); return today(d) }
let e2eMembers: PlanMember[] = [
  { id: 'm1', customerId: 'k1', itemId: null, planName: 'Monthly membership', amount: 30, every: 'month', nextDue: day(-1), active: true, lastChargedOn: null },
  { id: 'm2', customerId: 'k3', itemId: null, planName: 'Monthly membership', amount: 30, every: 'month', nextDue: day(12), active: true, lastChargedOn: day(-18) },
]
