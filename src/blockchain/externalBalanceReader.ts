/**
 * blockchain/externalBalanceReader.ts - external-chain scan for BlockchainManager
 *
 * Phase 2. Migration target for externalChainBalances.scanAllChainBalances.
 * The legacy function is UNTOUCHED and remains the live path until pages are
 * migrated one at a time.
 *
 * ── Preserved exactly from the legacy implementation ────────────────────────
 *  - settings-aware filtering via isChainEnabledForClaim
 *  - bounded concurrency (SCAN_CONCURRENCY in flight) so ~21 chains are never
 *    fired simultaneously at public RPC endpoints
 *  - per-chain RPC fallback, and "return 0" rather than throwing on failure
 *  - results are only cached once settings have genuinely loaded (a scan run
 *    before that treats every chain as enabled, which is safe for that one
 *    call but must not be persisted)
 *
 * ── Two live bugs fixed here (see Phase 2 findings) ─────────────────────────
 * FINDING 1 - settings-ignoring cache. The legacy cache is keyed by wallet
 * address alone with a 20s TTL, so toggling a chain in the admin panel had no
 * effect for up to 20s: the pre-toggle result kept being served, including to
 * pages opened after the change. The cache key here folds in a signature of
 * the enabled-chain set, so changing the settings changes the key and the
 * next read is a genuine miss. No TTL tuning required.
 *
 * FINDING 2 - cross-wallet in-flight race. The legacy module holds ONE
 * module-level `inFlight` promise shared across every wallet, while its cache
 * is address-keyed. If wallet B asks while wallet A's scan is still running,
 * `if (inFlight) return inFlight` hands B *A's balances*. Reachable by a
 * wallet switch mid-scan, and more likely once every page reads one shared
 * value. Keying in-flight state by wallet+settings removes the race by
 * construction - that is exactly what cache.dedupe() does with a scoped key.
 *
 * TESTNET ONLY.
 */
import { isChainEnabledForClaim } from '@/lib/featureFilters'
import { currentAccountKind } from '@/lib/merchant'
import type { SettingsMap } from '@/lib/adminSupabase'
import { EXTERNAL_CHAINS, resolveRpcList } from './chains'
import { SOLANA_CHAIN, getSolanaUsdcBalance } from '@/lib/solana'
import { normalizeAddress } from './types'
import { dedupe, peek, put } from './cache'
import { countRequest, countError, countDedupeHit } from './rpcMetrics'
import { isSlowNetwork } from '@/lib/connectivity'
import { notePortfolio } from '@/lib/tokenSnapshot'

export interface ChainBalanceResult {
  chainId: string
  balance: number
}

export interface ExternalBalancesResult {
  chains: ChainBalanceResult[]
  total:  number
}

/**
 * How long a completed external scan stays servable - the `external:` prefix
 * ONLY. Nothing else in the app uses this constant.
 *
 * ── Why 90s, raised from 20s (Alchemy 429 incident, 2026-08-18) ────────────
 * Three components scan external chains on independent 60s intervals AND on
 * every `visibilitychange`: HomePage (readExternalTotal), MultichainPage and
 * MultichainClaimPage (readExternalBalances). At a 20s TTL every one of those
 * triggers missed the cache, so each became a real network scan across all
 * enabled chains - six of which resolve to *.g.alchemy.com on a single shared
 * account key. Alchemy rate-limits per ACCOUNT, not per endpoint, which is why
 * eth-sepolia, base-sepolia, arb-sepolia and unichain-sepolia all returned 429
 * simultaneously rather than one at a time.
 *
 * 90s is deliberately LONGER than the 60s scan cadence. That inverts the
 * relationship: the periodic tick and any tab refocus inside the window are now
 * served from cache, and only roughly one genuine scan happens per 90s per
 * wallet regardless of how many components ask or how often the tab is
 * refocused.
 *
 * Staleness is bounded, not unbounded: Phase 6's SyncCoordinator invalidates
 * `{kind:'external'}` on a real balance_changed event, and refreshScope's
 * invalidatePrefix('external:<wallet>:') deletes the entry outright - peek()
 * then misses and the next read goes to the network. So a real external credit
 * still refreshes immediately; only the *speculative polling* is slowed down.
 * A manual pull-to-refresh ({kind:'all'}) clears it too.
 */
const CACHE_TTL_MS = 90_000
const BALANCE_OF_SELECTOR = '0x70a08231'

// Scan speed. Chains used to go in batches of 5 with a 400ms pause, each batch
// waiting for its slowest chain, and each chain tried its RPCs one by one with
// a 6s timeout - one dead endpoint stalled the whole scan for seconds. Now
// up to SCAN_CONCURRENCY chains run at once with no barriers (still well
// under any rate limit: one eth_call per chain), and a slow endpoint gets a
// fallback after HEDGE_MS.
const SCAN_CONCURRENCY = 8
const HEDGE_MS = 1_200
const RPC_TIMEOUT_MS = 4_000

// Last good balance per wallet+chain: if every endpoint for a chain is down
// this scan, show the last value instead of flashing $0.
const lastKnown = new Map<string, number>()

/**
 * Stable signature of which chains are enabled. Part of the cache key so an
 * admin toggle invalidates immediately instead of being masked for the TTL.
 */
function settingsSignature(settings: SettingsMap, settingsLoaded: boolean): string {
  if (!settingsLoaded) return 'unloaded'
  const kind = currentAccountKind()
  const enabled = [...Object.keys(EXTERNAL_CHAINS), SOLANA_CHAIN]
    .filter(id => isChainEnabledForClaim(settings, id, kind))
    .sort()
  return `${kind}:${enabled.join(',')}`
}

/**
 * Single-chain USDC read with per-chain RPC fallback.
 *
 * Kept as a plain sequential fetch loop rather than routed through
 * ProviderManager: these are 21 different chains, six of which have no
 * authoritatively-confirmed numeric chain id (see chains.ts), and the legacy
 * behaviour of "try each endpoint, return 0 if all fail" is what the Hub and
 * Claim pages already depend on. Preserving it exactly is worth more here
 * than routing through a shared client - Phase 6 revisits this when all
 * chains move behind the proxy.
 */
export async function readChainUSDCBalance(chainId: string, walletAddress: string): Promise<number> {
  if (chainId === SOLANA_CHAIN) return readSolanaUSDC(walletAddress)
  const cfg = EXTERNAL_CHAINS[chainId]
  if (!cfg) return 0

  const padded = walletAddress.toLowerCase().replace('0x', '').padStart(64, '0')
  const data = BALANCE_OF_SELECTOR + padded
  const rpcs = resolveRpcList(cfg.rpcs)
  if (rpcs.length === 0) return 0

  const ask = async (rpc: string): Promise<number> => {
    countRequest(chainId, 'eth_call')
    try {
      const res = await fetch(rpc, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: cfg.usdc, data }, 'latest'] }),
        signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      })
      if (!res.ok) throw new Error('http ' + res.status)
      const json = await res.json()
      if (json?.error) throw new Error('rpc error')
      const hex = json?.result
      if (!hex || hex === '0x' || hex === '0x0') return 0
      return Number(BigInt(hex)) / Math.pow(10, cfg.decimals)
    } catch (e) {
      countError()
      throw e
    }
  }

  // Hedged fallback: the first endpoint gets a head start; if it hasn't
  // answered within HEDGE_MS (or fails sooner) the next one is asked too, and
  // the first good answer wins. A dead endpoint used to cost a full timeout
  // before the fallback was even tried.
  const value = await new Promise<number | null>(resolve => {
    let next = 0, running = 0, done = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const launch = () => {
      if (done || next >= rpcs.length) return
      running++
      ask(rpcs[next++]).then(
        v => { if (!done) { done = true; clearTimeout(timer); resolve(v) } },
        () => {
          running--
          if (done) return
          if (next < rpcs.length) { clearTimeout(timer); launch(); arm() }
          else if (running === 0) { done = true; resolve(null) }
        },
      )
    }
    const arm = () => { if (next < rpcs.length) timer = setTimeout(() => { launch(); arm() }, HEDGE_MS) }
    launch(); arm()
  })

  if (value === null) return lastKnown.get(`${walletAddress.toLowerCase()}:${chainId}`) ?? 0
  lastKnown.set(`${walletAddress.toLowerCase()}:${chainId}`, value)
  return value
}

/**
 * Solana: the USDC of this account's Solana wallet (wallet/solana.ts). Only
 * the signed-in account's own wallet has a known Solana address; any other
 * wallet reads 0. Loaded on demand so Solana code stays out of app start.
 */
async function readSolanaUSDC(walletAddress: string): Promise<number> {
  const key = `${walletAddress.toLowerCase()}:${SOLANA_CHAIN}`
  try {
    const [{ useAuthStore }, { getSolanaAddress, knownSolanaAddress }] = await Promise.all([import('@/store'), import('@/wallet/solana')])
    const me = useAuthStore.getState().walletAddress
    if (!me || me.toLowerCase() !== walletAddress.toLowerCase()) return 0
    countRequest(SOLANA_CHAIN, 'eth_call')
    // The wallet can take a few seconds to come up after a reload - don't hold the whole scan for it.
    // Asked only once the wallet is open: asking before made the frame answer
    // "locked" and the app open the wallet a second time just for this, next
    // to the start-up open (30 Nov: 16 of these in the field in 14 days).
    const whenOpen = () => new Promise<void>(resolve => {
      if (useAuthStore.getState().signer) { resolve(); return }
      const stop = useAuthStore.subscribe(st => { if (st.signer) { stop(); resolve() } })
    })
    const owner = knownSolanaAddress() ?? await Promise.race([
      whenOpen().then(() => getSolanaAddress()),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Solana wallet not open yet')), 8_000)),
    ])
    const value = Number(await getSolanaUsdcBalance(owner))
    lastKnown.set(key, value)
    return value
  } catch {
    countError()
    return lastKnown.get(key) ?? 0
  }
}

/**
 * Fired on window as each chain of a full scan starts and finishes, so a
 * page can show which chain is being checked and a running total.
 * detail: { wallet (lowercase), chainId, phase: 'start' | 'done', balance? }
 */
export const EXTERNAL_SCAN_PROGRESS_EVENT = 'meshport:external-scan-progress'
// Chains being read right now, per wallet (lowercase), oldest first.
const inFlightChains = new Map<string, string[]>()

/** The chain this wallet's scan has been waiting on longest, or null. */
export function currentScanningChain(wallet: string): string | null {
  return inFlightChains.get(wallet.toLowerCase())?.[0] ?? null
}

function emitScanProgress(detail: { wallet: string; chainId: string; phase: 'start' | 'done'; balance?: number }) {
  const list = inFlightChains.get(detail.wallet) ?? []
  if (detail.phase === 'start') list.push(detail.chainId)
  else { const i = list.indexOf(detail.chainId); if (i >= 0) list.splice(i, 1) }
  if (list.length) inFlightChains.set(detail.wallet, list); else inFlightChains.delete(detail.wallet)
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return
  try { window.dispatchEvent(new CustomEvent(EXTERNAL_SCAN_PROGRESS_EVENT, { detail })) } catch { /* */ }
}

// ── Server portfolio (one request for all chains) ─────────────────────────
const PORTFOLIO_URL = '/api/portfolio'
/** Every chain's USDC from the server in one call; null when it can't be reached. */
export async function readPortfolioChains(address: string): Promise<Record<string, number | null> | null> {
  if (typeof fetch === 'undefined' || typeof window === 'undefined') return null
  countRequest('portfolio', 'eth_call')
  try {
    const res = await fetch(`${PORTFOLIO_URL}?address=${encodeURIComponent(address)}`, {
      cache: 'no-store',
      // One small answer - a weak link gets longer to deliver it.
      signal: AbortSignal.timeout(isSlowNetwork() ? 25_000 : 10_000),
    })
    if (!res.ok) throw new Error('http ' + res.status)
    const json = await res.json()
    // EURC / cirBTC came in the same answer: keep them for the coin chips.
    notePortfolio(address, json)
    return json && typeof json.chains === 'object' ? json.chains : null
  } catch {
    countError()
    return null
  }
}

/** Runs `fn` over `items` with at most `limit` in flight - no batch barriers. */
async function pooledMap<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let i = 0
  const worker = async () => { while (i < items.length) { const k = i++; results[k] = await fn(items[k]) } }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * Full external scan, deduped and cached per (wallet, enabled-chain-set).
 *
 * Concurrent callers for the same wallet share one scan (dedupe); callers for
 * DIFFERENT wallets get their own, which is the fix for Finding 2.
 */
export function externalBalanceReader(
  walletAddress: string,
  settings: SettingsMap,
  settingsLoaded: boolean = true,
): Promise<ExternalBalancesResult> {
  const addr = normalizeAddress(walletAddress)
  const sig  = settingsSignature(settings, settingsLoaded)
  const key  = `external:${addr}:${sig}`

  const hit = peek<ExternalBalancesResult>(key)
  if (hit && hit.ageMs < CACHE_TTL_MS) {
    countDedupeHit()
    return Promise.resolve(hit.value)
  }

  return dedupe(key, async () => {
    const kind = currentAccountKind()
    const chainIds = [...Object.keys(EXTERNAL_CHAINS), SOLANA_CHAIN].filter(id => isChainEnabledForClaim(settings, id, kind))

    const wallet = addr.toLowerCase()
    // One request for every chain (the server reads them - /api/portfolio).
    // Chains it couldn't read, or the whole call failing, fall back to the
    // phone reading those chains itself as before.
    const viaServer = await readPortfolioChains(addr)
    const chains = await pooledMap(chainIds, SCAN_CONCURRENCY, async (chainId) => {
      const known = viaServer?.[chainId]
      if (typeof known === 'number') {
        lastKnown.set(`${wallet}:${chainId}`, known)
        emitScanProgress({ wallet, chainId, phase: 'done', balance: known })
        return { chainId, balance: known }
      }
      // Very slow network and the server answer didn't come: keep the last
      // figure rather than ~21 requests of our own on the same thin pipe.
      if (isSlowNetwork()) {
        const last = lastKnown.get(`${wallet}:${chainId}`) ?? 0
        return { chainId, balance: last }
      }
      emitScanProgress({ wallet, chainId, phase: 'start' })
      const balance = await readChainUSDCBalance(chainId, addr)
      emitScanProgress({ wallet, chainId, phase: 'done', balance })
      return { chainId, balance }
    })

    const result: ExternalBalancesResult = {
      chains,
      total: chains.reduce((sum, c) => sum + c.balance, 0),
    }

    // Same rule as legacy: never persist a scan taken before settings loaded,
    // since it optimistically treats every chain as enabled.
    if (settingsLoaded) { put(key, result); scanKeys.add(key) }
    return result
  })
}

/** Convenience: summed total only (Home's use case). */
export function externalBalanceTotal(
  walletAddress: string,
  settings: SettingsMap,
  settingsLoaded: boolean = true,
): Promise<number> {
  return externalBalanceReader(walletAddress, settings, settingsLoaded).then(r => r.total)
}

/** Last balance read (or patched) for this wallet on this chain, if any. */
export function lastKnownChainBalance(walletAddress: string, chainId: string): number | undefined {
  return lastKnown.get(`${normalizeAddress(walletAddress).toLowerCase()}:${chainId}`)
}

// Every aggregate-scan key written, so a single-chain read can patch them.
const scanKeys = new Set<string>()

/**
 * Write a freshly read single-chain balance into every cached full scan for
 * this wallet. Without this, a page that mounts after a claim was served the
 * pre-claim scan from cache (up to 90s) and the old balance came back.
 */
export function patchCachedChainBalance(walletAddress: string, chainId: string, balance: number): void {
  const addr = normalizeAddress(walletAddress)
  lastKnown.set(`${addr.toLowerCase()}:${chainId}`, balance)
  for (const key of scanKeys) {
    if (!key.startsWith(`external:${addr}:`)) continue
    const hit = peek<ExternalBalancesResult>(key)
    if (!hit) { scanKeys.delete(key); continue }
    if (!hit.value.chains.some(c => c.chainId === chainId)) continue
    const chains = hit.value.chains.map(c => c.chainId === chainId ? { ...c, balance } : c)
    put(key, { chains, total: chains.reduce((sum, c) => sum + c.balance, 0) })
  }
}
