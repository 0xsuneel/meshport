import { describe, it, expect } from 'vitest'
import { trendBars, trendPeak, paymentMix } from './BizDesktopPanels'

const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 15, 0, 0); return x.toISOString() }
const daysAgo = (n: number, h = 12) => { const x = new Date(2026, 10, 29); x.setDate(x.getDate() - n); x.setHours(h, 0, 0, 0); return x.toISOString() }
const NOW = new Date(2026, 10, 29, 18, 0, 0)

describe('trendBars', () => {
  it('today: 24 hourly bars, only today counted', () => {
    const bars = trendBars('day', [
      { createdAt: at(NOW, 9), amount: 5 }, { createdAt: at(NOW, 9), amount: 2 },
      { createdAt: at(NOW, 14), amount: 10 }, { createdAt: daysAgo(1, 9), amount: 99 },
    ], NOW)
    expect(bars).toHaveLength(24)
    expect(bars[9].value).toBe(7)
    expect(bars[14].value).toBe(10)
    expect(bars.reduce((t, b) => t + b.value, 0)).toBe(17)
  })
  it('7 days: oldest first, today last, older sales left out', () => {
    const bars = trendBars('week', [
      { createdAt: daysAgo(0), amount: 4 }, { createdAt: daysAgo(6), amount: 3 }, { createdAt: daysAgo(7), amount: 50 },
    ], NOW)
    expect(bars).toHaveLength(7)
    expect(bars[6].value).toBe(4)
    expect(bars[0].value).toBe(3)
    expect(bars.reduce((t, b) => t + b.value, 0)).toBe(7)
  })
  it('30 days: 30 bars', () => {
    expect(trendBars('month', [{ createdAt: daysAgo(29), amount: 1 }], NOW)[0].value).toBe(1)
    expect(trendBars('month', [], NOW)).toHaveLength(30)
  })
})

describe('trendPeak', () => {
  it('names the busiest hour or best day', () => {
    const day = trendBars('day', [{ createdAt: at(NOW, 14), amount: 10 }, { createdAt: at(NOW, 9), amount: 2 }], NOW)
    expect(trendPeak('day', day)).toBe('Busiest hour: 2 PM')
    expect(trendPeak('week', [{ label: 'Mon', value: 1 }, { label: 'Tue', value: 5 }])).toBe('Best day: Tue')
  })
  it('null when there were no sales', () => {
    expect(trendPeak('week', [{ label: 'Mon', value: 0 }])).toBeNull()
  })
})

describe('paymentMix', () => {
  it('groups by how it was paid, biggest first, adding to 100%', () => {
    const mix = paymentMix([
      { tag: 'Shop QR', amount: 10 }, { tag: 'Bill', amount: 5 }, { tag: 'Shop QR', amount: 10 }, { tag: 'Link', amount: 5 },
    ])
    expect(mix.map(m => m.label)).toEqual(['Shop QR', 'Bill', 'Link'])
    expect(mix[0].total).toBe(20)
    expect(mix.reduce((t, m) => t + m.pct, 0)).toBe(100)
  })
  it('thirds still add to 100', () => {
    const mix = paymentMix([{ tag: 'A', amount: 1 }, { tag: 'B', amount: 1 }, { tag: 'C', amount: 1 }])
    expect(mix.reduce((t, m) => t + m.pct, 0)).toBe(100)
  })
  it('empty when nothing was paid', () => {
    expect(paymentMix([])).toEqual([])
    expect(paymentMix([{ tag: 'A', amount: 0 }])).toEqual([])
  })
})
