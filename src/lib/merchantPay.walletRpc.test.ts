import { describe, it, expect } from 'vitest'
import { sendFromWallet, isWalletRpcError, ARC_PAY_CHAIN, type BrowserWallet } from './merchantPay'

function wallet(handler: (method: string, params: any[]) => any) {
  const calls: string[] = []
  const w: BrowserWallet = { id: 't', name: 'Test', provider: { request: async ({ method, params }: any) => { calls.push(method); return handler(method, params) } } }
  return { w, calls }
}
const tx = { from: '0x1', to: '0x2', value: '0x1' }

describe('sendFromWallet', () => {
  it('sends once when the wallet sends', async () => {
    const { w, calls } = wallet(() => '0xhash')
    expect(await sendFromWallet(w, ARC_PAY_CHAIN, tx)).toBe('0xhash')
    expect(calls).toEqual(['eth_sendTransaction'])
  })
  it('re-adds the network with the current RPC and retries after a wallet RPC error', async () => {
    let n = 0
    let added: any = null
    const { w, calls } = wallet((m, p) => {
      if (m === 'wallet_addEthereumChain') { added = p[0]; return null }
      if (n++ === 0) throw Object.assign(new Error('Internal JSON-RPC error.'), { code: -32603 })
      return '0xhash'
    })
    expect(await sendFromWallet(w, ARC_PAY_CHAIN, tx)).toBe('0xhash')
    expect(calls).toEqual(['eth_sendTransaction', 'wallet_addEthereumChain', 'eth_sendTransaction'])
    expect(added.chainId).toBe('0x4cef52')
    expect(added.rpcUrls).toEqual(['https://rpc.testnet.arc.io'])
  })
  it('never retries when the person rejects', async () => {
    const { w, calls } = wallet(() => { throw Object.assign(new Error('User rejected'), { code: 4001 }) })
    await expect(sendFromWallet(w, ARC_PAY_CHAIN, tx)).rejects.toMatchObject({ code: 4001 })
    expect(calls).toEqual(['eth_sendTransaction'])
  })
  it('keeps the original error when re-adding fails', async () => {
    const { w } = wallet(m => { if (m === 'wallet_addEthereumChain') throw new Error('unsupported'); throw Object.assign(new Error('failed to fetch'), { code: -32603 }) })
    await expect(sendFromWallet(w, ARC_PAY_CHAIN, tx)).rejects.toThrow('failed to fetch')
  })
  it('classifies errors', () => {
    expect(isWalletRpcError({ code: 4001, message: 'x' })).toBe(false)
    expect(isWalletRpcError({ code: -32603, message: 'execution reverted' })).toBe(false)
    expect(isWalletRpcError({ message: 'Failed to fetch' })).toBe(true)
    expect(isWalletRpcError({ code: -32000, message: 'insufficient funds' })).toBe(false)
  })
})
