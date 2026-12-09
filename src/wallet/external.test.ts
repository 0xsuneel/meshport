// A connected wallet (MetaMask-like EIP-1193 provider) as the app's WalletAccount.
import { describe, it, expect, vi } from 'vitest'
import { privateKeyToAccount } from 'viem/accounts'
import { recoverMessageAddress, recoverTypedDataAddress, parseAbi, encodeFunctionData, type Hex } from 'viem'
import { externalWalletAccount, walletSendOf, externalWalletOf, walletClientFor, SEND_ONLY_MESSAGE, __test } from './external'
import { toEthersSigner } from './account'
import { withSignMarks } from '@/lib/signMarks'

const key = privateKeyToAccount(('0x' + '42'.repeat(32)) as Hex)
const HASH = ('0x' + 'ab'.repeat(32)) as Hex

/** A wallet like MetaMask: signs with its key, sends itself, knows only the chains in `known`. */
function fakeWallet(opts: { chainId?: number; known?: number[] } = {}) {
  let chainId = opts.chainId ?? 1
  const known = new Set(opts.known ?? [1])
  const calls: { method: string; params?: any }[] = []
  const provider = {
    request: vi.fn(async ({ method, params }: { method: string; params?: any }) => {
      calls.push({ method, params })
      switch (method) {
        case 'eth_chainId': return '0x' + chainId.toString(16)
        case 'wallet_switchEthereumChain': {
          const id = Number(params[0].chainId)
          if (!known.has(id)) throw Object.assign(new Error('Unrecognized chain ID'), { code: 4902 })
          chainId = id; return null
        }
        case 'wallet_addEthereumChain': known.add(Number(params[0].chainId)); chainId = Number(params[0].chainId); return null
        case 'personal_sign': return key.signMessage({ message: { raw: params[0] } })
        case 'eth_signTypedData_v4': {
          const td = JSON.parse(params[1])
          // MetaMask: the domain's chain must be the active one.
          if (td.domain.chainId != null && Number(td.domain.chainId) !== chainId) throw new Error('Provided chainId must match the active chainId')
          const { EIP712Domain: _d, ...types } = td.types
          return key.signTypedData({ ...td, types })
        }
        case 'eth_sendTransaction': return HASH
        case 'eth_signTransaction': throw Object.assign(new Error('Method not supported'), { code: 4200 })
        default: throw new Error(`unexpected ${method}`)
      }
    }),
  }
  return { provider, calls, get chainId() { return chainId } }
}

const chainParams = async (id: number) => ({
  chainId: ('0x' + id.toString(16)) as Hex, chainName: 'Arc Testnet',
  nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: ['https://rpc.testnet.arc.network'],
})

describe('externalWalletAccount', () => {
  it('signs messages the way the server checks them (sign-in, chat key)', async () => {
    const w = fakeWallet()
    const acc = externalWalletAccount({ address: key.address, provider: w.provider, chainParams })
    const message = 'MeshPort sign-in\nWallet: x'
    const sig = await acc.signMessage({ message })
    expect(await recoverMessageAddress({ message, signature: sig })).toBe(key.address)
  })

  it('moves the wallet to the typed data’s chain, adding it when unknown', async () => {
    const w = fakeWallet({ chainId: 1, known: [1] })
    const acc = externalWalletAccount({ address: key.address, provider: w.provider, chainParams })
    const td = {
      domain: { name: 'USDC', version: '2', chainId: 5042002, verifyingContract: '0x3600000000000000000000000000000000000000' as Hex },
      types: { Transfer: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }] },
      primaryType: 'Transfer' as const,
      message: { to: key.address, value: 10n },
    }
    const sig = await acc.signTypedData(td)
    expect(w.chainId).toBe(5042002)
    expect(w.calls.some(c => c.method === 'wallet_addEthereumChain')).toBe(true)
    expect(await recoverTypedDataAddress({ ...td, signature: sig })).toBe(key.address)
  })

  it('refuses to sign a raw transaction, and sends through the wallet instead', async () => {
    const w = fakeWallet({ chainId: 5042002, known: [5042002] })
    const acc = externalWalletAccount({ address: key.address, provider: w.provider, chainParams })
    await expect(acc.signTransaction({ chainId: 5042002, to: key.address, type: 'eip1559' } as any)).rejects.toThrow(SEND_ONLY_MESSAGE)
    const send = walletSendOf(acc)!
    expect(send).toBeTypeOf('function')
    expect(await send({ chainId: 5042002, to: key.address, data: '0x1234', value: 5n, gas: 21000n })).toBe(HASH)
    const tx = w.calls.find(c => c.method === 'eth_sendTransaction')!.params[0]
    expect(tx).toEqual({ from: key.address, to: key.address, data: '0x1234', value: '0x5', gas: '0x5208' })
  })

  it('stays an external wallet through withSignMarks (Circle moves)', () => {
    const w = fakeWallet()
    const acc = externalWalletAccount({ address: key.address, provider: w.provider, chainParams })
    expect(externalWalletOf(withSignMarks(acc, () => {}))).toBe(externalWalletOf(acc))
  })

  it('a wallet-held key is not external', () => {
    expect(walletSendOf(key)).toBeNull()
  })

  it('knows the different ways wallets say "unknown chain"', () => {
    expect(__test.isUnknownChain({ code: 4902 })).toBe(true)
    expect(__test.isUnknownChain({ data: { originalError: { code: 4902 } } })).toBe(true)
    expect(__test.isUnknownChain({ message: 'Unrecognized chain ID "0x4cef52"' })).toBe(true)
    expect(__test.isUnknownChain({ code: 4001, message: 'User rejected the request.' })).toBe(false)
  })

  it('passes a "you cancelled" error through unchanged', async () => {
    const provider = { request: async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return '0x1'
      throw Object.assign(new Error('User rejected the request.'), { code: 4001 })
    } }
    const acc = externalWalletAccount({ address: key.address, provider, chainParams })
    await expect(acc.signMessage({ message: 'x' })).rejects.toMatchObject({ code: 4001 })
  })
})

describe('walletClientFor', () => {
  it('sends a viem contract call through the wallet on the right chain', async () => {
    const w = fakeWallet({ chainId: 1, known: [1, 5042002] })
    const acc = externalWalletAccount({ address: key.address, provider: w.provider, chainParams })
    const chain = { id: 5042002, name: 'Arc Testnet', nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 }, rpcUrls: { default: { http: ['https://rpc.testnet.arc.network'] } } } as any
    const { custom } = await import('viem')
    const unused = custom({ request: async () => { throw new Error('the app’s own RPC must not send') } })
    const client = walletClientFor(acc, chain, unused)
    const data = encodeFunctionData({ abi: parseAbi(['function claim(uint256)']), functionName: 'claim', args: [3n] })
    const hash = await client.sendTransaction({ to: key.address, data, gas: 50_000n, chain } as any)
    expect(hash).toBe(HASH)
    expect(w.chainId).toBe(5042002)
    const tx = w.calls.find(c => c.method === 'eth_sendTransaction')!.params[0]
    expect(tx.to).toBe(key.address)
    expect(tx.data).toBe(data)
  })
})

describe('ethers signer on an external wallet (Circle App Kit)', () => {
  it('sendTransaction goes through the wallet and returns its hash', async () => {
    const w = fakeWallet({ chainId: 11155111, known: [11155111] })
    const acc = externalWalletAccount({ address: key.address, provider: w.provider, chainParams })
    const signer = await toEthersSigner(acc)
    const resp = await signer.sendTransaction({ to: key.address, data: '0xabcd', chainId: 11155111, gasLimit: 90_000, nonce: 7 })
    expect(resp.hash).toBe(HASH)
    const tx = w.calls.find(c => c.method === 'eth_sendTransaction')!.params[0]
    // The wallet picks the nonce and fees itself.
    expect(tx).toEqual({ from: key.address, to: key.address, data: '0xabcd', gas: '0x15f90' })
  })

  it('a wallet-held key still signs and broadcasts the old way', async () => {
    const signer = await toEthersSigner(key as any)
    const raw = await signer.signTransaction({ to: key.address, chainId: 1, nonce: 0, gasLimit: 21000, maxFeePerGas: 1, maxPriorityFeePerGas: 1, type: 2 })
    expect(raw.startsWith('0x02')).toBe(true)
  })
})
