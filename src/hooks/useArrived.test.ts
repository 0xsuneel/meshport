import { describe, it, expect, vi } from 'vitest'
import { pollUntil } from './useArrived'

describe('pollUntil', () => {
  it('asks again until the amount is known, also after an error', async () => {
    const lookup = vi.fn()
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('rpc'))
      .mockResolvedValueOnce(9.99615)
    expect(await pollUntil(lookup, () => true, 0, 5)).toBe(9.99615)
    expect(lookup).toHaveBeenCalledTimes(3)
  })

  it('gives up after its tries, and stops when the screen is left', async () => {
    const never = vi.fn().mockResolvedValue(null)
    expect(await pollUntil(never, () => true, 0, 3)).toBeNull()
    expect(never).toHaveBeenCalledTimes(3)
    never.mockClear()
    expect(await pollUntil(never, () => false, 0, 3)).toBeNull()
    expect(never).not.toHaveBeenCalled()
  })
})
