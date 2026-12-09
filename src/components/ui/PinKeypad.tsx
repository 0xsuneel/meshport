// PinKeypad - circular numeric keypad with dot progress indicator.
// Auto-calls onComplete when all digits are entered.
//
// Also the single integration point for transaction-approval biometric
// unlock - 9 pages across the app (Send, Swap, Multichain Send/Claim,
// Chat, Contacts, Bulk Payout, Profile) already share this one component,
// so wiring biometric in here covers all of them at once rather than
// repeating the same logic 9 times. On a successful OS biometric check,
// this calls onChange with the real decrypted passcode, which every
// caller already treats identically to the user having typed it manually
// - no caller-side changes needed, they already verify whatever value
// arrives against the stored passcode hash.
//
// onComplete's second argument, viaBiometric, tells the caller WHICH of
// those two paths just happened, so callers that show something
// biometric-specific after success (PaySendPage/ChatPage's paid-flash icon)
// know whether to. tryBiometric() records this in a ref (not state - it
// has to be readable synchronously the instant the pin fills, with zero
// risk of a stale render) the moment the OS check succeeds, right before
// onChange(pc); handleKey's manual path clears that ref back to false on
// every ordinary keypress/delete, so a manual entry can never be
// misreported as biometric even if a biometric attempt was made earlier
// in the same session on this same keypad instance.
import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { Fingerprint, ScanFace } from 'lucide-react'
import { useAuthStore } from '@/store'
import { hasBiometricRegistered, unlockWithBiometric, biometricLabel, isBiometricSupported, shouldAutoPromptBiometric } from '@/lib/biometric'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { hapticError } from '@/lib/feedback'
import { BiometricFirst, BIOMETRIC_DONE_MS } from './BiometricFirst'
import type { BiometricVerb } from '@/lib/biometricWording'

interface PinKeypadProps {
  value: string
  onChange: (val: string) => void
  length?: number
  error?: boolean
  shake?: boolean
  onComplete?: (pin: string, viaBiometric?: boolean) => void
  accentFrom?: string
  // Revived - previously declared but never actually wired to anything
  // (see git history / the file this replaced). Both now optional and
  // both default to the real, live check below if omitted, so existing
  // callers that don't pass these get real biometric support for free;
  // a caller can still pass biometricAvailable={false} to explicitly
  // suppress it for a specific screen if that's ever needed.
  onBiometric?: () => void
  biometricAvailable?: boolean
  /** Open the fingerprint / Face ID prompt by itself when the pad appears
   *  (default on). Off where the pad isn't asking for the current passcode,
   *  e.g. choosing a new one. */
  autoBiometric?: boolean
  /** A screen that runs its own biometric flow (the lock screen: prompt after
   *  the splash, lockout reset) shows the grid's fingerprint key with this
   *  instead: `show` = the key is there, `onTry` runs on tap, `trying` pulses
   *  it. The pad's own biometric (probe, auto prompt, fingerprint-first view)
   *  is then off. Omitted everywhere else - nothing changes there. */
  biometricKey?: { show: boolean; onTry: () => void; trying?: boolean }
  /** What the fingerprint view says: "Pay with Face ID", "Confirm with
   *  fingerprint"... (default Confirm). */
  bioVerb?: BiometricVerb
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del']

export function PinKeypad({
  value,
  onChange,
  length = 6,
  error,
  shake,
  onComplete,
  accentFrom = 'var(--brand)',
  onBiometric,
  biometricAvailable,
  autoBiometric = true,
  biometricKey,
  bioVerb = 'Confirm',
}: PinKeypadProps) {
  // Wrong PIN: two short knocks along with the shake / red dots.
  useEffect(() => { if (shake || error) hapticError() }, [shake, error])
  // Every approval in the app (Pay, Swap, transfers, P2P, rewards, business)
  // opens this pad: wake the Circle wallet's signing path now, so the
  // signature after the passcode doesn't start cold. Nothing is signed.
  useEffect(() => {
    if (useAuthStore.getState().walletSource !== 'circle') return
    void import('@/wallet/circle').then(m => m.warmCircleSigning()).catch(() => {})
  }, [])
  const completedRef = useRef(false)
  const viaBiometricRef = useRef(false)
  const [biometricTrying, setBiometricTrying] = useState(false)
  // Accepted scan: the tick shows, then the passcode is filled in.
  const [bioDone, setBioDone] = useState(false)
  // Desktop users type on a physical keyboard - the tap-grid below is a
  // mobile-only affordance. Same value/onChange/onComplete contract either
  // way, so every caller of this component needs zero changes.
  const isDesktop = useMediaQuery('(min-width: 980px)')
  // Short phones (SE, small Androids with browser bars): shorter keys and a
  // tighter gap under the dots, so the whole pad fits with its page.
  const short = useMediaQuery('(max-height: 700px)')
  const keyH = short ? 48 : 56
  const walletAddress = useAuthStore(s => s.walletAddress)
  const biometricEnabled = useAuthStore(s => s.biometricEnabled)
  const storedPasscodeHash = useAuthStore(s => s.passcode)
  const label = biometricLabel()
  const Icon = label === 'Face ID' ? ScanFace : Fingerprint

  // The doc comment above promised callers "the real, live check" by
  // default, but nothing here ever actually called it - biometricAvailable
  // being merely !== false meant the key rendered whenever a credential had
  // ever been registered, with zero regard for whether this device/browser
  // can currently do a platform biometric check at all. On platforms where
  // that capability is flaky (iOS Safari inside an installed/home-screen
  // PWA vs. a regular Safari tab, or a desktop machine with no Windows
  // Hello/Touch ID configured), that showed a key that reliably went
  // nowhere: verifyBiometricAndGetPasscode's failure is silent by design
  // (see its own comment - cancelling is normal), so the only visible
  // symptom was "biometric doesn't work here," with no error to explain
  // why. Checked live, same as EnableBiometricPage already does.
  // null until the live probe answers: the key shows meanwhile (as before),
  // but the automatic prompt below waits for a real yes.
  const [liveSupported, setLiveSupported] = useState<boolean | null>(null)
  const ownBiometric = !biometricKey
  useEffect(() => {
    if (biometricAvailable === false || !ownBiometric) return // caller already opted out (or runs its own) - no need to probe
    let cancelled = false
    isBiometricSupported().then(ok => { if (!cancelled) setLiveSupported(ok) })
    return () => { cancelled = true }
  }, [biometricAvailable, ownBiometric])

  const biometricReady =
    ownBiometric &&
    biometricAvailable !== false &&
    biometricEnabled &&
    !!walletAddress &&
    hasBiometricRegistered(walletAddress)
  const canUseBiometric = biometricKey ? biometricKey.show : biometricReady && liveSupported !== false

  // Biometric on (phone) → fingerprint / Face ID first. A cancelled or failed
  // scan stays here ("Pay with fingerprint" to try again); the number pad
  // appears on "Use passcode", or after a wrong passcode. After several
  // unconfirmed prompts in a row it starts on the pad (key still there).
  const [mode, setMode] = useState<'bio' | 'pin'>(() =>
    autoBiometric && biometricReady && !isDesktop && shouldAutoPromptBiometric(walletAddress) ? 'bio' : 'pin')
  // The prompt is about to open by itself (below): show "Waiting for…" from
  // the first frame instead of "Tap to use…" flipping as the sheet appears.
  const [autoPending, setAutoPending] = useState(() => mode === 'bio' && typeof document !== 'undefined' && document.visibilityState === 'visible')
  useEffect(() => { if (liveSupported === false) { setMode('pin'); setAutoPending(false) } }, [liveSupported])
  // A wrong passcode (e.g. a stale one from biometrics) → let them type.
  useEffect(() => { if (error || shake) { setMode('pin'); setBiometricTrying(false); setAutoPending(false); setBioDone(false) } }, [error, shake])
  // A screen that clears a fingerprint-filled passcode (without an error)
  // gets the fingerprint button back.
  useEffect(() => { if (!value && viaBiometricRef.current) setBiometricTrying(false) }, [value])

  // The open OS prompt, so "Use passcode" (or the pad closing) can close it
  // - a payment never waits on a prompt the person has walked away from.
  const promptRef = useRef<AbortController | null>(null)
  const closePrompt = () => { promptRef.current?.abort(); promptRef.current = null }
  useEffect(() => closePrompt, [])

  const tryBiometric = async () => {
    if (!walletAddress || biometricTrying) return
    setBiometricTrying(true)
    setAutoPending(false)
    closePrompt()
    const ctrl = new AbortController()
    promptRef.current = ctrl
    const r = await unlockWithBiometric(walletAddress, storedPasscodeHash ?? undefined, ctrl.signal)
    if (promptRef.current === ctrl) promptRef.current = null
    // Closed by "Use passcode" / typing meanwhile: never fill over that.
    if (ctrl.signal.aborted || (!r.ok && r.reason === 'cancelled' && valueRef.current.length > 0)) { setBiometricTrying(false); return }
    // Accepted: stay on "Waiting for…" while the sheet closes - switching
    // back to "Tap to use…" for that moment read like the scan had failed.
    if (!r.ok) {
      setBiometricTrying(false)
      // The record can't work any more (it was removed): straight to the pad.
      if (r.reason === 'invalidated' || r.reason === 'not-registered') setMode('pin')
      // Otherwise a cancelled/failed check shows no error - cancelling is a
      // normal choice. The fingerprint view stays, with its button to try
      // again and "Use passcode"; from the number pad, the pad just stays.
      return
    }
    viaBiometricRef.current = true
    onBiometric?.() // optional notification hook for a caller that wants one
    // The fingerprint view: show the tick first, then go on (9 Dec).
    if (mode === 'bio' && !isDesktop) {
      setBioDone(true)
      await new Promise(res => setTimeout(res, BIOMETRIC_DONE_MS))
    }
    onChange(r.passcode)
  }

  // Biometric enabled → the fingerprint / Face ID prompt opens by itself as
  // soon as the pad appears (unlock and every transaction approval). If the
  // scan fails or is cancelled - or the browser refuses a prompt nobody
  // tapped for (iOS Safari can) - nothing else happens: the PIN pad is
  // already on screen and the fingerprint key stays there to try again.
  // Once per pad, never after the person has started typing, and only while
  // the page is actually visible.
  const autoTriedRef = useRef(false)
  const valueRef = useRef(value)
  valueRef.current = value
  const tryBiometricRef = useRef(tryBiometric)
  tryBiometricRef.current = tryBiometric
  // Don't wait for the capability probe: the prompt opens at once, and if
  // the device can't do it the call just fails into the passcode pad.
  // Not after several unconfirmed prompts in a row (shouldAutoPromptBiometric).
  const canAuto = autoBiometric && biometricReady && liveSupported !== false && !!walletAddress && shouldAutoPromptBiometric(walletAddress)
  useEffect(() => {
    if (!canAuto) { setAutoPending(false); return }
    let timer: ReturnType<typeof setTimeout> | undefined
    const run = () => {
      if (autoTriedRef.current || valueRef.current.length > 0) { setAutoPending(false); return }
      autoTriedRef.current = true
      tryBiometricRef.current()
    }
    // Straight away: the fingerprint view is what's on screen meanwhile.
    const schedule = () => { timer = setTimeout(run, 0) }
    const onVisible = () => { if (document.visibilityState === 'visible') { document.removeEventListener('visibilitychange', onVisible); schedule() } }
    if (document.visibilityState === 'visible') schedule()
    else document.addEventListener('visibilitychange', onVisible)
    return () => { if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [canAuto])

  // The fingerprint key: the pad's own check, or the screen's (biometricKey).
  const onBiometricKey = biometricKey ? biometricKey.onTry : tryBiometric
  const keyTrying = biometricKey ? !!biometricKey.trying : biometricTrying

  const handleKey = (key: string) => {
    if (key === '') return
    // Any ordinary manual keypress means whatever's being entered now is
    // manual, even if a biometric attempt happened earlier in this same
    // keypad's lifetime (e.g. user cancelled biometric, then typed).
    viaBiometricRef.current = false
    closePrompt()
    if (key === 'del') {
      completedRef.current = false
      onChange(value.slice(0, -1))
      return
    }
    if (value.length < length) {
      onChange(value + key)
    }
  }

  // Auto-fire onComplete when pin reaches full length
  useEffect(() => {
    if (value.length === length && !completedRef.current && onComplete) {
      completedRef.current = true
      const viaBiometric = viaBiometricRef.current
      // Fire right after the frame that paints the last dot filled (two
      // rAFs ≈ one paint) instead of a fixed 200ms - that delay sat on the
      // critical path of every Chat Pay / passcode confirm.
      requestAnimationFrame(() => requestAnimationFrame(() => onComplete(value, viaBiometric)))
    }
    if (value.length < length) {
      completedRef.current = false
    }
  }, [value, length, onComplete])

  if (mode === 'bio' && !isDesktop) {
    return (
      <div className="w-full">
        {/* Same height as dots (46) + number pad (4×56 + 3×10) */}
        <BiometricFirst Icon={Icon} label={label} verb={bioVerb} trying={biometricTrying || autoPending} done={bioDone} onTry={tryBiometric}
          onUsePasscode={() => { closePrompt(); setAutoPending(false); setMode('pin') }} height={short ? 254 : 300} />
      </div>
    )
  }

  return (
    <div className="w-full">
      {/* Dot progress indicators */}
      <motion.div
        // 15px dots (14 → 18 → 16 → 15, 17 Nov) in a 16px row (h-4), so nothing below moves.
        className={`flex items-center justify-center gap-3.5 h-4 ${short ? 'mb-4' : 'mb-7'}`}
        animate={shake ? { x: [0, -8, 8, -8, 8, 0] } : { x: 0 }}
        transition={{ duration: 0.4 }}
      >
        {Array.from({ length }).map((_, i) => {
          const filled = i < value.length
          return (
            <div
              key={i}
              className="rounded-full transition duration-150"
              style={{
                width: '15px',
                height: '15px',
                background: filled
                  ? error
                    ? 'var(--danger)'
                    : accentFrom
                  : 'transparent',
                border: filled ? 'none' : '1.75px solid var(--border)',
              }}
            />
          )
        })}
      </motion.div>

      {isDesktop ? (
        /* Desktop - a real keyboard already exists, so no on-screen grid.
           Same onChange(val)/onComplete contract as the mobile branch: this
           just sanitizes typed input to digits and caps it at `length`. */
        <div className="flex items-center gap-3 max-w-[320px] mx-auto">
          <input
            type="password"
            inputMode="numeric"
            autoFocus
            value={value}
            onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, length))}
            style={{
              flex: 1, height: 52, borderRadius: 14, padding: '0 16px',
              background: 'var(--surface)', border: `1px solid ${error ? 'var(--danger)' : 'var(--border)'}`,
              color: 'var(--text-primary)', fontSize: 20, letterSpacing: '6px', textAlign: 'center',
              outline: 'none',
            }}
            aria-label="Passcode"
          />
          {canUseBiometric && (
            <button
              onClick={onBiometricKey}
              disabled={keyTrying}
              className="flex items-center justify-center mp-key"
              style={{ width: 52, height: 52, borderRadius: 14, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--brand-text)', flexShrink: 0 }}
              aria-label={`Use ${label}`}
            >
              <motion.div
                animate={keyTrying ? { scale: [1, 1.18, 1], opacity: [1, 0.55, 1] } : { scale: 1, opacity: 1 }}
                transition={keyTrying ? { duration: 1.1, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.15 }}
              >
                <Icon className="w-5 h-5" />
              </motion.div>
            </button>
          )}
        </div>
      ) : (
      <>
      {/* Keypad - wide rounded-rectangle keys that fill their full grid cell
          (no dead space around a small circle), matching the design
          reference and the same change made to AmountKeypad. Biometric key
          (when available) fills the grid's empty bottom-left cell instead
          of sitting in a separate button above - tap it to try again after
          the automatic prompt was cancelled or failed. */}
      <div className={`grid grid-cols-3 ${short ? 'gap-2' : 'gap-2.5'} max-w-[320px] mx-auto`}>
        {KEYS.map((key, i) => {
          if (key === '') {
            if (!canUseBiometric) return <div key={i} style={{ height: keyH }} />
            return (
              <button
                key={i}
                onClick={onBiometricKey}
                disabled={keyTrying}
                className="w-full flex items-center justify-center mp-key"
                style={{ height: keyH, borderRadius: 14, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--brand-text)' }}
                aria-label={`Use ${label}`}
              >
                <motion.div
                  animate={keyTrying ? { scale: [1, 1.18, 1], opacity: [1, 0.55, 1] } : { scale: 1, opacity: 1 }}
                  transition={keyTrying ? { duration: 1.1, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.15 }}
                >
                  <Icon className="w-6 h-6" />
                </motion.div>
              </button>
            )
          }
          if (key === 'del') {
            return (
              <button
                key={i}
                onClick={() => handleKey('del')}
                className="w-full flex items-center justify-center mp-key"
                style={{ height: keyH, borderRadius: 14, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text-secondary)' }}
                aria-label="Delete"
              >
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 4H8l-7 8 7 8h13a2 2 0 002-2V6a2 2 0 00-2-2z" />
                  <line x1="18" y1="9" x2="12" y2="15" />
                  <line x1="12" y1="9" x2="18" y2="15" />
                </svg>
              </button>
            )
          }
          return (
            <button
              key={i}
              onClick={() => handleKey(key)}
              className="w-full flex items-center justify-center text-2xl font-semibold text-text-primary mp-key"
              style={{ height: keyH, borderRadius: 14, background: 'var(--surface)', border: '1px solid var(--border)' }}
            >
              {key}
            </button>
          )
        })}
      </div>
      </>
      )}
    </div>
  )
}
