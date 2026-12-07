// src/wallet/account.ts
//
// The wallet as the rest of the app sees it: an address plus "please sign".
// Signing happens in the wallet frame; nothing here ever holds the key.
//
//   WalletAccount      a viem LocalAccount - pass it anywhere viem takes an
//                      account (createWalletClient, writeContract, …)
//   toEthersSigner     the same account as an ethers v6 Signer
//   createWalletAdapter  Circle App Kit's EthersAdapter on that signer - the
//                      drop-in for createEthersAdapterFromPrivateKey, same
//                      getProvider, so relayed / custom RPC providers behave
//                      exactly as before

import { toAccount } from 'viem/accounts'
import { bytesToHex, type LocalAccount, type SignableMessage, type TransactionSerializable, type TypedDataDefinition } from 'viem'
import { callWallet, WalletFrameError } from './frameClient'
import type { ConfirmIntent, ConfirmRequest, FrameTransaction, Hex, WalletParams, WalletResult } from './protocol'

export type WalletAccount = LocalAccount<'custom'> & { readonly meshportWallet: true }

const cache = new Map<string, WalletAccount>()

// Only plain transaction fields cross into the frame - a viem request can
// carry the account object, chain formatters etc. (functions can't be posted
// and the frame must sign exactly the fields it can see).
const TX_FIELDS = ['type', 'chainId', 'nonce', 'to', 'value', 'data', 'gas', 'gasPrice',
  'maxFeePerGas', 'maxPriorityFeePerGas', 'accessList'] as const

export function plainTransaction(tx: TransactionSerializable): FrameTransaction {
  const out: FrameTransaction = {}
  for (const f of TX_FIELDS) {
    const v = (tx as Record<string, unknown>)[f]
    if (v !== undefined && v !== null) out[f] = f === 'accessList' ? (v as any[]).map(a => ({ address: a.address, storageKeys: [...a.storageKeys] })) : v
  }
  return out
}

function plainMessage(message: SignableMessage): string | { raw: Hex } {
  if (typeof message === 'string') return message
  const raw = message.raw
  return { raw: typeof raw === 'string' ? raw : bytesToHex(raw) }
}

/**
 * A frame request that may be refused for want of a confirmation
 * ("approval-required": no spend limit in force covers it): the person
 * confirms this exact request in the wallet (lib/walletApproval), then it
 * runs again with that confirmation - once.
 */
export async function approvedCall<M extends ConfirmRequest['method']>(method: M, params: WalletParams<M>): Promise<WalletResult<M>> {
  try { return await callWallet(method, params) } catch (e) {
    if (!(e instanceof WalletFrameError) || e.code !== 'approval-required') throw e
    // Why the open limit didn't cover it (a second passcode mid-flow is traced by this - 7 Dec).
    void import('@/lib/walletEvents')
      .then(m => m.logWalletEvent({ kind: 'frame', event: 'sign', ok: false, detail: `asked again: ${method}`, error: `approval-required${e.reason ? ` (${e.reason})` : ''}` })).catch(() => {})
    const { requestWalletApproval } = await import('@/lib/walletApproval')
    const confirmation = await requestWalletApproval({ method, params: params as Record<string, unknown> })
    if (!confirmation) throw e
    return callWallet(method, { ...params, confirmation } as WalletParams<M>)
  }
}

// wallet_events (lib/walletEvents): each frame signature's time and outcome.
// `ms` includes a passcode prompt when the frame asked for one.
async function timedFrame<T>(what: string, sign: () => Promise<T>): Promise<T> {
  const started = performance.now()
  const log = (ok: boolean, error?: string) => void import('@/lib/walletEvents')
    .then(m => m.logWalletEvent({ kind: 'frame', event: 'sign', ok, ms: performance.now() - started, detail: what, error })).catch(() => {})
  try {
    const out = await sign()
    log(true)
    return out
  } catch (e) {
    log(false, e instanceof WalletFrameError ? `${e.code}${e.reason ? ` (${e.reason})` : ''}: ${e.message}` : e instanceof Error ? e.message : String(e))
    throw e
  }
}

// Payments the person confirmed in the wallet itself (confirm.html) for one
// exact transaction: its ticket goes with that transaction's signature
// request, and the frame signs it without an approval window.
const confirmed = new Map<string, string>()
const txKey = (address: string, chainId: unknown, to: unknown, value: unknown, data: unknown) =>
  `${address.toLowerCase()}|${Number(chainId)}|${String(to ?? '').toLowerCase()}|${BigInt((value as bigint | string | number | undefined) ?? 0)}|${String(data ?? '0x').toLowerCase()}`

/** The next signature for this exact transaction carries `ticket` (lib/walletConfirm). */
export function bindConfirmation(address: string, intent: ConfirmIntent, ticket: string): void {
  confirmed.set(txKey(address, intent.chainId, intent.to, intent.value, intent.data), ticket)
}

/**
 * A P2P order step's digest (P2PMeshportEscrowV3 markPaidDigest / cancelDigest),
 * signed like signMessage({ raw }) but with the order and step alongside, so
 * the wallet can check the digest and show "Mark order as paid" / "Cancel
 * order" instead of an unreadable "raw data" signature.
 */
export async function signP2pStep(account: WalletAccount, purpose: 'MARK_PAID' | 'CANCEL', tradeKey: Hex, digest: Hex): Promise<Hex> {
  const address = account.address
  return (await timedFrame('signMessage', () => approvedCall('sign:message', { address, message: { raw: digest }, p2p: { purpose, tradeKey } }))).signature
}

/** The wallet at `address`, signing through the frame. */
export function walletAccount(address: string): WalletAccount {
  const key = address.toLowerCase()
  const hit = cache.get(key)
  if (hit) return hit
  const base = toAccount({
    address: address as Hex,
    async signMessage({ message }) {
      return (await timedFrame('signMessage', () => approvedCall('sign:message', { address, message: plainMessage(message) }))).signature
    },
    async signTransaction(transaction) {
      const plain = plainTransaction(transaction)
      const key = txKey(address, plain.chainId, plain.to, plain.value, plain.data)
      const confirmation = confirmed.get(key)
      if (confirmation) {
        confirmed.delete(key)
        return (await timedFrame('signTransaction', () => callWallet('sign:transaction', { address, transaction: plain, confirmation }))).serialized
      }
      return (await timedFrame('signTransaction', () => approvedCall('sign:transaction', { address, transaction: plain }))).serialized
    },
    async signTypedData(typedData) {
      const { domain, types, primaryType, message } = typedData as TypedDataDefinition
      return (await timedFrame('signTypedData', () => approvedCall('sign:typed-data', { address, typedData: { domain, types, primaryType, message } as Record<string, unknown> }))).signature
    },
  })
  const account = Object.assign(base, { meshportWallet: true as const }) as WalletAccount
  cache.set(key, account)
  return account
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
// So, right before the frame signs for the SDK, a nonce the chain cannot run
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
    class FrameSigner extends AbstractSigner {
      constructor(readonly account: WalletAccount, provider?: any) { super(provider ?? null) }

      connect(provider: any) { return new FrameSigner(this.account, provider) }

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
          void import('@/lib/walletEvents').then(m => m.logWalletEvent({ kind: 'frame', event: 'nonce', ok: true, ms: 0, detail: `sdk ${t.nonce} -> chain ${nonce} (chain ${Number(t.chainId)})` })).catch(() => {})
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
    return FrameSigner
  })
  return signerClass
}

/** The wallet as an ethers v6 Signer (optionally on a provider). */
export async function toEthersSigner(account: WalletAccount, provider?: any): Promise<any> {
  const FrameSigner = await ethersSignerClass()
  return new FrameSigner(account, provider)
}

// ── Circle App Kit ──────────────────────────────────────────────────────────
// Circle's EthersAdapter re-attaches a `Wallet` signer to each chain's
// provider (getProvider) when it switches chains; any other signer is treated
// as a browser wallet and asked to wallet_switchEthereumChain. This subclass
// gives the frame signer the Wallet behaviour, so broadcasts keep going
// through the same providers (relayed, Arc forwarders) they always did.
// Capabilities come from Circle's own factory, so they match its defaults.
let adapterClass: Promise<any> | null = null

function frameAdapterClass(): Promise<any> {
  if (adapterClass) return adapterClass
  adapterClass = import('@circle-fin/adapter-ethers-v6').then(({ EthersAdapter }) => {
    class FrameEthersAdapter extends (EthersAdapter as any) {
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
    return FrameEthersAdapter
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
  const [{ createEthersAdapterFromProvider }, FrameEthersAdapter, signer] = await Promise.all([
    import('@circle-fin/adapter-ethers-v6'), frameAdapterClass(), toEthersSigner(opts.account),
  ])
  const template: any = await createEthersAdapterFromProvider({
    provider: addressOnlyProvider(opts.account.address) as any,
    getProvider: opts.getProvider as any,
    capabilities: opts.capabilities,
  })
  try { template.getSigner()?.provider?.destroy?.() } catch { /* */ }
  return new FrameEthersAdapter({ getProvider: template.options.getProvider, signer }, template.capabilities)
}
