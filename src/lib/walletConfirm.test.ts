// The app and the wallet agree on what a confirmed payment is: the intent
// built for the wallet (payConfirmIntent) is what the wallet accepts
// (wallet-frame/src/intent.ts) and the transaction Pay signs carries its ticket.
import { describe, it, expect, vi } from 'vitest'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

vi.mock('@/lib/accountLockRule', () => ({ assertAccountUnlocked: () => {} }))
vi.mock('./perfTrace', () => ({ span: () => () => 0, reportPayment: () => {} }))

const key = privateKeyToAccount(generatePrivateKey())
const seen: any[] = []
vi.mock('@/wallet/frameClient', () => ({
  callWallet: async (method: string, params: any) => {
    seen.push({ method, params })
    if (method === 'sign:transaction') return { serialized: await key.signTransaction(params.transaction) }
    throw new Error('unexpected ' + method)
  },
  WalletFrameError: class extends Error {},
  walletOrigin: () => 'http://localhost:5174',
}))

const { payConfirmIntent, batchPayScope, tokenBridgeScope } = await import('./walletConfirm')
const { parseIntent, matchesIntent } = await import('../../wallet-frame/src/intent')
const { ARC_MEMO_CONTRACT } = await import('./arcMemo')
const to = privateKeyToAccount(generatePrivateKey()).address

describe('payConfirmIntent', () => {
  it('USDC, EURC, cirBTC and an order: the wallet accepts each and reads the same recipient', async () => {
    for (const [token, memo] of [['USDC', null], ['EURC', null], ['cirBTC', null], ['USDC', { code: 'ab12cd', label: 'Order #7' }]] as const) {
      const intent = await payConfirmIntent(token, to, 1.25, memo)
      expect(intent, token).not.toBeNull()
      expect(() => parseIntent(intent)).not.toThrow()
    }
    const order = (await payConfirmIntent('USDC', to, 1.25, { code: 'ab12cd', label: 'Order #7' }))!
    expect(order.to.toLowerCase()).toBe(ARC_MEMO_CONTRACT.toLowerCase())
    expect(await payConfirmIntent('USDC', 'ravi.arc', 1)).toBeNull()
    expect(await payConfirmIntent('USDC', to, 0)).toBeNull()
  }, 30_000) // loads arcService (slow under a parallel run)

  it('matches the transaction Pay signs (arcService signingTx shape)', async () => {
    const intent = parseIntent(await payConfirmIntent('USDC', to, 1.25))
    const { payTx } = await import('./arcService')
    const tx = payTx('USDC', to, 1.25)
    const signing = { type: 'eip1559', chainId: 5042002, to: tx.to, value: tx.value ?? 0n, data: tx.data, gas: 25_200n, nonce: 4, maxFeePerGas: 60_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }
    expect(matchesIntent(intent, signing)).toBe(true)
  })
})

describe('a confirmed transaction carries its ticket', () => {
  it('the bound transaction is sent with `confirmation`, once; others without', async () => {
    const { walletAccount, bindConfirmation } = await import('@/wallet/account')
    const account = walletAccount(key.address)
    const intent = (await payConfirmIntent('USDC', to, 2))!
    bindConfirmation(key.address, intent, '0xabc')
    const tx = { type: 'eip1559' as const, chainId: 5042002, to: intent.to as `0x${string}`, value: BigInt(intent.value), gas: 25_200n, nonce: 1, maxFeePerGas: 60_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }
    seen.length = 0
    await account.signTransaction(tx)
    await account.signTransaction(tx)
    await account.signTransaction({ ...tx, value: 1n })
    expect(seen.map(s => s.params.confirmation)).toEqual(['0xabc', undefined, undefined])
  })
})

describe('the wallet-confirmed token', () => {
  it('passes the passcode check only when this page issued it, and never reaches the frame as a passcode', async () => {
    const { issueWalletConfirmToken, isWalletConfirmToken } = await import('./walletConfirmToken')
    const { verifyPasscode, FRAME_PASSCODE } = await import('./security')
    const token = issueWalletConfirmToken('0x01')
    expect(isWalletConfirmToken(token)).toBe(true)
    expect(await verifyPasscode(token, FRAME_PASSCODE)).toBe(true)
    expect(await verifyPasscode('wallet-confirmed:0xforged', FRAME_PASSCODE)).toBe(false)
    expect(seen.some(s => s.method === 'approve')).toBe(false)
  })
})

describe('spendScope', () => {
  it('adds 5% and the fee, rounds up to the token, and keeps only real contract addresses', async () => {
    const { spendScope, p2pScope } = await import('./walletConfirm')
    expect(spendScope([{ asset: 'USDC', amount: 10, extra: 0.5 }])).toEqual({ limits: [{ asset: 'USDC', amount: '11' }] })
    expect(spendScope([{ asset: 'cirBTC', amount: 0.001 }])).toEqual({ limits: [{ asset: 'cirBTC', amount: '0.00105' }] })
    expect(spendScope([{ asset: 'USDC', amount: NaN }])).toBeNull()
    expect(spendScope([{ asset: 'EURC', amount: 1 }], [{ address: '', label: 'x' }, { address: '0x4444444444444444444444444444444444444444', label: 'Escrow' }]))
      .toEqual({ limits: [{ asset: 'EURC', amount: '1.05' }], contracts: [{ address: '0x4444444444444444444444444444444444444444', label: 'Escrow' }] })
    expect(p2pScope(0)?.limits).toEqual([{ asset: 'USDC', amount: '0' }])
  })
})

describe('scopes for EURC / cirBTC transfers and batch payouts', () => {
  it('a token transfer limits the token and, separately, the USDC fee; cirBTC never gets a USDC-sized token margin', () => {
    const eurc = tokenBridgeScope('EURC', 10, 1.5)
    expect(eurc?.limits).toEqual([{ asset: 'EURC', amount: '10.5' }, { asset: 'USDC', amount: '1.5' }])
    const btc = tokenBridgeScope('cirBTC', 0.01, 1.5)
    expect(btc?.limits).toEqual([{ asset: 'cirBTC', amount: '0.0105' }, { asset: 'USDC', amount: '1.5' }])
  })
  it('a batch payout names Multicall3 so the wallet lets it through', () => {
    const s = batchPayScope(20)
    expect(s?.limits).toEqual([{ asset: 'USDC', amount: '21' }])
    expect(s?.contracts?.map(c => c.address.toLowerCase())).toEqual(['0xca11bde05977b3631167028862be2a173976ca11'])
  })
})

describe('withSolana', () => {
  it('adds one Solana signature only for a Solana bring', async () => {
    const { withSolana, bridgeScope } = await import('./walletConfirm')
    const s = bridgeScope('USDC', 1, 1)
    expect(withSolana(s, false)).toBe(s)
    expect(withSolana(s, true)?.solana).toBe(1)
    expect(withSolana(null, true)?.solana).toBe(1)
  })
})

describe('business refund', () => {
  // Business > Payments, 3 Dec: the refund's limit named only the bridge
  // routers, so the wallet refused the call to MeshPortRefunds and asked for
  // the passcode a second time ("a contract this wallet does not recognise").
  it('one passcode: the wallet lets the refund call through its limit, and no more', async () => {
    const { refundScope, REFUNDS_CONTRACT_ADDRESS } = await import('./walletConfirm')
    const { REFUNDS_CONTRACT } = await import('./merchantRefunds')
    expect(REFUNDS_CONTRACT_ADDRESS).toBe(REFUNDS_CONTRACT.toLowerCase())
    const { parseScope, classify, fits } = await import('../../wallet-frame/src/policy')
    const { encodeFunctionData, parseAbi, pad } = await import('viem')
    const me = key.address
    const scope = parseScope(refundScope(5))
    const data = encodeFunctionData({ abi: parseAbi(['function refund(bytes32 paymentRef, address customer, string reason) payable']), functionName: 'refund', args: [pad('0x01', { size: 32 }), to, 'Customer request'] })
    const refund = (usdc: bigint) => classify(me, 'sign:transaction', { transaction: { type: 'eip1559', chainId: 5042002, nonce: 0, to: REFUNDS_CONTRACT, value: usdc * 10n ** 18n, data, gas: 200_000n, maxFeePerGas: 1_000_000_000n } })
    const five = refund(5n)
    expect(five.ok && fits(scope, scope.limits, five)).toBeTruthy()
    const twenty = refund(20n) // more than the refund shown
    expect(twenty.ok && fits(scope, scope.limits, twenty)).toBeFalsy()
  })
})
