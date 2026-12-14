// DesktopHome.tsx - personal Home at desktop widths, in the new UI
// (docs/UI_REDESIGN_PLAN.md; preview "Desktop · Home").
//
// HomePage still owns all the data and effects (balance reads, activity,
// prices); it renders this in place of its old desktop body once every hook
// has run. Built only from the kit, on theme tokens, so it follows dark mode.
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  ArrowUpRight, ArrowDownLeft, ArrowLeftRight, MoreHorizontal, Eye, EyeOff, Copy,
  Download, Globe, Users, ReceiptText, Split, Gift, MapPin, BarChart3, Plus,
} from 'lucide-react'
import type { ActivityRecord } from '@/lib/ActivityService'
import { ActivityRow } from '@/features/activity/ActivityPage'
import { useKnownPeople } from '@/hooks/useKnownPeople'
import { Avatar } from '@/components/ui/Avatar'
import { TokenLogo } from '@/components/ui/TokenLogo'
import { Card, SectionHeader, ActionTile, ListRow } from '@/components/ui/kit'

type Holdings = { USDC: number; EURC: number; cirBTC: number }

function greeting(d = new Date()) {
  const h = d.getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function DesktopHome({
  firstName, handle, portfolioTotal, holdings, prices, hidden, onToggleHidden, fmt,
  records, loaded, locked, onCopyHandle, onSelectActivity, children,
}: {
  firstName: string
  /** username.arc - shown instead of the 0x address. */
  handle: string | null
  portfolioTotal: number
  holdings: Holdings
  prices: { EURC: number; cirBTC: number }
  hidden: boolean
  onToggleHidden: () => void
  fmt: (n: number, symbol?: string) => string
  records: ActivityRecord[]
  loaded: boolean
  locked: boolean
  onCopyHandle: () => void
  onSelectActivity: (r: ActivityRecord) => void
  /** HomePage's banners, popups and sheets - drawn as before. */
  children?: ReactNode
}) {
  const navigate = useNavigate()
  const people = useKnownPeople(!locked).slice(0, 7)
  const [whole, cents] = fmt(portfolioTotal).split('.')
  const pending = records.filter(r => r.status === 'pending').slice(0, 3)
  const recent = records.slice(0, 5)

  const heroActions: { label: string; icon: ReactNode; to: string; primary?: boolean }[] = [
    { label: 'Send', icon: <ArrowUpRight size={18} aria-hidden="true" />, to: '/pay', primary: true },
    { label: 'Receive', icon: <ArrowDownLeft size={18} aria-hidden="true" />, to: '/receive' },
    { label: 'Swap', icon: <ArrowLeftRight size={18} aria-hidden="true" />, to: '/swap' },
    { label: 'More', icon: <MoreHorizontal size={18} aria-hidden="true" />, to: '/more' },
  ]
  const ic = (I: typeof Plus) => <I size={22} strokeWidth={1.8} aria-hidden="true" />
  const assets: { sym: keyof Holdings; name: string; usd: number }[] = [
    { sym: 'USDC', name: 'USD Coin', usd: holdings.USDC },
    { sym: 'EURC', name: 'Euro Coin', usd: holdings.EURC * prices.EURC },
    { sym: 'cirBTC', name: 'Circle Bitcoin', usd: holdings.cirBTC * prices.cirBTC },
  ]

  return (
    <div className="flex-1 overflow-y-auto bg-bg">
      <div className="max-w-[1280px] mx-auto px-10 pt-7 pb-10 flex flex-col gap-5">
        <h1 className="m-0 text-mp-h1 font-bold tracking-tight text-text-primary">{greeting()}, {firstName}</h1>

        {children}

        <div className="flex flex-wrap gap-5 items-start">
          {/* ── Main column ─────────────────────────────────────────────── */}
          <div className="flex-[2_1_520px] min-w-0 flex flex-col gap-5">
            <section aria-label="Balance" className="rounded-mp-card p-7 pb-6 flex flex-col gap-6"
              style={{ background: 'var(--brand)', color: 'var(--header-text)' }}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button type="button" onClick={onToggleHidden} aria-pressed={hidden}
                  className="flex items-center gap-2 text-mp-body bg-transparent border-0 p-0 cursor-pointer"
                  style={{ color: 'var(--header-subtext)' }}>
                  Available balance {hidden ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                </button>
                <div className="flex gap-2">
                  {handle && (
                    <button type="button" onClick={onCopyHandle} aria-label={`Copy ${handle}`}
                      className="h-8 px-3 rounded-mp-row text-mp-sm flex items-center gap-1.5 border-0 cursor-pointer"
                      style={{ background: 'rgb(255 255 255 / 0.1)', color: 'var(--header-text)' }}>
                      {handle} <Copy size={14} aria-hidden="true" />
                    </button>
                  )}
                  <span className="h-8 px-3 rounded-mp-row text-mp-sm flex items-center"
                    style={{ background: 'rgb(255 255 255 / 0.1)' }}>Arc Testnet</span>
                </div>
              </div>
              <div>
                <div className="flex items-baseline gap-2.5">
                  <span className="text-mp-display font-bold tracking-tight">
                    {hidden ? '$••••••' : <>${whole}{cents && <span style={{ color: 'var(--header-subtext)', opacity: 0.8 }}>.{cents}</span>}</>}
                  </span>
                </div>
                <div className="text-mp-sm mt-1" style={{ color: 'var(--header-subtext)' }}>
                  {hidden ? 'Balance hidden' : `${fmt(holdings.USDC)} USDC on Arc`}
                </div>
              </div>
              <div className="grid grid-cols-4 gap-3">
                {heroActions.map(a => (
                  <button key={a.label} type="button" onClick={() => navigate(a.to)} disabled={locked && a.to !== '/more'}
                    className="h-[52px] rounded-mp-row border-0 text-mp-body font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-default"
                    style={a.primary
                      ? { background: 'var(--surface)', color: 'var(--brand-text)' }
                      : { background: 'rgb(255 255 255 / 0.12)', color: 'var(--header-text)' }}>
                    {a.icon}{a.label}
                  </button>
                ))}
              </div>
            </section>

            {!locked && (
              <Card>
                <SectionHeader title="Pay again" action="View all" to="/recent-paid" />
                <div className="flex gap-2 overflow-x-auto">
                  <button type="button" onClick={() => navigate('/pay')}
                    className="flex-[0_0_76px] flex flex-col items-center gap-2 bg-transparent border-0 cursor-pointer text-mp-sm text-text-primary">
                    <span className="w-[52px] h-[52px] rounded-full flex items-center justify-center border border-dashed border-border"
                      style={{ color: 'var(--brand-text)' }}><Plus size={22} aria-hidden="true" /></span>
                    New
                  </button>
                  {people.map(p => (
                    <button key={p.id} type="button" onClick={() => navigate(`/pay?to=${encodeURIComponent(p.username + '.arc')}`)}
                      className="flex-[0_0_76px] min-w-0 flex flex-col items-center gap-2 bg-transparent border-0 cursor-pointer text-mp-sm text-text-primary">
                      <Avatar name={p.display_name || p.username} src={p.avatar_url} size="md" />
                      <span className="max-w-full truncate">{(p.display_name || p.username).split(' ')[0]}</span>
                    </button>
                  ))}
                  {people.length === 0 && (
                    <p className="m-0 self-center text-mp-sm text-text-secondary">People you pay will show here for one-tap payments.</p>
                  )}
                </div>
              </Card>
            )}

            <Card>
              <SectionHeader title="Recent activity" action="View all" to="/activity" />
              {!loaded ? (
                <p className="m-0 py-6 text-center text-mp-sm text-text-secondary">Loading…</p>
              ) : recent.length === 0 ? (
                <p className="m-0 py-6 text-center text-mp-sm text-text-secondary">No payments yet. Your sends, receives and swaps show here.</p>
              ) : (
                <div className="-mx-1">
                  {recent.map((r, i, list) => (
                    <ActivityRow key={r.id} record={r} isFirst={i === 0} isLast={i === list.length - 1}
                      onSelect={() => onSelectActivity(r)} textScale={0.95} boldTitle />
                  ))}
                </div>
              )}
            </Card>
          </div>

          {/* ── Side column ─────────────────────────────────────────────── */}
          <aside className="flex-[1_1_320px] min-w-0 flex flex-col gap-5">
            {!locked && (
              <Card>
                <SectionHeader title="Manage money" />
                <div className="grid grid-cols-4 gap-2">
                  <ActionTile label="Bring funds" to="/multichain?tab=bring" icon={ic(Download)} />
                  <ActionTile label="Multichain" to="/multichain" icon={ic(Globe)} />
                  <ActionTile label="P2P" to="/p2p" icon={ic(Users)} />
                  <ActionTile label="Requests" to="/receive/requests" icon={ic(ReceiptText)} />
                </div>
              </Card>
            )}
            {!locked && (
              <Card>
                <SectionHeader title="Payment services" />
                <div className="grid grid-cols-4 gap-2">
                  <ActionTile label="Split bills" to="/splits" icon={ic(Split)} />
                  <ActionTile label="Rewards" to="/rewards" icon={ic(Gift)} />
                  <ActionTile label="Shops" to="/nearby" icon={ic(MapPin)} />
                  <ActionTile label="Insights" to="/insights" icon={ic(BarChart3)} />
                </div>
              </Card>
            )}
            {pending.length > 0 && (
              <Card>
                <SectionHeader title="In progress" action="View all" to="/activity" />
                {pending.map((r, i, list) => (
                  <ActivityRow key={r.id} record={r} isFirst={i === 0} isLast={i === list.length - 1}
                    onSelect={() => onSelectActivity(r)} textScale={0.9} />
                ))}
              </Card>
            )}
            <Card>
              <SectionHeader title="Assets" />
              {assets.map(a => (
                <ListRow key={a.sym} onClick={() => navigate(`/asset/${a.sym}`)}
                  leading={<TokenLogo token={a.sym} size={36} />}
                  title={a.sym} subtitle={a.name}
                  trailing={hidden ? '••••' : `$${fmt(a.usd)}`}
                  trailingSub={hidden ? undefined : `${fmt(holdings[a.sym], a.sym)} ${a.sym}`} />
              ))}
            </Card>
          </aside>
        </div>
      </div>
    </div>
  )
}
