// src/wallet/account.ts
//
// The wallet as the rest of the app sees it: an address plus "please sign".
// Which wallet holds the key is not decided here: a connected wallet
// (external.ts) or any viem LocalAccount passed through asWalletAccount.
//
//   WalletAccount      a viem LocalAccount - pass it anywhere viem takes an
//                      account (createWalletClient, writeContract, …)
//   toEthersSigner     the same account as an ethers v6 Signer
//   createWalletAdapter  Circle App Kit's EthersAdapter on that signer

import { toAccount } from 'viem/accounts'
import type { Hex, LocalAccount, TransactionSerializable } from 'viem'
import { externalWalletOf } from './external'

export type WalletAccount = LocalAccount<'custom'> & { readonly meshportWallet: true }

/** A provider's signer (any viem LocalAccount) as the app's WalletAccount. */
export function asWalletAccount(account: LocalAccount): WalletAccount {
  return Object.assign(
    toAccount({
      address: account.address,
      signMessage: (p) => account.signMessage(p),
      signTransaction: (tx, o) => account.signTransaction(tx, o as any),
      signTypedData: (td) => account.signTypedData(td as any),
    }),
    { meshportWallet: true as const },
  ) as WalletAccount
}

/**
 * The wallet's address for fee quotes only - it can't sign. Circle's
 * estimates (estimateSpend, estimateSwap, estimateBridge's reads) only read
 * the address; waiting for the real signer held every quote until the wallet had
 * opened the wallet (6-11 s after start in the field logs, up to 45 s).
 */
export function quoteAccount(address: string): WalletAccount {
  const refuse = async (): Promise<never> => { throw new Error('A fee quote never signs') }
  return Object.assign(
    toAccount({ address: address as Hex, signMessage: refuse, signTransaction: refuse, signTypedData: refuse }),
    { meshportWallet: true as const, quoteOnly: true as const },
  ) as WalletAccount
}

export function isWalletAccount(v: unknown): v is WalletAccount {
  return !!v && typeof v === 'object' && (v as any).meshportWallet === true
}

// ── A nonce Arc (or any chain) can actually run ─────────────────────────────
// Circle's SDK numbers its own transactions: a counter per wallet, read from
// the chain once and then only ever counted up (adapter-ethers-v6
// EthersNonceManager). It is never handed back: a transaction that was
// refused, whose passcode prompt was closed, or that failed to send leaves
// the counter one ahead for the rest of the session - and every later swap /
// transfer / claim is then signed with a nonce ABOVE the chain's, waits in
// the nodes' queues behind the gap ("couldn't confirm") and runs whenever a
// normal payment fills it. And after MeshPort's own payments the counter is
// BEHIND: the SDK signs once with a used nonce, is refused, and signs again -
// a wasted signature that still counts against the approved spend limit
// (the surprise "confirm again" in the middle of a transfer).
//
// So, right before the wallet signs for the SDK, a nonce the chain cannot run
// is replaced with the one it can:
//   below `latest`   (already used)         → the chain's next
//   above `pending`  (a gap; read twice)    → the chain's next
//   in between       (replaces a waiting transaction, or simply right) → kept
// Unreadable chain: kept as given.
export async function usableNonce(
  provider: { getTransactionCount(address: string, tag: 'latest' | 'pending'): Promise<number | bigint> } | null | undefined,
  address: string, nonce: number | null | undefined,
  pause: (ms: number) => Promise<void> = ms => new Promise(r => setTimeout(r, ms)),
): Promise<number | null | undefined> {
  if (!provider || nonce == null) return nonce
  try {
    const [latest, pending] = (await Promise.all([
      provider.getTransactionCount(address, 'latest'), provider.getTransactionCount(address, 'pending'),
    ])).map(Number)
    if (!Number.isFinite(latest) || !Number.isFinite(pending)) return nonce
    if (nonce < latest) return Math.max(latest, pending)
    if (nonce <= pending) return nonce
    // Above the chain's next: maybe the transaction just before it hasn't
    // reached this node yet - look once more before calling it a gap.
    await pause(400)
    const again = Number(await provider.getTransactionCount(address, 'pending'))
    return Number.isFinite(again) && nonce > again ? again : nonce
  } catch { return nonce }
}

// ── ethers v6 ───────────────────────────────────────────────────────────────
// ethers stays code-split (see blockchain/ProviderManager.ts), so the Signer
// class is built on first use.
let signerClass: Promise<any> | null = null

function ethersSignerClass(): Promise<any> {
  if (signerClass) return signerClass
  signerClass = import('ethers').then(({ AbstractSigner, Transaction, TypedDataEncoder, copyRequest, hexlify, resolveAddress }) => {
    class WalletSigner extends AbstractSigner {
      constructor(readonly account: WalletAccount, provider?: any) { super(provider ?? null) }

      connect(provider: any) { return new WalletSigner(this.account, provider) }

      async getAddress() { return this.account.address }

      async signTransaction(tx: any): Promise<string> {
        // copyRequest, as ethers' Wallet does: sendTransaction passes a Transaction
        // instance, whose fields are getters that a spread would drop.
        const req: any = copyRequest(tx)
        if (req.from) {
          const from = await resolveAddress(req.from, this.provider)
          if (from.toLowerCase() !== this.account.address.toLowerCase()) throw new Error('Transaction from a different address')
          delete req.from
        }
        if (req.to) req.to = await resolveAddress(req.to, this.provider)
        const t = Transaction.from(req)
        // The SDK's own counter can be ahead of or behind the chain (usableNonce).
        const nonce = await usableNonce(this.provider as any, this.account.address, t.nonce)
        if (nonce != null && nonce !== t.nonce) {
          void import('@/lib/walletEvents').then(m => m.logWalletEvent({ event: 'nonce', ok: true, ms: 0, detail: `sdk ${t.nonce} -> chain ${nonce} (chain ${Number(t.chainId)})` })).catch(() => {})
        }
        const base = {
          chainId: Number(t.chainId), nonce: nonce ?? t.nonce, to: (t.to ?? undefined) as Hex | undefined,
          value: t.value, data: t.data as Hex, gas: t.gasLimit,
        }
        const accessList = t.accessList?.map(a => ({ address: a.address as Hex, storageKeys: a.storageKeys as Hex[] }))
        const viemTx: TransactionSerializable =
          t.type === 2 ? { ...base, type: 'eip1559', maxFeePerGas: t.maxFeePerGas ?? undefined, maxPriorityFeePerGas: t.maxPriorityFeePerGas ?? undefined, accessList }
          : t.type === 1 ? { ...base, type: 'eip2930', gasPrice: t.gasPrice ?? undefined, accessList }
          : { ...base, type: 'legacy', gasPrice: t.gasPrice ?? undefined }
        return this.account.signTransaction(viemTx)
      }

      // An external wallet (MetaMask, OKX…) sends the transaction itself; the
      // SDK only reads the hash (adapter-ethers-v6 executeTransaction).
      async sendTransaction(tx: any): Promise<any> {
        const ext = externalWalletOf(this.account)
        if (!ext) return super.sendTransaction(tx)
        const req: any = copyRequest(tx)
        const to = req.to ? await resolveAddress(req.to, this.provider) : null
        if (!to) throw new Error('This wallet can’t deploy contracts from MeshPort')
        let chainId = req.chainId != null ? Number(req.chainId) : NaN
        if (!Number.isFinite(chainId) && this.provider) chainId = Number((await this.provider.getNetwork()).chainId)
        if (!Number.isFinite(chainId)) throw new Error('No chain for this transaction')
        let gas: bigint | undefined = req.gasLimit != null ? BigInt(req.gasLimit) : undefined
        if (gas == null && this.provider) {
          try { gas = BigInt(await this.provider.estimateGas({ ...req, from: this.account.address })) * 12n / 10n } catch { /* the wallet estimates */ }
        }
        const hash = await ext.send({
          chainId, to: to as Hex, data: (req.data ?? undefined) as Hex | undefined,
          value: req.value != null ? BigInt(req.value) : undefined, gas,
        })
        const provider = this.provider
        return {
          hash, from: this.account.address, to, chainId: BigInt(chainId),
          wait: (confirms?: number, timeout?: number) => provider ? provider.waitForTransaction(hash, confirms, timeout) : Promise.resolve(null),
        }
      }

      async signMessage(message: string | Uint8Array): Promise<string> {
        return this.account.signMessage({ message: typeof message === 'string' ? message : { raw: hexlify(message) as Hex } })
      }

      async signTypedData(domain: any, types: Record<string, any[]>, value: Record<string, any>): Promise<string> {
        const { EIP712Domain: _drop, ...rest } = types
        return this.account.signTypedData({
          domain, types: rest, primaryType: TypedDataEncoder.getPrimaryType(rest), message: value,
        } as any)
      }
    }
    return WalletSigner
  })
  return signerClass
}

/** The wallet as an ethers v6 Signer (optionally on a provider). */
export async function toEthersSigner(account: WalletAccount, provider?: any): Promise<any> {
  const WalletSigner = await ethersSignerClass()
  return new WalletSigner(account, provider)
}

// ── Circle App Kit ──────────────────────────────────────────────────────────
// Circle's EthersAdapter re-attaches a `Wallet` signer to each chain's
// provider (getProvider) when it switches chains; any other signer is treated
// as a browser wallet and asked to wallet_switchEthereumChain. This subclass
// gives our signer the Wallet behaviour, so broadcasts keep going
// through the same providers (relayed, Arc forwarders) they always did.
// Capabilities come from Circle's own factory, so they match its defaults.
let adapterClass: Promise<any> | null = null

function walletAdapterClass(): Promise<any> {
  if (adapterClass) return adapterClass
  adapterClass = import('@circle-fin/adapter-ethers-v6').then(({ EthersAdapter }) => {
    class WalletEthersAdapter extends (EthersAdapter as any) {
      async switchToChain(chain: any) {
        if (chain?.type !== 'evm') throw new Error(`EthersAdapter can only switch to EVM chains. Received: ${String(chain?.type)} (${chain?.name})`)
        const current = (this as any).getSigner()
        try {
          const network = await current?.provider?.getNetwork()
          if (network && network.chainId === BigInt(chain.chainId)) return
        } catch { /* re-attach below */ }
        const provider = await (this as any).getProvider(chain)
        // Same field Circle's own Wallet branch assigns (adapter-ethers-v6 1.9.x).
        ;(this as any)._signer = current.connect(provider)
      }
    }
    return WalletEthersAdapter
  })
  return adapterClass
}

function addressOnlyProvider(address: string) {
  return {
    async request({ method }: { method: string }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [address]
      if (method === 'eth_chainId') return '0x1'
      throw new Error(`${method} is not available here`)
    },
  }
}

export async function createWalletAdapter(opts: { account: WalletAccount; getProvider?: (p: { chain: any }) => any; capabilities?: any }): Promise<any> {
  const [{ createEthersAdapterFromProvider }, WalletEthersAdapter, signer] = await Promise.all([
    import('@circle-fin/adapter-ethers-v6'), walletAdapterClass(), toEthersSigner(opts.account),
  ])
  const template: any = await createEthersAdapterFromProvider({
    provider: addressOnlyProvider(opts.account.address) as any,
    getProvider: opts.getProvider as any,
    capabilities: opts.capabilities,
  })
  try { template.getSigner()?.provider?.destroy?.() } catch { /* */ }
  return new WalletEthersAdapter({ getProvider: template.options.getProvider, signer }, template.capabilities)
}
