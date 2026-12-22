import { describe, it, expect, vi } from 'vitest'
import { encodeAbiParameters, pad, type Hex } from 'viem'

// MeshPortCheckout is no longer used for new payments (22 Dec 2026): an order
// goes through Arc's Memo contract even if a checkout address is still set.
// merchant-pay still reads payments made through it before (Paid event).
const CHECKOUT = '0x00000000000000000000000000000000000c0c0a'
vi.stubEnv('VITE_MESHPORT_CHECKOUT', CHECKOUT)
const { payTx } = await import('./arcService')
const { orderMemoId, ARC_MEMO_CONTRACT, memoTransferData } = await import('./arcMemo')
const { checkoutPaid, CHECKOUT_PAID_TOPIC } = await import('../../supabase/functions/merchant-pay/checkout')

const MERCHANT = '0x1111111111111111111111111111111111111111' as Hex
const PAYER = '0x2222222222222222222222222222222222222222' as Hex

describe('order payments after MeshPortCheckout', () => {
  it('an order goes through Arc\'s Memo contract, not the checkout, and pays the merchant directly', () => {
    const tx = payTx('USDC', MERCHANT, 25, { code: 'ABC123', label: 'Order #7' }) as any
    expect(tx.to).toBe(ARC_MEMO_CONTRACT)
    expect(tx.to).not.toBe(CHECKOUT)
    expect(tx.value).toBeUndefined()
    expect(tx.intentRecipient).toBeUndefined()
    expect(tx.data).toBe(memoTransferData(MERCHANT, 25, { code: 'ABC123', label: 'Order #7' }))
  })

  it('no fee on plain Pay: without an order it is a normal send to the person', () => {
    const tx = payTx('USDC', MERCHANT, 25) as any
    expect(tx.to).toBe(MERCHANT)
    expect(tx.data).toBeUndefined()
  })

  it('merchant-pay reads the Paid event: the real payer, the order and the full price', () => {
    const receipt = { logs: [{
      address: CHECKOUT,
      topics: [CHECKOUT_PAID_TOPIC, pad(PAYER), pad(MERCHANT), orderMemoId('ABC123')],
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }], [25n * 10n ** 18n, 15n * 10n ** 16n]),
    }] }
    expect(checkoutPaid(receipt, MERCHANT, CHECKOUT)).toEqual({ payer: PAYER.toLowerCase(), orderRef: orderMemoId('ABC123'), price: 25, fee: 0.15 })
    expect(checkoutPaid(receipt, '0x3333333333333333333333333333333333333333', CHECKOUT)).toBeNull() // another merchant
    expect(checkoutPaid(receipt, MERCHANT, '0x00000000000000000000000000000000000000ff')).toBeNull() // not our contract
    expect(checkoutPaid(receipt, MERCHANT, '')).toBeNull() // not configured
  })
})
