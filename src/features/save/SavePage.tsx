import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useAuthStore, useWalletStore } from '@/store'
import { ActionSheet } from '@/components/ui/ActionSheet'
import { AmountField, quickAmounts } from '@/components/ui/AmountField'
import { Button } from '@/components/ui/Button'
import { AmountKeypad } from '@/components/ui/AmountKeypad'
import { usePasscodeGate } from '@/features/business/passcodeGate'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { formatAmount } from '@/lib/utils'
import { getReadySigner } from '@/lib/paymentReadiness'
import { loadAssetSlot, saveAssetSlot } from '@/lib/assetSlot'
import { readArcBalanceOrThrow } from '@/blockchain/BlockchainManager'
import { earnDeposit, earnErrorText, earnWithdraw, getPositions, listVaults, loadEarnCache, saveEarnCache, type EarnPosition, type EarnVault } from '@/lib/earn'

// Earn (15 Dec 2026): Circle's App Kit vaults on Arc that pay an APY.
// Deposit USDC into a DeFi lending vault, withdraw any time.

const SOFT = 'color-mix(in srgb, var(--text-primary) 5%, transparent)'
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: 16 }
const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const pct = (n: number) => `${(n * 100).toFixed(n >= 0.1 ? 1 : 2)}%`
const clean = (raw: string) => {
  const s = raw.replace(/[^0-9.]/g, '')
  const [a, ...b] = s.split('.')
  return b.length ? `${a}.${b.join('').slice(0, 2)}` : a
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--text-secondary)', letterSpacing: '.02em', margin: '18px 4px 10px' }}>{children}</div>
}

function Tile({ children }: { children: React.ReactNode }) {
  return <span style={{ width: 42, height: 42, borderRadius: 13, flex: 'none', display: 'grid', placeItems: 'center', fontSize: 21, background: SOFT }}>{children}</span>
}

const btn = (primary: boolean): React.CSSProperties => ({
  flex: 1, height: 44, borderRadius: 14, border: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 700,
  background: primary ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 8%, transparent)',
  color: primary ? '#fff' : 'var(--text-primary)',
})

type MoveSheet = { kind: 'in' | 'out'; vault: EarnVault; position?: EarnPosition }

export function SavePage() {
  const navigate = useNavigate()
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const walletAddress = useAuthStore(s => s.walletAddress)
  const balance = useWalletStore(s => s.balance)
  const [move, setMove] = useState<MoveSheet | null>(null)
  // The wallet's EURC on Arc, the cap for an EURC vault deposit (there was
  // none, so any amount could be entered and failed on-chain). Last known
  // amount first, then a fresh read; null until either is known.
  const [eurcBalance, setEurcBalance] = useState<number | null>(() => walletAddress ? loadAssetSlot(walletAddress).eurc : null)
  useEffect(() => {
    if (!walletAddress) return
    let live = true
    readArcBalanceOrThrow(walletAddress, 'EURC')
      .then(v => { if (live) { setEurcBalance(v); saveAssetSlot(walletAddress, { eurc: v }) } })
      .catch(() => {})
    return () => { live = false }
  }, [walletAddress, move])

  // Last known vaults and positions first (no "$0.00" flash for money that is
  // in a vault), then fresh ones. The total waits for positions, not just vaults.
  const [cached] = useState(() => loadEarnCache(walletAddress))
  const [vaults, setVaults] = useState<EarnVault[] | null>(cached?.vaults ?? null)
  const [positions, setPositions] = useState<EarnPosition[]>(cached?.positions ?? [])
  const [posReady, setPosReady] = useState(!!cached)
  // Fresh positions read this visit: Withdraw waits for them (a saved balance can be out of date).
  const [fresh, setFresh] = useState(false)
  const [error, setError] = useState('')
  const positionsRef = useRef(positions)
  positionsRef.current = positions

  const load = useCallback(async () => {
    // The signer is ready while the vault list loads, not after it.
    const signerP = getReadySigner(undefined, { silent: true }).catch(() => null)
    try {
      const v = await listVaults()
      setVaults(v); setError('')
      const signer = await signerP
      if (signer && v.length) {
        const p = await getPositions(signer, v, positionsRef.current)
        setPositions(p)
        saveEarnCache(walletAddress, { vaults: v, positions: p })
      }
    } catch (e) { setError(earnErrorText(e)); setVaults(v => v ?? []) }
    finally { setPosReady(true); setFresh(true) }
  }, [walletAddress])
  useEffect(() => { void load() }, [load])

  // Dollar figures add USDC positions only: €100 in an EURC vault is not $100.
  // EURC savings get their own line under the total.
  const usdPositions = positions.filter(p => p.asset !== 'EURC')
  const eurTotal = positions.filter(p => p.asset === 'EURC').reduce((s, p) => s + p.balance, 0)
  const total = usdPositions.reduce((s, p) => s + p.balance, 0)
  const earned = usdPositions.reduce((s, p) => s + (p.earned ?? 0), 0)
  // Balance-weighted APY across positions, and what that pays over a year.
  const avgApy = total > 0 ? usdPositions.reduce((s, p) => s + p.balance * p.apy, 0) / total : 0
  const perYear = total * avgApy

  return (
    <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', background: 'var(--bg)', paddingBottom: 'calc(var(--safe-bottom) + 28px)' }}>
      <div className="mp-glass-header" style={{
        position: 'sticky', top: 0, zIndex: 20, paddingTop: 'calc(var(--safe-top) + var(--header-gap, 22px))',
        paddingBottom: 18, paddingLeft: 20, paddingRight: 20, minHeight: 44, boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 12,
      }}>
        {!isDesktop && (
          <button onClick={() => navigate('/', { state: { navBack: true } })} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <div style={{ flex: 1, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '-0.2px' }}>Earn</div>
      </div>

      <div style={{ padding: '4px 16px 0', maxWidth: 560, margin: '0 auto' }}>
        <div style={{ background: 'var(--brand)', borderRadius: 22, padding: '18px 18px 16px', color: '#fff' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 600, opacity: .8 }}>Earning</span>
            {total > 0 && <span style={{ fontSize: 12, fontWeight: 700, padding: '5px 10px', borderRadius: 99, background: 'rgba(255,255,255,.14)' }}>{pct(avgApy)} avg APY</span>}
          </div>
          <div style={{ fontSize: 32, fontWeight: 800, margin: '6px 0 4px', fontVariantNumeric: 'tabular-nums' }}>{vaults == null || !posReady ? '…' : money(total)}</div>
          <div style={{ fontSize: 13, opacity: .85 }}>
            {!posReady ? 'Checking your vaults…' : positions.length > 0 ? `In ${positions.length} vault${positions.length === 1 ? '' : 's'} on Arc` : 'Put USDC to work in a vault on Arc'}
            {eurTotal > 0 ? ` · plus €${formatAmount(eurTotal)} in EURC` : ''}
          </div>
          <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,.16)', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
            {[
              { k: 'Earned', v: `+${money(earned)}`, color: earned > 0 ? '#7EE0A8' : undefined },
              { k: 'Per year', v: `≈ ${money(perYear)}` },
              { k: 'Wallet', v: money(balance) },
            ].map((x, i) => (
              <div key={x.k} style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0, ...(i ? { borderLeft: '1px solid rgba(255,255,255,.14)', paddingLeft: 12 } : {}) }}>
                <span style={{ fontSize: 12, opacity: .8 }}>{x.k}</span>
                <span style={{ fontSize: 15, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: x.color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.v}</span>
              </div>
            ))}
          </div>
        </div>

        {error && <div style={{ ...card, marginTop: 12, fontSize: 13, color: 'var(--text-secondary)' }}>{error} <button onClick={() => { setVaults(null); void load() }} style={{ all: 'unset', color: 'var(--brand-text)', fontWeight: 700, cursor: 'pointer' }}>Retry</button></div>}

        {positions.length > 0 && <SectionTitle>YOUR VAULTS</SectionTitle>}
        {positions.map(p => {
          const v = vaults?.find(x => x.address === p.vaultAddress)
          return (
            <div key={p.vaultAddress} style={{ ...card, marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <Tile>{p.asset === 'EURC' ? '€' : '📈'}</Tile>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{p.vaultName}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{pct(p.apy)} APY · {p.asset}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{p.asset === 'EURC' ? '€' : '$'}{formatAmount(p.balance)}</div>
                  {p.earned != null && p.earned > 0 && <div style={{ fontSize: 13, color: 'var(--success-text)' }}>+{formatAmount(p.earned)}</div>}
                </div>
              </div>
              {v && (
                <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                  {/* A vault no longer open for deposits: Withdraw only. */}
                  {v.active && <button style={btn(true)} onClick={() => setMove({ kind: 'in', vault: v })}>Deposit</button>}
                  <button style={{ ...btn(false), opacity: fresh ? 1 : 0.6 }} disabled={!fresh} onClick={() => setMove({ kind: 'out', vault: v, position: p })}>Withdraw</button>
                </div>
              )}
            </div>
          )
        })}

        {!(error && vaults?.length === 0) && <SectionTitle>{positions.length ? 'MORE VAULTS' : 'VAULTS ON ARC'}</SectionTitle>}
        {vaults == null || !posReady
          ? [0, 1].map(i => <div key={i} className="mp-skel" style={{ ...card, height: 74, marginBottom: 12 }} />)
          : vaults.filter(v => v.active && !positions.some(p => p.vaultAddress === v.address)).map(v => (
            <button key={v.address} onClick={() => setMove({ kind: 'in', vault: v })}
              style={{ ...card, width: '100%', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer', textAlign: 'left' }}>
              <Tile>{v.asset === 'EURC' ? '€' : '📈'}</Tile>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{v.name}</div>
                <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{pct(v.apy)} APY · {v.asset}</div>
              </div>
              <span style={{ color: 'var(--text-secondary)', fontSize: 18 }}>›</span>
            </button>
          ))}
        {vaults != null && !vaults.some(v => v.active) && !error && (
          <div style={{ ...card, fontSize: 14, color: 'var(--text-secondary)', textAlign: 'center' }}>No vaults are open on Arc right now.</div>
        )}
        <p style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', margin: '12px 8px 0' }}>
          Earn puts money into DeFi lending vaults through Circle. Rates change and aren't guaranteed.
        </p>
      </div>

      <MoveSheetView move={move} balance={balance} eurcBalance={eurcBalance} isDesktop={isDesktop} walletAddress={walletAddress}
        onClose={() => setMove(null)}
        onDone={async () => { setMove(null); setVaults(null); await load() }} />
    </div>
  )
}

function MoveSheetView({ move, balance, eurcBalance, isDesktop, onClose, onDone, walletAddress }: {
  move: MoveSheet | null; balance: number; eurcBalance: number | null; isDesktop: boolean
  onClose: () => void; onDone: () => Promise<void>; walletAddress: string | null
}) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Withdraw → Max takes out the whole position, to the last micro-dollar.
  // The field shows cents only, so withdrawing the shown 10.00 of 10.004567
  // left 0.004567 behind that Max could never reach (it showed 0.00).
  const [maxPicked, setMaxPicked] = useState(false)
  useEffect(() => { setValue(''); setError(''); setBusy(false); setMaxPicked(false) }, [move])
  // Money moves ask for the app passcode first, like Pay, Transfer and
  // Business (runs at once when no passcode is set).
  const gate = usePasscodeGate()

  const info = useMemo(() => {
    if (!move) return null
    return move.kind === 'in'
      ? { title: `Deposit to ${move.vault.name}`, max: move.vault.asset === 'USDC' ? balance : (eurcBalance ?? Infinity), maxLabel: 'Available', cta: 'Deposit', note: `${pct(move.vault.apy)} APY now. Rates change and aren't guaranteed; some vaults lock deposits for a while.` }
      : { title: `Withdraw from ${move.vault.name}`, max: move.position?.balance ?? 0, maxLabel: 'In this vault', cta: 'Withdraw', note: 'Goes back to your wallet on Arc. The first withdrawal from a vault asks for two confirmations.' }
  }, [move, balance, eurcBalance])

  if (!move || !info) return <ActionSheet open={false} onClose={onClose} isDesktop={isDesktop}>{null}</ActionSheet>
  const n = Number(value) || 0
  const sym = move.vault.asset === 'EURC' ? '€' : '$'
  const over = Number.isFinite(info.max) && n > info.max + 1e-9
  const ok = (n > 0 || (move.kind === 'out' && maxPicked && info.max > 0)) && !over && !busy

  const submit = () => {
    if (!ok) return
    const shown = move.kind === 'out' && maxPicked && info.max > 0 ? info.max : n
    gate.ask(move.kind === 'in' ? 'Confirm deposit' : 'Confirm withdrawal',
      `${move.kind === 'in' ? 'Deposit' : 'Withdraw'} ${sym}${formatAmount(shown)} ${move.kind === 'in' ? 'to' : 'from'} ${move.vault.name}`,
      () => { void run() })
  }
  const run = async () => {
    setBusy(true); setError('')
    try {
      if (!walletAddress) throw new Error('Open your wallet first.')
      const signer = await getReadySigner()
      if (!signer) throw new Error("Couldn't unlock your wallet on this device.")
      const amount = move.kind === 'out' && maxPicked && info.max > 0 ? info.max : n
      const txHash = move.kind === 'in' ? await earnDeposit(signer, move.vault.address, amount) : await earnWithdraw(signer, move.vault.address, amount)
      // Activity (mobile list, desktop table and right column): one row per move.
      void import('@/lib/ActivityService').then(({ saveActivity }) => saveActivity({
        walletAddress, txHash, activityType: 'earn', amount,
        tokenSymbol: move.vault.asset, counterpartyAddress: move.vault.address,
        metadata: { direction: move.kind, vault_name: move.vault.name, vault_address: move.vault.address, apy: move.vault.apy, protocol: move.vault.protocol },
      })).catch(() => {})
      await onDone()
    } catch (e) {
      setError(earnErrorText(e))
      setBusy(false)
    }
  }

  return (
    <ActionSheet open onClose={busy ? () => {} : onClose} isDesktop={isDesktop}>
      <div style={{ padding: '6px 18px 18px' }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)', marginBottom: 14 }}>{info.title}</div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text-secondary)', marginBottom: 8 }}>
          <span style={{ fontWeight: 600 }}>Amount</span>
          {Number.isFinite(info.max) && <span>{info.maxLabel} {sym}{formatAmount(info.max)}</span>}
        </div>
        <AmountField value={value} onChange={raw => { setValue(clean(raw)); setMaxPicked(false) }} ariaLabel="Amount" symbol={sym} invalid={over}
          quick={quickAmounts([10, 50, 100], sym, v => { setValue(v); setMaxPicked(false) }, Number.isFinite(info.max) ? info.max : undefined)}
          onMax={Number.isFinite(info.max) ? () => { setValue((Math.floor(info.max * 100) / 100).toFixed(2)); setMaxPicked(true) } : undefined}
          // Phone: the app's keypad below, never the system keyboard (like Rewards' claim).
          autoFocus={isDesktop} onTap={isDesktop ? undefined : () => {}} editing={!isDesktop} onEnter={isDesktop ? submit : undefined} />
        {!isDesktop && (
          <div style={{ marginTop: 12 }}>
            <AmountKeypad variant="inline" open value={value} onChange={v => { setValue(clean(v)); setMaxPicked(false) }}
              token={move.vault.asset} decimals={2} showMax={false} />
          </div>
        )}
        {over && <div style={{ fontSize: 13, color: 'var(--danger-text)', marginTop: 10 }}>That's more than {info.maxLabel.toLowerCase()}.</div>}
        {error && <div role="alert" style={{ fontSize: 13, color: 'var(--danger-text)', marginTop: 10 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text-secondary)', margin: '14px 2px' }}>
          <span>Fee</span><span style={{ color: 'var(--text-primary)', fontWeight: 700 }}>Arc network fee</span>
        </div>
        <Button fullWidth size="lg" disabled={!ok} loading={busy} onClick={submit}>
          {n > 0 ? `${info.cta} ${sym}${formatAmount(n)}` : info.cta}
        </Button>
        <p style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', margin: '10px 0 0' }}>{info.note}</p>
      </div>
      {gate.sheet}
    </ActionSheet>
  )
}
