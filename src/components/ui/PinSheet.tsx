// PinSheet - THE passcode step before money moves, everywhere (Pay, Swap,
// Transfer, Claim, Bulk Pay, chat Pay, P2P, Business, merchant refunds).
// Phone: the app's bottom sheet (ActionSheet) with the passcode keypad.
// Desktop: the authorize dialog (DesktopTransactionAuthDialog) - lock badge,
// amount and what it's for, then the keypad's typed input.
// The error shows in one place on both: under the title, in red, and the
// dots shake. With no passcode set, a plain confirm button stands in for the
// keypad, so it's still an explicit "are you sure" step.
import { useHideFloating } from '@/lib/floatingHide'
import { UserPhoto, usernameOf } from './PhotoFill'
import { useUserAvatars } from '@/lib/userAvatars'
import { makeThumb, peekThumb } from '@/lib/photoThumb'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence } from 'framer-motion'
import { WalletConfirmFrame, type WalletConfirmRequest } from '@/components/wallet/WalletConfirmFrame'
import { walletConfirmAddress } from '@/lib/walletConfirm'
import type { ConfirmIntent, ConfirmRequest, ConfirmScope, ConfirmSummary } from '@/wallet/protocol'
import { ActionSheet } from './ActionSheet'
import { waitOnPressedButton } from '@/lib/pressedButton'
import { DesktopTransactionAuthDialog } from './DesktopTransactionAuthDialog'
import { PinKeypad } from './PinKeypad'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { DESKTOP_QUERY } from '@/lib/motion'
import type { BiometricVerb } from '@/lib/biometricWording'

export interface PinSheetProps {
  open: boolean
  onClose: () => void
  title: string
  /** What it's for ("Send $24.00 to ravi.arc"). */
  subtitle: ReactNode
  value: string
  onChange: (v: string) => void
  onComplete: (pin: string, viaBiometric?: boolean) => void
  /** Wrong passcode, or why it failed - replaces the subtitle, dots shake. */
  error?: string
  /** No passcode set: show this confirm button instead of the keypad. */
  fallbackConfirm?: { label: string; onConfirm: () => void }
  /** Above the title (chat Pay's review card, Bulk Pay's total). */
  header?: ReactNode
  /** Under the keypad ("Verifying…"). */
  footer?: ReactNode
  /** Tap on the dim / drag / Back can't close it (while it's sending). */
  locked?: boolean
  biometricAvailable?: boolean
  autoBiometric?: boolean
  /** What this flow does, for the fingerprint view: "Pay with Face ID",
   *  "Swap with fingerprint"... (default Confirm). */
  bioVerb?: BiometricVerb
  /** Phone: what it's for and how much, as a card under the title (in place
   *  of the subtitle), so it's in view before the fingerprint.
   *  `label` heads it: "Paying", "Swapping", "Transferring to", "Claiming"... */
  card?: { label: string; name: string; detail?: string; amount: string; unit?: string }
  /** Inside a panel (the chat) instead of over the whole app. */
  inPanel?: boolean
  /** Phone / browser Back closes it (default). Off where the page already
   *  handles Back for this step itself. */
  backClose?: boolean
  id?: string
  /** Stacking order, to sit over a popup that stays open (e.g. 210 over a
   *  DesktopDialogFrame at 200). Default: the sheet's / dialog's own. */
  zIndex?: number
  // Desktop dialog
  amountLabel?: string
  placement?: 'center' | 'panel'
  panelWidth?: string
  anchor?: HTMLElement | null
  instantExit?: boolean
  /** It's closing because the next page is coming in over it (the passcode
   *  is right → processing): it leaves underneath that page - no slide down
   *  or fade on top of it. */
  leaveUnder?: boolean
  /** Phone: whether the sheet is on screen (shown, not held while the
   *  wallet's page gets ready, and not yet gone - the Approved tick lingers).
   *  Told before paint, so the screen can swap its own sheet / popup in the
   *  same frame. */
  onVisible?: (visible: boolean) => void
  /** Phone: its dim is handed over to / from the screen's own (ActionSheet dimHandoff). */
  dimHandoff?: boolean
  /** Phone: no sheet of its own - just its content, for a screen that keeps
   *  every step in one sheet (chat pay). Laid out in place but not shown
   *  while the wallet's page gets ready (onVisible says when it is). */
  inline?: boolean
  /** With inline: classes for the content's box (placed by the screen). */
  inlineClassName?: string
  /**
   * Money moves: the passcode is typed in the wallet's own page instead of
   * this keypad (lib/walletConfirm), for wallets kept in the wallet frame.
   * What the wallet binds the approval to, read by the wallet itself:
   * `intent`, the exact transaction (Pay) - signed once; `scope`, a spend
   * limit (lib/walletConfirm spendScope) for the next 2 minutes; `request`,
   * one exact signature request. With none of them (an amount not known
   * yet) this keypad shows, and each signature is confirmed on its own.
   * Once approved, onChange / onComplete get a token in place of the
   * passcode, which the passcode checks accept.
   */
  walletConfirm?: { intent?: () => Promise<ConfirmIntent | null>; scope?: ConfirmScope | null; request?: ConfirmRequest | null; summary?: ConfirmSummary }
}

/** How long the wallet page's "Approved" tick shows before the sheet leaves
 *  (from the approval; the tick draws in ~0.3 s). */
const APPROVED_SHOW_MS = 450

export function PinSheet(p: PinSheetProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY)
  const close = p.locked ? () => {} : p.onClose

  // ── In the wallet (walletConfirm) ──
  // A fresh confirmation each time the sheet opens, and again when the screen
  // clears the token (its send failed and it asks again).
  const [attempt, setAttempt] = useState(0)
  // The app's own keypad instead (the wallet can't confirm here) - for this opening.
  const [keypadOnlyFor, setKeypadOnlyFor] = useState(-1)
  // The wallet's page is ready and has settled (WalletConfirmFrame): until
  // then the sheet is laid out but not shown, and the pressed button waits.
  // Per opening: "usable" from the last time the sheet was open never counts
  // for the next one - not even for its first frame (it used to flash the
  // whole sheet, then hide it, on a reopen).
  const openings = useRef(0)
  const lastOpening = useRef(0)
  const wasOpen = useRef(false)
  if (p.open && !wasOpen.current) openings.current++
  wasOpen.current = p.open
  const opening = openings.current
  const [usableFor, setUsableFor] = useState(-1)
  // The wallet's page itself said it's usable (not just the 8 s fallback).
  const pageUsable = useRef(false)
  if (p.open && openings.current !== lastOpening.current) { lastOpening.current = openings.current; pageUsable.current = false }
  const usable = usableFor === opening
  const keypadOnly = keypadOnlyFor === opening
  const setUsable = (v: boolean) => setUsableFor(v ? opening : -1)
  const pending = useRef<{ token: string; via: boolean } | null>(null)
  // Approved in the wallet's page: its tick stays in view for a moment after
  // the screen closes the sheet (the screen has already moved on - the
  // payment isn't held), then the sheet slides away over the next page.
  const approvedAt = useRef(0)
  const [linger, setLinger] = useState(false)
  const wasOpenForLinger = useRef(p.open)
  useEffect(() => {
    const was = wasOpenForLinger.current
    wasOpenForLinger.current = p.open
    if (p.open) { setLinger(false); return }
    if (!was) return
    const since = performance.now() - approvedAt.current
    approvedAt.current = 0
    if (since > APPROVED_SHOW_MS) return
    setLinger(true)
    const t = setTimeout(() => setLinger(false), APPROVED_SHOW_MS - since)
    return () => clearTimeout(t)
  }, [p.open])
  // The render the screen closes it in (approved → processing), before the
  // effect above has set `linger`: still shown. Without this, that one render
  // dropped the wallet's page and the next one opened a NEW page - a second
  // passcode step flashed in after the passcode was already typed (chat Pay).
  const justApproved = !p.open && wasOpenForLinger.current && approvedAt.current > 0 && performance.now() - approvedAt.current < APPROVED_SHOW_MS
  const shownOpen = p.open || linger || justApproved
  // Nothing floats over the keypad (the admin's mode switch covered a key).
  useHideFloating(shownOpen)
  // While it only lingers to show the tick, the screen has already moved on:
  // it is not a layer any more - Back and taps on the dim aren't its to
  // take. (A screen tidying up its own Back entry right then fires a Back;
  // the lingering sheet took it as "close" and sent Transfer back to Review
  // while the transfer was already running.)
  const closeNow = p.open ? close : () => {}
  const backCloseNow = (p.backClose ?? true) && p.open
  const lastValue = useRef(p.value)
  useEffect(() => {
    const was = lastValue.current
    lastValue.current = p.value
    if (p.open && was.startsWith('wallet-confirmed:') && !p.value) setAttempt(a => a + 1)
    // onComplete from the render that has the token in the screen's state
    // (its handler reads its own passcode state, not the argument).
    if (pending.current && p.value === pending.current.token) {
      const { token, via } = pending.current
      pending.current = null
      p.onComplete(token, via)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.value, p.open])
  const wc = p.walletConfirm
  const inWallet = !!wc && !!(wc.intent || wc.scope || wc.request) && !p.fallbackConfirm && !keypadOnly && !!walletConfirmAddress()
  const subtitleText = typeof p.subtitle === 'string' ? p.subtitle : undefined
  const baseSummary: ConfirmSummary | null = wc ? (wc.summary ? wc.summary
      : p.card
      ? { label: p.card.label, name: p.card.name, detail: p.card.detail, amount: p.card.amount, unit: p.card.unit }
      : { label: p.title, name: subtitleText || p.title, amount: p.amountLabel }) : null
  // The person's photo for the wallet's passcode screen (as an embedded image:
  // that page loads nothing from the network). Made ahead, while the sheet is
  // being set up, so it's ready when the wallet's page opens.
  const payeeUser = baseSummary ? (usernameOf(baseSummary.detail) ?? usernameOf(baseSummary.name)) : null
  const payeePhotoUrl = useUserAvatars([payeeUser]).get(payeeUser ?? '') ?? null
  const [, bumpThumb] = useState(0)
  useEffect(() => {
    if (payeePhotoUrl && !peekThumb(payeePhotoUrl)) void makeThumb(payeePhotoUrl).then(t => { if (t) bumpThumb(x => x + 1) })
  }, [payeePhotoUrl])
  const payeeThumb = peekThumb(payeePhotoUrl)
  const request: WalletConfirmRequest | null = inWallet && baseSummary ? {
    intent: wc!.intent, scope: wc!.scope, request: wc!.request,
    summary: payeeThumb && !baseSummary.photo ? { ...baseSummary, photo: payeeThumb } : baseSummary,
  } : null
  // Only while open: a closed sheet starts no confirmation.
  const walletPad = request && (shownOpen
    // A new page for each opening (and each retry) - from the opening's first
    // frame: bumping a counter after it opened loaded the page twice, the
    // first copy thrown away at once.
    ? <WalletConfirmFrame key={`${opening}:${attempt}`} request={request}
        onUnavailable={() => setKeypadOnlyFor(opening)}
        onUsable={() => { pageUsable.current = true; setUsable(true) }}
        waiting={!pageUsable.current}
        onApproved={(token, via) => { approvedAt.current = performance.now(); pending.current = { token, via }; p.onChange(token) }} />
    : <div className="h-[480px]" aria-hidden />)

  // Phone: the sheet with the wallet's page appears in place once the page
  // can take touches - a sheet that slid up had dead keys for half a second
  // (ActionSheet inPlace). Meanwhile the button that was pressed shows three
  // dots. Never held for long: shown anyway after 4 s.
  const held = !!walletPad && p.open && !usable && !desktop
  const openedInPlace = useRef(false)
  if (!p.open) openedInPlace.current = false
  else if (walletPad) openedInPlace.current = true
  const inPlace = openedInPlace.current
  useEffect(() => {
    if (!held) return
    const end = waitOnPressedButton()
    // A very slow connection: the sheet opens anyway after 8 s, showing that
    // the wallet is still opening (WalletConfirmFrame `waiting`).
    // Inline (chat Pay keeps every step in one sheet): the step before stays
    // up with its button's dots instead - the stand-in looked like a passcode
    // screen that took no input, and the real page then came in over it (read
    // as the passcode being asked twice). Only a page that is still not there
    // after 15 s shows the stand-in ("Opening your wallet...").
    const t = setTimeout(() => setUsable(true), p.inline ? 15000 : 8000)
    return () => { end(); clearTimeout(t) }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- setUsable is for this opening, read when the effect starts
  }, [held])

  const pad = walletPad ? walletPad : p.fallbackConfirm ? (
    <button type="button" onClick={p.fallbackConfirm.onConfirm}
      className="w-full rounded-2xl py-4 text-[15px] font-bold text-white bg-brand active:scale-[0.98] transition-transform">
      {p.fallbackConfirm.label}
    </button>
  ) : (
    <PinKeypad value={p.value} onChange={p.onChange} length={6} error={!!p.error} shake={!!p.error}
      onComplete={p.onComplete} biometricAvailable={p.biometricAvailable} autoBiometric={p.autoBiometric} bioVerb={p.bioVerb} />
  )
  const said = p.error
    ? <span role="alert" className="text-danger">{p.error}</span>
    : p.subtitle

  const visible = !desktop && shownOpen && !held
  const onVisible = useRef(p.onVisible)
  onVisible.current = p.onVisible
  useLayoutEffect(() => { onVisible.current?.(visible) }, [visible])

  if (desktop) {
    return (
      <AnimatePresence custom={!!p.leaveUnder}>
        {shownOpen && (
          <DesktopTransactionAuthDialog key={p.id ?? 'pin'} onClose={closeNow} title={p.title} amountLabel={p.amountLabel} subLabel={said}
            placement={p.placement} panelWidth={p.panelWidth} anchor={p.anchor} instantExit={p.instantExit} backClose={backCloseNow} zIndex={p.zIndex}>
            {p.header}
            {pad}
            {p.footer}
          </DesktopTransactionAuthDialog>
        )}
      </AnimatePresence>
    )
  }
  const body = (
      <div className="flex flex-col px-6 pt-2 pb-[max(28px,var(--safe-bottom))] overflow-y-auto">
        {p.header}
        {/* With the wallet's page, its card sits 16px under the title (as the
            card did here) and the page keeps its own space above the dots. */}
        <div className={`text-center ${walletPad && !p.error ? 'mb-4' : 'mb-7'}`}>
          <h2 className="text-lg font-bold text-text-primary">{p.title}</h2>
          {(!p.card || p.error) && (!walletPad || p.error) && <p className="text-[13px] mt-1.5 text-text-secondary">{said}</p>}
          {p.card && !walletPad && <SummaryCard {...p.card} />}
        </div>
        {pad}
        {p.footer}
      </div>
  )
  if (p.inline) {
    if (!shownOpen) return null
    // Shown at once (never faded or moved): the wallet's page takes touches
    // only while it is fully visible and still.
    return (
      <div className={p.inlineClassName} aria-hidden={held || undefined}
        style={{ opacity: held ? 0 : 1, pointerEvents: held ? 'none' : undefined }}>
        {body}
      </div>
    )
  }
  return (
    <ActionSheet open={shownOpen} onClose={closeNow} isDesktop={false} id={p.id} fixed={!p.inPanel} backClose={backCloseNow} zIndex={p.zIndex} leaveUnder={p.leaveUnder}
      inPlace={inPlace} held={held} dimHandoff={p.dimHandoff}>
      {body}
    </ActionSheet>
  )
}

function SummaryCard({ label, name, detail, amount, unit }: NonNullable<PinSheetProps['card']>) {
  return (
    <div className="mt-4 flex items-center gap-3 rounded-[18px] bg-bg px-4 py-3.5 text-left">
      <div className="relative w-11 h-11 rounded-full flex items-center justify-center shrink-0 text-[18px] font-extrabold text-brand-text"
        style={{ background: 'color-mix(in srgb, var(--brand) 16%, transparent)' }}>
        {name.trim().charAt(0).toUpperCase() || '?'}
        <UserPhoto name={usernameOf(detail) ? detail : name} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[13px] text-text-secondary">{label}</p>
        <p className="text-[16px] font-bold text-text-primary truncate">{name}</p>
        {detail && <p className="text-[13px] text-text-secondary truncate">{detail}</p>}
      </div>
      <div className="text-right shrink-0">
        <p className="text-[22px] font-extrabold tracking-[-0.5px] text-text-primary tabular-nums">{amount}</p>
        {unit && <p className="text-[13px] text-text-secondary">{unit}</p>}
      </div>
    </div>
  )
}
