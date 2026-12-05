import { describe, it, expect } from 'vitest'
import { timingRow, startMoveTimer, settleLeftOpen } from './moveTimings'

describe('timingRow', () => {
  it('rounds times, lowercases the wallet and trims long errors', () => {
    const row = timingRow({
      kind: 'transfer', wallet: '0xAbC', route: 'cctp', chain: 'Ethereum_Sepolia',
      steps: { passcode: 412.6, wallet_open: 1290.2, mint: 61000.9 }, totalMs: 61010.4,
      ok: false, error: 'x'.repeat(500), txHash: '0xhash',
    })
    expect(row.wallet_address).toBe('0xabc')
    expect(row.steps).toEqual({ passcode: 413, wallet_open: 1290, mint: 61001 })
    expect(row.total_ms).toBe(61010)
    expect(row.token).toBe('USDC')
    expect(row.error).toHaveLength(400) // room for the message and the underlying error
  })
})

describe('startMoveTimer', () => {
  it('keeps the first time a step is reached, and finishes once', () => {
    const t = startMoveTimer('swap')
    t.mark('approve-sent')
    t.mark('approve-sent')
    expect(t.finished).toBe(false)
    t.finish({ ok: true })
    expect(t.finished).toBe(true)
    t.finish({ ok: false }) // no second save
    t.mark('late') // ignored after finish
    expect(t.finished).toBe(true)
  })
})

describe('settleLeftOpen', () => {
  it('stops the total at the last step when the screen was left open', () => {
    // The cctpx transfer of 25 Nov: "approve" at 2.9 s, saved 4.4 days later.
    const r = settleLeftOpen({ steps: { wallet_open: 5, passcode: 5, approve: 2904 }, totalMs: 382_715_766, ok: false, error: 'screen closed before the end', outcome: false })
    expect(r.totalMs).toBe(2904)
    expect(r.steps.left_open_ms).toBe(382_715_766 - 2904)
    expect(r.error).toBe('screen closed before the end (screen left open 106.3 h after the last step)')
  })
  it('leaves a short close, a success and a real error as they are', () => {
    const steps = { passcode: 400, burn: 9000 }
    expect(settleLeftOpen({ steps, totalMs: 60_000, ok: false, error: 'x', outcome: false }).totalMs).toBe(60_000)
    expect(settleLeftOpen({ steps, totalMs: 3_600_000, ok: true, outcome: true }).totalMs).toBe(3_600_000)
    expect(settleLeftOpen({ steps, totalMs: 3_600_000, ok: false, error: 'Attestation timed out', outcome: true }).totalMs).toBe(3_600_000)
  })
  it('with no steps, counts from the start', () => {
    const r = settleLeftOpen({ steps: {}, totalMs: 20 * 60_000, ok: false, outcome: false })
    expect(r.totalMs).toBe(0)
    expect(r.error).toBe('unfinished (screen left open 20 min after the last step)')
  })
})
