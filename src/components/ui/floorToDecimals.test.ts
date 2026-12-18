import { describe, it, expect } from 'vitest'
import { floorToDecimals } from './AmountKeypad'

describe('floorToDecimals (Max buttons)', () => {
  it('never rounds up past the balance', () => {
    expect(floorToDecimals(9.9876546789, 6)).toBe('9.987654')
    expect(floorToDecimals(12.3456, 3)).toBe('12.345')
  })
  it('keeps exact values and trims zeros', () => {
    expect(floorToDecimals(12.345, 3)).toBe('12.345')
    expect(floorToDecimals(5, 6)).toBe('5')
    expect(floorToDecimals(0.1 + 0.2, 6)).toBe('0.3')
  })
  it('writes tiny cirBTC amounts in plain digits', () => {
    expect(floorToDecimals(0.0000001, 8)).toBe('0.0000001')
  })
  it('gives 0 for nothing to send', () => {
    expect(floorToDecimals(0, 6)).toBe('0')
    expect(floorToDecimals(-1, 6)).toBe('0')
  })
})
