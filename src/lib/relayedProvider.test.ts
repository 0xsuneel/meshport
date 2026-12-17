import { describe, it, expect, vi } from 'vitest'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { encodeFunctionData, keccak256 } from 'viem'

// The destination step of a relayer-delivered Unified Balance transfer: Circle's
// kit signs a gatewayMint with a throwaway in-memory key (MultichainTransferPage
// mintAdapter); the relayed provider must hand only target + data to the relayer,
// and answer the kit's own hash with the relayer's receipt.
const RELAYER_TX = '0x' + 'cd'.repeat(32)
// A gatewayMint the relayer sent although its request failed (17 Dec 07:15 UTC).
const LANDED_TX = '0x5c0e6143ad7589b77b8217856d24f51e1273717a057055c8497a1910c2950055'
const LANDED_SPEC_HASH = '0xc28d9753b2dd54afeebe767fb3d1c89e797446066b0410d671a4745a8c5e56b3'
const LANDED_CALLDATA = '0x9fb01cc5000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001e0000000000000000000000000000000000000000000000000000000000000017cff6fb3340000000000000000000000000000000000000000000000000000000000bc847900000154ca85def7000000010000001a000000000000000000000000000000000077777d7eba4688bdef3e311b846f25870a19b90000000000000000000000000022222abe238cc2c7bb1f21003f0a260052475b00000000000000000000000036000000000000000000000000000000000000000000000000000000000000001c7d4b196cb0c7b01d743fbc6116a902379c72380000000000000000000000000baf9b2c44f377208b3c5f833afbab8414d69d5d0000000000000000000000000baf9b2c44f377208b3c5f833afbab8414d69d5d0000000000000000000000000baf9b2c44f377208b3c5f833afbab8414d69d5d000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000001e8480e7542047e5d795ec69e1f8ea9f676a8e56da48a8a702ada83838851c4f23b08400000000000000000000000000000000000000000000000000000000000000000000000000000041710b203cbb184a9e647d66783bf3b5b8ae2225f7baf9d9633a8afd07b3eb88910037d1e1a1d07218fa077a1e10da6a8295f090e49c40a395aea151998c8e385e1c00000000000000000000000000000000000000000000000000000000000000'
vi.mock('./supabase', () => ({ authApiHeaders: async () => ({ 'Content-Type': 'application/json' }) }))
vi.mock('ethers', async () => {
  const real: any = await vi.importActual('ethers')
  class FakeRpc {
    _send = async (payload: any) => {
      const list = Array.isArray(payload) ? payload : [payload]
      return list.map((r: any) => {
        if (r.method === 'eth_getTransactionReceipt' && (r.params[0] === RELAYER_TX || r.params[0] === LANDED_TX)) {
          return { id: r.id, jsonrpc: '2.0', result: { transactionHash: r.params[0], status: '0x1', blockNumber: '0x10', logs: [] } }
        }
        if (r.method === 'eth_blockNumber') return { id: r.id, jsonrpc: '2.0', result: '0xbc8450' }
        if (r.method === 'eth_getLogs') {
          return { id: r.id, jsonrpc: '2.0', result: r.params[0]?.topics?.[3] === LANDED_SPEC_HASH ? [{ transactionHash: LANDED_TX, removed: false }] : [] }
        }
        return { id: r.id, jsonrpc: '2.0', result: null }
      })
    }
  }
  return { ...real, JsonRpcProvider: FakeRpc }
})

describe('relayer-delivered mint signed by a throwaway key', () => {
  it('relays only the call, and the kit sees the relayer receipt under its own hash', async () => {
    const sent: any[] = []
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => {
      sent.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ txHash: RELAYER_TX }), { status: 200 })
    }))
    const { relayedProviderFor } = await import('./relayedProvider')
    const provider = await relayedProviderFor({ name: 'Ethereum Sepolia', chainId: 11155111, rpcEndpoints: ['https://eth.example'] })

    const throwaway = privateKeyToAccount(generatePrivateKey())
    const data = encodeFunctionData({
      abi: [{ type: 'function', name: 'gatewayMint', inputs: [{ type: 'bytes' }, { type: 'bytes' }], outputs: [], stateMutability: 'nonpayable' }],
      functionName: 'gatewayMint', args: ['0x1234', '0x5678'],
    })
    const raw = await throwaway.signTransaction({ chainId: 11155111, type: 'eip1559', to: '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B', data, nonce: 0, gas: 300000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n })
    const kitHash = keccak256(raw)

    const [sendRes] = await provider._send({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] })
    expect(sendRes.result).toBe(kitHash)
    expect(sent).toEqual([{ action: 'call', chain: 'Ethereum_Sepolia', to: '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B', data }])
    expect(JSON.stringify(sent)).not.toContain(throwaway.address.slice(2).toLowerCase()) // the signer never leaves

    const [rcpt] = await provider._send({ jsonrpc: '2.0', id: 2, method: 'eth_getTransactionReceipt', params: [kitHash] })
    expect(rcpt.result).toMatchObject({ transactionHash: kitHash, status: '0x1' })
  })
})

describe('a relayed Gateway mint whose request failed', () => {
  const MINTER = '0x0022222ABE238Cc2C7Bb1f21003F0a260052475B'
  const signMint = async (data: `0x${string}`) => {
    const throwaway = privateKeyToAccount(generatePrivateKey())
    return throwaway.signTransaction({ chainId: 11155111, type: 'eip1559', to: MINTER, data, nonce: 0, gas: 300000n, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n })
  }

  it('already landed on chain: the kit gets success and the landed receipt', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Relayer error' }), { status: 500 })))
    const { relayedProviderFor, realTxHash } = await import('./relayedProvider')
    const provider = await relayedProviderFor({ name: 'Ethereum Sepolia', chainId: 11155111, rpcEndpoints: ['https://eth.example'] })
    const raw = await signMint(LANDED_CALLDATA as `0x${string}`)
    const kitHash = keccak256(raw)

    const [sendRes] = await provider._send({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] })
    expect(sendRes.error).toBeUndefined()
    expect(sendRes.result).toBe(kitHash)
    expect(realTxHash(kitHash)).toBe(LANDED_TX)
    const [rcpt] = await provider._send({ jsonrpc: '2.0', id: 2, method: 'eth_getTransactionReceipt', params: [kitHash] })
    expect(rcpt.result).toMatchObject({ transactionHash: kitHash, status: '0x1' })
    vi.unstubAllGlobals()
  })

  it('not on chain: still an error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Call would fail' }), { status: 400 })))
    const { relayedProviderFor } = await import('./relayedProvider')
    const provider = await relayedProviderFor({ name: 'Ethereum Sepolia', chainId: 11155111, rpcEndpoints: ['https://eth.example'] })
    const data = encodeFunctionData({
      abi: [{ type: 'function', name: 'gatewayMint', inputs: [{ type: 'bytes' }, { type: 'bytes' }], outputs: [], stateMutability: 'nonpayable' }],
      functionName: 'gatewayMint', args: ['0x1234', '0x5678'],
    })
    const [sendRes] = await provider._send({ jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [await signMint(data)] })
    expect(sendRes.error?.message).toBe('Call would fail')
    vi.unstubAllGlobals()
  })
})
