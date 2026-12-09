import type { ComponentType } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { biometricAction, biometricWaiting, type BiometricVerb } from '@/lib/biometricWording'

// What a passcode screen shows first when fingerprint / Face ID is turned
// on: one large biometric button (the OS prompt opens by itself on top of
// it) and a way to type the passcode instead. If the prompt is cancelled it
// stays here: tap the button ("Unlock with Face ID" / "Pay with
// fingerprint") to try again, or "Use passcode". Used by PinKeypad (every
// approval) and the lock screen.
// `height` matches the number pad it stands in for, so switching to the pad
// never resizes the sheet.
//
// Look (9 Dec): a solid disc in --brand-text, the brand colour tuned per
// theme (the plain #12665F disc was dim on black), two rings that ripple out while the
// prompt is open so it reads as "listening", and "Use passcode" as a quiet
// text button - the big outlined box competed with the main action.
/** How long the tick shows before the screen moves on. */
export const BIOMETRIC_DONE_MS = 550

export function BiometricFirst({ Icon, label, verb, trying, onTry, onUsePasscode, height, status, done = false }: {
  Icon: ComponentType<{ className?: string }>
  label: string
  verb: BiometricVerb
  trying: boolean
  onTry: () => void
  onUsePasscode: () => void
  height: number
  /** Shown instead of "Waiting for Face ID…" while busy after it (the lock screen opening the wallet). */
  status?: string
  /** The scan was accepted: the icon turns into a tick (BIOMETRIC_DONE_MS). */
  done?: boolean
}) {
  const action = biometricAction(verb, label)
  const reduce = useReducedMotion()
  // Short phones: the pay sheet's pad is 254px tall - a smaller disc fits it.
  const small = height < 290
  const line = status ?? (done ? 'Verified' : trying ? biometricWaiting(label) : action)
  const busy = trying || done
  return (
    <div style={{ height, width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
      <div className="relative flex items-center justify-center" style={{ width: small ? 124 : 148, height: small ? 124 : 148 }}>
        {/* Ripples while the prompt is open; one still ring otherwise. */}
        {/* Accepted: one ring bursts out behind the tick. */}
        {done && !reduce && (
          <motion.span key="burst" aria-hidden className="absolute rounded-full"
            style={{ inset: small ? 18 : 22, background: 'color-mix(in srgb, var(--brand-text) 30%, transparent)' }}
            initial={{ scale: 1, opacity: 0.8 }} animate={{ scale: 1.6, opacity: 0 }}
            transition={{ duration: 0.6, ease: 'easeOut' }} />
        )}
        {done ? null : trying && !reduce ? [0, 1].map(i => (
          <motion.span key={i} aria-hidden className="absolute rounded-full"
            style={{ inset: small ? 18 : 22, border: '2px solid var(--brand-text)' }}
            initial={{ scale: 1, opacity: 0.45 }} animate={{ scale: 1.45, opacity: 0 }}
            transition={{ duration: 1.8, repeat: Infinity, ease: 'easeOut', delay: i * 0.9 }} />
        )) : (
          <span aria-hidden className="absolute rounded-full"
            style={{ inset: 8, border: '1.5px solid color-mix(in srgb, var(--brand-text) 22%, transparent)' }} />
        )}
        {/* Plain button: WebKit wants the WebAuthn call inside a raw click. */}
        <motion.button onClick={onTry} disabled={busy} aria-label={done ? 'Verified' : action}
          animate={done && !reduce ? { scale: [1, 1.12, 1] } : { scale: 1 }} transition={{ duration: 0.4, ease: 'easeOut' }}
          className="relative flex items-center justify-center rounded-full active:scale-[0.96] transition-transform"
          style={{
            width: small ? 88 : 104, height: small ? 88 : 104, cursor: 'pointer', color: '#fff', border: 'none',
            background: 'var(--brand-text)',
            boxShadow: '0 14px 30px -12px color-mix(in srgb, var(--brand-text) 80%, transparent)',
          }}>
          <AnimatePresence mode="wait" initial={false}>
            {done ? (
              <motion.svg key="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round"
                className={small ? 'w-11 h-11' : 'w-[52px] h-[52px]'} initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: reduce ? 0 : 0.18 }}>
                <motion.path d="M5 12.5l4.5 4.5L19 7.5" initial={{ pathLength: reduce ? 1 : 0 }} animate={{ pathLength: 1 }}
                  transition={{ duration: reduce ? 0 : 0.32, delay: reduce ? 0 : 0.08, ease: 'easeOut' }} />
              </motion.svg>
            ) : (
              <motion.span key="icon" className="flex" exit={{ scale: 0.6, opacity: 0 }} transition={{ duration: 0.12 }}>
                <Icon className={small ? "w-10 h-10" : "w-12 h-12"} />
              </motion.span>
            )}
          </AnimatePresence>
        </motion.button>
      </div>
      <button onClick={onTry} disabled={busy} aria-live="polite"
        style={{ marginTop: small ? 8 : 14, padding: '4px 10px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
        {line}
      </button>
      <p style={{ marginTop: 2, fontSize: 13, color: 'var(--text-secondary)', minHeight: 18 }}>
        {trying && !done && !status ? (label === 'Face ID' ? 'Look at your phone' : label === 'Fingerprint' ? 'Touch the fingerprint sensor' : '') : ''}
      </p>
      <button onClick={onUsePasscode} disabled={done} className="active:opacity-60 transition-opacity"
        style={{ opacity: done ? 0 : 1, marginTop: small ? 12 : 26, padding: '10px 18px', borderRadius: 12, cursor: 'pointer', background: 'none', border: 'none', fontSize: 15, fontWeight: 700, color: 'var(--brand-text)' }}>
        Use passcode
      </button>
    </div>
  )
}
