// Ask for one amount: the chat's Request sheet and Business → Charge share
// this form, so both look and work the same.
// Layout: header (person / store), amount field with quick amounts, a hint,
// the note, optional extra options (Business: valid for, customer), keypad
// (phone), then the button. Typing in a text box hides the keypad, so the
// amount, the box and the button stay above the phone keyboard.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { AmountField } from '@/components/ui/AmountField'
import { AmountKeypad } from '@/components/ui/AmountKeypad'
import { sheetInputClass, sheetInputStyle } from '@/components/ui/ActionSheet'
import { formatAmount } from '@/lib/utils'
import { errorText } from '@/lib/errorText'
import { normalizeDecimalInput } from '@/lib/decimalInput'

export const MAX_REQUEST = 1_000_000 // the database's limit for one request
const QUICK = ['5', '10', '20', '50']

/** Typed amount → at most `places` decimals (USDC: 6), one dot, no leading zeros. */
export function cleanRequestAmount(raw: string, places = 6): string {
  let v = normalizeDecimalInput(raw).replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').replace(new RegExp(`^(\\d*\\.\\d{0,${places}}).*$`), '$1')
  if (v.startsWith('.')) v = '0' + v
  v = v.replace(/^0+(?=\d)/, '')
  return v
}

export function RequestAmountForm({ open, isDesktop, header, hint, verb = 'Request', busyText = 'Requesting…', places = 6,
  ariaLabel = 'Amount to request in USDC', options, inline, label, onCancel, onSubmit, recentNotes }: {
  /** Reset to a blank form whenever this turns true. */
  open: boolean
  isDesktop: boolean
  /** The top of the form; `compact` while the phone keyboard is up. */
  header: (compact: boolean) => ReactNode
  /** Under the amount ("They pay it right here in chat"). */
  hint: string
  /** The button: "Request $12.50" / "Charge $12.50". */
  verb?: string
  busyText?: string
  /** Decimals allowed when typing. */
  places?: number
  ariaLabel?: string
  /** Extra settings behind one row under the note: `summary` on the row,
   *  `panel` in place of the keypad while open. */
  options?: { summary: ReactNode; panel: ReactNode }
  /** Settings shown right under the note, always open (Receive → Request,
   *  Business → Charge); used in place of `options`. */
  inline?: ReactNode
  /** The button as "<label> · $12.50" (e.g. "Create pay link") in place of
   *  "<verb> $12.50". */
  label?: string
  /** A Cancel button beside the main one (left out when the header has ✕). */
  onCancel?: () => void
  /** Creates the request; throws with a message to show. */
  onSubmit: (amount: number, note: string) => Promise<void>
  /** What recent charges were for - tap one to use it again (Business). */
  recentNotes?: string[]
}) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [typing, setTyping] = useState(false)
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const noteRef = useRef<HTMLInputElement>(null)
  // The inline layout on a phone too short for the settings and the keypad
  // together ("tight"): the keypad is up for the amount, Next puts it away so
  // the settings have the room, and tapping the amount brings it back.
  const [keys, setKeys] = useState(true)
  const [tight, setTight] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const settingsTapped = useRef(false)

  // A fresh form every time it opens.
  useEffect(() => { if (open) { setAmount(''); setNote(''); setError(''); setBusy(false); setTyping(false); setMore(false); setKeys(true); setTight(false) } }, [open])

  const n = parseFloat(amount) || 0
  const tooBig = n > MAX_REQUEST
  const valid = n > 0 && !tooBig
  // The button repeats exactly what was typed ("12.50" stays "12.50").
  const amtLabel = amount.replace(/\.$/, '')
  const set = (v: string) => { setAmount(cleanRequestAmount(v, places)); setError('') }

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true); setError('')
    try {
      await onSubmit(n, note.trim())
    } catch (e) {
      setError(errorText(e, 'Could not create the request'))
    } finally { setBusy(false) }
  }

  const compact = !isDesktop && typing
  const showKeys = !isDesktop && !compact && !more && (!tight || keys)
  // Measured while the keypad is up: does everything above it fit? After
  // every render (a card or the search box changes the height); it only sets
  // state when the answer changes, so it settles at once.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- re-measures on every render by design
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!inline || isDesktop || !el || !showKeys) return
    const over = el.scrollHeight - el.clientHeight > 4
    if (over !== tight) setTight(over)
  })
  // A card tapped that made the form taller than the screen (Username's
  // search box): the keypad goes, so the new box is in view.
  useEffect(() => { if (tight && settingsTapped.current) setKeys(false) }, [tight])
  const nextStep = tight && showKeys
  // Same amount field as Pay / ChatPay: typed on desktop; on the phone the
  // keypad below is always up, so the field shows as being filled in.
  const amountBox = (
    <div>
      <AmountField
        value={amount}
        onChange={set}
        onTap={isDesktop ? undefined : () => { setMore(false); setKeys(true); settingsTapped.current = false }}
        editing={showKeys}
        onEnter={() => void submit()}
        // Keypad put away on a short phone: a slimmer box gives the settings room.
        compact={compact || (tight && !showKeys)}
        invalid={tooBig}
        ariaLabel={ariaLabel}
        token={{ label: 'USDC', logo: '/logos/tokens/usdc.png' }}
        // The inline layout has its settings in place of the quick amounts.
        quick={compact || inline ? [] : QUICK.map(v => ({ label: `$${v}`, onClick: () => set(v) }))}
      />
      {!compact && (hint || tooBig) && (
        <p className="text-[13px] mt-2" style={{ color: tooBig ? 'var(--danger-text)' : 'var(--text-secondary)', fontWeight: tooBig ? 600 : 500 }}>
          {tooBig ? `Up to $${formatAmount(MAX_REQUEST)} per request` : hint}
        </p>
      )}
    </div>
  )

  return (
    // Top (person / store), the keypad and the button stay put; the amount,
    // note and options scroll between them, so neither the keypad nor the
    // button is pushed below the screen (a store row on top made the form
    // taller than short phones).
    <div className="flex flex-col min-h-0 flex-1"
      // Any text box focused = the phone keyboard is up.
      onFocus={e => { if ((e.target as HTMLElement).tagName === 'INPUT') setTyping(true) }}
      onBlur={e => { if ((e.target as HTMLElement).tagName === 'INPUT') setTyping(false) }}>
      <div className="px-5 flex-shrink-0" style={{ paddingTop: isDesktop ? 20 : 6, paddingBottom: inline && !isDesktop ? 8 : 12 }}>
        {header(compact)}
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto px-5 flex flex-col gap-3" data-no-drag>
        {amountBox}

        <input ref={noteRef} value={note} maxLength={140} placeholder="What's it for? (optional)" aria-label="Note for the request"
          onChange={e => setNote(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') noteRef.current?.blur() }}
          enterKeyHint="done"
          className={sheetInputClass} style={sheetInputStyle} />
        {!compact && recentNotes && recentNotes.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mt-1 flex-shrink-0" aria-label="Recent">
            {recentNotes.map(n => (
              <button key={n} type="button" onClick={() => setNote(n)}
                className="shrink-0 h-8 px-3 rounded-full text-[13px] font-semibold border"
                style={note === n ? { background: 'var(--brand)', color: '#fff', borderColor: 'transparent' } : { background: 'var(--bg)', color: 'var(--text-secondary)', borderColor: 'var(--border)' }}>{n}</button>
            ))}
          </div>
        )}

        {inline && (
          <div className="flex flex-col gap-2"
            onClickCapture={() => { settingsTapped.current = true; if (tight) setKeys(false) }}>
            {inline}
          </div>
        )}

        {options && !inline && (!compact || more) && (
          <button type="button" onClick={() => setMore(m => !m)} aria-expanded={more}
            className="w-full flex items-center justify-between gap-2 rounded-[14px] px-3.5 text-[14px] text-text-secondary text-left flex-shrink-0"
            style={{ minHeight: 44, background: 'var(--bg)', border: '1px solid var(--border)', cursor: 'pointer' }}>
            <span className="min-w-0 truncate">{options.summary}</span>
            <ChevronDown className={`size-4 flex-shrink-0 text-text-muted transition-transform ${more ? 'rotate-180' : ''}`} />
          </button>
        )}
        {options && !inline && more && <div className="flex flex-col gap-3">{options.panel}</div>}

      </div>

      {/* Keypad and button stay on screen; the amount, note and options above
          scroll if a phone is too short for all of it. */}
      <div className="px-5 flex-shrink-0" style={{ paddingTop: 10, paddingBottom: compact ? 12 : 'calc(var(--safe-bottom) + 16px)' }}>
        {showKeys && (
          // The app's amount keypad, right in the form (same decimals cap as
          // typing; keys past the per-request limit are ignored).
          <AmountKeypad variant="inline" open value={amount} onChange={set} decimals={places} maxValue={MAX_REQUEST} showMax={false} />
        )}
        {error && <p role="alert" className="text-sm text-danger text-center mb-2">{error}</p>}
        <div className="flex gap-3">
          {onCancel && !compact && (
            <button type="button" onClick={onCancel}
              className="py-3.5 rounded-2xl text-[15px] font-semibold active:scale-95 transition-transform"
              style={{ flex: 0.8, background: 'color-mix(in srgb, var(--text-primary) 7%, transparent)', border: '1px solid color-mix(in srgb, var(--text-primary) 10%, transparent)', color: 'var(--text-secondary)' }}>
              Cancel
            </button>
          )}
          <button type="button" onClick={nextStep ? () => { setKeys(false); scrollRef.current?.scrollTo({ top: 0 }) } : submit} disabled={!valid || busy}
            // Keep the keyboard up while tapping the button (the text box blur
            // would otherwise move it before the tap lands).
            onMouseDown={e => e.preventDefault()}
            className="flex-1 py-3.5 rounded-2xl text-[15px] font-bold disabled:opacity-40 active:scale-95 transition-transform"
            style={{ background: 'var(--brand)', color: '#fff' }}>
            {nextStep ? 'Next' : busy ? busyText : label ? (valid ? `${label} · $${amtLabel}` : label) : valid ? `${verb} $${amtLabel}` : verb}
          </button>
        </div>
      </div>
    </div>
  )
}
