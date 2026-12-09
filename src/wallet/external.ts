// src/wallet/external.ts
//
// A browser or phone wallet (MetaMask, OKX, Trust, Rabby, Coinbase, any
// WalletConnect wallet) as the app's WalletAccount. It talks to the wallet
// through its standard EIP-1193 provider.
//
// What is different from a key the app holds:
//   - The wallet signs messages and typed data, but it will not hand back a
//     signed transaction (MetaMask and most others don't support
//     eth_signTransaction). It SENDS the transaction itself and returns the
//     hash. So signTransaction refuses, and every send path checks
//     walletSendOf(account) first (arcService, stuckPayments, viem clients
//     through walletClientFor, the ethers signer in account.ts).
//   - The wallet signs on the chain it is switched to, so each request first
//     moves it to the right chain (adding the chain if the wallet doesn't know it).

import { createWalletClient, custom, getTypesForEIP712Domain, serializeTypedData, stringToHex, toHex, type Chain, type Hex, type Transport, type WalletClient } from 'viem'
import { toAccount } from 'viem/accounts'
import type { WalletAccount } from './account'

export interface Eip1193Provider {
  request(args: { method: string; params?: unknown }): Promise<any>
}

/** What a wallet-sent transaction carries. Nonce and fees are the wallet's to pick. */
export interface WalletSendTx {
  chainId: number
  to: Hex
  data?: Hex
  value?: bigint
  gas?: bigint
}

export interface ExternalWallet {
  provider: Eip1193Provider
  /** Send through the wallet; resolves to the transaction hash. */
  send(tx: WalletSendTx): Promise<Hex>
  /** Move the wallet to this chain (adding it if needed). */
  ensureChain(chainId: number): Promise<void>
}

/** Details a wallet needs to add a chain it doesn't know (wallet_addEthereumChain). */
export interface AddChainParams {
  chainId: Hex
  chainName: string
  nativeCurrency: { name: string; symbol: string; decimals: number }
  rpcUrls: string[]
  blockExplorerUrls?: string[]
}

export type ChainParamsLookup = (chainId: number) => Promise<AddChainParams | null>

export const SEND_ONLY_MESSAGE = 'This wallet sends transactions itself - it can’t sign one for MeshPort to send.'

/** The external wallet behind an account, or null for any other account. */
export function externalWalletOf(account: unknown): ExternalWallet | null {
  return (account && typeof account === 'object' && (account as any).externalWallet) || null
}

/** Send through the wallet when the account can only send; null when the app signs itself. */
export function walletSendOf(account: unknown): ExternalWallet['send'] | null {
  return externalWalletOf(account)?.send ?? null
}

function errCode(e: any): number | undefined {
  return e?.code ?? e?.data?.originalError?.code ?? e?.cause?.code
}

/** The wallet doesn't know this chain yet (MetaMask 4902; some mobile wallets say it in words). */
function isUnknownChain(e: any): boolean {
  if (errCode(e) === 4902) return true
  return /unrecognized chain|unknown chain|chain .*not (been )?added|not supported chain|try adding the chain/i.test(String(e?.message ?? ''))
}


export function externalWalletAccount(opts: {
  address: Hex
  provider: Eip1193Provider
  chainParams: ChainParamsLookup
}): WalletAccount {
  const { address, provider, chainParams } = opts
  const request = (method: string, params?: unknown) => provider.request({ method, params })

  // One switch at a time: two screens asking at once would each pop a prompt.
  let switching: Promise<void> = Promise.resolve()
  const ensureChain = (chainId: number): Promise<void> => {
    const run = switching.catch(() => {}).then(async () => {
      const current = Number(await request('eth_chainId'))
      if (current === chainId) return
      const hex = toHex(chainId)
      try {
        await request('wallet_switchEthereumChain', [{ chainId: hex }])
      } catch (e) {
        if (!isUnknownChain(e)) throw e
        const params = await chainParams(chainId)
        if (!params) throw new Error(`Your wallet doesn’t have this network (chain ${chainId}). Add it in your wallet and try again.`)
        await request('wallet_addEthereumChain', [params])
        // Most wallets switch on add; some only add.
        if (Number(await request('eth_chainId')) !== chainId) await request('wallet_switchEthereumChain', [{ chainId: hex }])
      }
    })
    switching = run
    return run
  }

  const send = async (tx: WalletSendTx): Promise<Hex> => {
    await ensureChain(tx.chainId)
    const call: Record<string, string> = { from: address, to: tx.to }
    if (tx.data && tx.data !== '0x') call.data = tx.data
    if (tx.value != null) call.value = toHex(tx.value)
    if (tx.gas != null) call.gas = toHex(tx.gas)
    const hash = await request('eth_sendTransaction', [call])
    if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('Your wallet didn’t return a transaction hash')
    return hash as Hex
  }

  const account = toAccount({
    address,
    async signMessage({ message }) {
      const data = typeof message === 'string' ? stringToHex(message)
        : typeof message.raw === 'string' ? message.raw : toHex(message.raw)
      return request('personal_sign', [data, address])
    },
    async signTypedData(td: any) {
      const chainId = td?.domain?.chainId
      if (chainId != null) await ensureChain(Number(chainId))
      const { EIP712Domain: _drop, ...types } = td.types ?? {}
      const typedData = serializeTypedData({
        domain: td.domain ?? {},
        message: td.message,
        primaryType: td.primaryType,
        types: { EIP712Domain: getTypesForEIP712Domain({ domain: td.domain ?? {} }), ...types },
      } as any)
      return request('eth_signTypedData_v4', [address, typedData])
    },
    async signTransaction() {
      throw new Error(SEND_ONLY_MESSAGE)
    },
  })
  const external: ExternalWallet = { provider, send, ensureChain }
  return Object.assign(account, { meshportWallet: true as const, externalWallet: external }) as WalletAccount
}

/**
 * A viem wallet client for this account. An app-held key signs locally and
 * the transaction goes out through `transport`; an external wallet sends it
 * itself, on `chain`.
 */
export function walletClientFor(account: WalletAccount, chain: Chain | undefined, transport: Transport): WalletClient {
  const ext = externalWalletOf(account)
  if (!ext) return createWalletClient({ account, chain, transport })
  const target = chain?.id
  const wallet = custom({
    async request({ method, params }: { method: string; params?: unknown }) {
      // viem checks the wallet's chain before sending: move it there first.
      if (method === 'eth_chainId' && target != null) { await ext.ensureChain(target); return toHex(target) }
      if (method === 'eth_sendTransaction' && Array.isArray(params) && params[0]) {
        const p: any = params[0]
        const chainId = p.chainId != null ? Number(p.chainId) : target
        if (chainId == null) throw new Error('No chain for this transaction')
        return ext.send({ chainId, to: p.to, data: p.data, value: p.value != null ? BigInt(p.value) : undefined, gas: p.gas != null ? BigInt(p.gas) : undefined })
      }
      return ext.provider.request({ method, params })
    },
  })
  return createWalletClient({ account: account.address, chain, transport: wallet })
}

export const __test = { isUnknownChain }
