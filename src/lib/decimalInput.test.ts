import { describe, it, expect } from 'vitest'
import { normalizeDecimalInput as n } from './decimalInput'

describe('normalizeDecimalInput', () => {
  it('reads a decimal comma', () => {
    expect(n('12,50')).toBe('12.50')
    expect(n('2,5')).toBe('2.5')
    expect(n('19,5')).toBe('19.5')
    expect(n('1.500,50')).toBe('1500.50')
  })
  it('keeps a decimal point and drops comma thousands', () => {
    expect(n('12.50')).toBe('12.50')
    expect(n('1,500.50')).toBe('1500.50')
    expect(n('1,500')).toBe('1500')
    expect(n('1,234,567')).toBe('1234567')
  })
  it('leaves plain numbers alone', () => {
    expect(n('150')).toBe('150')
    expect(n('')).toBe('')
  })
})
