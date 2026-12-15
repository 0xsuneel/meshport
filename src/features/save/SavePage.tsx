import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useAuthStore, useWalletStore } from '@/store'
import { ActionSheet } from '@/components/ui/ActionSheet'
import { AmountField, quickAmounts } from '@/components/ui/AmountField'
import { Button } from '@/components/ui/Button'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { formatAmount } from '@/lib/utils'
import { getReadySigner } from '@/lib/paymentReadiness'
import {
  availableToSpend, createPot, deletePot, listPots, movePot, potProgress, potsTotal, updatePot, type SavingsPot,
} from '@/lib/savingsPots'
import { useSavedTotalStore } from '@/lib/savedTotal'
import { earnDeposit, earnErrorText, earnWithdraw, getPositions, listVaults, type EarnPosition, type EarnVault } from '@/lib/earn'

// Save (14 Dec 2026): "My savings" - pots that set money aside inside the
// wallet (nothing moves on-chain) - and "Earn" - Circle's App Kit vaults on
// Arc that pay an APY. The hero shows the total across both.

const SOFT = 'color-mix(in srgb, var(--text-primary) 5%, transparent)'
const card: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 20, padding: 16 }
const EMOJIS = ['💰', '🏖️', '🛟', '🏠', '🚗', '🎓', '🎁', '💍', '✈️', '📱', '🩺', '🐶']
const money = (n: number) => `$${formatAmount(n)}`
const pct = (n: number) => `${(n * 100).toFixed(n >= 0.1 ? 1 : 2)}%`
const clean = (raw: string) => {
  const s = raw.replace(/[^0-9.]/g, '')
  const [a, ...b] = s.split('.')
  return b.length ? `${a}.${b.join('').slice(0, 2)}` : a
}
const monthYear = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div style={{ fontSize: 13, fontWeight: 650, color: 'var(--text-secondary)', letterSpacing: '.02em', margin: '18px 4px 10px' }}>{children}</div>
}

function Bar({ value }: { value: number }) {
  return (
    <div style={{ height: 8, borderRadius: 99, background: 'color-mix(in srgb, var(--text-primary) 8%, transparent)', overflow: 'hidden' }}>
      <div style={{ width: `${value}%`, height: '100%', borderRadius: 99, background: 'var(--brand-text)', transition: 'width .3s' }} />
    </div>
  )
}

function Tile({ children }: { children: React.ReactNode }) {
  return <span style={{ width: 42, height: 42, borderRadius: 13, flex: 'none', display: 'grid', placeItems: 'center', fontSize: 21, background: SOFT }}>{children}</span>
}

const btn = (primary: boolean): React.CSSProperties => ({
  flex: 1, height: 44, borderRadius: 14, border: 'none', cursor: 'pointer', fontSize: 15, fontWeight: 700,
  background: primary ? 'var(--brand)' : 'color-mix(in srgb, var(--text-primary) 8%, transparent)',
  color: primary ? '#fff' : 'var(--text-primary)',
})

type MoveSheet = { kind: 'pot-add' | 'pot-back'; pot: SavingsPot } | { kind: 'earn-in' | 'earn-out'; vault: EarnVault; position?: EarnPosition }

export function SavePage() {
  const navigate = useNavigate()
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const walletAddress = useAuthStore(s => s.walletAddress)
  const balance = useWalletStore(s => s.balance)

  const [tab, setTab] = useState<'pots' | 'earn'>('pots')
  const [pots, setPots] = useState<SavingsPot[] | null>(null)
  const [potsError, setPotsError] = useState('')
  const [vaults, setVaults] = useState<EarnVault[] | null>(null)
  const [positions, setPositions] = useState<EarnPosition[]>([])
  const [earnError, setEarnError] = useState('')
  const [move, setMove] = useState<MoveSheet | null>(null)
  const [editing, setEditing] = useState<SavingsPot | 'new' | null>(null)

  const loadPots = useCallback(async () => {
    try {
      const list = await listPots()
      setPots(list); setPotsError('')
      // Pay, Swap, Chat and Transfer read this to keep pot money unspent.
      const w = useAuthStore.getState().walletAddress
      if (w) useSavedTotalStore.getState().set(w, potsTotal(list))
    } catch { setPotsError("Couldn't load your pots. Pull to refresh or try again.") ; setPots(p => p ?? []) }
  }, [])
  const loadEarn = useCallback(async () => {
    try {
      const v = await listVaults()
      setVaults(v); setEarnError('')
      const signer = await getReadySigner(undefined, { silent: true }).catch(() => null)
      if (signer && v.length) setPositions(await getPositions(signer, v))
    } catch (e) { setEarnError(earnErrorText(e)); setVaults(v => v ?? []) }
  }, [])
  useEffect(() => { void loadPots() }, [loadPots])
  useEffect(() => { if (tab === 'earn' && vaults === null) void loadEarn() }, [tab, vaults, loadEarn])

  const saved = pots ? potsTotal(pots) : 0
  const earnTotal = positions.reduce((s, p) => s + p.balance, 0)
  const earned = positions.reduce((s, p) => s + (p.earned ?? 0), 0)
  const spendable = availableToSpend(balance, saved)
  const short = pots != null && saved > balance + 0.005

  const hero = (
    <div style={{ background: 'var(--brand)', borderRadius: 22, padding: '18px 18px 16px', color: '#fff' }}>
      <div style={{ fontSize: 13, fontWeight: 600, opacity: .8 }}>Total saved</div>
      <div style={{ fontSize: 32, fontWeight: 800, margin: '6px 0 4px', fontVariantNumeric: 'tabular-nums' }}>
        {pots == null ? '…' : money(saved + earnTotal)}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13, opacity: .85, flexWrap: 'wrap' }}>
        <span>Pots {money(saved)} · Earn {money(earnTotal)}</span>
        {earned > 0 && <span>+{money(earned)} earned</span>}
      </div>
      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,.16)', display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
        <span style={{ opacity: .8 }}>Available to spend</span>
        <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(spendable)}</span>
      </div>
    </div>
  )

  const potsView = (
    <>
      {short && (
        <div role="status" style={{ ...card, padding: '12px 14px', marginTop: 12, borderColor: 'color-mix(in srgb, var(--danger) 45%, transparent)', fontSize: 13, color: 'var(--text-secondary)' }}>
          Your pots add up to more than your balance ({money(balance)}). Move some back so the numbers match.
        </div>
      )}
      <SectionTitle>SAVINGS POTS</SectionTitle>
      {potsError && <div style={{ fontSize: 13, color: 'var(--danger-text)', margin: '0 4px 10px' }}>{potsError}</div>}
      {pots == null
        ? [0, 1].map(i => <div key={i} className="mp-skel" style={{ ...card, height: 140, marginBottom: 12 }} />)
        : pots.map(p => {
          const prog = potProgress(p)
          return (
            <div key={p.id} style={{ ...card, marginBottom: 12 }}>
              <button onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}
                style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12, width: '100%' }}>
                <Tile>{p.emoji}</Tile>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    {p.goal ? `Goal ${money(p.goal)}${p.targetDate ? ` · by ${monthYear(p.targetDate)}` : ''}` : 'No goal'}
                  </div>
                </div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', fontVariantNumeric: 'tabular-nums' }}>{money(p.amount)}</div>
              </button>
              {prog != null && (
                <div style={{ marginTop: 12 }}>
                  <Bar value={prog} />
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text-secondary)', marginTop: 6 }}>
                    <span>{prog >= 100 ? 'Goal reached 🎉' : `${Math.floor(prog)}% there`}</span>
                    {prog < 100 && <span>{money(Math.max(0, (p.goal ?? 0) - p.amount))} to go</span>}
                  </div>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button style={btn(true)} onClick={() => setMove({ kind: 'pot-add', pot: p })}>Add money</button>
                <button style={{ ...btn(false), opacity: p.amount > 0 ? 1 : .5 }} disabled={p.amount <= 0} onClick={() => setMove({ kind: 'pot-back', pot: p })}>Move back</button>
              </div>
            </div>
          )
        })}
      {pots != null && pots.length < 20 && (
        <button onClick={() => setEditing('new')}
          style={{ width: '100%', border: '1px dashed var(--border)', borderRadius: 20, padding: 15, background: 'transparent', color: 'var(--brand-text)', fontSize: 15, fontWeight: 700, cursor: 'pointer' }}>
          + New pot
        </button>
      )}
      <p style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', margin: '12px 8px 0' }}>
        Pots set money aside from your balance. No fees, and you can move it back anytime.
      </p>
    </>
  )

  const earnView = (
    <>
      {earnError && <div style={{ ...card, marginTop: 12, fontSize: 13, color: 'var(--text-secondary)' }}>{earnError} <button onClick={() => { setVaults(null); void loadEarn() }} style={{ all: 'unset', color: 'var(--brand-text)', fontWeight: 700, cursor: 'pointer' }}>Retry</button></div>}
      {positions.length > 0 && <SectionTitle>YOUR EARN</SectionTitle>}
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
                <button style={btn(true)} onClick={() => setMove({ kind: 'earn-in', vault: v })}>Deposit</button>
                <button style={btn(false)} onClick={() => setMove({ kind: 'earn-out', vault: v, position: p })}>Withdraw</button>
              </div>
            )}
          </div>
        )
      })}
      {!(earnError && vaults?.length === 0) && <SectionTitle>{positions.length ? 'MORE VAULTS' : 'VAULTS ON ARC'}</SectionTitle>}
      {vaults == null
        ? [0, 1].map(i => <div key={i} className="mp-skel" style={{ ...card, height: 74, marginBottom: 12 }} />)
        : vaults.filter(v => !positions.some(p => p.vaultAddress === v.address)).map(v => (
          <button key={v.address} onClick={() => setMove({ kind: 'earn-in', vault: v })}
            style={{ ...card, width: '100%', marginBottom: 12, display: 'flex', alignItems: 'center', gap: 12, cursor: 'pointer', textAlign: 'left' }}>
            <Tile>{v.asset === 'EURC' ? '€' : '📈'}</Tile>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>{v.name}</div>
              <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{pct(v.apy)} APY · {v.asset}</div>
            </div>
            <span style={{ color: 'var(--text-secondary)', fontSize: 18 }}>›</span>
          </button>
        ))}
      {vaults != null && vaults.length === 0 && !earnError && (
        <div style={{ ...card, fontSize: 14, color: 'var(--text-secondary)', textAlign: 'center' }}>No vaults are open on Arc right now.</div>
      )}
      <p style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', margin: '12px 8px 0' }}>
        Earn puts money into DeFi lending vaults through Circle. Rates change and aren't guaranteed.
      </p>
    </>
  )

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
        <div style={{ flex: 1, fontSize: 20, fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '-0.2px' }}>Save</div>
      </div>

      <div style={{ padding: '4px 16px 0', maxWidth: 560, margin: '0 auto' }}>
        {hero}
        <div role="tablist" aria-label="Save" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4, padding: 4, borderRadius: 16, background: SOFT, marginTop: 14 }}>
          {([['pots', 'My savings'], ['earn', 'Earn']] as const).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              style={{ height: 38, borderRadius: 12, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: tab === id ? 700 : 600,
                background: tab === id ? 'var(--brand)' : 'transparent', color: tab === id ? '#fff' : 'var(--text-secondary)' }}>
              {label}
            </button>
          ))}
        </div>
        {tab === 'pots' ? potsView : earnView}
      </div>

      <MoveMoneySheet move={move} spendable={spendable} isDesktop={isDesktop}
        onClose={() => setMove(null)}
        onDone={async () => { setMove(null); await loadPots(); if (move && move.kind.startsWith('earn')) { setVaults(null); await loadEarn() } }}
        walletAddress={walletAddress} />
      <PotEditorSheet pot={editing} isDesktop={isDesktop} onClose={() => setEditing(null)}
        onDone={async () => { setEditing(null); await loadPots() }} />
    </div>
  )
}

function MoveMoneySheet({ move, spendable, isDesktop, onClose, onDone, walletAddress }: {
  move: MoveSheet | null; spendable: number; isDesktop: boolean
  onClose: () => void; onDone: () => Promise<void>; walletAddress: string | null
}) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { setValue(''); setError(''); setBusy(false) }, [move])

  const info = useMemo(() => {
    if (!move) return null
    switch (move.kind) {
      case 'pot-add': return { title: `Add to ${move.pot.name}`, max: spendable, maxLabel: 'Available', cta: 'Save', note: 'You can move it back to your balance anytime.' }
      case 'pot-back': return { title: `Move back from ${move.pot.name}`, max: move.pot.amount, maxLabel: 'In this pot', cta: 'Move back', note: 'It goes back to Available to spend.' }
      case 'earn-in': return { title: `Deposit to ${move.vault.name}`, max: move.vault.asset === 'USDC' ? spendable : Infinity, maxLabel: 'Available', cta: 'Deposit', note: `${pct(move.vault.apy)} APY now. Rates change and aren't guaranteed; some vaults lock deposits for a while.` }
      case 'earn-out': return { title: `Withdraw from ${move.vault.name}`, max: move.position?.balance ?? 0, maxLabel: 'In this vault', cta: 'Withdraw', note: 'Goes back to your wallet on Arc. The first withdrawal from a vault asks for two confirmations.' }
    }
  }, [move, spendable])

  if (!move || !info) return <ActionSheet open={false} onClose={onClose} isDesktop={isDesktop}>{null}</ActionSheet>
  const n = Number(value) || 0
  const vault = 'vault' in move ? move.vault : null
  const sym = vault?.asset === 'EURC' ? '€' : '$'
  const over = Number.isFinite(info.max) && n > info.max + 1e-9
  const ok = n > 0 && !over && !busy
  const after = move.kind === 'pot-add' ? move.pot.amount + n : move.kind === 'pot-back' ? move.pot.amount - n : null
  const goal = move.kind.startsWith('pot') ? (move as { pot: SavingsPot }).pot.goal : null

  const submit = async () => {
    if (!ok) return
    setBusy(true); setError('')
    try {
      if (move.kind === 'pot-add') await movePot(move.pot.id, n)
      else if (move.kind === 'pot-back') await movePot(move.pot.id, -n)
      else {
        if (!walletAddress) throw new Error('Open your wallet first.')
        const signer = await getReadySigner()
        if (!signer) throw new Error("Couldn't unlock your wallet on this device.")
        if (!vault) throw new Error('Pick a vault first.')
        if (move.kind === 'earn-in') await earnDeposit(signer, vault.address, n)
        else await earnWithdraw(signer, vault.address, n)
      }
      await onDone()
    } catch (e) {
      setError(move.kind.startsWith('earn') ? earnErrorText(e) : (e as Error)?.message || 'Something went wrong - try again')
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
        <AmountField value={value} onChange={raw => setValue(clean(raw))} ariaLabel="Amount" symbol={sym} invalid={over}
          quick={quickAmounts([10, 50, 100], sym, setValue, Number.isFinite(info.max) ? info.max : undefined)}
          onMax={Number.isFinite(info.max) ? () => setValue((Math.floor(info.max * 100) / 100).toFixed(2)) : undefined} />
        {after != null && goal != null && (
          <div style={{ marginTop: 14 }}>
            <Bar value={Math.max(0, Math.min(100, (after / goal) * 100))} />
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 6 }}>{money(Math.max(0, after))} of {money(goal)} after this</div>
          </div>
        )}
        {over && <div style={{ fontSize: 13, color: 'var(--danger-text)', marginTop: 10 }}>That's more than {info.maxLabel.toLowerCase()}.</div>}
        {error && <div role="alert" style={{ fontSize: 13, color: 'var(--danger-text)', marginTop: 10 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, color: 'var(--text-secondary)', margin: '14px 2px' }}>
          <span>Fee</span><span style={{ color: 'var(--text-primary)', fontWeight: 700 }}>{move.kind.startsWith('pot') ? 'Free' : 'Arc network fee'}</span>
        </div>
        <Button fullWidth size="lg" disabled={!ok} loading={busy} onClick={submit}>
          {n > 0 ? `${info.cta} ${sym}${formatAmount(n)}` : info.cta}
        </Button>
        <p style={{ fontSize: 12, color: 'var(--text-secondary)', textAlign: 'center', margin: '10px 0 0' }}>{info.note}</p>
      </div>
    </ActionSheet>
  )
}

function PotEditorSheet({ pot, isDesktop, onClose, onDone }: { pot: SavingsPot | 'new' | null; isDesktop: boolean; onClose: () => void; onDone: () => Promise<void> }) {
  const existing = pot && pot !== 'new' ? pot : null
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState(EMOJIS[0])
  const [goal, setGoal] = useState('')
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    setName(existing?.name ?? ''); setEmoji(existing?.emoji ?? EMOJIS[0])
    setGoal(existing?.goal ? String(existing.goal) : ''); setDate(existing?.targetDate ?? '')
    setBusy(false); setError('')
  }, [pot]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!name.trim()) { setError('Give your pot a name'); return }
    setBusy(true); setError('')
    const body = { name, emoji, goal: Number(goal) > 0 ? Number(goal) : null, targetDate: date || null }
    try {
      if (existing) await updatePot(existing.id, body)
      else await createPot(body)
      await onDone()
    } catch (e) { setError((e as Error)?.message || 'Something went wrong - try again'); setBusy(false) }
  }
  const remove = async () => {
    if (!existing) return
    if (existing.amount > 0) { setError('Move the money back first, then delete the pot.'); return }
    setBusy(true)
    try { await deletePot(existing.id); await onDone() } catch (e) { setError((e as Error)?.message || 'Something went wrong'); setBusy(false) }
  }

  const input: React.CSSProperties = { width: '100%', height: 48, borderRadius: 14, border: '1px solid var(--border)', background: SOFT, color: 'var(--text-primary)', padding: '0 14px', fontSize: 15, outline: 'none', boxSizing: 'border-box' }
  const label: React.CSSProperties = { fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', margin: '14px 2px 8px', display: 'block' }

  return (
    <ActionSheet open={!!pot} onClose={busy ? () => {} : onClose} isDesktop={isDesktop}>
      <div style={{ padding: '6px 18px 18px' }}>
        <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--text-primary)' }}>{existing ? 'Edit pot' : 'New pot'}</div>
        <label style={label} htmlFor="pot-name">Name</label>
        <input id="pot-name" style={input} value={name} maxLength={40} placeholder="Holiday, Emergency…" onChange={e => setName(e.target.value)} />
        <span style={label}>Icon</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {EMOJIS.map(e => (
            <button key={e} onClick={() => setEmoji(e)} aria-pressed={emoji === e} aria-label={`Icon ${e}`}
              style={{ width: 42, height: 42, borderRadius: 12, fontSize: 20, cursor: 'pointer', background: SOFT,
                border: `1.5px solid ${emoji === e ? 'var(--brand-text)' : 'transparent'}` }}>{e}</button>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <div>
            <label style={label} htmlFor="pot-goal">Goal (optional)</label>
            <input id="pot-goal" style={input} inputMode="decimal" placeholder="$0" value={goal ? `$${goal}` : ''} onChange={e => setGoal(clean(e.target.value))} />
          </div>
          <div>
            <label style={label} htmlFor="pot-date">By (optional)</label>
            <input id="pot-date" type="date" style={input} value={date} onChange={e => setDate(e.target.value)} />
          </div>
        </div>
        {error && <div role="alert" style={{ fontSize: 13, color: 'var(--danger-text)', marginTop: 12 }}>{error}</div>}
        <div style={{ marginTop: 18 }}>
          <Button fullWidth size="lg" loading={busy} onClick={save}>{existing ? 'Save changes' : 'Create pot'}</Button>
        </div>
        {existing && (
          <button onClick={remove} disabled={busy}
            style={{ width: '100%', marginTop: 10, height: 44, border: 'none', background: 'transparent', color: 'var(--danger-text)', fontWeight: 700, fontSize: 15, cursor: 'pointer' }}>
            Delete pot
          </button>
        )}
      </div>
    </ActionSheet>
  )
}
