import { useState, useRef, useEffect } from 'react'
import { MeshPortLogo } from '@/components/ui/MeshPortLogo'
import { CircleTile, ProtectedByCircle } from '@/components/ui/CircleLogo'
import { useAutoFocus } from '@/hooks/useAutoFocus'
import { useNavigate, Navigate } from 'react-router-dom'
import {
  CheckCircle, AlertCircle, AlertTriangle, XCircle, AtSign, Loader2,
  Store, User as UserIcon, ChevronRight, ShieldCheck,
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { Button } from '@/components/ui/Button'
import { useAuthStore, useUIStore } from '@/store'
import {
  supabase, upsertUserProfile, proveWalletOwnership, ensureAnonSession,
  isUsernameTakenDb, getUserByWalletAddress,
} from '@/lib/supabase'
import { LoadingDots } from '@/components/ui/LoadingDots'
import {
  getSignupKind, getChosenKind, setAuthIntent, clearAuthIntent, registerNameOnchain, type AccountKind,
} from '@/lib/onchainNames'
import { decideSignIn, foundAccountOf, type AuthMode, type AccessDecision } from '@/lib/accountRules'
import { AccountRuleNotice } from './AccountRuleNotice'
import { primeAccountKind } from '@/lib/merchant'
import type { User } from '@/types'
import type { WalletAccount } from '@/wallet'
import { CIRCLE_SOURCE } from '@/wallet/circleWallet'
import { isCircleConfigured, isGoogleReturn } from '@/wallet/circleSession'
import { clearPasscodeLockout } from '@/lib/security'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeUser(id: string, extra?: Partial<User>): User {
  return { id, email: '', username: '', displayName: '', avatar: null, walletAddress: '', country: null, createdAt: new Date().toISOString(), ...extra }
}

/**
 * A wallet just opened in the sign-in screen (Google → Circle): make it this
 * device's account. The passcode and username steps follow (the guards in App.tsx);
 * an address that already has a MeshPort account is recognised at the
 * username step (ClaimUsernamePage).
 */
export async function signInWithWallet(address: string, account: WalletAccount): Promise<void> {
  const s = useAuthStore.getState()
  if (!s.isAuthenticated || !s.user) {
    // A fresh sign-in sets its own passcode: one left on this device by an
    // earlier account (or the removed wallet's 'frame:v1' marker) would
    // skip that step and then never match.
    useAuthStore.setState({ passcode: null, isLocked: false, biometricEnabled: false })
    clearPasscodeLockout()
    s.setLoginType('wallet')
    s.setUser(makeUser('usr_' + Date.now()))
  }
  // The anonymous session must exist before the username step reads or writes.
  try { await ensureAnonSession() } catch { /* retried by the next write */ }
  useAuthStore.getState().setWallet(address, account, CIRCLE_SOURCE)
}

// Where to go after Google sends the person back (same tab: sessionStorage).
const GOOGLE_NEXT_KEY = 'meshport:google-next'

/** Off to Google. `next` is where an already signed-in account returns to. */
export async function continueWithGoogle(next?: string): Promise<void> {
  try { if (next) sessionStorage.setItem(GOOGLE_NEXT_KEY, next); else sessionStorage.removeItem(GOOGLE_NEXT_KEY) } catch { /* private mode */ }
  const { startGoogleLogin } = await import('@/wallet/circle')
  await startGoogleLogin()
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/>
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/>
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/>
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/>
    </svg>
  )
}

/**
 * /auth/google - where Google sends the person back. Finishes the Circle
 * sign-in, then: a new sign-in goes on to the passcode and username steps;
 * an account that was already signed in gets its wallet back.
 */
export function GoogleReturnPage() {
  const navigate = useNavigate()
  const [error, setError] = useState<string | null>(null)
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!isGoogleReturn()) { setError('This sign-in didn’t come back from Google. Try again.'); return }
    void (async () => {
      try {
        const { finishGoogleLogin } = await import('@/wallet/circle')
        const { address, account } = await finishGoogleLogin()
        let next: string | null = null
        try { next = sessionStorage.getItem(GOOGLE_NEXT_KEY); sessionStorage.removeItem(GOOGLE_NEXT_KEY) } catch { /* */ }
        const s = useAuthStore.getState()
        if (s.isAuthenticated && s.walletAddress) {
          if (s.walletAddress.toLowerCase() !== address.toLowerCase()) {
            const { clearCircleSession } = await import('@/wallet/circleSession')
            clearCircleSession()
            setError('That Google account has a different wallet. Sign in with the Google account you used for this MeshPort account.')
            return
          }
          s.setWallet(s.walletAddress, account, CIRCLE_SOURCE)
          useUIStore.getState().setWalletRecoveryNeeded(false)
          navigate(next && next.startsWith('/') && !next.startsWith('//') ? next : '/', { replace: true })
          return
        }
        await signInWithWallet(address, account)
        // A returning account: link it and load its chats, activity and
        // rewards while the passcode is being chosen, so Home opens full.
        void import('@/lib/warmSignIn').then(m => m.warmReturningSignIn(address, account)).catch(() => {})
        navigate('/auth/passcode?next=username', { replace: true })
      } catch (e) {
        setError(e instanceof Error && e.message ? e.message : 'Google sign-in didn’t finish - try again.')
      }
    })()
  }, [navigate])

  return (
    <div className="relative flex flex-col h-full items-center justify-center bg-bg px-6 text-center gap-4">
      {/* MeshPort and Circle, which makes and protects the wallet. */}
      <div className="flex items-center gap-3">
        <MeshPortLogo className="w-14 h-14" />
        <span className="flex gap-1" aria-hidden="true">
          {[0, 1, 2].map(i => (
            <motion.span key={i} className="w-1.5 h-1.5 rounded-full bg-brand"
              animate={{ opacity: [0.25, 1, 0.25] }} transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.2 }} />
          ))}
        </span>
        <CircleTile className="w-14 h-14" />
      </div>
      {error ? (
        <>
          <p role="alert" className="text-sm text-error max-w-xs">{error}</p>
          <Button onClick={() => navigate(useAuthStore.getState().isAuthenticated ? '/' : '/auth', { replace: true })}>Back</Button>
        </>
      ) : (
        <>
          <p className="text-sm text-text-secondary">Setting up your wallet…</p>
        </>
      )}
      <ProtectedByCircle className="absolute left-0 right-0 bottom-[max(2rem,env(safe-area-inset-bottom))]" />
    </div>
  )
}

/**
 * Generate a stable UUID v5-like ID from a wallet address.
 * Same wallet address always produces the same UUID.
 * This lets wallet-only users have a consistent Supabase user ID across sessions.
 */
async function deriveWalletUserId(walletAddress: string): Promise<string> {
  const addr = walletAddress.toLowerCase().replace('0x', '')
  const encoder = new TextEncoder()
  const data = encoder.encode('meshport-wallet-user:' + addr)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  const hex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
  // Format as UUID v4 (random variant bits set)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '4' + hex.slice(13, 16),   // version 4
    (parseInt(hex[16], 16) & 0x3 | 0x8).toString(16) + hex.slice(17, 20), // variant
    hex.slice(20, 32),
  ].join('-')
}

/**
 * Builds the User patch to apply when a wallet being imported/re-entered
 * already has a registered MeshPort profile (see ClaimUsernamePage's
 * getUserByWalletAddress check). Lifted out to a pure, exported function
 * for the same reason mergeOnchainIntoRecords / dedupeAndSortActivityRecords
 * elsewhere in this app were: directly testable, no component mount needed.
 *
 * BUG FIX (2026-09-03): this used to only carry over id/username/
 * walletAddress from `existing`, silently dropping display_name and
 * avatar_url even though both are already present in the same query result.
 * A wallet
 * re-imported on a fresh device or after a reinstall would keep its correct
 * username but revert its profile picture and display name to blank/
 * default, even though the real values were one field away the whole time.
 */

export function mergeExistingWalletProfile(
  user: User | null,
  walletAddress: string,
  existing: { id: string; username: string | null; display_name: string | null; avatar_url: string | null },
): User | null {
  if (!user) return user
  return {
    ...user,
    id: existing.id,
    username: existing.username + '.arc',
    walletAddress,
    displayName: existing.display_name || user.displayName,
    avatar: existing.avatar_url || user.avatar,
  }
}

// ─── Login Page ────────────────────────────────────────────────────────────────
// After login, check if there's a pending navigation from PayPage
function getAndClearReturnTo(): string | null {
  try {
    const v = sessionStorage.getItem('meshport_return_to')
    if (v) sessionStorage.removeItem('meshport_return_to')
    return v
  } catch { return null }
}


// ─── Entry: the account type ────────────────────────────────────────────────
// One way in: Personal or Business, then Google. A new Google account claims a
// username; one with an account of that type goes straight in. A business
// account claims a store username (sharmachai.arc) and its merchant
// application is sent at the same time; both kinds are registered on-chain
// (MeshPortNames). An account's type is fixed, so signing in asks for it too
// and refuses the other type after Google (see src/lib/accountRules.ts).
function AccountKindPicker({ onChoose }: { onChoose: (k: AccountKind) => void }) {
  const option = (k: AccountKind, icon: React.ReactNode, title: string, text: string, tags: string[]) => (
    <button type="button" onClick={() => onChoose(k)}
      className="group w-full flex items-center gap-4 text-left p-4 rounded-3xl bg-surface border border-border shadow-elevation-1 active:scale-[0.98] transition-[transform,border-color] hover:border-brand">
      <span className="w-14 h-14 rounded-2xl bg-brand/15 text-brand-text flex items-center justify-center flex-shrink-0">{icon}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-[17px] font-bold text-text-primary">{title}</span>
        <span className="block text-[13px] leading-snug text-text-secondary mt-0.5">{text}</span>
        <span className="flex flex-wrap gap-1.5 mt-2">
          {tags.map(t => (
            <span key={t} className="text-[12px] font-semibold text-brand-text bg-brand/10 rounded-full px-2 py-0.5">{t}</span>
          ))}
        </span>
      </span>
      <span className="w-8 h-8 rounded-full bg-brand/10 text-brand-text flex items-center justify-center flex-shrink-0 transition-transform group-hover:translate-x-0.5">
        <ChevronRight className="w-4 h-4" />
      </span>
    </button>
  )
  const perk = (icon: React.ReactNode, text: string) => (
    <span className="flex items-center gap-1.5 text-[12px] font-medium text-text-secondary">
      <span className="text-brand-text">{icon}</span>{text}
    </span>
  )
  return (
    // Scrolls when it can't fit (iPhone SE 1st gen / small Androids with the
    // browser bars showing). Short screens also get tighter spacing.
    <div className="relative flex flex-col h-full overflow-y-auto overscroll-contain bg-bg px-6 pt-12 short:pt-6 pb-[max(var(--safe-bottom),1.5rem)]">
      {/* A soft brand glow behind the logo. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px]"
        style={{ background: 'radial-gradient(60% 55% at 50% 22%, rgb(var(--brand-rgb) / 0.16), transparent 70%)' }} />
      <div className="relative flex-1 flex flex-col max-w-sm mx-auto w-full" style={{ justifyContent: 'safe center' }}>
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="text-center">
          <MeshPortLogo className="w-20 h-20 mx-auto mb-5 short:w-16 short:h-16 short:mb-3 drop-shadow-sm" />
          <h1 className="text-[32px] leading-tight font-extrabold tracking-[-0.5px] text-text-primary">MeshPort</h1>
          <p className="text-[17px] font-semibold text-text-primary mt-2">Pay and get paid in USDC</p>
          <p className="text-sm text-text-secondary mt-1">Sign in with Google. No seed phrase to write down.</p>
          <div className="flex items-center justify-center gap-x-4 gap-y-1 flex-wrap mt-4">
            {perk(<ShieldCheck className="w-3.5 h-3.5" />, 'Your keys, secured by Circle')}
          </div>
        </motion.div>

        <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, delay: 0.08 }} className="mt-9 short:mt-6">
          <p className="text-xs font-bold uppercase tracking-[0.08em] text-text-secondary mb-3 px-1">Choose your account</p>
          <div className="space-y-3">
            {option('personal', <UserIcon className="w-7 h-7" />, 'Personal', 'For you and your friends', ['Pay', 'Receive', 'Swap'])}
            {option('business', <Store className="w-7 h-7" />, 'Business', 'Everything in Personal, plus get paid by customers', ['Get paid', 'Staff', 'Reports'])}
          </div>
          <p className="text-xs text-text-secondary text-center mt-4">New? Pick a type to sign up.<br />Have an account? Pick its type to sign in.</p>
        </motion.div>
      </div>
      <div className="relative flex items-center justify-center gap-2 pt-6">
        <span className="w-2 h-2 rounded-full bg-success flex-shrink-0" />
        <span className="text-xs text-text-secondary">Built on Arc Testnet</span>
      </div>
    </div>
  )
}

export function LoginPage() {
  const navigate = useNavigate()
  const [agreed, setAgreed] = useState(false)
  // First screen: Create account or Log in, and Personal or Business.
  const [kind, setKind] = useState<AccountKind | null>(() => getChosenKind())
  const [choosing, setChoosing] = useState(() => getChosenKind() === null)
  // Always 'create': a new Google account makes its account; an existing one goes in.
  const choose = (k: AccountKind) => { setAuthIntent('create', k); setKind(k); setChoosing(false) }

  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  const canConnect = isCircleConfigured()
  // Get Google sign-in ready while this screen is open, so the tap only leaves.
  useEffect(() => {
    if (!canConnect) return
    void import('@/wallet/circle').then(m => m.prepareGoogleLogin()).catch(() => {})
  }, [canConnect])
  // Back from Google without picking an account: the browser shows this page
  // as it was left, still saying "Opening Google…". Make the button usable again.
  const leftAt = useRef(0)
  useEffect(() => {
    const reset = () => { setConnecting(false); void import('@/wallet/circle').then(m => m.prepareGoogleLogin()).catch(() => {}) }
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) reset() }
    const onVisible = () => { if (document.visibilityState === 'visible' && leftAt.current && Date.now() - leftAt.current > 1500) reset() }
    window.addEventListener('pageshow', onShow)
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.removeEventListener('pageshow', onShow); document.removeEventListener('visibilitychange', onVisible) }
  }, [])
  const connect = async () => {
    if (!agreed || connecting) return
    leftAt.current = Date.now()
    setConnecting(true); setConnectError(null)
    try {
      await continueWithGoogle() // the page goes to Google; GoogleReturnPage takes over
    } catch (e) {
      setConnectError(e instanceof Error && e.message ? e.message : 'Couldn’t start Google sign-in - try again.')
      setConnecting(false)
    }
  }

  if (choosing || !kind) return <AccountKindPicker onChoose={choose} />
  const isBiz = kind === 'business'


  return (
    <div className="flex flex-col h-full overflow-y-auto overscroll-contain bg-bg px-6 pt-16 short:pt-8 pb-8">
      {/* Scrolls when it can't fit (small phone + large text): Create / Import sat
          below the bottom edge with nothing to scroll (29 Nov agent test). "safe
          center" keeps the top reachable when it overflows. */}
      <div className="flex-1 flex flex-col items-center" style={{ justifyContent: 'safe center' }}>
        <div className="text-center mb-8">
          <MeshPortLogo className="w-16 h-16 mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-text-primary">
            Welcome to MeshPort
          </h1>
          <p className="text-text-secondary mt-2">
            Continue with Google. New here? You’ll pick your {isBiz ? 'store ' : ''}username next.
          </p>
          <div className="mt-5 w-full max-w-sm flex items-center gap-3 p-3 rounded-2xl bg-surface border border-border text-left">
            <span className="w-10 h-10 rounded-xl bg-brand/15 text-brand-text flex items-center justify-center flex-shrink-0">
              {isBiz ? <Store className="w-5 h-5" /> : <UserIcon className="w-5 h-5" />}
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-bold text-text-primary">{isBiz ? 'Business account' : 'Personal account'}</span>
              <span className="block text-xs text-text-secondary">{isBiz ? 'Accept payments from customers' : 'Send, receive and swap USDC'}</span>
            </span>
            <button type="button" onClick={() => { setAuthIntent('create', null); setKind(null); setChoosing(true) }}
              className="min-h-[40px] px-4 rounded-xl border border-brand text-brand-text text-sm font-bold active:scale-[0.97] transition-transform">
              Change
            </button>
          </div>
        </div>

        {/* Terms & Privacy - must be explicitly checked before any sign-up
            action is available. Previously this was just a passive line of
            text at the bottom ("By continuing you agree to...") with no
            actual consent mechanism - nothing required the person to read
            or acknowledge it, and it wasn't even a link. This makes
            agreement an explicit, required step instead. */}
        <motion.button
          type="button"
          onClick={() => setAgreed(a => !a)}
          className="w-full flex items-start gap-3 mb-5 text-left"
        >
          <span
            className="w-5 h-5 rounded-md flex items-center justify-center flex-shrink-0 mt-0.5 transition-colors"
            style={{
              // --brand-text is the brand colour tuned for each theme (the
              // plain brand green was dim on black), and the empty box uses
              // the muted text colour - the card border was near invisible.
              background: agreed ? 'var(--brand-text)' : 'transparent',
              border: agreed ? 'none' : '2px solid rgb(var(--text-muted-rgb))',
            }}
          >
            {agreed && (
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            )}
          </span>
          <span className="text-xs text-text-secondary leading-relaxed">
            I agree to MeshPort's{' '}
            <span
              className="text-link underline"
              onClick={e => { e.stopPropagation(); navigate('/legal') }}
            >
              Terms of Service &amp; Privacy Policy
            </span>
          </span>
        </motion.button>

        <div className="w-full space-y-3">
          {/* Google sign-in → a Circle wallet (user-controlled, 2-of-2 MPC). */}
          <Button fullWidth disabled={!agreed || connecting || !canConnect} onClick={connect}>
            {connecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <GoogleMark />}
            {connecting ? 'Opening Google…' : 'Continue with Google'}
          </Button>
          <p className="text-xs text-text-secondary text-center leading-relaxed">
            Your wallet is made for you by Circle and opens with your Google account. Its key is split between your device and Circle - MeshPort never holds it.
          </p>
          {!canConnect && (
            <p role="alert" className="text-xs text-error text-center">Google sign-in isn’t set up on this site yet.</p>
          )}
          {connectError && <p role="alert" className="text-xs text-error text-center">{connectError}</p>}
          <div className="flex items-center justify-center gap-2 pt-2">
            <motion.span
              animate={{ scale: [1, 1.5, 1], opacity: [1, 0.5, 1] }}
              transition={{ duration: 1.1, repeat: Infinity }}
              className="w-2 h-2 rounded-full bg-success flex-shrink-0"
            />
            <span className="text-xs text-text-secondary">Built On Arc Testnet</span>
          </div>
        </div>
      </div>
      {/* At the very bottom, like a wallet provider's own footer. */}
      <ProtectedByCircle className="pt-6" />
    </div>
  )
}

// Same list as the merchant application, so it can be prefilled from here.

export function ClaimUsernamePage() {
  const navigate = useNavigate()
  const setUsername = useAuthStore(s => s.setUsername)
  const setUser = useAuthStore(s => s.setUser)
  const user = useAuthStore(s => s.user)
  const walletAddress = useAuthStore(s => s.walletAddress)
  const signer = useAuthStore(s => s.signer)
  const username = useAuthStore(s => s.username)
  const { showToastMessage } = useUIStore()
  const [handle, setHandle] = useState('')
  // Business sign-up: the username is the store's handle (sharmachai.arc),
  // plus a store name customers see.
  const signupKind = getSignupKind() ?? 'personal'
  const isBusiness = signupKind === 'business'
  const [status, setStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle')
  const [statusMsg, setStatusMsg] = useState('')
  const [loading, setLoading] = useState(false)
  const [checking, setChecking] = useState(true)
  const [blocked, setBlocked] = useState<Exclude<AccessDecision, { kind: 'allow' }> | null>(null)
  const logout = useAuthStore(s => s.logout)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Focused without scrolling (the page is still sliding in - see useAutoFocus).
  const handleRef = useRef<HTMLInputElement>(null)
  useAutoFocus(handleRef, !checking)

  // Into the account this wallet already has. Restores the REAL id with the
  // username (user.id is still the temporary usr_<timestamp> placeholder
  // here) and the display name and picture, so every later query uses the
  // right account (see mergeExistingWalletProfile).
  const enterExisting = (existing: NonNullable<Awaited<ReturnType<typeof getUserByWalletAddress>>>) => {
    if (!walletAddress || !existing.username) return
    setUser(mergeExistingWalletProfile(user, walletAddress, existing))
    setUsername(existing.username)
    // Chats ready as Home opens (the session was linked during the passcode
    // step - lib/warmSignIn).
    void import('@/lib/supabase').then(m => m.fetchConversations(existing.id)).catch(() => {})
    // Its own type (a business opens the business app), set before Home.
    const found = foundAccountOf(existing)
    if (found !== 'none') primeAccountKind(found)
    clearAuthIntent()
    navigate(getAndClearReturnTo() || '/', { replace: true })
  }

  // ── Check if wallet already has a registered profile ──────────────────────
  useEffect(() => {
    if (username) { navigate('/', { replace: true }); return }
    if (!walletAddress) { setChecking(false); return }
    getUserByWalletAddress(walletAddress, { fresh: true }).then(existing => {
      // An account's type is fixed: a business account never signs in as
      // personal (or the other way), and Sign in never makes a new account.
      const decision = decideSignIn(getChosenKind(), foundAccountOf(existing))
      if (decision.kind === 'allow' && existing?.username) enterExisting(existing)
      else {
        if (decision.kind !== 'allow') setBlocked(decision)
        setChecking(false)
      }
    }).catch(() => setChecking(false))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately re-runs only on the listed values
  }, [walletAddress])

  // While checking whether this wallet already has a username, show a
  // real loading state instead of nothing. Returning null here used to be
  // fine for the fast path (an existing profile redirects away almost
  // instantly), but it's also the path a BRAND-NEW wallet takes - no
  // existing profile means this same blank screen sits through the full
  // getUserByWalletAddress round trip before the claim form ever appears,
  // which is exactly what reads as "the claim page shows up late" right
  // after creating a wallet.
  if (checking) return <LoadingDots />

  if (blocked) {
    // Back to the first screen, signed out (the Google sign-in is forgotten).
    const startOver = (mode: AuthMode) => { logout(); setAuthIntent(mode, null); navigate('/auth', { replace: true }) }
    const onContinue = async () => {
      if (blocked.kind === 'no_account') {
        // Create the account with the wallet already open here.
        setAuthIntent('create', getChosenKind() ?? 'personal'); setBlocked(null)
      } else if (blocked.kind === 'already_exists' && walletAddress) {
        setAuthIntent('login', blocked.existing)
        const existing = await getUserByWalletAddress(walletAddress, { fresh: true }).catch(() => null)
        if (existing?.username) enterExisting(existing)
      }
    }
    return (
      <AccountRuleNotice decision={blocked} via="google"
        onContinue={() => void onContinue()} onBack={() => startOver('create')} />
    )
  }

  // ── Route guard ────────────────────────────────────────────────────────────
  if (username) return <Navigate to="/" replace />

  const handleChange = (value: string) => {
    const cleaned = value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 20)
    setHandle(cleaned); setStatus('idle'); setStatusMsg('')
    if (!cleaned) return
    if (cleaned.length < 3) { setStatus('invalid'); setStatusMsg('Minimum 3 characters'); return }
    if (debounceRef.current) clearTimeout(debounceRef.current)
    setStatus('checking')
    debounceRef.current = setTimeout(async () => {
      const taken = await isUsernameTakenDb(cleaned)
      if (taken) { setStatus('taken'); setStatusMsg(cleaned + '.arc is already taken') }
      else { setStatus('available'); setStatusMsg(cleaned + '.arc is available') }
    }, 500)
  }

  const handleClaim = async () => {
    if (status !== 'available' || !walletAddress || !handle) return
    setLoading(true)

    // Final availability check against Supabase
    const taken = await isUsernameTakenDb(handle)
    if (taken) { setStatus('taken'); setStatusMsg(handle + '.arc was just taken'); setLoading(false); return }

    // The database only lets this session create an account for a wallet it
    // proved it holds (prove-wallet, 5 Dec 2026): the wallet signs a short
    // message naming this session - no key or passcode leaves the wallet.
    if (!signer || signer.address.toLowerCase() !== walletAddress.toLowerCase()) {
      showToastMessage('Unlock your wallet and try again', 'error'); setLoading(false); return
    }
    const proofErr = await proveWalletOwnership(signer)
    if (proofErr) { showToastMessage(proofErr, 'error'); setLoading(false); return }

    // Wallet-only users get a stable UUID derived from their wallet address
    // (the users_insert rule checks it: public.wallet_user_id).
    const stableId = user?.id && !user.id.startsWith('usr_')
      ? user.id
      : await deriveWalletUserId(walletAddress)

    const { error } = await upsertUserProfile({
      id: stableId,
      email: user?.email || '',
      username: handle,
      displayName: user?.displayName || handle,
      walletAddress,
      loginType: 'wallet',
    })

    if (error) {
      console.error('[Claim] Supabase save error:', error)
      showToastMessage(/already has a MeshPort account/i.test(String(error))
        ? 'This Google account already has a MeshPort account. Go back and continue with Google again to open it.'
        : 'Error saving username: ' + error, 'error')
      setLoading(false)
      return
    }


    // Update local state - use the stable ID so it's consistent on future logins
    if (user?.id.startsWith('usr_')) {
      setUser({ ...user, id: stableId, username: handle + '.arc', walletAddress })
    } else if (user) {
      setUser({ ...user, username: handle + '.arc', walletAddress })
    }
    // Business: mark the new account as a business (only allowed right after
    // sign-up; the database refuses merchant applications from personal
    // accounts). The business can use the app at once; Home then asks it to
    // complete the application (reason) for MeshPort's review.
    if (isBusiness) {
      try {
        const { data: isBiz } = await supabase.rpc('start_business_account')
        if (!isBiz) throw new Error('Could not set up the business account')
      } catch (e) {
        console.warn('[Claim] business account:', e instanceof Error ? e.message : e)
      }
    }

    // Register the name on Arc (signed by this wallet, gas paid by MeshPort)
    // in the background. Sign-up used to wait here for the on-chain receipt -
    // up to 35s on the claim screen before the app opened. A failure is
    // retried by the server (name-register sync) and from Home.
    void registerNameOnchain({ walletAddress, name: handle, kind: signupKind, displayName: '' })
      .then(r => { if (r.status === 'registered') showToastMessage(`${handle}.arc is registered on Arc`, 'success') })
      .catch(() => {})
    clearAuthIntent()
    // Home opens as the type just made (a load started before the account
    // was a business can no longer answer "personal").
    primeAccountKind(signupKind)

    setUsername(handle)
    setLoading(false)
    showToastMessage(`${handle}.arc is yours!`, 'success')
    // replace: true removes /auth/claim-username from history - back button skips it
    navigate(getAndClearReturnTo() || '/', { replace: true })
  }

  const statusColors = { idle: '', checking: 'text-text-secondary', available: 'text-success', taken: 'text-danger', invalid: 'text-warning' }
  const icons = { idle: null, checking: <Loader2 className="w-4 h-4 animate-spin text-text-secondary" />, available: <CheckCircle className="w-4 h-4 text-success" />, taken: <XCircle className="w-4 h-4 text-danger" />, invalid: <AlertCircle className="w-4 h-4 text-warning" /> }

  return (
    // Scrolls: with the phone keyboard up, the Claim button sits below the
    // keys - it must be reachable without closing the keyboard first.
    <div className="h-full overflow-y-auto bg-bg">
    <div className="min-h-full flex flex-col px-6 py-12">
      <div className="flex-1 flex flex-col justify-center space-y-8 max-w-sm mx-auto w-full">
        <div className="text-center">
          <div className="w-16 h-16 bg-brand/20 rounded-3xl flex items-center justify-center mx-auto mb-4">
            <AtSign className="w-8 h-8 text-brand-text" />
          </div>
          <h2 className="text-2xl font-bold text-text-primary">{isBusiness ? 'Claim your business username' : 'Claim Your Username'}</h2>
          <p className="text-text-secondary mt-2">{isBusiness ? 'Your business on MeshPort. Add your shops after approval.' : 'Your permanent MeshPort identity'}</p>
          {!walletAddress && (
            <div className="mt-3 p-3 bg-danger/10 border border-danger/30 rounded-2xl flex items-start gap-2 text-left">
              <AlertTriangle className="w-4 h-4 text-danger flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm text-danger">No wallet found. Please sign in first.</p>
                <button onClick={() => navigate('/auth', { replace: true })} className="text-xs text-brand-text mt-1 underline">Sign in →</button>
              </div>
            </div>
          )}
        </div>
        <div className="space-y-4">
          {isBusiness && (
            <label htmlFor="store-handle" className="block text-sm font-semibold text-text-primary">Business username</label>
          )}
          <div>
            <div className="flex items-center bg-surface border border-card-border rounded-2xl focus-within:border-brand transition-colors">
              <input id="store-handle" ref={handleRef} value={handle} onChange={e => handleChange(e.target.value)}
                placeholder="yourname" maxLength={20}
                className="flex-1 bg-transparent pl-4 pr-2 py-3.5 text-text-primary placeholder-gray-600 focus:outline-none text-base"
                autoCapitalize="none" autoCorrect="off" />
              <span className="text-text-secondary font-semibold pr-2">.arc</span>
              <div className="pr-3 w-8 flex justify-center">{icons[status]}</div>
            </div>
            {/* Fixed-height line: a message appearing / changing as you type
                never moves the page. */}
            <div className="h-5 mt-2">
              <AnimatePresence mode="popLayout" initial={false}>
                {statusMsg && (
                  <motion.p key={statusMsg} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                    className={`text-sm text-center font-medium ${statusColors[status]}`}>{statusMsg}</motion.p>
                )}
              </AnimatePresence>
            </div>
          </div>
          <div className="text-xs text-text-muted space-y-1 px-1">
            <p>• 3–20 characters</p><p>• Letters a-z, numbers 0-9, underscore _</p><p>• Cannot be changed later · registered on Arc, free</p>
          </div>
          <Button fullWidth loading={loading} disabled={status !== 'available' || !walletAddress} onClick={handleClaim}>
            {loading ? 'Saving...' : status === 'available' ? `Claim ${handle}.arc` : isBusiness ? 'Claim business username' : 'Claim Username'}
          </Button>
        </div>
      </div>
    </div>
    </div>
  )
}

