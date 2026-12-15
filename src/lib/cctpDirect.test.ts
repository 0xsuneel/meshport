import { describe, it, expect } from 'vitest'
import { encodeFunctionData, pad, concat, type Hex } from 'viem'
import { cctpToArc, TOKEN_MESSENGER_V2 } from '../../supabase/functions/merchant-pay/cctpDirect'
import { FORWARD_HOOK } from './gaslessBridge'
import { orderMemoId } from './arcMemo'

const ABI = [{
  type: 'function', name: 'depositForBurnWithHook', stateMutability: 'nonpayable', outputs: [],
  inputs: [
    { name: 'amount', type: 'uint256' }, { name: 'destinationDomain', type: 'uint32' },
    { name: 'mintRecipient', type: 'bytes32' }, { name: 'burnToken', type: 'address' },
    { name: 'destinationCaller', type: 'bytes32' }, { name: 'maxFee', type: 'uint256' },
    { name: 'minFinalityThreshold', type: 'uint32' }, { name: 'hookData', type: 'bytes' },
  ],
}] as const

const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'
const SHOP = '0x1111111111111111111111111111111111111111'
const PAYER = '0x2222222222222222222222222222222222222222'
const ok = { status: '0x1' }

function burn(o: { amount?: bigint; domain?: number; to?: string; token?: string; caller?: Hex; maxFee?: bigint; hook?: Hex } = {}) {
  return {
    from: PAYER, to: TOKEN_MESSENGER_V2,
    input: encodeFunctionData({
      abi: ABI, functionName: 'depositForBurnWithHook',
      args: [o.amount ?? 10_250_000n, o.domain ?? 26, pad((o.to ?? SHOP) as Hex, { size: 32 }), (o.token ?? USDC) as Hex,
        o.caller ?? pad('0x0', { size: 32 }), o.maxFee ?? 250_000n, 1000, o.hook ?? FORWARD_HOOK],
    }),
  }
}

describe('cctpToArc', () => {
  it('credits amount minus maxFee and names the payer', () => {
    expect(cctpToArc(burn(), ok, USDC, SHOP)).toEqual({ amount: 10, from: PAYER, memoIds: [] })
  })

  it('reads the order memo id after the forward hook', () => {
    const memo = orderMemoId('AbC123')
    const r = cctpToArc(burn({ hook: concat([FORWARD_HOOK, memo]) }), ok, USDC, SHOP)
    expect(r?.memoIds).toEqual([memo])
  })

  it('rejects anything that does not land on Arc for this business', () => {
    expect(cctpToArc(burn(), { status: '0x0' }, USDC, SHOP)).toBeNull()
    expect(cctpToArc(burn({ domain: 6 }), ok, USDC, SHOP)).toBeNull()
    expect(cctpToArc(burn({ to: PAYER }), ok, USDC, SHOP)).toBeNull()
    expect(cctpToArc(burn({ token: PAYER }), ok, USDC, SHOP)).toBeNull()
    expect(cctpToArc(burn({ caller: pad(PAYER, { size: 32 }) }), ok, USDC, SHOP)).toBeNull()
    expect(cctpToArc(burn({ hook: '0x1234' }), ok, USDC, SHOP)).toBeNull()
    expect(cctpToArc(burn({ maxFee: 10_250_000n }), ok, USDC, SHOP)).toBeNull()
    expect(cctpToArc({ ...burn(), to: USDC }, ok, USDC, SHOP)).toBeNull()
  })
})
