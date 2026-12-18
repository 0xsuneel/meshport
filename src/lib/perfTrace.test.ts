import { describe, it, expect, vi, beforeEach } from 'vitest'

const reports: string[] = []
vi.mock('./errorReport', () => ({ reportPerf: (l: string) => reports.push(l) }))

import { markStartup, startupTimings, reportPayment, noteSignParts, resetPerfTrace, sendStartupReport, noteStartupDetail, payApprovedVia } from './perfTrace'

const flush = () => new Promise(r => setTimeout(r, 5))

describe('perf trace', () => {
  beforeEach(() => { resetPerfTrace(); reports.length = 0 })

  it('each startup mark counts once; signer + first RPC make the app ready for a first action', async () => {
    markStartup('signer')
    const first = startupTimings().signer
    markStartup('signer')
    expect(startupTimings().signer).toBe(first)
    expect(startupTimings().actionReady).toBeUndefined()
    markStartup('rpc')
    expect(startupTimings().actionReady).toBeDefined()
    await flush()
    expect(reports.length).toBe(1)
    expect(reports[0]).toMatch(/^\[perf startup\] (cold|reload), since page load \(s\): .*signer .*rpc .*actionReady/)
  })

  it('one startup line per page load', async () => {
    markStartup('shell'); sendStartupReport(); sendStartupReport()
    await flush()
    expect(reports.length).toBe(1)
  })

  it('the startup line carries when the first RPC was sent, the provider, and non-time facts', async () => {
    markStartup('provider', 400); markStartup('rpcSent', 1500); markStartup('rpc', 1700); markStartup('signer', 900)
    noteStartupDetail('direct', 'timeout:4000ms'); noteStartupDetail('direct', 'ok:80ms')
    noteStartupDetail('reloads', '1:timeout'); noteStartupDetail('reloads', '2:timeout', true)
    await flush()
    expect(reports[0]).toContain('provider 0.40')
    expect(reports[0]).toContain('rpcSent 1.50, rpc 1.70')
    expect(reports[0]).toContain('[direct=timeout:4000ms reloads=2:timeout]')
  })

  it('a payment line says how it was approved: typed passcode or fingerprint, once', async () => {
    // One payment at a time, as in the app (vitest delivers only the first of
    // several same-instant dynamic imports of a mocked module).
    payApprovedVia(true)
    reportPayment({ sign: 2900, broadcast: 900 }, 'success')
    await flush()
    payApprovedVia(false)
    reportPayment({ sign: 2700, broadcast: 800 }, 'success')
    await flush()
    reportPayment({ sign: 2600, broadcast: 800 }, 'success')
    await vi.waitFor(() => expect(reports.length).toBe(3))
    expect(reports[0]).toMatch(/\(success, via fingerprint\)$/)
    expect(reports[1]).toMatch(/\(success, via pin\)$/)
    expect(reports[2]).toMatch(/\(success\)$/) // not carried over to the next payment
  })

  it('a payment line splits the signing time, once', async () => {
    noteSignParts({ session: 2, ask: 800, circle: 3100 })
    reportPayment({ sign: 3902, broadcast: 900 }, 'success')
    await flush()
    reportPayment({ sign: 3000, broadcast: 900 }, 'success')
    await vi.waitFor(() => expect(reports.length).toBe(2))
    expect(reports[0]).toContain('sign 3.90 [session 0.00 ask 0.80 circle 3.10], broadcast 0.90')
    expect(reports[1]).not.toContain('session')
  })

  it('a payment line shows the ping time and whether the SDK was warm', async () => {
    noteSignParts({ session: 2, ask: 800, circle: 3100, ping: 140, warm: true })
    reportPayment({ sign: 3902 }, 'success')
    await vi.waitFor(() => expect(reports.length).toBe(1))
    expect(reports[0]).toContain('[session 0.00 ask 0.80 circle 3.10 ping 0.14 warm yes]')
  })

  it('a payment line carries stage durations and the outcome only', async () => {
    reportPayment({ prepare: 120, sign: 900, broadcast: 650 }, 'success')
    await flush()
    expect(reports[0]).toBe('[perf pay] prepare 0.12, sign 0.90, broadcast 0.65, confirm - (success)')
  })
})
