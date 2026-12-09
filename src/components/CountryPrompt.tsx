// "Where do you live?" (6 Dec 2026) - asked once of everyone signed in who
// hasn't chosen a country yet (right after sign-up for new accounts), and
// opened from Profile → Country to change it. Prefilled from where they're
// signing in from. "Not now" asks again on the next app open.
import { useEffect, useMemo, useState } from 'react'
import { Check, Search } from 'lucide-react'
import { useAuthStore, useUIStore } from '@/store'
import { P2PSheet } from '@/features/p2p/p2pUi'
import {
  accountSeesCountry, countryFlag, countryOptions, fetchMyCountry, filterCountries, forgetSavedCountry, guessCountry, reportSignInCountry, saveMyCountry, savedCountry,
} from '@/lib/country'

const OPEN_EVENT = 'mp:open-country'
/** Opens the picker (Profile → Country). */
export function openCountryPicker(): void { window.dispatchEvent(new Event(OPEN_EVENT)) }

let askedThisOpen = false

export function CountryPrompt() {
  const ready = useAuthStore(s => !!(s.isAuthenticated && s.walletAddress && s.username && !s.isLocked))
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState<string | null>(() => savedCountry())
  const [suggested, setSuggested] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [q, setQ] = useState('')
  const [saving, setSaving] = useState(false)

  const userId = useAuthStore(s => s.user?.id)
  // Once this session is linked to the account (AppLayout), check again.
  const [bound, setBound] = useState(0)
  useEffect(() => {
    const on = () => setBound(b => b + 1)
    window.addEventListener('meshport:session-bound', on)
    return () => window.removeEventListener('meshport:session-bound', on)
  }, [])

  // Signed in: note where from, and ask once if no country is chosen yet.
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    if (bound === 0) void reportSignInCountry()
    fetchMyCountry().then(async c => {
      if (cancelled) return
      if (c) { setCurrent(c); return }
      // No country seen: only believe it once the session is linked to the
      // account - before that the server can't see the saved one. Not linked
      // yet: wait (this runs again when it is).
      if (!(await accountSeesCountry(userId))) return
      if (cancelled) return
      forgetSavedCountry()
      setCurrent(null)
      if (askedThisOpen || window.location.pathname.startsWith('/auth')) return
      askedThisOpen = true
      const guess = await guessCountry()
      if (cancelled) return
      setSuggested(guess); setPicked(guess); setOpen(true)
    }).catch(() => { /* offline: ask another time */ })
    return () => { cancelled = true }
  }, [ready, userId, bound])

  useEffect(() => {
    const onOpen = () => {
      setPicked(current); setQ(''); setOpen(true)
      if (!current) void guessCountry().then(g => { setSuggested(g); setPicked(p => p ?? g) })
    }
    window.addEventListener(OPEN_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_EVENT, onOpen)
  }, [current])

  const all = useMemo(() => (open ? countryOptions(current ?? suggested) : []), [open, current, suggested])
  const shown = useMemo(() => filterCountries(all, q), [all, q])

  const confirm = async () => {
    if (!picked) return
    setSaving(true)
    try {
      await saveMyCountry(picked)
      setCurrent(picked); setOpen(false)
      window.dispatchEvent(new Event('mp:country-changed'))
      useUIStore.getState().showToastMessage('Country saved', 'success')
    } catch {
      useUIStore.getState().showToastMessage("Couldn't save your country - try again", 'error')
    } finally { setSaving(false) }
  }

  if (!ready) return null
  return (
    <P2PSheet open={open} onClose={() => setOpen(false)} title="Where do you live?" id="mp-country">
      <p style={{ margin: '-6px 0 12px', fontSize: 13.5, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
        So MeshPort can show what's available where you are. Only you can see it, and you can change it in Profile.
      </p>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', borderRadius: 12, background: 'color-mix(in srgb, var(--text-primary) 6%, transparent)' }}>
        <Search size={16} color="var(--text-secondary)" />
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search countries" aria-label="Search countries"
          style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', fontSize: 15, color: 'var(--text-primary)' }} />
      </label>
      <div role="listbox" aria-label="Countries" style={{ marginTop: 8, maxHeight: '42vh', overflowY: 'auto' }}>
        {shown.map(c => {
          const on = c.code === picked
          return (
            <button key={c.code} type="button" role="option" aria-selected={on} onClick={() => setPicked(c.code)}
              style={{ display: 'flex', alignItems: 'center', gap: 12, width: '100%', padding: '11px 6px', border: 'none', borderBottom: '1px solid var(--border)', background: 'transparent', cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
              <span aria-hidden style={{ fontSize: 20, width: 26 }}>{countryFlag(c.code)}</span>
              <span style={{ flex: 1, fontSize: 15, fontWeight: on ? 700 : 500, color: 'var(--text-primary)' }}>{c.name}</span>
              {on && <Check size={18} color="var(--brand-text)" />}
            </button>
          )
        })}
        {!shown.length && <div style={{ padding: 16, fontSize: 14, color: 'var(--text-secondary)' }}>No country matches "{q}"</div>}
      </div>
      <button type="button" disabled={!picked || saving} onClick={() => { void confirm() }}
        style={{ width: '100%', border: 'none', borderRadius: 14, padding: 15, fontSize: 15, fontWeight: 800, color: '#fff', background: 'var(--brand)', marginTop: 14, cursor: picked ? 'pointer' : 'default', opacity: !picked || saving ? 0.6 : 1 }}>
        {saving ? 'Saving…' : 'Confirm'}
      </button>
    </P2PSheet>
  )
}
