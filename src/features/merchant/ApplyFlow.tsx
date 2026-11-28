// Verify your business - in 3 steps (29 Nov): 1 the category and its kind,
// 2 the details (the name asked in the category's words, contact, what you
// sell, registration, documents), 3 check everything (Edit on each line),
// what happens next, accept and submit. Used by a personal account getting
// a business account (MerchantApplyPage) and by a business account that
// hasn't been verified yet (Business → Business details).
import { useState, type ReactNode } from 'react'
import { Check, Clock, Store } from 'lucide-react'
import { useUIStore } from '@/store'
import { applyForMerchant, type BusinessDoc } from '@/lib/merchant'
import { subCategory, mainById, categoryPath, bizTerms, nameAskFor, displayNameError, toCategory } from '@/lib/businessCategories'
import { errorText } from '@/lib/errorText'
import { BusinessDocsField } from './BusinessDocsField'
import { CategoryPicker, CategoryIcon } from './CategoryPicker'

export interface ApplyDraft { businessType?: string | null; businessName?: string | null; contact?: string | null }

const card = 'rounded-[20px] bg-card soft-card overflow-hidden'
const input = 'w-full h-12 px-4 rounded-2xl bg-card border border-border text-[15px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand/40'
const label = 'block text-[13px] font-semibold text-text-secondary mb-1.5 px-0.5'
const STEP_TITLE = ['Your business category', 'Business details', 'Check and submit']

function Primary({ children, onClick, disabled, busy }: { children: ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean }) {
  return <button type="button" onClick={onClick} disabled={disabled || busy}
    className="w-full h-[52px] rounded-2xl bg-brand text-white text-[15px] font-bold disabled:opacity-50 active:opacity-90">{busy ? 'Sending…' : children}</button>
}
function Ghost({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="w-full h-[52px] rounded-2xl border border-border bg-card text-[15px] font-semibold text-text-primary active:bg-border/20">{children}</button>
}

export function ApplyFlow({ draft, handle, onSent, onExit }: {
  draft?: ApplyDraft
  /** "royalbakes.arc" - on the summary card. */
  handle: string
  /** Sent for review (with the name customers will see). */
  onSent?: (businessName: string) => void
  /** Back from step 1 (leave the flow). */
  onExit?: () => void
}) {
  const toast = useUIStore(s => s.showToastMessage)
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [type, setType] = useState(() => draft?.businessType && subCategory(draft.businessType) ? toCategory(draft.businessType) : '')
  const [name, setName] = useState(() => draft?.businessName && !/\.arc$/i.test(draft.businessName) ? draft.businessName : '')
  const [contact, setContact] = useState(draft?.contact ?? '')
  const [about, setAbout] = useState('')
  const [registration, setRegistration] = useState('')
  const [docs, setDocs] = useState<BusinessDoc[]>([])
  const [agree, setAgree] = useState(false)
  const [busy, setBusy] = useState(false)

  const sub = subCategory(type)
  const ask = nameAskFor(type)
  const t = bizTerms(type)
  const nameErr = displayNameError(name)
  const detailsProblem = nameErr ? (name.trim() ? nameErr : `Enter your ${ask.label.toLowerCase()}`)
    : about.trim().length < 10 ? 'Tell us what you sell (10 characters or more)'
    : !docs.length ? 'Add at least one document - your ID or a photo of your business' : null
  const go = (n: 1 | 2 | 3) => { setStep(n); requestAnimationFrame(() => window.scrollTo({ top: 0 })) }

  const submit = async () => {
    if (!sub || detailsProblem || !agree) return
    setBusy(true)
    try {
      await applyForMerchant({ businessName: name.trim(), businessType: sub.id, contact: contact.trim(), description: about.trim(), registrationNumber: registration.trim(), documents: docs })
      try { localStorage.removeItem('meshport_business_draft') } catch { /* storage off */ }
      toast('Sent for review - we’ll let you know once it’s approved', 'success')
      onSent?.(name.trim())
    } catch (e) { toast(errorText(e, 'Could not send - try again'), 'error') }
    setBusy(false)
  }

  const head = (
    <div className="flex flex-col gap-1.5">
      <div className="flex gap-1.5" aria-hidden>{[1, 2, 3].map(i => <span key={i} className="flex-1 h-1 rounded-full" style={{ background: i <= step ? 'var(--brand)' : 'var(--border)' }} />)}</div>
      <p className="text-[12.5px] font-semibold text-text-muted px-0.5 pt-1">Step {step} of 3 · {STEP_TITLE[step - 1]}</p>
    </div>
  )

  if (step === 1) return (
    <div className="flex flex-col gap-4">
      {head}
      <CategoryPicker value={type} onChange={setType} />
      <div className="sticky bottom-0 -mx-5 px-5 pt-3 pb-[calc(var(--safe-bottom,0px)+12px)] bg-bg flex flex-col gap-3">
        {sub && (
          <div className={`${card} flex items-center gap-3 px-4 py-3`}>
            <span className="inline-flex items-center justify-center size-9 rounded-[11px] shrink-0" style={{ background: `var(--tile-${mainById(sub.main).tint})`, color: `var(--tile-${mainById(sub.main).tint}-ink)` }}>
              <CategoryIcon category={sub.id} className="size-[19px]" />
            </span>
            <span className="min-w-0"><span className="block text-[14px] font-bold text-text-primary truncate">{categoryPath(sub.id)}</span>
              <span className="block text-[12px] text-text-muted">{t.customers} · {t.stores} · {t.orders}</span></span>
          </div>
        )}
        <div className={onExit ? 'grid grid-cols-[1fr_2fr] gap-2.5' : ''}>
          {onExit && <Ghost onClick={onExit}>Cancel</Ghost>}
          <Primary onClick={() => go(2)} disabled={!sub}>{sub ? 'Continue' : 'Pick your category'}</Primary>
        </div>
      </div>
    </div>
  )

  if (step === 2) return (
    <div className="flex flex-col gap-4">
      {head}
      <label className="block"><span className={label}>{ask.label}</span>
        <input value={name} onChange={e => setName(e.target.value)} maxLength={50} placeholder={`e.g. ${ask.example}`} className={input} autoFocus />
        <span className={`block text-[12px] mt-1.5 px-0.5 ${name.trim() && nameErr ? 'text-danger' : 'text-text-muted'}`}>{(name.trim() && nameErr) || 'Customers see this when they pay · 2–50 characters'}</span></label>
      <label className="block"><span className={label}>Contact <span className="font-normal text-text-muted">(email or phone, optional)</span></span>
        <input value={contact} onChange={e => setContact(e.target.value)} maxLength={120} placeholder="How can we reach you?" className={input} /></label>
      <label className="block"><span className={label}>What do you sell?</span>
        <textarea value={about} onChange={e => setAbout(e.target.value)} maxLength={500} rows={3}
          placeholder={`e.g. ${sub ? `${sub.label} - ` : ''}what you offer and how customers will pay you`}
          className="w-full rounded-2xl bg-card border border-border px-4 py-3 text-[15px] text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand/40 resize-none" /></label>
      <label className="block"><span className={label}>Registration or tax ID <span className="font-normal text-text-muted">(optional)</span></span>
        <input value={registration} onChange={e => setRegistration(e.target.value)} maxLength={40} placeholder="VAT, GST, EIN, ABN or licence number" className={input} /></label>
      <div><span className={label}>Documents <span className="font-normal text-text-muted">(your ID or a photo of your business - helps us approve faster)</span></span>
        <BusinessDocsField docs={docs} onChange={setDocs} onError={m => toast(m, 'error')} /></div>
      <div className="sticky bottom-0 -mx-5 px-5 pt-3 pb-[calc(var(--safe-bottom,0px)+12px)] bg-bg flex flex-col gap-2">
        {detailsProblem && (name.trim() || about.trim() || docs.length > 0) && <p className="text-[12.5px] text-text-muted text-center">{detailsProblem}</p>}
        <div className="grid grid-cols-[1fr_2fr] gap-2.5">
          <Ghost onClick={() => go(1)}>Back</Ghost>
          <Primary onClick={() => go(3)} disabled={!!detailsProblem}>Continue</Primary>
        </div>
      </div>
    </div>
  )

  const row = (k: string, v: string, to: 1 | 2) => (
    <div className="flex items-center gap-3 px-4 py-3 border-t border-border first:border-t-0">
      <span className="flex-1 min-w-0"><span className="block text-[12px] text-text-muted">{k}</span>
        <span className="block text-[14.5px] font-semibold text-text-primary truncate">{v}</span></span>
      <button type="button" onClick={() => go(to)} className="min-h-[36px] px-1 text-[13px] font-bold text-brand-text">Edit</button>
    </div>
  )
  const next = (icon: ReactNode, bg: string, title: string, text: string) => (
    <div className="flex gap-3 px-4 py-2.5">
      <span className="size-7 rounded-full inline-flex items-center justify-center shrink-0" style={{ background: bg }}>{icon}</span>
      <span><span className="block text-[14px] font-bold text-text-primary">{title}</span><span className="block text-[12.5px] text-text-muted">{text}</span></span>
    </div>
  )
  return (
    <div className="flex flex-col gap-4">
      {head}
      {sub && (
        <div className={`${card} flex items-center gap-3.5 px-4 py-4`}>
          <span className="inline-flex items-center justify-center size-11 rounded-[14px] shrink-0" style={{ background: `var(--tile-${mainById(sub.main).tint})`, color: `var(--tile-${mainById(sub.main).tint}-ink)` }}>
            <CategoryIcon category={sub.id} className="size-[22px]" />
          </span>
          <span className="min-w-0"><span className="block text-[17px] font-extrabold text-text-primary truncate">{name.trim()}</span>
            <span className="block text-[12.5px] text-text-muted truncate">{categoryPath(sub.id)} · {handle}</span></span>
        </div>
      )}
      <div className={card}>
        {row('Category', categoryPath(type), 1)}
        {row(ask.label, name.trim(), 2)}
        {contact.trim() && row('Contact', contact.trim(), 2)}
        {row('What you sell', about.trim(), 2)}
        {registration.trim() && row('Registration or tax ID', registration.trim(), 2)}
        {row('Documents', `${docs.length} added`, 2)}
      </div>
      <p className="text-[15px] font-bold text-text-primary px-0.5">What happens next</p>
      <div className={`${card} py-1.5`}>
        {next(<Check className="size-4 text-white" strokeWidth={3} />, 'var(--brand)', 'You submit', 'Your account works as it does today meanwhile')}
        {next(<Clock className="size-4" style={{ color: 'var(--tile-butter-ink)' }} />, 'var(--tile-butter)', 'MeshPort checks it', 'Usually within 1–2 days · we may ask for more')}
        {next(<Store className="size-4" style={{ color: 'var(--tile-mint-ink)' }} />, 'var(--tile-mint)', 'You’re verified', 'Shop QR, bills, payments and business tools turn on')}
      </div>
      <div className="sticky bottom-0 -mx-5 px-5 pt-3 pb-[calc(var(--safe-bottom,0px)+12px)] bg-bg flex flex-col gap-3">
        <button type="button" role="checkbox" aria-checked={agree} onClick={() => setAgree(a => !a)} className="flex items-start gap-2.5 text-left px-0.5">
          <span className="size-5 rounded-md inline-flex items-center justify-center shrink-0 mt-px" style={agree ? { background: 'var(--brand)' } : { border: '2px solid var(--border)' }}>
            {agree && <Check className="size-3.5 text-white" strokeWidth={3} />}
          </span>
          <span className="text-[12.5px] text-text-secondary leading-snug">These details are true, and I accept MeshPort's business terms.</span>
        </button>
        <div className="grid grid-cols-[1fr_2fr] gap-2.5">
          <Ghost onClick={() => go(2)}>Back</Ghost>
          <Primary onClick={() => void submit()} disabled={!agree || !sub || !!detailsProblem} busy={busy}>Submit for review</Primary>
        </div>
      </div>
    </div>
  )
}
