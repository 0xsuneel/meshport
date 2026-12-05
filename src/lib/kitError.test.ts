import { describe, it, expect } from 'vitest'
import { kitErrorOf, causeMessages, isExpectedRefusal, isUserCancel } from './kitError'
import { classifyFailure } from './failure'

const wrap = (message: string, o: { cause: unknown }) => Object.assign(new Error(message), o)

// Shaped like @circle-fin/app-kit's KitError (duck-typed on purpose).
function kit(type: string, code: number, message: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), { name: 'KIT', type, code, recoverability: 'FATAL', ...extra })
}

describe('kitErrorOf', () => {
  it('finds the kit error itself', () => {
    expect(kitErrorOf(kit('BALANCE', 9001, 'Insufficient USDC'))?.code).toBe(9001)
  })
  it('finds a kit error wrapped as a cause', () => {
    const outer = wrap('Swap failed', { cause: kit('LIQUIDITY', 11001, 'Not enough liquidity') })
    expect(kitErrorOf(outer)?.type).toBe('LIQUIDITY')
  })
  it('finds one in cause.trace.rawError', () => {
    const outer = Object.assign(new Error('x'), { cause: { trace: { rawError: kit('INPUT', 1001, 'bad route') } } })
    expect(kitErrorOf(outer)?.type).toBe('INPUT')
  })
  it('ignores plain errors and stops after a few levels', () => {
    expect(kitErrorOf(new Error('boom'))).toBeNull()
    let e: any = kit('BALANCE', 9001, 'deep')
    for (let i = 0; i < 10; i++) e = wrap('wrap', { cause: e })
    expect(kitErrorOf(e)).toBeNull()
  })
  it('ignores objects that only look partly like a kit error', () => {
    expect(kitErrorOf({ code: 9001, type: 'NOT_A_TYPE', message: 'x' })).toBeNull()
    expect(kitErrorOf({ code: 4001, message: 'User rejected' })).toBeNull()
  })
})

describe('causeMessages', () => {
  it('lists the causes, outermost first, without repeats', () => {
    const e = wrap('top', { cause: wrap('middle', { cause: new Error('middle') }) })
    expect(causeMessages(e)).toEqual(['middle'])
  })
})

describe('isExpectedRefusal / isUserCancel', () => {
  it('balance, liquidity and input refusals are expected', () => {
    expect(isExpectedRefusal(kit('BALANCE', 9001, 'x'))).toBe(true)
    expect(isExpectedRefusal(kit('LIQUIDITY', 11001, 'x'))).toBe(true)
    expect(isExpectedRefusal(wrap('wrap', { cause: kit('INPUT', 1098, 'x') }))).toBe(true)
  })
  it('a cancelled wallet popup is expected', () => {
    expect(isUserCancel(Object.assign(new Error('no'), { code: 4001 }))).toBe(true)
    expect(isUserCancel(kit('INPUT', 1099, 'User cancelled'))).toBe(true)
    expect(isExpectedRefusal(Object.assign(new Error('no'), { code: 'ACTION_REJECTED' }))).toBe(true)
  })
  it('network, rpc, on-chain and plain errors are not', () => {
    expect(isExpectedRefusal(kit('NETWORK', 3002, 'timeout'))).toBe(false)
    expect(isExpectedRefusal(kit('ONCHAIN', 5001, 'reverted'))).toBe(false)
    expect(isExpectedRefusal(new Error('boom'))).toBe(false)
  })
})

describe('classifyFailure with App Kit errors', () => {
  it('not enough token / gas', () => {
    expect(classifyFailure(kit('BALANCE', 9001, 'Insufficient USDC balance on Base')).code).toBe('insufficient_funds')
    expect(classifyFailure(kit('BALANCE', 9002, 'Insufficient ETH for gas')).code).toBe('insufficient_gas')
  })
  it('liquidity and rate limit are definite, with their own sentence', () => {
    const l = classifyFailure(kit('LIQUIDITY', 11001, 'x'))
    expect(l).toMatchObject({ code: 'service_unavailable', definite: true })
    expect(l.message).toMatch(/liquidity/i)
    expect(classifyFailure(kit('RATE_LIMIT', 4001_0, 'x')).message).toMatch(/too many requests/i)
  })
  it("an input error keeps the kit's own words", () => {
    const f = classifyFailure(kit('INPUT', 1001, 'Source and destination networks must be different'))
    expect(f).toMatchObject({ code: 'unknown', definite: true })
    expect(f.message).toBe('Source and destination networks must be different - nothing was sent.')
  })
  it('a resumable error is never "nothing was sent"', () => {
    const f = classifyFailure(kit('INPUT', 1098, 'Mint step failed', { recoverability: 'RESUMABLE' }))
    expect(f).toMatchObject({ code: 'uncertain', definite: false })
  })
  it('"outcome unknown" stays uncertain even though the kit says FATAL', () => {
    const f = classifyFailure(kit('INPUT', 1098, 'Deposit outcome unknown: 0xabc. Check its status before retrying.'))
    expect(f.definite).toBe(false)
  })
  it('network / rpc kit errors still go through the text checks (may have been sent)', () => {
    expect(classifyFailure(kit('NETWORK', 3002, 'Request timed out')).code).toBe('uncertain')
  })
  it('kit user-cancel is cancelled', () => {
    expect(classifyFailure(kit('INPUT', 1099, 'User cancelled the signature')).code).toBe('cancelled')
  })
  it('reads the revert reason from a wrapped cause', () => {
    const e = wrap('Transaction reverted', { cause: new Error('execution reverted: Amount too small') })
    expect(classifyFailure(e).message).toBe('Rejected on-chain: Amount too small - nothing was sent.')
  })
})
