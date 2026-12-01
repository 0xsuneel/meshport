import { describe, it, expect } from 'vitest'
import { networkSteps, singleSteps, overallSteps } from './settleView'
import type { SettleProgressRow } from './types'

const NOW = Date.parse('2026-12-01T10:40:00Z')
const row = (over: Partial<SettleProgressRow> = {}): SettleProgressRow => ({
  id: 'l1', label: 'Base', logo: '', amount: '$250.00', stage: 'bridging', value: 250, fee: 0.03, leftNetwork: true, recoverable: true,
  burnHash: '0x8f3a00000000000000000000000000000000000000000000000000000000021c4', burnHref: 'https://x/tx', sentAt: '2026-12-01T10:38:00Z', ...over,
})

describe('settlement steps', () => {
  it('moving one network: approved → sent (link, fee) → Circle confirming → credited', () => {
    const s = singleSteps(row(), '2026-12-01T10:37:00Z', NOW)
    expect(s.map(x => [x.title, x.state])).toEqual([
      ['You approved it', 'done'], ['Sent from Base', 'done'], ['Circle is confirming', 'now'], ['Credited to your Arc balance', 'todo'],
    ])
    expect(s[1].link?.href).toBe('https://x/tx')
    expect(s[1].sub).toContain('fee $0.03')
  })
  it('still sending: the send step is current', () => {
    expect(networkSteps(row({ stage: 'sending', leftNetwork: false })).map(x => x.state)).toEqual(['now', 'todo', 'todo'])
  })
  it('arrived: every step done, with the Arc transaction', () => {
    const s = networkSteps(row({ stage: 'arrived', arrived: 249.97, arcHash: '0xabc', arcHref: 'https://arc/tx' }))
    expect(s.map(x => x.state)).toEqual(['done', 'done', 'done'])
    expect(s[2].link?.href).toBe('https://arc/tx')
  })
  it('stuck or failed after leaving: the middle step warns, with Recover and how long', () => {
    const s = networkSteps(row({ stuck: true }), NOW)
    expect(s[1]).toMatchObject({ title: 'Taking longer than usual', state: 'warn', recover: true, aside: '2 min' })
    expect(networkSteps(row({ stage: 'failed' }), NOW)[1].state).toBe('warn')
  })
  it('Settle all: balances checked (skips named) → sent from N → arriving "1 of 2" → complete', () => {
    const rows = [row({ stage: 'arrived', arrived: 349.97 }), row({ id: 'l2', label: 'Ethereum' }), row({ id: 'l3', label: 'Polygon', stage: 'skipped', leftNetwork: false })]
    const s = overallSteps(rows, '2026-12-01T10:37:00Z')
    expect(s[0].sub).toBe('3 networks · Polygon skipped')
    expect(s[1]).toMatchObject({ title: 'Sent from 2 networks', state: 'done' })
    expect(s[2]).toMatchObject({ state: 'now', aside: '1 of 2' })
    expect(s[3].state).toBe('todo')
  })
})
