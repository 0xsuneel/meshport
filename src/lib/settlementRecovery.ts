// Recover one network of a settlement, from the settlement itself.
//
// A settlement leg is a CCTP claim into Arc: its USDC left the network
// (burned) and MeshPort mints it on Arc. When that mint is late or failed,
// this checks the chain first and then does what's needed - MeshPort's
// relayer mints it on Arc (no gas), or Circle is asked for a new
// attestation. The attested message fixes the recipient and amount, and a
// leg that already arrived is only marked arrived: nothing is minted twice.
//
// This is the settlement's own recovery: it never sends the business to the
// transfer Recover page (that one is for transfers and Bring only).
import { inspectCctp, retryClaimRelay, requestReattest, type CctpDiagnosis } from '@/lib/cctpRecovery'

export type LegRecovery = { tone: 'ok' | 'wait' | 'bad'; text: string }

/** What a check (or action) means for the business, in one sentence. */
export function recoveryText(d: CctpDiagnosis): LegRecovery {
  switch (d.state) {
    case 'already_minted': return { tone: 'ok', text: 'It arrived - it shows in your Arc balance.' }
    case 'relay_queued': return { tone: 'ok', text: 'Finishing it on Arc now - it arrives in a few minutes.' }
    case 'waiting_attestation': return { tone: 'wait', text: 'Circle is still confirming it. It finishes on its own - check again in a few minutes.' }
    case 'forwarder_only': return { tone: 'wait', text: 'Circle is delivering it. It usually finishes on its own.' }
    case 'reattest_requested':
    case 'reattest_pending': return { tone: 'wait', text: 'Asked Circle to confirm it again. Press Recover again in a few minutes.' }
    case 'reattest_failed': return { tone: 'bad', text: "Couldn't reach Circle. Try again in a few minutes - your money is safe." }
    case 'no_message': return { tone: 'bad', text: "Circle has no record of it yet. If it doesn't show soon, contact support." }
    case 'unsupported_chain': return { tone: 'bad', text: "This network can't be recovered here. Contact support." }
    default: return { tone: 'wait', text: d.detail || 'Checking…' }
  }
}

/** Check the leg's claim and finish it if it can be finished now. */
export async function recoverSettlementLeg(claimId: string): Promise<LegRecovery> {
  try {
    const d = await inspectCctp('claim', claimId)
    if (d.state === 'ready_relay') {
      await retryClaimRelay(claimId)
      return { tone: 'ok', text: 'Finished on Arc - it shows in your Arc balance in a moment.' }
    }
    if (d.state === 'needs_reattest') return recoveryText(await requestReattest('claim', claimId))
    return recoveryText(d)
  } catch (e) {
    const m = e instanceof Error ? e.message : ''
    return { tone: 'bad', text: m && m.length < 140 ? m : "Couldn't check it right now. Try again in a minute - your money is safe." }
  }
}

/** Sent this long ago and still not on Arc: offer Recover. */
export const LEG_STUCK_AFTER_MS = 20 * 60 * 1000
