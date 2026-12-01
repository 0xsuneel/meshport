// src/lib/paymentAlertLog.ts
//
// When each "Payment received" alert actually reached the merchant: the card
// shown, and how its voice came out (clips, device speech, blocked until a
// tap, said after the tap). Written to payment_alert_log through
// log_payment_alert (the business's own wallet only), so alert timing can be
// checked per payment against when it was paid and detected. Best effort:
// never slows or breaks the alert.
import { supabase } from '@/lib/supabase'
import type { VoiceOutcome } from '@/lib/voiceAlerts'

export type AlertEvent = 'card' | 'voice' | 'voice_speech' | 'voice_blocked' | 'voice_tap'

export function alertEventFor(o: VoiceOutcome): AlertEvent | null {
  switch (o) {
    case 'clips': return 'voice'
    case 'speech': return 'voice_speech'
    case 'blocked': return 'voice_blocked'
    case 'tap': return 'voice_tap'
    default: return null // the chime alone (below the spoken amount)
  }
}

export function logPaymentAlert(wallet: string | null | undefined, p: { chain: string; txHash: string; createdAt?: string }, event: AlertEvent | null): void {
  if (!wallet || !event || !p.txHash) return
  void supabase.rpc('log_payment_alert', {
    p_wallet: wallet, p_chain: p.chain, p_tx: p.txHash, p_event: event, p_detected_at: p.createdAt ?? null,
  }).then(() => {}, () => {})
}
