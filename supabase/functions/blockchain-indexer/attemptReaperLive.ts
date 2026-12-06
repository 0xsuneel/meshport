// supabase/functions/blockchain-indexer/attemptReaperLive.ts
//
// Real Supabase wiring for attemptReaper.ts. All of the scope-safety lives
// in findStaleCreatedAttempts's query filter and dropAttemptAndFailIntent's
// two WHERE-guarded updates -- see attemptReaper.ts's own header for why
// each constraint is there.

import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { computeStaleCutoffIso } from './attemptReaper.ts'
import type { AttemptReaperUpdateRepository, StaleCreatedAttempt } from './attemptReaper.ts'

const REAPED_FEATURES = ['pay', 'bulkpay', 'swap'] as const

export async function findStaleCreatedAttempts(
  supabase: SupabaseClient,
  boundHours: number,
): Promise<StaleCreatedAttempt[]> {
  const cutoff = computeStaleCutoffIso(boundHours)
  const { data, error } = await supabase
    .from('transaction_attempts')
    .select('id, intent_id, chain_id, created_at, transaction_intents!inner(feature, status)')
    .eq('status', 'CREATED')
    .is('tx_hash', null)
    .in('transaction_intents.feature', [...REAPED_FEATURES])
    .in('transaction_intents.status', ['SUBMITTED', 'AUTHORIZING'])
    .lt('created_at', cutoff)
    .limit(100)
  if (error) {
    console.error('[attempt-reaper] findStaleCreatedAttempts failed:', error.message)
    return []
  }
  return ((data ?? []) as Array<Record<string, unknown>>).map(r => {
    const intent = r.transaction_intents as { feature: string } | { feature: string }[]
    const feature = Array.isArray(intent) ? intent[0]?.feature : intent?.feature
    return {
      id: r.id as string,
      intentId: r.intent_id as string,
      chainId: r.chain_id as string,
      createdAt: r.created_at as string,
      feature: feature ?? 'unknown',
    }
  })
}

export function makeLiveAttemptReaperUpdateRepository(supabase: SupabaseClient): AttemptReaperUpdateRepository {
  return {
    async dropAttemptAndFailIntent(attemptId, intentId) {
      const { data: dropped, error: attemptErr } = await supabase
        .from('transaction_attempts')
        // Never sent (tx_hash null): free its nonce too, like pay-intent's
        // reclaim does - a closed row that kept it left a gap every later
        // payment from the wallet waited behind on Arc, forever.
        .update({ status: 'DROPPED', nonce: null, failure_code: 'REAPED_NEVER_SENT' })
        .eq('id', attemptId)
        .eq('status', 'CREATED')
        .is('tx_hash', null)
        .select('id')
      if (attemptErr) {
        console.error('[attempt-reaper] dropAttemptAndFailIntent (attempt) failed:', attemptErr.message)
        return
      }
      // If the guarded update matched nothing, something else already
      // resolved this attempt between the sweep's SELECT and this UPDATE
      // (a real recovery landing, or a concurrent reaper run) -- correctly
      // leave the intent alone in that case rather than failing an intent
      // whose attempt just legitimately succeeded.
      if (!dropped?.length) return
      const { error: intentErr } = await supabase
        .from('transaction_intents')
        .update({ status: 'FAILED', completed_at: new Date().toISOString() })
        .eq('id', intentId)
        // AUTHORIZING too: its background move to SUBMITTED can fail.
        .in('status', ['SUBMITTED', 'AUTHORIZING'])
      if (intentErr) console.error('[attempt-reaper] dropAttemptAndFailIntent (intent) failed:', intentErr.message)
    },
  }
}

/**
 * Intents left at AUTHORIZING with no attempt at all: the payment screen
 * was abandoned before anything was signed or sent (26 Nov 2026: one sat
 * open for over a week). AUTHORIZING -> CANCELLED is a valid transition
 * (server/transactionStateMachine/transitions.ts). Guarded on status and
 * on there still being no attempt, so a late attempt wins.
 */
export async function cancelAbandonedIntents(supabase: SupabaseClient, boundHours: number): Promise<string[]> {
  const cutoff = computeStaleCutoffIso(boundHours)
  const { data, error } = await supabase
    .from('transaction_intents')
    .select('id, transaction_attempts(id)')
    .eq('status', 'AUTHORIZING')
    .in('feature', [...REAPED_FEATURES])
    .lt('created_at', cutoff)
    .limit(100)
  if (error) { console.error('[attempt-reaper] cancelAbandonedIntents query failed:', error.message); return [] }
  const cancelled: string[] = []
  for (const r of (data ?? []) as Array<{ id: string; transaction_attempts: unknown[] | null }>) {
    if ((r.transaction_attempts ?? []).length > 0) continue
    const { count } = await supabase.from('transaction_attempts').select('id', { count: 'exact', head: true }).eq('intent_id', r.id)
    if ((count ?? 1) > 0) continue
    const { data: upd, error: uErr } = await supabase
      .from('transaction_intents')
      .update({ status: 'CANCELLED', completed_at: new Date().toISOString(), failure_code: 'ABANDONED_BEFORE_SEND' })
      .eq('id', r.id).eq('status', 'AUTHORIZING')
      .select('id')
    if (uErr) { console.error('[attempt-reaper] cancel', r.id, 'failed:', uErr.message); continue }
    if (upd?.length) cancelled.push(r.id)
  }
  return cancelled
}
