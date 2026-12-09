// src/wallet/walletConnect.ts
//
// "Connect wallet": Reown AppKit (WalletConnect's own kit). One menu covers
// browser-extension wallets (MetaMask, OKX, Rabby, Coinbase… found through
// EIP-6963), phone wallets through WalletConnect (a QR on a computer, a
// deep link on a phone) and the full list of 500+ WalletConnect wallets.
//
// Loaded only when needed (the sign-in page, or reopening a connected
// wallet after a reload) - the kit is large.
//
// Needs VITE_REOWN_PROJECT_ID: a free project id from dashboard.reown.com,
// with this site's domains on its allowlist. It is public by design (it ends
// up in the page), not a secret.

import type { AppKit } from '@reown/appkit'
import type { Chain, Hex } from 'viem'
import { EXTERNAL_CHAINS } from '@/blockchain/chains'
import { externalWalletAccount, type AddChainParams, type Eip1193Provider } from './external'
import type { WalletAccount } from './account'

const PROJECT_ID = (import.meta.env.VITE_REOWN_PROJECT_ID as string | undefined)?.trim() || ''

/** Shown first in the menu (ids from WalletConnect's wallet list). */
export const FEATURED_WALLET_IDS = [
  'c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96', // MetaMask
  '971e689d0a5be527bac79629b4ee9b925e82208e5168b733496a09c0faed0709', // OKX Wallet
  '4622a2b2d6af1c9844944291e5e7351a6aa24cd7b23099efac1b2fd875da31a0', // Trust Wallet
  'd0ca99ff52b99abc48743dad0f7fc891e041be73574f7fac4afe5d4bb83845c8', // Coinbase Wallet
]

export function isWalletConnectConfigured(): boolean { return PROJECT_ID.length > 0 }

// ── Chains ──────────────────────────────────────────────────────────────────
// Arc first (the app's home chain), then every testnet the app moves USDC
// on, so phone wallets approve them all in one WalletConnect session.
let chainList: Promise<Chain[]> | null = null
export function walletChains(): Promise<Chain[]> {
  if (chainList) return chainList
  chainList = import('viem/chains').then(all => {
    const byId = new Map<number, Chain>()
    for (const c of Object.values(all) as Chain[]) if (c && typeof c.id === 'number' && !byId.has(c.id)) byId.set(c.id, c)
    const arc = byId.get(all.arcTestnet.id)!
    const rest = Object.values(EXTERNAL_CHAINS)
      .map(cfg => cfg.chainId)
      .filter((id): id is number => typeof id === 'number' && id !== arc.id)
      .map(id => byId.get(id))
      .filter((c): c is Chain => !!c)
    return [arc, ...rest]
  })
  return chainList
}

/** What a wallet needs to add a chain it doesn't know. */
export async function chainParams(chainId: number): Promise<AddChainParams | null> {
  const chain = (await walletChains()).find(c => c.id === chainId)
  const cfg = Object.values(EXTERNAL_CHAINS).find(c => c.chainId === chainId)
  const rpcs = [...(cfg?.rpcs ?? []), ...(chain?.rpcUrls.default.http ?? [])].filter(u => /^https:\/\//.test(u))
  if (!rpcs.length) return null
  const name = chain?.name ?? Object.entries(EXTERNAL_CHAINS).find(([, c]) => c.chainId === chainId)?.[0].replace(/_/g, ' ') ?? `Chain ${chainId}`
  return {
    chainId: `0x${chainId.toString(16)}` as Hex,
    chainName: name,
    nativeCurrency: chain?.nativeCurrency ?? { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: Array.from(new Set(rpcs)),
    blockExplorerUrls: chain?.blockExplorers?.default.url ? [chain.blockExplorers.default.url] : undefined,
  }
}

// ── The kit ─────────────────────────────────────────────────────────────────
let kit: Promise<AppKit> | null = null

function cssVar(name: string): string | undefined {
  try { return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined } catch { return undefined }
}

export function getAppKit(): Promise<AppKit> {
  if (!isWalletConnectConfigured()) return Promise.reject(new Error('Wallet connect isn’t set up on this site yet (VITE_REOWN_PROJECT_ID).'))
  if (kit) return kit
  kit = (async () => {
    const [{ createAppKit }, { EthersAdapter }, chains] = await Promise.all([
      import('@reown/appkit'), import('@reown/appkit-adapter-ethers'), walletChains(),
    ])
    const dark = document.documentElement.classList.contains('dark')
    const accent = cssVar('--brand')
    return createAppKit({
      adapters: [new EthersAdapter()],
      networks: chains as unknown as [Chain, ...Chain[]],
      defaultNetwork: chains[0],
      projectId: PROJECT_ID,
      metadata: {
        name: 'MeshPort',
        description: 'Pay, chat and move USDC on Arc',
        url: window.location.origin,
        icons: [`${window.location.origin}/pwa-192x192.png`],
      },
      featuredWalletIds: FEATURED_WALLET_IDS,
      // Wallets only: no email / social accounts, swaps, on-ramp or the kit's
      // own send screens - MeshPort has its own.
      features: { email: false, socials: false, swaps: false, onramp: false, send: false, receive: false, history: false, analytics: false },
      // The app moves the wallet to the chain each step needs; don't nag
      // about the chain the wallet happens to be on.
      allowUnsupportedChain: true,
      // Coinbase's built-in button opens Base Account, a smart-contract
      // wallet: MeshPort's sign-in checks ordinary wallet signatures
      // (prove-wallet, bind-session) and Arc needs a plain account. The
      // Coinbase Wallet app and extension still connect (WalletConnect / EIP-6963).
      enableCoinbase: false,
      themeMode: dark ? 'dark' : 'light',
      themeVariables: accent ? { '--w3m-accent': accent } : undefined,
    } as any)
  })()
  kit.catch(() => { kit = null })
  return kit
}

function providerOf(appKit: AppKit): Eip1193Provider | null {
  const p = appKit.getWalletProvider() as Eip1193Provider | undefined
  return p && typeof p.request === 'function' ? p : null
}

function accountFor(address: string, provider: Eip1193Provider): WalletAccount {
  return externalWalletAccount({ address: address as Hex, provider, chainParams })
}

/** Name of the connected wallet (e.g. "MetaMask"), when the kit knows it. */
export async function connectedWalletName(): Promise<string | null> {
  try {
    const appKit = await getAppKit()
    const info = (appKit as any).getWalletInfo?.()
    return typeof info?.name === 'string' ? info.name : null
  } catch { return null }
}

/**
 * Opens the wallet menu and resolves with the connected wallet, or null when
 * the person closes the menu without connecting.
 */
export async function connectWallet(): Promise<{ address: Hex; account: WalletAccount } | null> {
  const appKit = await getAppKit()
  // Already connected (e.g. a reconnect finished on this page): use it.
  const ready = currentConnection(appKit)
  if (ready) return ready
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (v: { address: Hex; account: WalletAccount } | null, err?: unknown) => {
      if (done) return
      done = true
      unsubAccount(); unsubState()
      if (err) reject(err); else resolve(v)
    }
    const unsubAccount = appKit.subscribeAccount(() => {
      const c = currentConnection(appKit)
      if (c) { finish(c); void appKit.close() }
    }, 'eip155')
    let opened = false
    const unsubState = appKit.subscribeState(s => {
      if (s.open) opened = true
      else if (opened) setTimeout(() => finish(currentConnection(appKit)), 300)
    })
    appKit.open({ view: 'Connect', namespace: 'eip155' } as any).catch(e => finish(null, e))
  })
}

function currentConnection(appKit: AppKit): { address: Hex; account: WalletAccount } | null {
  const address = appKit.getAddress('eip155')
  const provider = providerOf(appKit)
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address) || !provider) return null
  return { address: address as Hex, account: accountFor(address, provider) }
}

/**
 * After a reload: wait for the kit to reconnect the same wallet on its own
 * (no prompt). Null when it doesn't come back, or comes back as a
 * different address.
 */
export async function reconnectWallet(expected: string, timeoutMs = 8000): Promise<WalletAccount | null> {
  const appKit = await getAppKit()
  const matches = () => {
    const c = currentConnection(appKit)
    return c && c.address.toLowerCase() === expected.toLowerCase() ? c.account : null
  }
  const now = matches()
  if (now) return now
  return new Promise(resolve => {
    const started = Date.now()
    let settled = false
    const done = (v: WalletAccount | null) => { if (settled) return; settled = true; clearTimeout(timer); unsub(); resolve(v) }
    const timer = setTimeout(() => done(matches()), timeoutMs)
    const unsub = appKit.subscribeAccount(a => {
      if (a.status === 'connected') done(matches())
      else if (a.status === 'disconnected' && (appKit as any).getIsConnectedState?.() === false && Date.now() - started > 1500) done(null)
    }, 'eip155')
  })
}

/**
 * Calls `onChange` when the connected wallet switches to another address or
 * disconnects (from inside the wallet app). Returns the unsubscribe.
 */
export async function watchWalletAccount(onChange: (address: string | null) => void): Promise<() => void> {
  const appKit = await getAppKit()
  let last = appKit.getAddress('eip155') ?? null
  return appKit.subscribeAccount(a => {
    const next = a.isConnected ? (a.address ?? null) : null
    if (next?.toLowerCase() !== last?.toLowerCase()) { last = next; onChange(next) }
  }, 'eip155')
}

/** Disconnect the wallet (sign-out). Never throws. */
export async function disconnectWallet(): Promise<void> {
  if (!kit) return
  try { await (await kit).disconnect() } catch { /* already gone */ }
}
