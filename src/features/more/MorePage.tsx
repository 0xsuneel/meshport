// MorePage.tsx - the phone's "More" tab and the desktop's "More services".
// Everything that isn't one of the four main tabs is one tap away here,
// in three groups (docs/UI_REDESIGN_PLAN.md, Phase 3). Built only from the
// kit primitives.
import { useNavigate } from 'react-router-dom'
import {
  ArrowUpRight, ArrowDownLeft, ArrowLeftRight, Download, ReceiptText, History,
  Globe, Users, Split, Gift, BarChart3, MapPin, Newspaper, Store,
  Settings, Lock, HelpCircle, BookOpen, ChevronRight,
} from 'lucide-react'
import { useAuthStore } from '@/store'
import { useAccountLock, isLockedPath } from '@/lib/accountLock'
import { useHubLabel } from '@/lib/merchant'
import { Avatar } from '@/components/ui/Avatar'
import { Card, SectionHeader, ActionTile, TileGrid, PageTitle } from '@/components/ui/kit'

type Item = { label: string; path: string; icon: typeof Settings }
const GROUPS: { title: string; items: Item[] }[] = [
  {
    title: 'Money',
    items: [
      { label: 'Send', path: '/pay', icon: ArrowUpRight },
      { label: 'Receive', path: '/receive', icon: ArrowDownLeft },
      { label: 'Swap', path: '/swap', icon: ArrowLeftRight },
      { label: 'Bring funds', path: '/multichain?tab=bring', icon: Download },
      { label: 'Requests', path: '/receive/requests', icon: ReceiptText },
      { label: 'Paid recently', path: '/recent-paid', icon: History },
    ],
  },
  {
    title: 'Explore',
    items: [
      { label: 'Multichain Hub', path: '/multichain', icon: Globe },
      { label: 'P2P market', path: '/p2p', icon: Users },
      { label: 'Split bills', path: '/splits', icon: Split },
      { label: 'Rewards', path: '/rewards', icon: Gift },
      { label: 'Insights', path: '/insights', icon: BarChart3 },
      { label: 'Nearby shops', path: '/nearby', icon: MapPin },
      { label: 'News', path: '/news', icon: Newspaper },
      { label: 'Business', path: '/merchant', icon: Store },
    ],
  },
  {
    title: 'Account',
    items: [
      { label: 'Settings', path: '/profile', icon: Settings },
      { label: 'Security', path: '/security', icon: Lock },
      { label: 'Help', path: '/help-support', icon: HelpCircle },
      { label: 'Feature guide', path: '/feature-guide', icon: BookOpen },
    ],
  },
]

export function MorePage() {
  const navigate = useNavigate()
  const user = useAuthStore(s => s.user)
  const { locked } = useAccountLock()
  const hub = useHubLabel()
  const name = user?.displayName || user?.username || 'Your account'

  return (
    <div className="h-full overflow-y-auto bg-bg">
      <div className="max-w-[960px] mx-auto px-4 lg:px-10 pt-4 lg:pt-7 pb-[calc(var(--nav-space,96px)+16px)] lg:pb-10 flex flex-col gap-3 lg:gap-5">
        <PageTitle>More</PageTitle>

        <button type="button" onClick={() => navigate('/profile')}
          className="flex items-center gap-3 bg-card rounded-mp-card px-4 py-3 border-0 text-left cursor-pointer text-text-primary">
          <Avatar name={name} src={user?.avatar} size="md" />
          <span className="flex-1 min-w-0">
            <span className="block text-mp-title font-semibold truncate">{name}</span>
            {user?.username && <span className="block text-mp-sm text-text-secondary truncate">{user.username}</span>}
          </span>
          <ChevronRight size={18} className="text-text-muted" aria-hidden="true" />
        </button>

        {GROUPS.map(g => {
          const items = g.items.filter(i => !locked || !isLockedPath(i.path.split('?')[0]))
          if (!items.length) return null
          return (
            <Card key={g.title}>
              <SectionHeader title={g.title} />
              <TileGrid>
                {items.map(i => (
                  <ActionTile key={i.path} label={hub(i.label)} to={i.path}
                    icon={<i.icon size={22} strokeWidth={1.8} aria-hidden="true" />} />
                ))}
              </TileGrid>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
