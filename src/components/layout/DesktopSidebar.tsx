// DesktopSidebar.tsx
// Persistent left nav shown only at desktop widths (see AppLayout's
// isDesktop branch) - reuses BottomNav's exact icon components and active-
// tab logic (getActiveTabId) rather than re-deriving them, so "which tab is
// highlighted" can never drift between the mobile and desktop nav. Does NOT
// import BottomNav's mobile-only concerns (unread realtime subscription,
// Android back-button interception) - those stay exactly where they are.
import { useBizTerms } from '@/lib/businessCategories'
import { useLocation, useNavigate } from 'react-router-dom'
import { isSettingsPath } from './SettingsDesktopSplit'
import { NavIcon, type NavIconName } from './navIcons'
import { BarChart3, Split, HelpCircle } from 'lucide-react'
import { HomeIcon, ChatsIcon, RewardsIcon, ActivityIcon, BusinessIcon, PaymentsIcon, CustomersIcon, AccountIcon, BalanceIcon, getActiveTabId } from './BottomNav'
import { useChatUnreadStore, useP2PTradesCountStore } from '@/store'
import { useHubLabel, useBusinessTab } from '@/lib/merchant'
import { useAccountLock, isLockedPath } from '@/lib/accountLock'
import { ArcStudioBadge } from '@/components/ui/ArcStudioBadge'

// New UI (Dec 2026, docs/UI_REDESIGN_PLAN.md): grouped like the preview -
// Menu / Explore / Account. Send, Receive and Swap are actions, not places:
// they live on Home's balance card and in the top bar, not here.
type SideItem = { id: string; label: string; path: string; group?: string }
const items: SideItem[] = [
  { id: 'home',       label: 'Home',           path: '/',             group: 'Menu' },
  { id: 'activity',   label: 'Activity',       path: '/activity',     group: 'Menu' },
  { id: 'chat',       label: 'Chat & Pay',     path: '/chat',         group: 'Menu' },
  { id: 'insights',   label: 'Insights',       path: '/insights',     group: 'Menu' },
  { id: 'multichain', label: 'Multichain Hub', path: '/multichain',   group: 'Explore' },
  { id: 'p2p',        label: 'P2P market',     path: '/p2p',          group: 'Explore' },
  { id: 'splits',     label: 'Split bills',    path: '/splits',       group: 'Explore' },
  { id: 'rewards',    label: 'Rewards',        path: '/rewards',      group: 'Explore' },
  { id: 'more',       label: 'More services',  path: '/more',         group: 'Explore' },
  { id: 'settings',   label: 'Settings',       path: '/profile',      group: 'Account' },
  { id: 'help',       label: 'Help & support', path: '/help-support', group: 'Account' },
]
// A business account (27 Nov): the business app's own sections, like the
// phone's business tabs - Home, Payments, Balance, Customers, Chats, Account.
const businessItems: SideItem[] = [
  { id: 'home',      label: 'Home',      path: '/' },
  { id: 'payments',  label: 'Payments',  path: '/biz/payments' },
  { id: 'balance',   label: 'Balance',   path: '/biz/balance' },
  { id: 'customers', label: 'Customers', path: '/biz/customers' },
  { id: 'chat',      label: 'Chats',     path: '/chat' },
  { id: 'account',   label: 'Account',   path: '/biz/account' },
]

// Home, Chats, Rewards, Activity, Settings: same outline icons as the phone bar (navIcons.tsx).
const sideIcon = (name: NavIconName) => ({ active }: { active: boolean }) =>
  <NavIcon name={name} size={22} color={active ? 'var(--nav-active-fg)' : 'var(--nav-idle)'} />
const P2PIcon = sideIcon('p2p')
const MultichainHubIcon = sideIcon('multichain')
const SettingsIcon = sideIcon('settings')
const MoreIcon = sideIcon('more')
const lucideIcon = (Icon: typeof Split) => ({ active }: { active: boolean }) =>
  <Icon size={22} strokeWidth={1.7} color={active ? 'var(--nav-active-fg)' : 'var(--nav-idle)'} aria-hidden="true" />
const InsightsIcon = lucideIcon(BarChart3)
const SplitIcon = lucideIcon(Split)
const HelpIcon = lucideIcon(HelpCircle)
export function DesktopSidebar() {
  const hub = useHubLabel()
  const businessTab = useBusinessTab()
  // Business not approved yet: the locked features are left out.
  const { locked } = useAccountLock()
  const terms = useBizTerms()
  const navItems = (businessTab ? businessItems.map(i => i.id === 'customers' ? { ...i, label: terms.customers } : i) : items)
    .filter(i => !locked || !isLockedPath(i.path))
  const location = useLocation()
  const navigate = useNavigate()
  // Every Settings page (Security, Appearance, About…) keeps Settings highlighted.
  const path = location.pathname.replace(/\/$/, '')
  const activeId = path === '/help-support' ? 'help' : isSettingsPath(path) ? 'settings' : getActiveTabId(location.pathname, navItems)
  // Consecutive items of one group share a heading (business items have none).
  const sections: { group?: string; items: SideItem[] }[] = []
  for (const it of navItems) {
    const last = sections[sections.length - 1]
    if (last && last.group === it.group) last.items.push(it)
    else sections.push({ group: it.group, items: [it] })
  }
  const unreadChats = useChatUnreadStore(s => s.unreadChats)

  // Ongoing P2P trades count - the red dot on the P2P nav item.
  // BUG FIX (2026-09-22): this used to be its own independent fetch+
  // subscribe effect (duplicated in HomePage and P2PPage too) - THIS was
  // the component whose simultaneous mount with whichever page is active
  // caused the crash: subscribeToMyTrades's channel names are fixed per
  // userId, not unique per caller, so DesktopSidebar (always mounted) and
  // HomePage/P2PPage (also mounted, whichever is active) both tried to
  // subscribe to the identical channel name at the same time. See
  // useP2PTradesCountStore's own comment in store/index.ts for the full
  // writeup. Now just reads the shared store; AppLayout.tsx is the only
  // place that actually fetches/subscribes.
  const ongoingP2PCount = useP2PTradesCountStore(s => s.ongoingCount)

  return (
    <aside style={{
      width: 240, flexShrink: 0, height: '100%',
      background: 'var(--surface)', borderRight: '1px solid var(--border)',
      display: 'flex', flexDirection: 'column',
      padding: '20px 14px', overflowY: 'auto', overflowX: 'hidden',
    }}>
      <div
        onClick={() => navigate('/')}
        style={{
          display: 'flex', alignItems: 'center', gap: 10, padding: '0 8px 20px',
          marginBottom: 16, cursor: 'pointer',
          borderBottom: '1px solid var(--border)',
        }}
      >
        <img decoding="async" src="/favicon.svg" alt="MeshPort" style={{
          width: 34, height: 34, borderRadius: 10, flexShrink: 0,
          boxShadow: 'var(--shadow-1)', objectFit: 'cover',
        }} />
        <span style={{ fontSize: 17, fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.3px' }}>MeshPort</span>
      </div>

      <nav aria-label="Main" style={{ display: 'flex', flexDirection: 'column', gap: 18, marginBottom: 16 }}>
        {sections.map(sec => (
        <div key={sec.group ?? 'main'} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {sec.group && (
          <div className="text-mp-cap" style={{ fontWeight: 600, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', padding: '0 12px 6px' }}>{sec.group}</div>
        )}
        {sec.items.map(item => {
          const active = activeId === item.id
          const showChatBadge = item.id === 'chat' && unreadChats > 0
          const showP2PBadge = item.id === 'p2p' && ongoingP2PCount > 0
          return (
            <button
              key={item.id}
              onClick={() => navigate(item.path)}
              aria-current={active ? 'page' : undefined}
              className={!active ? 'sidebar-nav-item' : undefined}
              style={{
                display: 'flex', alignItems: 'center', gap: 12,
                padding: '11px 12px', borderRadius: 11, cursor: 'pointer',
                border: 'none',
                background: active ? 'var(--nav-active-bg)' : 'var(--sb-hover-bg, transparent)',
                color: active ? 'var(--nav-active-fg)' : 'var(--nav-idle)',
                fontSize: 15, fontWeight: active ? 600 : 500,
                textAlign: 'left', width: '100%', position: 'relative',
                transition: 'background-color 150ms ease, color 150ms ease',
              }}
            >
              <span style={{ display: 'flex', flexShrink: 0 }}>
                {item.id === 'home'             && <HomeIcon active={active} />}
                {item.id === 'insights'         && <InsightsIcon active={active} />}
                {item.id === 'splits'           && <SplitIcon active={active} />}
                {item.id === 'more'             && <MoreIcon active={active} />}
                {item.id === 'help'             && <HelpIcon active={active} />}
                {item.id === 'p2p'              && <P2PIcon active={active} />}
                {item.id === 'multichain'       && <MultichainHubIcon active={active} />}
                {item.id === 'chat'             && <ChatsIcon active={active} />}
                {item.id === 'activity'         && <ActivityIcon active={active} />}
                {item.id === 'rewards'          && <RewardsIcon active={active} />}
                {item.id === 'business'         && <BusinessIcon active={active} />}
                {item.id === 'payments'         && <PaymentsIcon active={active} />}
                {item.id === 'balance'          && <BalanceIcon active={active} />}
                {item.id === 'customers'        && <CustomersIcon active={active} />}
                {item.id === 'account'          && <AccountIcon active={active} />}
                {item.id === 'settings'         && <SettingsIcon active={active} />}
              </span>
              {hub(item.label)}
              {showChatBadge && (
                <span style={{
                  marginLeft: 'auto', minWidth: 18, height: 18, borderRadius: 9,
                  background: 'var(--danger)', color: '#fff', fontSize: 11, fontWeight: 700,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px',
                }}>
                  {unreadChats > 99 ? '99+' : unreadChats}
                </span>
              )}
              {showP2PBadge && (
                <span style={{
                  marginLeft: 'auto', minWidth: 18, height: 18, borderRadius: 9,
                  background: 'var(--danger)', color: '#fff', fontSize: 11, fontWeight: 700,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px',
                }}>
                  {ongoingP2PCount > 99 ? '99+' : ongoingP2PCount}
                </span>
              )}
            </button>
          )
        })}
        </div>
        ))}
      </nav>

      {/* Arc Studio badge - pinned to the bottom, left-aligned (desktop only) */}
      <div style={{
        marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--border)',
        display: 'flex', alignItems: 'center', justifyContent: 'flex-start',
      }}>
        <ArcStudioBadge width={170} />
      </div>
    </aside>
  )
}
