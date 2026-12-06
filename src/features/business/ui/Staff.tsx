/**
 * StaffView — list of staff members with role legend.
 * StaffForm — invite / edit form.
 * StaffBanner — shown to a staff member on the overview.
 * StaffModeHeader — replaces BusinessHeader when in staff mode.
 */
import { UserPhoto } from '@/components/ui/PhotoFill'
import React from 'react'
import {
  UserPlus, Pencil, Trash2, Loader2, ShieldCheck, UserCheck, ExternalLink,
} from 'lucide-react'
import { useAuthStore } from '@/store'
import { useUserSearch } from '@/hooks/useUserSearch'
import { isFullUsername, pickerProblem } from '@/lib/userSearch'
import { searchPeopleDb, type DbUser } from '@/lib/supabase'
import { Avatar } from '@/components/ui/Avatar'
import { countryFlag } from '@/lib/country'

/** Part of a name (2+ letters): matching people to pick from (6 Dec 2026). */
function usePeopleMatches(query: string, on: boolean): { people: DbUser[]; looking: boolean } {
  const [people, setPeople] = React.useState<DbUser[]>([])
  const [looking, setLooking] = React.useState(false)
  React.useEffect(() => {
    const t = query.trim()
    if (!on || !t || isFullUsername(t) || t.replace(/^@/, '').length < 2) { setPeople([]); setLooking(false); return }
    setLooking(true)
    let live = true
    const h = setTimeout(() => {
      searchPeopleDb(t).then(r => { if (live) setPeople(r.slice(0, 6)) }).catch(() => { if (live) setPeople([]) }).finally(() => { if (live) setLooking(false) })
    }, 250)
    return () => { live = false; clearTimeout(h) }
  }, [query, on])
  return { people, looking }
}

// ─── Types ────────────────────────────────────────────────────────────────────

export type StaffRole   = 'cashier' | 'manager'
export type StaffStatus = 'invited' | 'active'

export interface StaffMember {
  id: string
  name: string       // "ravi.arc"
  role: StaffRole
  status: StaffStatus
  store?: string
}

// ─── Role capabilities legend ─────────────────────────────────────────────────

const ROLE_LEGEND: Record<StaffRole, { label: string; perms: string[]; color: string }> = {
  cashier: {
    label: 'Cashier',
    color: 'bg-brand/10 text-brand-text',
    perms: ['Show QR', 'Request', "Today's payments"],
  },
  manager: {
    label: 'Manager',
    color: 'bg-success/10 text-success',
    perms: ['Cashier actions', 'Payment links', 'Send bill', 'Requests', 'Statements'],
  },
}

// ─── StaffView ────────────────────────────────────────────────────────────────

export interface StaffViewProps {
  staff: StaffMember[]
  onInvite: () => void
  onEdit: (id: string) => void
  onRemove: (id: string) => void
}

export function StaffView({ staff, onInvite, onEdit, onRemove }: StaffViewProps) {
  return (
    <div className="flex flex-col gap-5 px-5 py-4">
      {/* Role legend */}
      <div className="flex flex-col gap-2">
        <p className="text-xs text-text-muted font-medium">Roles</p>
        <div className="grid grid-cols-2 gap-2">
          {(Object.entries(ROLE_LEGEND) as [StaffRole, typeof ROLE_LEGEND[StaffRole]][]).map(([roleKey, info]) => (
            <div key={roleKey} className="bg-card border border-card-border rounded-2xl p-3 flex flex-col gap-1.5">
              <span className={`self-start px-2 py-0.5 rounded-full text-xs font-semibold ${info.color}`}>
                {info.label}
              </span>
              {info.perms.map(p => (
                <p key={p} className="text-xs text-text-secondary">· {p}</p>
              ))}
            </div>
          ))}
        </div>
        <p className="text-xs text-text-muted">
          Refunds, settlements and cash out are owner only.
        </p>
      </div>

      {/* Staff list */}
      {staff.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-10 text-center">
          <UserCheck className="size-9 text-text-muted" />
          <p className="text-text-secondary font-medium">No staff yet</p>
          <p className="text-sm text-text-muted">Invite a cashier or manager to help accept payments.</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {staff.map(member => {
            const legend = ROLE_LEGEND[member.role]
            return (
              <div
                key={member.id}
                className="bg-card border border-card-border rounded-2xl px-4 py-3.5 flex items-center gap-3"
              >
                <span className={`relative overflow-hidden size-9 rounded-full flex items-center justify-center text-sm font-bold shrink-0 ${legend.color}`}>
                  {member.name[0].toUpperCase()}
                  <UserPhoto name={member.name} />
                </span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-text-primary truncate">
                    {member.name}
                  </p>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-semibold ${legend.color}`}>
                      {legend.label}
                    </span>
                    {member.status === 'invited' && (
                      <span className="px-1.5 py-0.5 rounded-full text-[11px] bg-warning/10 text-warning font-medium">
                        Invited
                      </span>
                    )}
                    {member.store && (
                      <span className="text-[11px] text-text-muted truncate">{member.store}</span>
                    )}
                  </div>
                </div>
                <div className="flex gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={`Edit ${member.name}`}
                    onClick={() => onEdit(member.id)}
                    className="mp-hit-y size-9 rounded-xl text-text-muted hover:text-text-secondary hover:bg-border/30 flex items-center justify-center transition"
                  >
                    <Pencil className="size-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Remove ${member.name}`}
                    onClick={() => onRemove(member.id)}
                    className="mp-hit-y size-9 rounded-xl text-text-muted hover:text-danger hover:bg-danger/10 flex items-center justify-center transition"
                  >
                    <Trash2 className="size-4" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      <button
        type="button"
        onClick={onInvite}
        className="w-full h-12 rounded-2xl border border-dashed border-border text-text-secondary text-sm font-medium flex items-center justify-center gap-2 hover:border-brand/40 hover:text-brand-text transition"
      >
        <UserPlus className="size-4.5" />
        Invite staff
      </button>
    </div>
  )
}

// ─── StaffForm ────────────────────────────────────────────────────────────────

export interface StaffStore { id: string; name: string }

export interface StaffFormProps {
  username: string
  onUsername: (v: string) => void
  role: StaffRole
  onRole: (r: StaffRole) => void
  stores: StaffStore[]
  store?: string
  onStore: (id: string) => void
  busy?: boolean
  error?: string
  onSave: () => void
  onCancel: () => void
  /** Inviting someone new: check the username as it's typed. */
  checkUser?: boolean
  /** Below the store (their pay, 29 Nov). */
  extra?: React.ReactNode
}

const NO_PEOPLE: never[] = []

export function StaffForm({
  username, onUsername, role, onRole, stores, store, onStore,
  busy, error, onSave, onCancel, checkUser = false, extra,
}: StaffFormProps) {
  // Only a full username.arc is looked up; the hint says what's wrong.
  const me = useAuthStore(s => s.user?.username ?? '')
  const { results, searching } = useUserSearch(checkUser ? username : '', NO_PEOPLE, true)
  const self = !!me && username.trim().toLowerCase().replace(/\.arc$/, '') === me.toLowerCase().replace(/\.arc$/, '')
  const { people, looking } = usePeopleMatches(username, checkUser)
  const partial = checkUser && !isFullUsername(username.trim()) && username.trim().replace(/^@/, '').length >= 2
  const problem = !checkUser ? null
    : partial ? (looking || people.length ? null : { text: `No one called "${username.trim()}" - try their full username.arc`, tone: 'muted' as const })
    : pickerProblem(username, { searching, found: self ? 0 : results.length, self })
  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5">
        <span className="text-xs text-text-muted font-medium">Name or username</span>
        <input
          type="text"
          value={username}
          onChange={e => onUsername(e.target.value)}
          placeholder="Name or ravi.arc"
          autoCapitalize="none"
          className="h-12 px-4 rounded-2xl bg-card border border-border text-text-primary text-sm ![font-size:max(var(--fs-field,0px),0.875rem)] focus:outline-none focus:ring-2 focus:ring-brand/40"
        />
        {problem && <span className={`text-[12px] px-0.5 ${problem.tone === 'danger' ? 'text-danger font-semibold' : 'text-text-muted'}`} role={problem.tone === 'danger' ? 'alert' : undefined}>{problem.text}</span>}
      </label>
      {partial && people.length > 0 && (
        <div className="-mt-2 rounded-2xl bg-card border border-card-border divide-y divide-border">
          {people.map(u => (
            <button key={u.id} type="button" onClick={() => onUsername(`${u.username}.arc`)}
              className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left active:bg-border/30">
              <Avatar name={u.display_name || u.username} src={u.avatar_url ?? undefined} size="sm" />
              <span className="flex-1 min-w-0">
                <span className="block text-[14px] font-semibold text-text-primary truncate">{u.display_name || u.username}</span>
                <span className="block text-xs text-text-muted truncate">{u.username}.arc{u.public_country ? ` · ${countryFlag(u.public_country)}` : ''}{u.bio ? ` · ${u.bio}` : ''}</span>
              </span>
              <span className="px-2.5 py-1 rounded-full bg-brand/10 text-brand-text text-xs font-semibold">Pick</span>
            </button>
          ))}
        </div>
      )}

      {/* Role segmented */}
      <div className="flex flex-col gap-1.5">
        <span className="text-xs text-text-muted font-medium">Role</span>
        <div className="flex gap-1.5 bg-bg rounded-2xl p-1">
          {(['cashier', 'manager'] as StaffRole[]).map(r => (
            <button
              key={r}
              type="button"
              onClick={() => onRole(r)}
              className={[
                'mp-hit-y flex-1 h-9 rounded-xl text-sm font-medium capitalize transition',
                role === r ? 'bg-brand text-white' : 'text-text-secondary hover:text-text-primary',
              ].join(' ')}
            >
              {ROLE_LEGEND[r].label}
            </button>
          ))}
        </div>
        <p className="text-xs text-text-muted">{ROLE_LEGEND[role].perms.join(', ')}</p>
      </div>

      {/* Store picker */}
      {stores.length > 1 && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-text-muted font-medium">Assign to store</span>
          <div className="flex flex-col gap-1">
            {stores.map(s => (
              <button
                key={s.id}
                type="button"
                onClick={() => onStore(s.id)}
                className={[
                  'flex items-center gap-3 px-4 py-3 rounded-2xl border text-left transition text-sm',
                  store === s.id
                    ? 'border-brand bg-brand/5 text-text-primary font-medium'
                    : 'border-border text-text-secondary hover:border-border',
                ].join(' ')}
              >
                <span className={`size-4 rounded-full border-2 flex items-center justify-center transition-colors ${store === s.id ? 'border-brand' : 'border-border'}`}>
                  {store === s.id && <span className="size-2 rounded-full bg-brand" />}
                </span>
                {s.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {extra}

      {error && <p className="text-sm text-danger">{error}</p>}

      <div className="flex gap-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 h-12 rounded-2xl border border-border text-text-secondary text-sm font-medium hover:bg-border/20 transition-colors"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onSave}
          disabled={busy || !username.trim()}
          className="flex-1 h-12 rounded-2xl bg-brand text-white font-semibold text-sm disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {busy && <Loader2 className="size-4 animate-spin" />}
          {!username.trim() ? 'Enter username' : checkUser ? 'Send invite' : 'Save'}
        </button>
      </div>
    </div>
  )
}

// ─── StaffBanner ──────────────────────────────────────────────────────────────

export interface StaffBannerProps {
  ownerStore: string
  role: StaffRole
  /** Not accepted yet: the button accepts the invite. */
  invited?: boolean
  onOpen: () => void
}

export function StaffBanner({ ownerStore, role, invited, onOpen }: StaffBannerProps) {
  const legend = ROLE_LEGEND[role]
  return (
    <div className="mx-5 bg-card border border-card-border rounded-2xl px-4 py-4 flex items-center gap-3">
      <span className={`size-10 rounded-xl flex items-center justify-center shrink-0 ${legend.color}`}>
        <ShieldCheck className="size-5" />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary">
          {invited ? 'Invited as a' : "You're a"} {legend.label.toLowerCase()} at
        </p>
        <p className="text-sm text-text-secondary truncate">{ownerStore}</p>
      </div>
      <button
        type="button"
        onClick={onOpen}
        className="mp-hit-y shrink-0 h-9 px-4 rounded-xl bg-brand text-white text-sm font-semibold flex items-center gap-1.5 hover:opacity-90 transition-opacity"
      >
        {invited ? 'Accept' : <>Open<ExternalLink className="size-3.5" /></>}
      </button>
    </div>
  )
}

// ─── StaffModeHeader ──────────────────────────────────────────────────────────

export interface StaffModeHeaderProps {
  store: string
  role: StaffRole
  onExit: () => void
}

export function StaffModeHeader({ store, role, onExit, onBand }: StaffModeHeaderProps & { onBand?: boolean }) {
  const legend = ROLE_LEGEND[role]
  if (onBand) return (
    <header className="relative flex items-center gap-3 px-5 pt-4 pb-3">
      <span className="size-10 rounded-full flex items-center justify-center shrink-0" style={{ background: 'var(--home-pill)', color: '#B8F0E0' }}>
        <ShieldCheck className="size-5" />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-[15px] font-bold text-white truncate">{store}</p>
        <p className="text-xs" style={{ color: 'var(--home-band-sub)' }}>{legend.label} mode</p>
      </div>
      <button type="button" onClick={onExit}
        className="mp-hit-y shrink-0 h-9 px-4 rounded-full text-white text-sm font-semibold active:opacity-80" style={{ background: 'var(--home-pill)' }}>
        Exit
      </button>
    </header>
  )
  return (
    <header className="flex items-center gap-3 px-5 pt-5 pb-3">
      <span className={`size-9 rounded-xl flex items-center justify-center shrink-0 ${legend.color}`}>
        <ShieldCheck className="size-4.5" />
      </span>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary truncate">{store}</p>
        <p className="text-xs text-text-muted">{legend.label} mode</p>
      </div>
      <button
        type="button"
        onClick={onExit}
        className="mp-hit-y shrink-0 h-9 px-4 rounded-xl border border-border text-text-secondary text-sm font-medium hover:bg-border/30 transition-colors"
      >
        Exit
      </button>
    </header>
  )
}
