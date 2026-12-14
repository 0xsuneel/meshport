import { supabase } from './supabase'

// Savings pots ("My savings" on the Save page). Money stays in the wallet;
// a pot is a labelled amount kept out of "Available to spend". Rows live in
// public.savings_pots (see supabase/migrations/20261214120000_savings_pots.sql).

export interface SavingsPot {
  id: string
  name: string
  emoji: string
  goal: number | null
  targetDate: string | null
  amount: number
  createdAt: string
}

const COLS = 'id, name, emoji, goal, target_date, amount, created_at'

function toPot(r: any): SavingsPot {
  return {
    id: r.id, name: r.name, emoji: r.emoji || '💰',
    goal: r.goal == null ? null : Number(r.goal),
    targetDate: r.target_date ?? null,
    amount: Number(r.amount) || 0,
    createdAt: r.created_at,
  }
}

export async function listPots(): Promise<SavingsPot[]> {
  const { data, error } = await supabase.from('savings_pots').select(COLS).order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []).map(toPot)
}

export async function createPot(p: { name: string; emoji: string; goal: number | null; targetDate: string | null }): Promise<SavingsPot> {
  const { data, error } = await supabase.from('savings_pots')
    .insert({ name: p.name.trim().slice(0, 40), emoji: p.emoji, goal: p.goal, target_date: p.targetDate })
    .select(COLS).single()
  if (error) throw error
  return toPot(data)
}

export async function updatePot(id: string, p: { name: string; emoji: string; goal: number | null; targetDate: string | null }): Promise<void> {
  const { error } = await supabase.from('savings_pots')
    .update({ name: p.name.trim().slice(0, 40), emoji: p.emoji, goal: p.goal, target_date: p.targetDate })
    .eq('id', id)
  if (error) throw error
}

/** Only an empty pot can be deleted (move the money back first). */
export async function deletePot(id: string): Promise<void> {
  const { error } = await supabase.from('savings_pots').delete().eq('id', id).eq('amount', 0)
  if (error) throw error
}

/** Adds (delta > 0) or moves back (delta < 0). Returns the pot's new amount. */
export async function movePot(id: string, delta: number): Promise<number> {
  const { data, error } = await supabase.rpc('savings_pot_move', { p_pot: id, p_delta: Math.round(delta * 1e6) / 1e6 })
  if (error) throw new Error(/Not enough/i.test(error.message) ? 'Not enough in this pot' : error.message)
  return Number(data) || 0
}

export const potsTotal = (pots: SavingsPot[]) => pots.reduce((s, p) => s + p.amount, 0)

/** "60% there" - 0..100, or null without a goal. */
export function potProgress(p: Pick<SavingsPot, 'amount' | 'goal'>): number | null {
  if (!p.goal) return null
  return Math.max(0, Math.min(100, (p.amount / p.goal) * 100))
}

/** What's free to spend: the wallet balance minus everything in pots. */
export const availableToSpend = (balance: number, saved: number) => Math.max(0, balance - saved)
