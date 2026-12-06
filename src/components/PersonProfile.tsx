// A person's or a business's profile, WhatsApp style (6 Dec 2026): large
// photo, name, username · country, four round actions in MeshPort's own icons
// (Message · Pay · Request · Search; a business: History in place of
// Request), About (their bio), a business's category, payments with them,
// then the caller's own rows (mute, archive, block, report).
// Used by the chat's Contact info (ChatPage) and the profile page
// (/u/:username, PersonProfilePage).
import { useEffect, useState, type ReactNode } from 'react'
import { Avatar } from '@/components/ui/Avatar'
import { ActionIcon, type ActionIconName } from '@/components/ui/ActionIcon'
import { supabase } from '@/lib/supabase'
import { countryFlag, countryName } from '@/lib/country'
import { categoryLabel } from '@/lib/businessCategories'
import { formatAmount } from '@/lib/utils'

export interface ProfilePerson {
  id: string
  username: string
  display_name?: string | null
  avatar_url?: string | null
  account_type?: string | null
  store_name?: string | null
  bio?: string | null
  bio_updated_at?: string | null
  public_country?: string | null
}

/** The person's public profile as it is now (bio, country, business category). */
export function usePublicProfile(person: ProfilePerson | null | undefined): ProfilePerson & { category: string | null } | null {
  const [fresh, setFresh] = useState<Partial<ProfilePerson> & { category?: string | null }>({})
  const id = person?.id
  useEffect(() => {
    if (!id) return
    let cancelled = false
    supabase.from('users').select('bio, bio_updated_at, public_country, account_type, store_name, display_name, avatar_url').eq('id', id).maybeSingle()
      .then(async ({ data }) => {
        if (cancelled || !data) return
        let category: string | null = null
        if (data.account_type === 'business') {
          const { data: b } = await supabase.rpc('public_business_profile', { p_user: id })
          const row = Array.isArray(b) ? b[0] : b
          category = row?.business_type ? categoryLabel(row.business_type) || null : null
        }
        if (!cancelled) setFresh({ ...data, category })
      }, () => { /* offline: what we have */ })
    return () => { cancelled = true }
  }, [id])
  if (!person) return null
  return { ...person, ...Object.fromEntries(Object.entries(fresh).filter(([, v]) => v !== undefined)), category: fresh.category ?? null } as ProfilePerson & { category: string | null }
}

/** One row in a profile list: our icon, a label, an optional line under it. */
export function ProfileRow({ icon, label, sub, danger, right, onClick, first }: {
  icon: ActionIconName; label: string; sub?: string; danger?: boolean; right?: ReactNode; onClick?: () => void
  /** The first row of its section: no line above it. */
  first?: boolean
}) {
  const color = danger ? 'var(--danger)' : 'var(--text-primary)'
  return (
    <button type="button" onClick={onClick} disabled={!onClick}
      className="w-full flex items-center gap-4 py-3 text-left active:opacity-70"
      style={{ background: 'none', border: 'none', borderTop: first ? 'none' : '1px solid var(--border)', cursor: onClick ? 'pointer' : 'default', fontFamily: 'inherit' }}>
      <ActionIcon name={icon} size={21} color={danger ? 'var(--danger)' : 'var(--text-secondary)'} />
      <span className="flex-1 min-w-0">
        <span className="block text-[15px]" style={{ color, fontWeight: danger ? 600 : 500 }}>{label}</span>
        {sub && <span className="block text-[12.5px] text-text-secondary mt-0.5">{sub}</span>}
      </span>
      {right}
    </button>
  )
}

/** A white block of the profile, with an optional small title. */
export function ProfileSection({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="px-5 py-3.5" style={{ background: 'var(--surface)', marginTop: 9 }}>
      {title && <p className="text-[12.5px] text-text-secondary mb-1">{title}</p>}
      {children}
    </section>
  )
}

function RoundAction({ icon, label, onClick }: { icon: ActionIconName; label: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={!onClick} aria-label={label}
      className="flex-1 flex flex-col items-center gap-1.5 py-2.5 rounded-2xl active:scale-[0.97] transition-transform"
      style={{ border: '1px solid var(--border)', background: 'transparent', cursor: onClick ? 'pointer' : 'default', opacity: onClick ? 1 : 0.4, fontFamily: 'inherit' }}>
      <ActionIcon name={icon} size={22} color="var(--brand-text)" />
      <span className="text-[12.5px] font-semibold" style={{ color: 'var(--brand-text)' }}>{label}</span>
    </button>
  )
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

export function PersonProfileView({ person, stats, onMessage, onPay, onRequest, onSearch, onHistory, children }: {
  person: ProfilePerson & { category?: string | null }
  /** USDC you sent them / received from them (shown when known). */
  stats?: { sent: number; received: number } | null
  onMessage?: () => void; onPay?: () => void; onRequest?: () => void; onSearch?: () => void; onHistory?: () => void
  /** The caller's own rows: mute, archive, block, report… */
  children?: ReactNode
}) {
  const business = person.account_type === 'business'
  const name = (business && person.store_name) || person.display_name || person.username
  const handle = `${person.username.replace(/\.arc$/, '')}.arc`
  const country = person.public_country
  return (
    <div>
      <div className="flex flex-col items-center px-5 pt-2 pb-4" style={{ background: 'var(--surface)' }}>
        <Avatar name={name} src={person.avatar_url ?? null} size="xl" className="!w-[104px] !h-[104px] !text-4xl" />
        <p className="mt-3 text-[22px] font-extrabold text-text-primary flex items-center gap-2 text-center" style={{ letterSpacing: '-0.3px' }}>
          <span className="break-words">{name}</span>
          {business && (
            <span className="flex-shrink-0 text-[10.5px] font-extrabold uppercase tracking-wide px-1.5 py-[2px] rounded-md"
              style={{ color: 'var(--brand-text)', background: 'color-mix(in srgb, var(--brand) 14%, transparent)' }}>Business</span>
          )}
        </p>
        <p className="text-[14px] text-text-secondary mt-0.5 text-center">
          <span className="text-link">{handle}</span>
          {country && <> · <span aria-hidden>{countryFlag(country)}</span> {countryName(country)}</>}
        </p>
        <div className="flex gap-2.5 mt-4 w-full">
          <RoundAction icon="chat" label="Message" onClick={onMessage} />
          <RoundAction icon="pay" label="Pay" onClick={onPay} />
          {business
            ? <RoundAction icon="list" label="History" onClick={onHistory} />
            : <RoundAction icon="receive" label="Request" onClick={onRequest} />}
          <RoundAction icon="search" label="Search" onClick={onSearch} />
        </div>
      </div>

      {(person.bio || person.category) && (
        <ProfileSection title="About">
          {person.bio && <p className="text-[15.5px] text-text-primary leading-snug break-words">{person.bio}</p>}
          {person.bio && person.bio_updated_at && <p className="text-[12px] text-text-secondary mt-1">Updated {shortDate(person.bio_updated_at)}</p>}
          {person.category && <div className={person.bio ? 'mt-2' : ''}><ProfileRow icon="tag" label={person.category} first={!person.bio} /></div>}
        </ProfileSection>
      )}

      {(stats || onHistory) && (
        <ProfileSection title="Payments with you">
          {stats && (
            <div className="flex gap-2.5 mb-1">
              <div className="flex-1 rounded-2xl p-2.5 text-center" style={{ background: 'color-mix(in srgb, var(--brand) 8%, transparent)' }}>
                <p className="text-[11.5px] text-text-secondary">You sent</p>
                <p className="text-[16px] font-bold text-brand-text">{formatAmount(stats.sent)}</p>
                <p className="text-[11px] text-text-secondary">USDC</p>
              </div>
              <div className="flex-1 rounded-2xl p-2.5 text-center" style={{ background: 'color-mix(in srgb, var(--success) 8%, transparent)' }}>
                <p className="text-[11.5px] text-text-secondary">You received</p>
                <p className="text-[16px] font-bold text-success">{formatAmount(stats.received)}</p>
                <p className="text-[11px] text-text-secondary">USDC</p>
              </div>
            </div>
          )}
          {onHistory && <ProfileRow icon="clock" label="Transaction history" first={!stats} onClick={onHistory} right={<span className="text-text-secondary">›</span>} />}
        </ProfileSection>
      )}

      {children && <ProfileSection>{children}</ProfileSection>}
    </div>
  )
}

/** The profile with its public details read fresh (bio, country, category). */
export function LivePersonProfile({ person, ...rest }: Parameters<typeof PersonProfileView>[0]) {
  const live = usePublicProfile(person)
  return <PersonProfileView person={live ?? person} {...rest} />
}
