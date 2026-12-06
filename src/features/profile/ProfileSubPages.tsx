import { urlFor } from '@/lib/systemNotify'
import { PhotoCropper } from '@/components/ui/PhotoCropper'
import { PinSheet } from '@/components/ui/PinSheet'
import React, { useState, useRef, useEffect, startTransition } from 'react'

// Kept byte-identical to buildProfileUpdateMessage in api/profile.ts - if
// you edit one, edit both, or profile saves will start failing signature
// verification.
function buildProfileUpdateMessage(
  walletAddress: string, timestamp: number, displayName?: string, avatarUrl?: string | null,
): string {
  return [
    'MeshPort profile update',
    `wallet: ${walletAddress.toLowerCase()}`,
    `timestamp: ${timestamp}`,
    `displayName: ${displayName ?? ''}`,
    `avatarUrl: ${avatarUrl ?? ''}`,
  ].join('\n')
}
import { handBiometricPasscode, handBiometricPending } from '@/lib/biometricHandoff'
import { useNavigate, useLocation } from 'react-router-dom'
import { PinKeypad } from '@/components/ui/PinKeypad'
import {
  ArrowLeft, Shield, Fingerprint, Lock, KeyRound, ChevronRight,
  Bell, BellOff, CheckCircle, AlertTriangle, Key, FileText,
  ShoppingCart, Tag, Wallet, Ban, Clock as ClockIcon, Scale, RefreshCw,
  Check, Sun, Moon, Monitor, X, Palette,
  Store,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Card } from '@/components/ui/Card'
import { useAuthStore, useNotificationStore, useUIStore, type AppNotification } from '@/store'
import { useFeatureEnabled } from '@/store/settingsStore'
import { useThemeStore, resolveTheme, type ThemeMode } from '@/store/themeStore'
import { switchTheme } from '@/lib/themeTransition'
import { Avatar } from '@/components/ui/Avatar'
import { timeAgo } from '@/lib/utils'
import { biometricLabel, removeBiometric, type PendingBiometricRegistration } from '@/lib/biometric'
import { markP2PNotificationRead, markAllP2PNotificationsReadOnServer, P2P_TYPES } from '@/lib/p2pNotifications'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { WalletSecretFrame, phraseFrameHeight } from '@/components/wallet/WalletSecretFrame'
import { appLocale } from '@/lib/appLocale'
import { countryFlag, countryName, fetchShowCountry, saveShowCountry, savedCountry } from '@/lib/country'

const BIO_MAX = 140

/** Small uppercase heading above a Security page card. */
function SecSectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-[12px] font-semibold text-text-secondary px-1 mb-2">{children}</p>
}

/** One Security page row: tinted icon, title + subtitle, optional right side. */
function SecRow({ icon, title, sub, right }: { icon: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5">
      <div className="w-10 h-10 rounded-xl bg-accent/10 flex items-center justify-center flex-shrink-0">{icon}</div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary truncate">{title}</p>
        {sub ? <p className="text-xs text-text-secondary truncate mt-0.5">{sub}</p> : null}
      </div>
      {right}
    </div>
  )
}

// ─── Security (same for all users) ────────────────────────────────────────────
export function SecurityPage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const location = useLocation()
  const { showToastMessage } = useUIStore()
  const passcodeLockEnabled = useAuthStore(s => s.passcodeLockEnabled)
  const setPasscodeLockEnabled = useAuthStore(s => s.setPasscodeLockEnabled)
  const biometricEnabled = useAuthStore(s => s.biometricEnabled)
  const setBiometricEnabled = useAuthStore(s => s.setBiometricEnabled)
  const walletAddress = useAuthStore(s => s.walletAddress)
  const storedPasscode = useAuthStore(s => s.passcode)
  const lock = useAuthStore(s => s.lock)
  // Admin Panel → Features → Security. When an admin turns this off, App.tsx
  // (global effect) forces biometricEnabled to false for every session
  // immediately - this local gate additionally locks the toggle itself so
  // the user can't turn it back on until an admin re-enables it.
  const biometricAdminEnabled = useFeatureEnabled('biometric_login_enabled', true)
  const label = biometricLabel()

  // Enabling needs the RAW passcode to encrypt for storage - the store only
  // ever holds the hash (by design, see security.ts). Disabling doesn't
  // need this at all, so only the enable path shows this sheet.
  const [confirmSheet, setConfirmSheet] = useState(false)
  const [confirmPass, setConfirmPass] = useState('')
  const [confirmError, setConfirmError] = useState('')
  const [registering, setRegistering] = useState(false)

  const handleToggle = async () => {
    if (biometricEnabled) {
      // Disabling - no passcode needed, just clear the stored credential.
      if (walletAddress) removeBiometric(walletAddress)
      setBiometricEnabled(false)
      showToastMessage(`${label} disabled`)
      return
    }
    setConfirmPass(''); setConfirmError(''); setConfirmSheet(true)
  }

  const handleConfirmAndRegister = async () => {
    if (confirmPass.length < 6 || !walletAddress || !storedPasscode) return
    setRegistering(true); setConfirmError('')
    const { verifyPasscode } = await import('@/lib/security')
    let correct = false
    try { correct = await verifyPasscode(confirmPass, storedPasscode) } catch {}
    setRegistering(false)
    if (!correct) {
      setConfirmError('Incorrect passcode. Try again.')
      setConfirmPass('')
      return
    }
    // Close the sheet and hand off to the same Enable/Skip screen used at
    // signup, rather than firing the native OS prompt directly from here.
    // Two reasons: (1) consistency - one single place in the app that
    // actually asks "enable biometric?", not two separately-built flows
    // that could drift apart; (2) this call used to fire the native
    // credential prompt in the same tick as the passcode sheet's last
    // keystroke completing, which is very likely what was actually causing
    // the reported flicker - a full route transition guarantees a clean,
    // already-settled screen exists before any native modal ever appears.
    setConfirmSheet(false)
    handBiometricPasscode(confirmPass); navigate('/auth/enable-biometric', { state: { next: location.pathname } })
  }

  return (
    <div className="flex-1 overflow-y-auto pb-6 lg:max-w-[950px] lg:mx-auto">
      <div className="header-row mp-glass-header sticky top-0 z-20 gap-3 px-5 pt-header pb-header">
        {!isDesktop && (
          <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <h1 className="text-xl font-bold text-text-primary">Security</h1>
      </div>
      <div className="px-4 space-y-5">
        {/* Status */}
        {/* Says what's really on: with no app lock it isn't "secured" (29 Nov agent test). */}
        {(() => { const locked = passcodeLockEnabled || biometricEnabled; return (
        <div className={`rounded-2xl p-4 flex items-center gap-3.5 border ${locked ? 'bg-success/10 border-success/25' : 'bg-warning/10 border-warning/25'}`}>
          <div className={`w-12 h-12 rounded-full flex items-center justify-center flex-shrink-0 ${locked ? 'bg-success/15' : 'bg-warning/15'}`}>
            <Shield className={`w-6 h-6 ${locked ? 'text-success' : 'text-warning'}`} />
          </div>
          <div className="min-w-0">
            <p className="text-[15px] font-bold" style={{ color: locked ? 'var(--success-text)' : 'var(--warning-text)' }}>{locked ? 'Account secured' : 'App lock is off'}</p>
            <p className="text-xs text-text-secondary mt-0.5">{locked ? 'Your passcode keeps your wallet safe' : 'Turn on Passcode Lock so no one else can open your wallet'}</p>
          </div>
        </div>
        ) })()}

        <div>
          <SecSectionLabel>App lock</SecSectionLabel>
          <Card className="divide-y divide-border">
            <ToggleItem icon={<Fingerprint className="w-5 h-5 text-accent-text" />} label={`${label} Login`}
              description={biometricAdminEnabled ? "Optional - uses passcode as fallback" : "Disabled by admin"}
              enabled={biometricAdminEnabled && biometricEnabled}
              disabled={!biometricAdminEnabled}
              onToggle={handleToggle} />
            <ToggleItem icon={<Lock className="w-5 h-5 text-accent-text" />} label="Passcode Lock"
              description="Locks when reopened, or after 5 min in the background" enabled={passcodeLockEnabled}
              onToggle={() => { setPasscodeLockEnabled(!passcodeLockEnabled); showToastMessage(`Auto-lock ${!passcodeLockEnabled ? 'enabled' : 'disabled'}`) }} />
            <button onClick={() => navigate('/security/change-passcode')} className="w-full text-left active:opacity-70">
              <SecRow icon={<KeyRound className="w-5 h-5 text-accent-text" />} title="Change Passcode" sub="Update your 6-digit passcode"
                right={<ChevronRight className="w-4 h-4 text-text-secondary" />} />
            </button>
          </Card>
        </div>

        {/* In a transition: the app tree would otherwise empty out (the lock
            guard renders nothing) until the lock screen's code had loaded. */}
        <button onClick={() => { startTransition(() => { lock(); navigate('/auth/lock', { replace: true }) }) }}
          className="w-full flex items-center justify-center gap-2 h-12 bg-brand rounded-2xl text-sm font-semibold text-white active:scale-[0.98] transition-transform">
          <Lock className="w-4 h-4" /> Lock Now
        </button>
      </div>

      <PinSheet open={confirmSheet} onClose={() => !registering && setConfirmSheet(false)} id="biometric-confirm"
        title="Confirm Passcode" subtitle={`Enter your passcode to set up ${label}`}
        value={confirmPass} onChange={v => { setConfirmPass(v); setConfirmError('') }}
        onComplete={handleConfirmAndRegister} error={confirmError || undefined}
        biometricAvailable={false} autoBiometric={false} locked={registering}
        footer={registering ? <p className="text-xs text-text-secondary text-center mt-3">Verifying…</p> : undefined} />

    </div>
  )
}

// ─── Appearance - System / Light / Dark theme picker ───────────────────────────
const APPEARANCE_OPTIONS: { mode: ThemeMode; label: string; description: string; icon: React.ReactNode }[] = [
  { mode: 'system', label: 'System', description: 'Match your device setting', icon: <Monitor className="w-5 h-5" /> },
  { mode: 'light',  label: 'Light',  description: 'Always use the light theme', icon: <Sun className="w-5 h-5" /> },
  { mode: 'dark',   label: 'Dark',   description: 'Always use the dark theme', icon: <Moon className="w-5 h-5" /> },
]

// Fixed (non-CSS-var) palette swatches so the desktop preview panel can show
// what light/dark actually look like regardless of the page's own current
// theme - pulled straight from the light/dark blocks in index.css.
const PREVIEW_PALETTE: Record<'light' | 'dark', { bg: string; surface: string; border: string; text: string; textSecondary: string; brand: string }> = {
  light: { bg: '#F5F4F0', surface: '#FFFEFB', border: '#ECE8E0', text: '#1B1D1F', textSecondary: '#45494D', brand: '#12665F' },
  dark:  { bg: '#000000', surface: '#111111', border: '#1F1F1F', text: '#FFFFFF', textSecondary: '#B4B4B4', brand: '#12665F' },
}

// Desktop-only: a live mock of the app chrome so picking a theme shows what
// it actually looks like instead of leaving the page mostly empty next to
// the options card. Purely decorative - no interactivity.
function AppearancePreview({ mode }: { mode: ThemeMode }) {
  const resolved = resolveTheme(mode)
  const p = PREVIEW_PALETTE[resolved]
  return (
    <div className="rounded-3xl soft-card bg-card p-5">
      <p className="text-sm font-semibold text-text-primary mb-1">Preview</p>
      <p className="text-xs text-text-secondary mb-4">
        {mode === 'system' ? `Following your device - currently ${resolved}.` : `How MeshPort looks in ${resolved} mode.`}
      </p>
      <div className="rounded-2xl overflow-hidden border" style={{ borderColor: p.border, background: p.bg }}>
        {/* Mock header */}
        <div className="flex items-center justify-between px-4 py-3" style={{ background: p.surface, borderBottom: `1px solid ${p.border}` }}>
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-lg flex items-center justify-center text-white text-[11px] font-bold" style={{ background: p.brand }}>M</div>
            <span className="text-xs font-bold" style={{ color: p.text }}>MeshPort</span>
          </div>
          <div className="w-6 h-6 rounded-full" style={{ background: p.border }} />
        </div>
        {/* Mock balance card */}
        <div className="p-4 space-y-3">
          <div className="rounded-xl p-4" style={{ background: p.brand }}>
            <p className="text-[11px] mb-1" style={{ color: 'rgba(255,255,255,0.75)' }}>Total Balance</p>
            <p className="text-lg font-bold text-white">1,240.00 USDC</p>
          </div>
          <div className="flex gap-2">
            {['Pay', 'Receive', 'Swap'].map(label => (
              <div key={label} className="flex-1 rounded-lg py-2 text-center text-[11px] font-semibold" style={{ background: p.surface, border: `1px solid ${p.border}`, color: p.text }}>
                {label}
              </div>
            ))}
          </div>
          <div className="rounded-lg p-3 flex items-center justify-between" style={{ background: p.surface, border: `1px solid ${p.border}` }}>
            <div>
              <p className="text-[11px] font-semibold" style={{ color: p.text }}>sunil.arc</p>
              <p className="text-[11px]" style={{ color: p.textSecondary }}>Sent 25.00 USDC</p>
            </div>
            <span className="text-[11px] font-semibold" style={{ color: p.textSecondary }}>2m ago</span>
          </div>
        </div>
      </div>
    </div>
  )
}

// Top of Appearance: what the page does, with two little phones (light and
// dark) and a quick light/dark switch.
function AppearanceBanner({ dark, onToggle }: { dark: boolean; onToggle: () => void }) {
  const phone = (bg: string, line: string, style: React.CSSProperties) => (
    <div aria-hidden style={{ position: 'absolute', width: 48, height: 86, borderRadius: 11, background: bg, border: '2px solid rgba(255,255,255,0.55)',
      boxShadow: '0 8px 18px rgba(0,0,0,0.25)', padding: 6, boxSizing: 'border-box', ...style }}>
      <div style={{ height: 18, borderRadius: 5, background: 'var(--brand)' }} />
      <div style={{ height: 4, borderRadius: 2, background: line, marginTop: 6 }} />
      <div style={{ height: 4, borderRadius: 2, background: line, marginTop: 4, width: '70%' }} />
      <div style={{ height: 12, borderRadius: 4, background: line, marginTop: 6 }} />
    </div>
  )
  return (
    <div style={{ position: 'relative', overflow: 'hidden', borderRadius: 20, padding: 16, minHeight: 128, color: '#fff',
      background: 'color-mix(in srgb, var(--brand) 78%, #000)' }}>
      <div aria-hidden style={{ position: 'absolute', right: -50, top: -30, width: 180, height: 180, borderRadius: '50%', background: 'rgba(143,233,203,0.08)' }} />
      <div style={{ position: 'relative', maxWidth: '58%' }}>
        <div style={{ width: 36, height: 36, borderRadius: '50%', background: 'rgba(140,225,205,0.16)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Palette className="w-5 h-5" />
        </div>
        <div style={{ fontSize: 16, fontWeight: 800, letterSpacing: '-0.2px', marginTop: 10 }}>Make MeshPort yours</div>
        <div style={{ fontSize: 13, color: 'rgba(255,255,255,0.82)', marginTop: 2, lineHeight: 1.35 }}>Light, dark, or match your phone.</div>
      </div>
      {phone('#F5F4F0', 'rgba(0,0,0,0.12)', { right: 74, top: 14, transform: 'rotate(-8deg)' })}
      {phone('#0B0B0B', 'rgba(255,255,255,0.2)', { right: 30, top: 18, transform: 'rotate(8deg)' })}
      <button type="button" role="switch" aria-checked={dark} aria-label="Dark theme" onClick={onToggle}
        style={{ position: 'absolute', right: 14, bottom: 14, width: 60, height: 32, borderRadius: 16, padding: 0, cursor: 'pointer',
          background: 'rgba(255,255,255,0.18)', border: '1px solid rgba(255,255,255,0.25)' }}>
        <span style={{ position: 'absolute', top: 3, left: 3, width: 24, height: 24, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: dark ? '#0D1F1D' : '#fff', transform: dark ? 'translateX(28px)' : 'none', transition: 'transform .35s cubic-bezier(.3,1.4,.5,1), background-color .35s' }}>
          {dark ? <Moon className="w-3.5 h-3.5" style={{ color: '#8FE9CB' }} /> : <Sun className="w-3.5 h-3.5" style={{ color: 'var(--brand)' }} />}
        </span>
      </button>
    </div>
  )
}

export function AppearancePage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const mode = useThemeStore(s => s.mode)
  const dark = resolveTheme(mode) === 'dark'
  // The tick and icon animate on the option just chosen here - not when the
  // page opens, and not on the old choice (it's in the curtain's snapshot).
  const [chosen, setChosen] = useState<ThemeMode | null>(null)
  const choose = (m: ThemeMode) => { setChosen(m); switchTheme(m) }

  const banner = <AppearanceBanner dark={dark} onToggle={() => choose(dark ? 'light' : 'dark')} />
  const optionsCard = (
    <Card className="divide-y divide-border">
      {APPEARANCE_OPTIONS.map(opt => {
        const selected = mode === opt.mode
        const animate = selected && chosen === opt.mode
        return (
          <button key={opt.mode} onClick={() => choose(opt.mode)}
            className="flex items-center gap-3 px-4 py-4 w-full text-left first:rounded-t-3xl last:rounded-b-3xl">
            <div className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${selected ? 'bg-brand/15 text-brand-text' : 'bg-surface text-text-secondary'} ${animate ? 'mp-icon-spin' : ''}`}
              key={selected ? 'on' : 'off'}>
              {opt.icon}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-text-primary">{opt.label}</p>
              <p className="text-xs text-text-secondary">{opt.description}</p>
            </div>
            {selected && (
              <div className={`w-6 h-6 rounded-full bg-brand flex items-center justify-center flex-shrink-0 ${animate ? 'mp-tick-pop' : ''}`}>
                <Check className="w-3.5 h-3.5 text-white" />
              </div>
            )}
          </button>
        )
      })}
    </Card>
  )

  return (
    <div className="flex-1 overflow-y-auto pb-6 lg:max-w-[950px] lg:mx-auto">
      <div className="header-row mp-glass-header sticky top-0 z-20 gap-3 px-5 pt-header pb-header">
        {!isDesktop && (
          <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <h1 className="text-xl font-bold text-text-primary">Appearance</h1>
      </div>
      {isDesktop ? (
        <div className="px-4 grid grid-cols-2 gap-4 items-start">
          <div className="space-y-3">
            {banner}
            <p className="text-xs text-text-secondary px-1">Choose how MeshPort looks on this device.</p>
            {optionsCard}
          </div>
          <AppearancePreview mode={mode} />
        </div>
      ) : (
        <div className="px-4 space-y-3">
          {banner}
          <p className="text-xs text-text-secondary px-1">Choose how MeshPort looks on this device.</p>
          {optionsCard}
        </div>
      )}
    </div>
  )
}

// ─── Change Passcode ──────────────────────────────────────────────────────────
export function ChangePasscodePage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const storedPasscode = useAuthStore(s => s.passcode)
  const setPasscode = useAuthStore(s => s.setPasscode)
  const { showToastMessage } = useUIStore()
  const [oldPass,     setOldPass]     = useState('')
  const [newPass,     setNewPass]     = useState('')
  const [confirmPass, setConfirmPass] = useState('')
  const [error,       setError]       = useState('')
  const [,            setSaving]      = useState(false)

  const startOver = () => { setOldPass(''); setNewPass(''); setConfirmPass('') }
  // The current passcode is checked as soon as it's entered, not after all
  // 18 digits. A wallet-frame passcode is checked by the frame at save.
  const checkOld = async (v: string) => {
    if (!storedPasscode) return
    const { verifyPasscode, FRAME_PASSCODE } = await import('@/lib/security')
    if (storedPasscode === FRAME_PASSCODE) return
    if (!(await verifyPasscode(v, storedPasscode))) { setError('Current passcode is incorrect'); setOldPass('') }
  }

  const handleChange = async () => {
    setError('')
    // If no passcode set - treat as setting one fresh (no old passcode needed)
    if (storedPasscode) {
      if (oldPass.length < 6) { setError('Enter your current passcode'); return }
      const { verifyPasscode } = await import('@/lib/security')
      const ok = await verifyPasscode(oldPass, storedPasscode)
      // Each error resets the keypad to the step to redo - it used to stay
      // full and red with no way to retype (29 Nov agent test).
      if (!ok) { setError('Current passcode is incorrect'); startOver(); return }
    }
    if (newPass.length < 6) { setError('New passcode must be 6 digits'); return }
    if (!/^\d{6}$/.test(newPass)) { setError('Passcode must be 6 digits'); setNewPass(''); setConfirmPass(''); return }
    if (newPass !== confirmPass) { setError("New passcodes don't match - enter the new one again"); setNewPass(''); setConfirmPass(''); return }
    setSaving(true)
    try {
      const { hashPasscode } = await import('@/lib/security')
      const hashed = await hashPasscode(newPass)

      // Keep every local secret that's derived from the passcode in sync
      // with the NEW passcode - otherwise a self-custodial wallet's
      // locally-encrypted private key, and any registered biometric
      // unlock, would silently stay tied to the OLD passcode and start
      // failing with "wrong passcode" the next time they're used (biometric
      // unlock, or signing a transaction). Never a separate/new passcode -
      // both are just re-encrypted copies of this same new value.
      const { walletAddress, signer, walletSource, biometricEnabled } = useAuthStore.getState()
      const { setWalletPasscode, keyInWalletFrame } = await import('@/wallet')
      let inFrame = false
      if (walletAddress && signer && keyInWalletFrame(walletSource)) {
        // The wallet frame re-encrypts the key AND the recovery phrase
        // (opened with the just-verified old passcode) under the new one.
        await setWalletPasscode(walletAddress, newPass, storedPasscode ? oldPass : newPass)
        inFrame = true
      }
      let resealPending: PendingBiometricRegistration | null = null
      if (walletAddress && biometricEnabled) {
        const { updateBiometricPasscode } = await import('@/lib/biometric')
        // One fingerprint scan re-seals it for the new passcode; never kept
        // in a weaker form. Off until it's sealed for the new passcode.
        const r = await updateBiometricPasscode(walletAddress, newPass)
        if (r.status !== 'ok') useAuthStore.getState().setBiometricEnabled(false)
        // Cancelled, or refused for want of a fresh tap (Safari, after the
        // hashing above): one tap on the next screen finishes it.
        if (r.status === 'needs-confirm') resealPending = r.pending
        else if (r.status === 'failed') showToastMessage('Fingerprint / Face unlock was turned off - turn it on again in Settings', 'info')
      } else if (walletAddress) {
        // Setting off: a leftover record would still hold the OLD passcode.
        (await import('@/lib/biometric')).removeBiometric(walletAddress)
      }

      // A frame wallet's passcode is checked by the frame - no hash kept here
      // (security.ts FRAME_PASSCODE).
      const { FRAME_PASSCODE } = await import('@/lib/security')
      setPasscode(inFrame ? FRAME_PASSCODE : hashed)
      // Show success immediately - local passcode (and its dependents) are already updated
      showToastMessage('Passcode updated successfully', 'success')
      if (resealPending) {
        handBiometricPending(resealPending)
        navigate('/auth/enable-biometric', { replace: true, state: { next: '/security' } })
      } else {
        navigate(-1)
      }
      // The passcode (even hashed) never leaves this device: a 6-digit PIN's
      // hash can be reversed in seconds by anyone who could read it.
    } catch (e) {
      // The wallet frame's own reasons are worth showing.
      const msg = e instanceof Error ? e.message : ''
      setError(/^(Current passcode is incorrect|Couldn't reach your wallet|Enter your current passcode)/.test(msg) ? msg : 'Failed to update passcode')
      startOver()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex-1 overflow-y-auto pb-6 lg:max-w-[950px] lg:mx-auto">
      <div className="header-row mp-glass-header sticky top-0 z-20 gap-3 px-5 pt-header pb-header">
        {!isDesktop && (
          <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <h1 className="text-xl font-bold text-text-primary">Change Passcode</h1>
      </div>
      <div className="px-4 space-y-3">
        <div className="p-4 bg-brand/10 border border-brand/30 rounded-2xl">
          <p className="text-sm text-text-secondary">
            Works across all wallet types - generated, imported seed phrase and imported private key.
          </p>
        </div>

        {/* Step tabs */}
        {(() => {
          const activeField = storedPasscode
            ? (oldPass.length < 6 ? 'old' : newPass.length < 6 ? 'new' : 'confirm')
            : (newPass.length < 6 ? 'new' : 'confirm')
          const steps = [
            ...(storedPasscode ? [{ key: 'old',     label: 'Current Passcode', value: oldPass,     done: oldPass.length === 6 }] : []),
            { key: 'new',     label: 'New Passcode',     value: newPass,     done: newPass.length === 6 },
            { key: 'confirm', label: 'Confirm Passcode', value: confirmPass, done: confirmPass.length === 6 },
          ]
          return (
            <>
              {/* Step indicators */}
              <div className="flex gap-2 justify-center mb-1">
                {steps.map(s => (
                  <div key={s.key} className="flex flex-col items-center gap-1">
                    <div className="text-[11px] font-semibold" style={{ color: activeField === s.key ? 'var(--brand-text)' : s.done ? 'var(--success-text)' : 'var(--text-muted)' }}>{s.label}</div>
                    <div className="h-0.5 w-16 rounded-full" style={{ background: activeField === s.key ? 'var(--brand)' : s.done ? 'var(--success)' : 'var(--border)' }} />
                  </div>
                ))}
              </div>
              <PinKeypad
                autoBiometric={false} // choosing a new passcode - not a check of the current one
                // The fingerprint key fills in the CURRENT passcode, so only on that step.
                biometricAvailable={activeField === 'old'}
                value={activeField === 'old' ? oldPass : activeField === 'new' ? newPass : confirmPass}
                onChange={v => {
                  setError('')
                  if (activeField === 'old') { setOldPass(v); if (v.length === 6) void checkOld(v) }
                  else if (activeField === 'new') setNewPass(v)
                  else setConfirmPass(v)
                }}
                length={6}
                error={!!error}
                onComplete={() => {
                  // Auto-submit when the last field (confirm) is complete
                  if (activeField === 'confirm') handleChange()
                }}
              />
            </>
          )
        })()}

        {error && (
          <div role="alert" className="p-3 bg-danger/10 border border-danger/20 rounded-2xl">
            <p className="text-sm text-danger text-center">{error}</p>
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Backup - routes based on loginType and walletSource ───────────────────────
// Route map:
//   create (generated seed)  → BackupRecoveryPhrasePage  (recovery phrase and
//   import-seed              → BackupRecoveryPhrasePage   private key, side by side)
//   import-privkey           → BackupPrivateKeyOnlyPage  (Private Key only - no seed)
export function BackupPage() {
  const walletSource = useAuthStore(s => s.walletSource)
  if (walletSource === 'import-privkey') return <BackupPrivateKeyOnlyPage />
  return <BackupRecoveryPhrasePage />
}

// ─── Backup Private Key Only (Import Private Key Users only) ───────────────────
function BackupPrivateKeyOnlyPage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const walletAddress = useAuthStore(s => s.walletAddress)
  const storedPasscode = useAuthStore(s => s.passcode)
  const [revealed, setRevealed] = useState(false)
  const [passcode, setPasscode] = useState('')
  // The passcode that opened it, for the frame's own check (cleared from the pad).
  const [revealedWith, setRevealedWith] = useState('')
  const [passcodeError, setPasscodeError] = useState('')
  const [verifying, setVerifying] = useState(false)

  const handleReveal = async () => {
    if (passcode.length < 6) { setPasscodeError('Enter your 6-digit passcode'); return }
    setVerifying(true); setPasscodeError('')
    try {
      const { verifyPasscode } = await import('@/lib/security')
      const correct = !!storedPasscode && await verifyPasscode(passcode, storedPasscode)
      if (!correct) setPasscodeError('Incorrect passcode. Try again.')
      else if (await openForReveal(passcode)) { setRevealedWith(passcode); setRevealed(true) }
      else setPasscodeError('Could not open your wallet. Go to Home to unlock it first, then try again.')
    } catch (e) {
      console.error('[Backup] Reveal failed:', e)
      setPasscodeError('Failed to open your wallet. Try again.')
    }
    setPasscode('')
    setVerifying(false)
  }

  return (
    <div className="flex-1 overflow-y-auto pb-6 lg:max-w-[950px] lg:mx-auto">
      <div className="header-row mp-glass-header sticky top-0 z-20 gap-3 px-5 pt-header pb-header">
        {!isDesktop && (
          <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <h1 className="text-xl font-bold text-text-primary">Back up wallet</h1>
      </div>
      <div className="px-4 space-y-4">
        <div className="p-3 bg-warning/10 border border-warning/30 rounded-2xl">
          <p className="text-sm text-warning">Never share your private key. Anyone with it controls your wallet. Avoid taking a screenshot - write it down instead.</p>
        </div>

        <Card className="p-5 space-y-4">
          <h3 className="font-bold text-text-primary">Private Key (Hex Format)</h3>

          {!revealed || !walletAddress ? (
            <div className="space-y-3">
              <p className="text-sm text-text-secondary">Enter your passcode to view your private key</p>
              <PinKeypad
                value={passcode}
                onChange={v => { setPasscode(v); setPasscodeError('') }}
                length={6}
                error={!!passcodeError}
                onComplete={() => handleReveal()}
                // Backup is passcode only: never fingerprint / face (8 Nov).
                biometricAvailable={false}
                autoBiometric={false}
              />
              {passcodeError && <p role="alert" className="text-xs text-danger text-center">{passcodeError}</p>}
              {verifying && <p className="text-xs text-text-secondary text-center">Opening…</p>}
            </div>
          ) : (
            <WalletSecretFrame address={walletAddress} what="privateKey" passcode={revealedWith} />
          )}
        </Card>

        <Card className="p-4 bg-brand/10 border-brand/30">
          <p className="text-sm text-text-secondary">This wallet was imported using a private key. The recovery seed phrase is not available.</p>
        </Card>
      </div>
    </div>
  )
}

// Opens the wallet in the wallet frame (if it isn't already) after the
// passcode was verified - the secret itself is then shown by the frame
// (WalletSecretFrame); this page never holds it.
async function openForReveal(passcode: string): Promise<boolean> {
  if (useAuthStore.getState().signer) return true
  const { stashRawPasscode, clearRawPasscode, restorePrivateKey } = await import('@/lib/restoreWallet')
  try {
    stashRawPasscode(passcode)
    return await restorePrivateKey(passcode)
  } catch { return false } finally { clearRawPasscode() }
}

// ─── Backup Recovery Phrase (Self-Custody Users only) ─────────────────────────
function BackupRecoveryPhrasePage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const walletAddress = useAuthStore(s => s.walletAddress)
  const storedPasscode = useAuthStore(s => s.passcode)
  const { showToastMessage } = useUIStore()
  const [revealed, setRevealed] = useState(false)
  const [passcode, setPasscode] = useState('')
  // The verified passcode, kept only while the backup is shown: the wallet
  // frame needs it to open the recovery phrase and the private key, and for
  // the backup check.
  const [revealPasscode, setRevealPasscode] = useState('')
  const [passcodeError, setPasscodeError] = useState('')
  const [, setVerifying] = useState(false)

  // 8 Nov design: two choices side by side - Recovery phrase (picked on
  // open) and Private key - and only the chosen one shows below, blurred in
  // the wallet frame until "Tap to view". A choice opened once stays mounted
  // (hidden) so switching back doesn't reload it.
  const [show, setShow] = useState<'phrase' | 'key'>('phrase')
  const [opened, setOpened] = useState<Set<'phrase' | 'key'>>(new Set(['phrase']))
  const pick = (k: 'phrase' | 'key') => { setShow(k); setOpened(prev => prev.has(k) ? prev : new Set(prev).add(k)) }
  const [wordCount, setWordCount] = useState(12)
  useEffect(() => {
    if (!walletAddress) return
    import('@/wallet').then(m => m.walletStatus(walletAddress)).then(st => { if (st?.wordCount) setWordCount(st.wordCount) }).catch(() => {})
  }, [walletAddress])

  // "Check my backup", like Rabby / OKX: the wallet frame asks for 3 words as
  // taps and tells the app only that it passed; remembered with the date.
  const [checking, setChecking] = useState(false)
  const [checked, setChecked] = useState(false)
  const [checkedAt, setCheckedAt] = useState<Date | null>(null)
  useEffect(() => {
    if (!walletAddress) return
    import('@/lib/security').then(m => setCheckedAt(m.backupCheckedAt(walletAddress))).catch(() => {})
  }, [walletAddress, checked])
  const onCheckPassed = async () => {
    if (!walletAddress) return
    const { markBackupChecked } = await import('@/lib/security')
    await markBackupChecked(walletAddress).catch(() => {})
    setChecked(true)
    showToastMessage('Backup checked', 'success')
    setTimeout(() => setChecking(false), 1200) // let the ✓ in the frame show first
  }

  const handleReveal = async () => {
    if (passcode.length < 6) { setPasscodeError('Enter your 6-digit passcode'); return }
    setVerifying(true); setPasscodeError('')
    try {
      const { verifyPasscode } = await import('@/lib/security')
      const correct = !!storedPasscode && await verifyPasscode(passcode, storedPasscode)
      if (!correct) setPasscodeError('Incorrect passcode. Try again.')
      else if (await openForReveal(passcode)) { setRevealPasscode(passcode); setShow('phrase'); setOpened(new Set(['phrase'])); setRevealed(true) }
      else setPasscodeError('Could not open your wallet. Go to Home to unlock it first, then try again.')
    } catch (e) {
      console.error('[Backup] Verification failed:', e)
      setPasscodeError('Verification failed. Please try again.')
    }
    setPasscode('')
    setVerifying(false)
  }
  const hide = () => { setRevealed(false); setRevealPasscode(''); setChecking(false) }

  const tile = (on: boolean) => `flex flex-col items-start gap-1 text-left px-3 py-2.5 rounded-2xl border-2 transition-colors ${on ? 'bg-brand/10 border-brand' : 'bg-surface border-border'}`
  const tileIcon = (on: boolean) => `w-[30px] h-[30px] rounded-[10px] flex items-center justify-center ${on ? 'bg-brand text-white' : 'bg-bg text-brand-text'}`

  return (
    <div className="flex-1 overflow-y-auto pb-6 lg:max-w-[950px] lg:mx-auto">
      <div className="header-row mp-glass-header sticky top-0 z-20 gap-3 px-5 pt-header pb-header">
        {!isDesktop && (
          <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <h1 className="text-xl font-bold text-text-primary flex-1">Back up wallet</h1>
        {checkedAt
          ? <span className="flex items-center gap-1 text-xs font-bold text-success bg-success/15 rounded-full px-2.5 py-1"><CheckCircle className="w-3.5 h-3.5" /> Backed up</span>
          : <span className="text-xs font-bold text-warning bg-warning/15 rounded-full px-2.5 py-1">Not checked</span>}
      </div>
      <div className="px-2.5 space-y-3">
        <div className="flex items-start gap-2.5 p-3 bg-surface border border-card-border rounded-2xl">
          {checkedAt
            ? <CheckCircle className="w-[18px] h-[18px] text-success flex-shrink-0 mt-0.5" />
            : <AlertTriangle className="w-[18px] h-[18px] text-warning flex-shrink-0 mt-0.5" />}
          <p className="text-[13px] leading-[1.45] text-text-secondary">
            {checkedAt ? `Checked on ${checkedAt.toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}. ` : ''}
            Write it down on paper. Anyone with it controls your wallet - never share it or take a screenshot.
          </p>
        </div>

        {!revealed ? (
          <Card className="p-5 space-y-4">
            <div className="text-center">
              <h3 className="text-base font-extrabold text-text-primary">Enter your passcode</h3>
              <p className="text-[13px] text-text-secondary mt-1">to see your recovery phrase and private key</p>
            </div>
            <PinKeypad
              value={passcode}
              onChange={v => { setPasscode(v); setPasscodeError('') }}
              length={6}
              error={!!passcodeError}
              onComplete={() => handleReveal()}
              // Backup is passcode only: never fingerprint / face (8 Nov).
              biometricAvailable={false}
              autoBiometric={false}
            />
            {passcodeError && <p role="alert" className="text-xs text-danger text-center">{passcodeError}</p>}
          </Card>
        ) : checking ? (
          <Card className="p-3 space-y-3">
            <h3 className="font-bold text-text-primary">Check your backup</h3>
            {walletAddress && <WalletSecretFrame address={walletAddress} what="verify" passcode={revealPasscode} onVerified={onCheckPassed} />}
            <button onClick={() => setChecking(false)} className="w-full py-2 text-sm font-semibold text-text-secondary">Show my backup again</button>
          </Card>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <button type="button" onClick={() => pick('phrase')} aria-pressed={show === 'phrase'} className={tile(show === 'phrase')}>
                <span className={tileIcon(show === 'phrase')}><FileText className="w-[18px] h-[18px]" /></span>
                <span className="text-sm font-extrabold text-text-primary">Recovery phrase</span>
                <span className="text-[11.5px] font-semibold text-text-secondary leading-snug">{wordCount} words · whole wallet</span>
              </button>
              <button type="button" onClick={() => pick('key')} aria-pressed={show === 'key'} className={tile(show === 'key')}>
                <span className={tileIcon(show === 'key')}><Key className="w-[18px] h-[18px]" /></span>
                <span className="text-sm font-extrabold text-text-primary">Private key</span>
                <span className="text-[11.5px] font-semibold text-text-secondary leading-snug">64 characters · this account</span>
              </button>
            </div>

            <Card className="p-2.5 space-y-2">
              <p className="text-[12.5px] text-text-secondary px-1">
                {show === 'phrase' ? `Write all ${wordCount} words down, in this order.` : 'Use it to import this account into MetaMask, Rabby or OKX.'}
              </p>
              {walletAddress && opened.has('phrase') && (
                <div className={show === 'phrase' ? '' : 'hidden'}>
                  <WalletSecretFrame address={walletAddress} what="mnemonic" passcode={revealPasscode} height={phraseFrameHeight(wordCount)} />
                </div>
              )}
              {walletAddress && opened.has('key') && (
                <div className={show === 'key' ? '' : 'hidden'}>
                  <WalletSecretFrame address={walletAddress} what="privateKey" passcode={revealPasscode} />
                </div>
              )}
            </Card>

            <div className="space-y-2 pt-1">
              <Button fullWidth onClick={() => setChecking(true)} variant={checkedAt ? 'secondary' : undefined}>
                <CheckCircle className="w-4 h-4" /> {checkedAt ? 'Check again' : "I've written it down - check my backup"}
              </Button>
              <button onClick={hide} className="w-full py-2.5 text-[13px] font-bold text-text-secondary">Hide</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}


// ─── Edit Profile ──────────────────────────────────────────────────────────────
export function EditProfilePage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const user = useAuthStore(s => s.user)
  const updateAvatar = useAuthStore(s => s.updateAvatar)
  const updateDisplayName = useAuthStore(s => s.updateDisplayName)
  const { showToastMessage } = useUIStore()
  const [displayName, setDisplayName] = useState(user?.displayName || '')
  const [avatarUrl, setAvatarUrl] = useState<string | null>(user?.avatar || null)
  const [uploading, setUploading] = useState(false)
  const [saving, setSaving] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [cropFile, setCropFile] = useState<File | null>(null)
  // About (bio) and "Show my country" (6 Dec 2026): saved with your own
  // account (set_my_bio / set_show_country), next to the signed name/photo.
  const [bio, setBio] = useState('')
  const [bioLoaded, setBioLoaded] = useState<string | null>(null)
  const [showCountry, setShowCountry] = useState(true)
  const [showCountryLoaded, setShowCountryLoaded] = useState<boolean | null>(null)
  const myCountry = savedCountry()
  const userId = user?.id
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    import('@/lib/supabase').then(({ supabase }) =>
      supabase.from('users').select('bio').eq('id', userId).maybeSingle()).then(({ data }) => {
      if (cancelled) return
      const b = (data as { bio?: string | null } | null)?.bio ?? ''
      setBio(b); setBioLoaded(b)
    }, () => { /* offline */ })
    fetchShowCountry().then(v => { if (!cancelled) { setShowCountry(v); setShowCountryLoaded(v) } }, () => { /* offline */ })
    return () => { cancelled = true }
  }, [userId])

  if (!user) return null

  // A picked photo opens the crop screen first (PhotoCropper); Done uploads
  // exactly the square in its frame, so the photo is framed the same on
  // every avatar in the app.
  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    // Raw upper bound on the original file before we even try to open it.
    if (file.size > 15 * 1024 * 1024) { showToastMessage('Image too large. Max 15MB.', 'error'); return }
    if (!file.type.startsWith('image/')) { showToastMessage('Choose a photo', 'error'); return }
    setCropFile(file)
  }

  const uploadCropped = async (blob: Blob) => {
    setCropFile(null)
    setUploading(true)
    try {
      const { supabase } = await import('@/lib/supabase')
      const fileName = `avatars/${user.id}_${Date.now()}.jpg`
      const { error: upErr } = await supabase.storage
        .from('attachments')
        .upload(fileName, blob, { cacheControl: '3600', upsert: true, contentType: 'image/jpeg' })
      if (upErr) { showToastMessage('Upload failed: ' + upErr.message, 'error'); return }
      const { data: urlData } = supabase.storage.from('attachments').getPublicUrl(fileName)
      // Add cache-buster so browsers always fetch the new image, not a cached old one
      const freshUrl = urlData.publicUrl + '?t=' + Date.now()
      setAvatarUrl(freshUrl)
      showToastMessage('Photo ready - tap Save to apply', 'success')
    } catch {
      showToastMessage('Upload failed', 'error')
    } finally {
      setUploading(false)
    }
  }

  const handleSave = async () => {
    if (!displayName.trim()) { showToastMessage('Display name cannot be empty', 'error'); return }
    setSaving(true)
    try {
      const { walletAddress: wa, signer } = useAuthStore.getState()
      if (!wa || !signer) {
        showToastMessage('Wallet not unlocked - please unlock your wallet and try again', 'error')
        return
      }

      // 2026-09-19 SECURITY FIX: api/profile.ts now requires a signature
      // proving ownership of the wallet before it will write anything (it
      // previously accepted any { id, walletAddress } with no proof at
      // all). buildProfileUpdateMessage's fields/order must stay identical
      // to the copy in api/profile.ts or the server's check will reject a
      // legitimate request.

      // Use server-side API to bypass RLS (wallet users have no Supabase Auth session)
      // Save CLEAN url to DB (no ?t= cache-buster) so other users get stable URL
      const cleanAvatarUrl = avatarUrl ? avatarUrl.split('?')[0] : avatarUrl
      const timestamp = Date.now()
      const message = buildProfileUpdateMessage(wa, timestamp, displayName.trim(), cleanAvatarUrl)
      const signature = await signer.signMessage({ message })

      const res = await fetch('/api/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          walletAddress: wa,
          timestamp,
          signature,
          displayName:  displayName.trim(),
          avatarUrl:    cleanAvatarUrl,
        }),
      })
      const json = await res.json()

      if (!res.ok) {
        showToastMessage('Save failed: ' + (json.error || res.status), 'error')
        return
      }

      const cleanBio = bio.replace(/\s+/g, ' ').trim()
      if (bioLoaded !== null && cleanBio !== bioLoaded.trim()) {
        const { supabase } = await import('@/lib/supabase')
        const { error } = await supabase.rpc('set_my_bio', { p_bio: cleanBio })
        if (error) { showToastMessage("Couldn't save your About - try again", 'error'); return }
      }
      if (showCountryLoaded !== null && showCountry !== showCountryLoaded) {
        await saveShowCountry(showCountry)
      }

      // The device's profile cache must not keep showing the old name/photo.
      import('@/lib/supabase').then(({ forgetCachedProfile }) => forgetCachedProfile(wa)).catch(() => {})
      // Update local Zustand store immediately
      updateDisplayName(displayName.trim())
      // Add cache-buster to force browser to load fresh image everywhere
      const freshUrl = avatarUrl
        ? (avatarUrl.includes('?') ? avatarUrl.split('?')[0] : avatarUrl)  // clean URL saved to DB
        : avatarUrl
      updateAvatar(freshUrl)
      showToastMessage('Profile updated!', 'success')
      navigate(-1)
    } catch (e: any) {
      console.error('[EditProfile] Save error:', e)
      showToastMessage('Save failed: ' + e.message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const formFields = (
    <>
      <div className="flex flex-col items-center py-4">
        <div className="relative">
          {/* Your own avatar: the photo, or your initials on the brand teal (as on Profile). */}
          {avatarUrl
            ? <Avatar name={displayName || 'User'} src={avatarUrl} size="xl" />
            : <div style={{ width: 84, height: 84, borderRadius: '50%', background: 'var(--brand)', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 26, fontWeight: 700 }}>
                {(displayName || 'User').trim().split(/\s+/).map(w => w.charAt(0)).join('').slice(0, 2).toUpperCase()}
              </div>}
          {uploading && (
            <div className="absolute inset-0 rounded-full bg-black/60 flex items-center justify-center">
              <div className="w-6 h-6 border-2 border-white border-t-transparent rounded-full animate-spin" />
            </div>
          )}
        </div>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoChange} />
        {cropFile && <PhotoCropper file={cropFile} onCancel={() => setCropFile(null)} onDone={uploadCropped} />}
        <button onClick={() => fileRef.current?.click()} disabled={uploading}
          className="mt-3 text-sm text-brand-text font-medium disabled:opacity-50">
          {uploading ? 'Uploading...' : 'Change Photo'}
        </button>
      </div>
      <Input label="Display Name" value={displayName} onChange={e => setDisplayName(e.target.value)} />
      <Input label="Username" value={user.username} disabled className="opacity-60" />
      <div>
        <label htmlFor="mp-bio" className="block text-sm font-medium text-text-secondary mb-1.5">About</label>
        <textarea id="mp-bio" value={bio} maxLength={BIO_MAX} rows={3} disabled={bioLoaded === null}
          onChange={e => setBio(e.target.value.replace(/\n/g, ' ').slice(0, BIO_MAX))}
          placeholder="Say something about you or your shop"
          className="w-full rounded-xl px-4 py-3 text-[15px] text-text-primary bg-surface resize-none outline-none"
          style={{ border: '1px solid var(--border)', fontFamily: 'inherit' }} />
        <p className="text-right text-[12px] text-text-secondary mt-1">{bio.length} / {BIO_MAX}</p>
        <p className="text-[12px] text-text-secondary">Anyone on MeshPort can see this on your profile.</p>
      </div>
      <label className="flex items-center gap-3 py-1 cursor-pointer">
        <span className="flex-1 min-w-0">
          <span className="block text-[15px] font-medium text-text-primary">Show my country on my profile</span>
          <span className="block text-[12.5px] text-text-secondary mt-0.5">
            {myCountry ? `${countryFlag(myCountry)} ${countryName(myCountry)}` : 'Choose your country in Profile → Country'}
          </span>
        </span>
        <input type="checkbox" role="switch" checked={showCountry} disabled={showCountryLoaded === null}
          onChange={e => setShowCountry(e.target.checked)} aria-label="Show my country on my profile"
          style={{ width: 22, height: 22, accentColor: 'var(--brand)' }} />
      </label>
      <Button fullWidth onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </>
  )

  return (
    <div className={isDesktop ? "flex-1 overflow-y-auto pb-6" : "flex-1 overflow-y-auto pb-6 lg:max-w-[950px] lg:mx-auto"}>
      <div className="header-row mp-glass-header sticky top-0 z-20 gap-3 px-5 pt-header pb-header">
        {!isDesktop && (
          <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
            <ArrowLeft className="w-5 h-5 text-text-primary" />
          </button>
        )}
        <h1 className="text-xl font-bold text-text-primary">Edit Profile</h1>
      </div>
      {isDesktop ? (
        // Full-bleed card (no maxWidth cap on the page) filling the whole
        // available content width, matching Swap's desktop spacing. Fields
        // themselves stay a comfortable readable width, centered inside it.
        <div style={{ padding: '20px 24px 14px' }}>
          <div className="bg-surface soft-card rounded-3xl" style={{ padding: '32px 24px 28px' }}>
            <div className="space-y-5" style={{ maxWidth: 420, margin: '0 auto' }}>
              {formFields}
            </div>
          </div>
        </div>
      ) : (
        <div className="px-4 space-y-5">
          {formFields}
        </div>
      )}
    </div>
  )
}

// ─── Notifications ─────────────────────────────────────────────────────────────
export function NotificationsPage({ embedded, onClose }: { embedded?: boolean; onClose?: () => void } = {}) {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const userId = useAuthStore(s => s.user?.id)
  const { notifications, markAllRead, unreadCount, clearAll } = useNotificationStore()
  // Re-render every minute so "Just now" / "5m ago" stay current while open.
  const [, setNowTick] = useState(0)
  useEffect(() => { const t = setInterval(() => setNowTick(x => x + 1), 60_000); return () => clearInterval(t) }, [])

  // P2P notifications (server-driven - see lib/p2pNotifications.ts) need
  // their `read` state synced back to Supabase, not just flipped locally,
  // since that table (not localStorage) is their real source of truth
  // across devices. Other notification types stay purely local, as before.
  const handleNotifTap = (n: AppNotification) => {
    if (n.source === 'server' || P2P_TYPES.has(n.type)) {
      // Server-backed row (P2P or merchant): persist read on the server too.
      markP2PNotificationRead(n.id)
      if (n.tradeId) { onClose?.(); navigate(`/p2p/trade/${n.tradeId}`); return }
      // Payments and business updates open where they belong (as a payments
      // app opens the transaction) - not just "mark as read".
      const to = urlFor(n)
      if (to !== '/notifications') { onClose?.(); navigate(to) }
    } else {
      useNotificationStore.getState().markRead(n.id)
    }
  }

  const handleMarkAllRead = () => {
    markAllRead()
    if (userId) markAllP2PNotificationsReadOnServer(userId)
  }

  const typeConfig: Record<string, { icon: React.ReactNode; bg: string; dot: string }> = {
    payment_received: {
      icon: <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>,
      bg: 'bg-success/20 text-success',
      dot: 'bg-success',
    },
    reward_earned: {
      icon: <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>,
      bg: 'bg-warning/20 text-warning',
      dot: 'bg-warning',
    },
    security_alert: {
      icon: <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>,
      bg: 'bg-danger/20 text-danger',
      dot: 'bg-danger',
    },
    admin_broadcast: {
      icon: <Bell className="w-4 h-4" />,
      bg: 'bg-brand/20 text-brand-text',
      dot: 'bg-brand',
    },
    swap_complete: {
      icon: <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 014-4h14"/><path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 01-4 4H3"/></svg>,
      bg: 'bg-accent/20 text-accent-text',
      dot: 'bg-accent',
    },
    // ── P2P marketplace - server-driven, see lib/p2pNotifications.ts ────────
    buy_order_placed: { icon: <ShoppingCart className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    sell_order_placed: { icon: <Tag className="w-4 h-4" />, bg: 'bg-brand/20 text-brand-text', dot: 'bg-brand' },
    payment_marked_completed: { icon: <CheckCircle className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    funds_released: { icon: <Wallet className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    release_failed: { icon: <RefreshCw className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    trade_cancelled: { icon: <Ban className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    trade_expired: { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-text-secondary/20 text-text-secondary', dot: 'bg-text-secondary' },
    dispute_opened: { icon: <Scale className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    dispute_resolved: { icon: <Scale className="w-4 h-4" />, bg: 'bg-brand/20 text-brand-text', dot: 'bg-brand' },
    refund_completed: { icon: <RefreshCw className="w-4 h-4" />, bg: 'bg-accent/20 text-accent-text', dot: 'bg-accent' },
    // ── Merchant account decisions ──────────────────────────────────────
    merchant_approved: { icon: <Store className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    merchant_rejected: { icon: <Store className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    merchant_revoked:  { icon: <Store className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    merchant_payment_received: { icon: <Wallet className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    merchant_payment_arriving: { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    merchant_payment_review:   { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    merchant_payment_partial:  { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    merchant_order_paid:       { icon: <Wallet className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    merchant_order_completed:  { icon: <Store className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    merchant_ledger_credited:  { icon: <Wallet className="w-4 h-4" />, bg: 'bg-brand/20 text-brand-text', dot: 'bg-brand' },
    merchant_chain_payment:    { icon: <Wallet className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    merchant_funds_moved:      { icon: <Wallet className="w-4 h-4" />, bg: 'bg-brand/20 text-brand-text', dot: 'bg-brand' },
    merchant_ledger_moving:    { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-brand/20 text-brand-text', dot: 'bg-brand' },
    merchant_refund:           { icon: <RefreshCw className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    merchant_refund_sent:      { icon: <RefreshCw className="w-4 h-4" />, bg: 'bg-accent/20 text-accent-text', dot: 'bg-accent' },
    business_payout_due:       { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    merchant_bill_reminder:    { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    merchant_payment_late:     { icon: <ClockIcon className="w-4 h-4" />, bg: 'bg-warning/20 text-warning', dot: 'bg-warning' },
    merchant_payment_screened: { icon: <Ban className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    business_staff_invite:     { icon: <Store className="w-4 h-4" />, bg: 'bg-brand/20 text-brand-text', dot: 'bg-brand' },
    business_daily_summary:    { icon: <Wallet className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    business_name_approved:    { icon: <Store className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    business_name_rejected:    { icon: <Store className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    store_name_approved:       { icon: <Store className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    store_name_rejected:       { icon: <Store className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
    store_logo_approved:       { icon: <Store className="w-4 h-4" />, bg: 'bg-success/20 text-success', dot: 'bg-success' },
    store_logo_rejected:       { icon: <Store className="w-4 h-4" />, bg: 'bg-danger/20 text-danger', dot: 'bg-danger' },
  }

  const defaultConfig = {
    icon: <Bell className="w-4 h-4" />,
    bg: 'bg-brand/20 text-brand-text',
    dot: 'bg-accent',
  }

  // Same rules as everywhere else (utils.timeAgo): local calendar days for
  // "Yesterday", '' for an unparseable timestamp.
  const relTime = (ts: string) => timeAgo(ts)


  return (
    <div className={embedded ? 'bg-bg' : 'flex-1 overflow-y-auto bg-bg pb-6 lg:max-w-[950px] lg:mx-auto'}>
      {/* Header */}
      <div className={embedded
        ? 'flex items-center justify-between px-5 pt-5 pb-4 border-b border-border'
        : 'header-row mp-glass-header sticky top-0 z-20 justify-between px-5 pt-header pb-header'}>
        <div className="flex items-center gap-3">
          {!embedded && !isDesktop && (
            <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
              <ArrowLeft className="w-5 h-5 text-text-primary" />
            </button>
          )}
          <div>
            <h1 className="text-xl font-bold text-text-primary">Notifications</h1>
            {unreadCount > 0 && (
              <p className="text-xs text-brand-text">{unreadCount} unread</p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {unreadCount > 0 && (
            <button onClick={handleMarkAllRead}
              className="text-xs font-medium text-brand-text bg-brand/10 border border-brand/20 rounded-lg px-3 py-1.5 hover:bg-brand/15 transition-colors">
              Mark all read
            </button>
          )}
          {notifications.length > 0 && (
            <button onClick={clearAll}
              className="text-xs font-medium text-danger bg-danger/10 border border-danger/20 rounded-lg px-3 py-1.5 hover:bg-danger/15 transition-colors">
              Clear
            </button>
          )}
          {embedded && (
            <button onClick={onClose} aria-label="Close"
              className="w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 hover:bg-[rgb(var(--text-primary-rgb)/0.08)] transition-colors">
              <X className="w-4 h-4 text-text-secondary" />
            </button>
          )}
        </div>
      </div>

      {/* Notification list */}
      <div className={embedded ? 'px-4 py-3 space-y-2 max-h-[60vh] overflow-y-auto' : 'px-4 space-y-2'}>
        {notifications.map(n => {
          const cfg = typeConfig[n.type] || defaultConfig
          return (
            <button key={n.id} onClick={() => handleNotifTap(n)}
              className={`w-full p-4 rounded-2xl border text-left transition active:scale-[.98] ${
                n.isRead
                  ? 'bg-surface soft-card'
                  : 'bg-brand/5 border-brand/20 hover:border-brand/35'
              }`}>
              <div className="flex items-start gap-3">
                <div className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 ${cfg.bg}`}>
                  {cfg.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className={`text-sm font-semibold ${n.isRead ? 'text-text-secondary' : 'text-text-primary'}`}>{n.title}</p>
                    <span className="text-[11px] text-text-muted flex-shrink-0">{relTime(n.timestamp)}</span>
                  </div>
                  <p className="text-xs text-text-secondary mt-0.5 leading-relaxed">{n.body}</p>
                </div>
                {!n.isRead && (
                  <div className={`w-2 h-2 rounded-full mt-1.5 flex-shrink-0 ${cfg.dot}`} />
                )}
              </div>
            </button>
          )
        })}

        {notifications.length === 0 && (
          <div className="text-center py-20 text-text-secondary">
            <div className="w-16 h-16 bg-surface border border-card-border rounded-2xl flex items-center justify-center mx-auto mb-4">
              <BellOff className="w-8 h-8 text-text-muted" />
            </div>
            <p className="text-sm font-medium text-text-secondary">No notifications yet</p>
            <p className="text-xs text-text-muted mt-1">Received payments and rewards will appear here</p>
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Toggle Item ───────────────────────────────────────────────────────────────
function ToggleItem({ icon, label, description, enabled, onToggle, disabled, busy }: {
  icon: React.ReactNode; label: string; description: string; enabled: boolean; onToggle: () => void; disabled?: boolean; busy?: boolean
}) {
  return (
    <div className={`flex items-center gap-3 px-4 py-3.5 ${disabled ? 'opacity-50' : ''}`}>
      <div className="w-10 h-10 bg-accent/10 rounded-xl flex items-center justify-center flex-shrink-0">{icon}</div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-text-primary">{label}</p>
        <p className="text-xs text-text-secondary mt-0.5">{description}</p>
      </div>
      <button type="button" role="switch" aria-checked={enabled} aria-label={label} onClick={disabled || busy ? undefined : onToggle} disabled={disabled || busy} aria-busy={busy || undefined}
        className={`w-12 h-6 rounded-full transition-colors relative flex-shrink-0 ${enabled ? 'bg-brand' : 'bg-[rgb(var(--text-primary-rgb)/0.12)]'} ${busy ? 'opacity-70' : ''} ${disabled ? 'cursor-not-allowed' : ''}`}>
        <div className={`w-5 h-5 bg-white rounded-full absolute top-0.5 shadow transition-transform ${enabled ? 'translate-x-6' : 'translate-x-0.5'}`} />
      </button>
    </div>
  )
}
