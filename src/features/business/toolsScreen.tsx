// Business → Business tools: everything that runs the business besides
// taking payments (stores, staff, customers, reports, payouts, cash out,
// profile and limits, voice alerts, help, activity log). Opened from the home tile and
// the header's menu button.
import { ChevronRight, Store, Users, UserRound, BarChart2, Send, Banknote, ShieldCheck, Mic, HelpCircle, History, SendHorizontal, ArrowLeftRight, Globe, Settings, SlidersHorizontal, CalendarClock, QrCode, Link2, BookOpen, Clock, ScanLine, Gauge, Lock, Palette, Languages, FileText, Info, LogOut, Star, Gift, ShoppingCart, LayoutDashboard, Package, CalendarCheck, CalendarDays, Repeat } from 'lucide-react'
import type { ReactNode } from 'react'
import { BusinessScreen } from './ui'

export type ToolId = 'team' | 'customers' | 'reports' | 'activity' | 'payouts' | 'cashout' | 'profile' | 'voice' | 'help'
  // Account tab (27 Nov): links out of Business - pay, swap, cross-chain, the app's settings.
  | 'pay' | 'swap' | 'multichain' | 'settings' | 'summaries' | 'counters' | 'links' | 'credit' | 'attendance' | 'checkqr' | 'limits' | 'paysettings' | 'reviews' | 'offers' | 'closeday' | 'bookings' | 'plans'
  // Shop counter (19 Dec).
  | 'checkout' | 'counter' | 'products'
  // App settings (28 Nov).
  | 'appsettings' | 'security' | 'appearance' | 'language' | 'legal' | 'about' | 'logout' | 'country'

const ICONS: Record<ToolId, React.ElementType> = {
  team: Store, reviews: Star, offers: Gift, customers: UserRound, reports: BarChart2, activity: History, payouts: Send, cashout: Banknote, profile: ShieldCheck, voice: Mic, help: HelpCircle,
  pay: SendHorizontal, swap: ArrowLeftRight, multichain: Globe, settings: Settings, summaries: CalendarClock, counters: QrCode, links: Link2, credit: BookOpen, attendance: Clock, checkqr: ScanLine, limits: Gauge, paysettings: SlidersHorizontal,
  appsettings: Settings, security: Lock, appearance: Palette, language: Languages, legal: FileText, about: Info, logout: LogOut, country: Globe,
  checkout: ShoppingCart, counter: LayoutDashboard, products: Package, closeday: CalendarCheck, bookings: CalendarDays, plans: Repeat,
}

export type ToolRow = { id: ToolId; label: string; hint: string }

export function ToolsScreen({ open, onBack, groups, onOpen, title = 'Business tools', header }: {
  open: boolean; onBack: () => void
  /** Above the groups (the Account tab's business card). */
  header?: ReactNode
  /** "Account" when it is the business's Account tab. */
  title?: string
  groups: Array<{ title: string; rows: ToolRow[] }>
  onOpen: (id: ToolId) => void
}) {
  return (
    <BusinessScreen open={open} title={title} onBack={onBack}>
      <div className="flex flex-col gap-5 px-5 pt-4 pb-8">
        {header}
        {groups.map(g => (
          <div key={g.title}>
            <p className="px-1 mb-2 text-xs font-semibold text-text-muted">{g.title}</p>
            <div className="rounded-2xl bg-card soft-card overflow-hidden divide-y divide-border">
              {g.rows.map(r => {
                const Icon = ICONS[r.id] ?? Users
                return (
                  <button key={r.id} type="button" onClick={() => onOpen(r.id)}
                    className="w-full flex items-center gap-3 px-4 py-3.5 text-left active:bg-border/20 transition-colors">
                    <span className={`inline-flex items-center justify-center size-9 rounded-xl shrink-0 ${r.id === 'logout' ? 'bg-danger/10 text-danger' : 'bg-brand/10 text-brand-text'}`}><Icon className="size-[18px]" /></span>
                    <span className="flex-1 min-w-0">
                      <span className={`block text-[15px] font-semibold ${r.id === 'logout' ? 'text-danger' : 'text-text-primary'}`}>{r.label}</span>
                      {r.hint && <span className="block text-xs text-text-muted truncate">{r.hint}</span>}
                    </span>
                    <ChevronRight className="size-4 text-text-muted shrink-0" />
                  </button>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </BusinessScreen>
  )
}
