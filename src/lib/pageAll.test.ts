import { describe, it, expect } from 'vitest'
import { pageAll } from './pageAll'

const table = Array.from({ length: 2_350 }, (_, i) => i)
const reader = (calls: Array<[number, number]>) => (from: number, to: number) => {
  calls.push([from, to])
  return Promise.resolve({ data: table.slice(from, to + 1), error: null })
}

describe('pageAll', () => {
  it('reads every page past 1,000 rows', async () => {
    const calls: Array<[number, number]> = []
    const { rows, error } = await pageAll(reader(calls), 20_000)
    expect(error).toBeNull()
    expect(rows).toHaveLength(2_350)
    expect(calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
  })
  it('stops at the limit', async () => {
    const calls: Array<[number, number]> = []
    const { rows } = await pageAll(reader(calls), 1_200)
    expect(rows).toHaveLength(1_200)
    expect(calls).toEqual([[0, 999], [1000, 1199]])
  })
  it('keeps what it read when a page fails', async () => {
    let n = 0
    const { rows, error } = await pageAll((from, to) => Promise.resolve(n++ === 0
      ? { data: table.slice(from, to + 1), error: null }
      : { data: null, error: { message: 'boom' } }), 5_000)
    expect(rows).toHaveLength(1_000)
    expect(error?.message).toBe('boom')
  })
})
