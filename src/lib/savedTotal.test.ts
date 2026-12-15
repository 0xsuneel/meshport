import { describe, expect, it } from 'vitest'
import { dipsIntoPots, potsHoldMessage } from './savedTotal'

describe('dipsIntoPots', () => {
  it('flags an amount that only fits by using pot money', () => {
    expect(dipsIntoPots(50, 100, 80)).toBe(true)
  })
  it('allows an amount within what is left after pots', () => {
    expect(dipsIntoPots(20, 100, 80)).toBe(false)
  })
  it('leaves amounts over the whole balance to the normal check', () => {
    expect(dipsIntoPots(150, 100, 80)).toBe(false)
  })
  it('does nothing without pots', () => {
    expect(dipsIntoPots(99, 100, 0)).toBe(false)
  })
  it('says how much is held', () => {
    expect(potsHoldMessage(80)).toContain('$80')
  })
})
