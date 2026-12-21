import type { WalletAccount } from '@/wallet'

// Earn (Save page, "Earn" tab): Circle's App Kit vaults on Arc. Deposits go
// into a DeFi lending vault and earn its APY; withdraw any time (a vault can
// lock shares for a while after a deposit - EARN_SHARES_LOCKED).

export const EARN_CHAIN = (import.meta.env.VITE_NETWORK_ENV as string | undefined) === 'mainnet' ? 'Arc' : 'Arc_Testnet'

export interface EarnVault {
  address: string
  name: string
  asset: string
  protocol: string
  apy: number
  /** What the vault can pay out right now; 0 can mean "unknown". */
  available: number
  /** Open for new deposits (Arc: status 'active'). A vault that isn't still
   *  holds its savers' money and is listed so they can see and withdraw it. */
  active: boolean
}

export interface EarnPosition {
  vaultAddress: string
  vaultName: string
  asset: string
  balance: number
  apy: number
  /** Yield earned so far, or null when Circle can't say right now. */
  earned: number | null
}

const amt = (a: any): number => {
  if (a == null) return 0
  if (typeof a === 'number') return a
  try { return Number(BigInt(a.raw)) / 10 ** Number(a.decimals) } catch { return Number(a) || 0 }
}

let _kit: any
async function kit() {
  if (!_kit) {
    const { AppKit } = await import('@circle-fin/app-kit')
    _kit = new AppKit({ disableErrorReporting: true, disableAnalytics: true } as any)
  }
  return _kit
}

export async function listVaults(): Promise<EarnVault[]> {
  const k = await kit()
  const r = await k.earn.exploreVaults({ chain: EARN_CHAIN, sortBy: 'apy' })
  return (r?.vaults ?? [])
    // Arc docs: only deposit into a vault whose status is 'active' - a
    // 'low_liquidity' one may not have enough to pay withdrawals. Others stay
    // in the list (active: false) so money already in one isn't hidden.
    .filter((v: any) => v.asset === 'USDC' || v.asset === 'EURC')
    .map((v: any) => ({
      active: (v.liquidityProfile?.status ?? v.status ?? 'active') === 'active',
      address: v.address ?? v.vaultAddress,
      name: v.name,
      asset: v.asset,
      protocol: v.protocol,
      apy: Number(v.apyProfile?.current ?? v.currentApy ?? 0),
      available: amt(v.liquidityProfile?.available ?? v.liquidity),
    }))
}

// 15 Dec 2026: Earn used App Kit's default Arc provider - one public RPC that
// ethers polls every 4 s for a receipt, so each of a deposit's transactions
// (approval, then the deposit) sat ~4 s after Arc had already mined it. Same
// provider as Transfer recovery now: reads with retry/fallback, sends through
// the relay, receipt polled every 200 ms.
async function adapterFor(signer: WalletAccount) {
  const [{ createWalletAdapter }, { getArcProvider }] = await Promise.all([import('@/wallet'), import('./ubFundRecovery')])
  return createWalletAdapter({ account: signer, getProvider: async () => getArcProvider() })
}

// Last vaults and positions per wallet, shown at once on the next visit
// while fresh ones load (the page used to open on "$0.00" and an empty list
// until every vault had answered). Testnet balances only - nothing sensitive.
export type EarnCache = { vaults: EarnVault[]; positions: EarnPosition[] }
const earnCacheKey = (addr: string) => `meshport_earn_${addr.toLowerCase()}`
export function loadEarnCache(addr: string | null | undefined): EarnCache | null {
  if (!addr) return null
  try {
    const v = JSON.parse(localStorage.getItem(earnCacheKey(addr)) || 'null')
    return v && Array.isArray(v.vaults) && Array.isArray(v.positions) ? { vaults: v.vaults, positions: v.positions } : null
  } catch { return null }
}
export function saveEarnCache(addr: string | null | undefined, c: EarnCache) {
  if (!addr) return
  try { localStorage.setItem(earnCacheKey(addr), JSON.stringify(c)) } catch { /* storage unavailable */ }
}

/** `previous`: positions already known - a vault whose read fails keeps its
 *  last one instead of disappearing. */
export async function getPositions(signer: WalletAccount, vaults: EarnVault[], previous: EarnPosition[] = []): Promise<EarnPosition[]> {
  const k = await kit()
  const adapter = await adapterFor(signer)
  const out = await Promise.all(vaults.map(async v => {
    try {
      const p = await k.earn.getPosition({ from: { adapter, chain: EARN_CHAIN }, vaultAddress: v.address })
      const balance = amt(p?.currentBalance)
      if (!p || balance <= 0) return null
      return {
        vaultAddress: v.address, vaultName: p.vaultName || v.name, asset: p.asset || v.asset, balance,
        apy: Number(p.currentApy ?? v.apy),
        earned: p.pnl?.status === 'available' ? amt(p.pnl.totalYieldEarned) : null,
      } as EarnPosition
    } catch { return previous.find(x => x.vaultAddress === v.address) ?? null }
  }))
  return out.filter((p): p is EarnPosition => !!p)
}

export async function earnDeposit(signer: WalletAccount, vaultAddress: string, amount: number): Promise<string | undefined> {
  const k = await kit()
  const r = await k.earn.deposit({ from: { adapter: await adapterFor(signer), chain: EARN_CHAIN }, vaultAddress, amount: amount.toFixed(6) })
  return r?.txHash
}

export async function earnWithdraw(signer: WalletAccount, vaultAddress: string, amount: number): Promise<string | undefined> {
  const k = await kit()
  const r = await k.earn.withdraw({ from: { adapter: await adapterFor(signer), chain: EARN_CHAIN }, vaultAddress, amount: amount.toFixed(6) })
  return r?.txHash
}

/** Plain words for the Earn errors people can hit (codes from Arc's
 *  "Earn error handling" reference). */
export function earnErrorText(e: unknown): string {
  const any = e as any
  const code = `${any?.name ?? ''} ${any?.code ?? ''}`
  const msg = String(any?.message ?? e ?? '')
  const trace = any?.cause?.trace ?? {}
  const has = (name: string, num: number) => code.includes(name) || String(any?.code) === String(num) || msg.includes(name)
  if (has('SHARES_LOCKED', 1107)) {
    const t = trace.unlockTime ? new Date(trace.unlockTime) : null
    return t && !isNaN(+t)
      ? `This vault locks savings for a while after each deposit. You can withdraw after ${t.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.`
      : 'This vault locks savings for a while after each deposit. Try again later.'
  }
  if (has('INSUFFICIENT_LIQUIDITY', 8106)) {
    const max = Number(trace.maxWithdrawable)
    return max > 0 ? `The vault can pay out up to ${max.toFixed(2)} right now. Try that amount or less.` : "The vault can't pay out that much right now. Try a smaller amount or later."
  }
  if (has('PAUSED', 8104)) return 'This vault has paused deposits and withdrawals for now. Try again later.'
  if (has('SIGNATURE_REJECTED', 1103) || /signature.*(expired|reject)/i.test(msg)) return 'The approval timed out (it lasts 4 minutes). Try again and confirm straight away.'
  if (has('VAULT_NOT_FOUND', 1100) || has('UNSUPPORTED_VAULT', 1102)) return "This vault isn't available any more. Pick another one."
  if (/reject|denied|cancel/i.test(msg)) return 'Cancelled.'
  if (/fetch|network|timeout|retry attempts/i.test(msg)) return "Couldn't reach Circle's Earn service. Check your connection and try again."
  return msg.slice(0, 160) || 'Something went wrong - try again'
}
