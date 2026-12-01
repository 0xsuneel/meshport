import { describe, it, expect, vi, beforeEach } from 'vitest'

const inspect = vi.fn(), relay = vi.fn(), reattest = vi.fn()
vi.mock('@/lib/cctpRecovery', () => ({
  inspectCctp: (...a: unknown[]) => inspect(...a), retryClaimRelay: (...a: unknown[]) => relay(...a), requestReattest: (...a: unknown[]) => reattest(...a),
}))
import { recoverSettlementLeg } from './settlementRecovery'

describe('recoverSettlementLeg: recover a settlement network on the settlement', () => {
  beforeEach(() => { inspect.mockReset(); relay.mockReset(); reattest.mockReset() })
  it('ready: MeshPort mints it on Arc', async () => {
    inspect.mockResolvedValue({ state: 'ready_relay' }); relay.mockResolvedValue({ state: 'already_minted' })
    await expect(recoverSettlementLeg('c1')).resolves.toMatchObject({ tone: 'ok' })
    expect(inspect).toHaveBeenCalledWith('claim', 'c1'); expect(relay).toHaveBeenCalledWith('c1')
  })
  it('already arrived: nothing minted twice', async () => {
    inspect.mockResolvedValue({ state: 'already_minted' })
    await expect(recoverSettlementLeg('c1')).resolves.toMatchObject({ tone: 'ok' }); expect(relay).not.toHaveBeenCalled()
  })
  it('expired attestation: asks Circle again', async () => {
    inspect.mockResolvedValue({ state: 'needs_reattest' }); reattest.mockResolvedValue({ state: 'reattest_requested' })
    await expect(recoverSettlementLeg('c1')).resolves.toMatchObject({ tone: 'wait' }); expect(reattest).toHaveBeenCalledWith('claim', 'c1')
  })
  it('still being confirmed, or an error: says so, money is safe', async () => {
    inspect.mockResolvedValue({ state: 'waiting_attestation' })
    await expect(recoverSettlementLeg('c1')).resolves.toMatchObject({ tone: 'wait' })
    inspect.mockRejectedValue(new Error('x'.repeat(200)))
    await expect(recoverSettlementLeg('c1')).resolves.toMatchObject({ tone: 'bad', text: expect.stringContaining('money is safe') })
  })
})
