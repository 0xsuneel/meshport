// features/p2p/p2pUi.tsx
//
// Pieces shared by the P2P screens (market, order, post ad, my ads):
// payment-method types and their colour tags, the merchant stats line, and
// the sheet that adds or edits a saved payment account (the pay-to details
// a buyer sees on an order - see p2pService's p2p_payment_methods notes).

import { UserPhoto } from '@/components/ui/PhotoFill'
import { useState, type ReactNode } from 'react'
import { ShieldCheck, X as XIcon, Check } from 'lucide-react'
import { ActionSheet } from '@/components/ui/ActionSheet'
import { savePaymentMethod, paymentMethodSummary, type P2PPaymentMethod, type MerchantStats } from '@/lib/p2pService'
import { PAYMENT_METHOD_TYPES, fieldsFor, methodsForCountry, bankCode, type MethodType } from '@/lib/paymentMethods'
import { countryFlag, countryName, savedCountry } from '@/lib/country'

// The payment-method types, by country, live in lib/paymentMethods.
export { PAYMENT_METHOD_TYPES } from '@/lib/paymentMethods'

export function methodColor(name: string): string {
  const base = name.replace(/\s*\(Demo\)$/, '')
  return PAYMENT_METHOD_TYPES.find(t => t.id === base)?.color ?? '#9CA3AE'
}

/** "UPI" with its colour bar, Binance-style. */
export function MethodTag({ name, size = 11.5 }: { name: string; size?: number }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: size, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
      <i style={{ display: 'inline-block', width: 3, height: size, borderRadius: 2, background: methodColor(name) }} />
      {name.replace(/\s*\(Demo\)$/, '')}
    </span>
  )
}

export function formatRelease(seconds: number | null | undefined): string | null {
  if (seconds == null || !isFinite(seconds)) return null
  if (seconds < 60) return '<1 min'
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`
  return `${Math.round(seconds / 3600)} h`
}

export function Avatar({ name, size = 22, username }: { name: string; size?: number; username?: string | null }) {
  const hue = [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
  return (
    <span style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      position: 'relative', overflow: 'hidden',
      background: `hsl(${hue} 45% 42%)`, color: '#fff', fontSize: size * 0.48, fontWeight: 800 }}>
      {(name || 'U')[0].toUpperCase()}
      <UserPhoto name={username ?? name} />
    </span>
  )
}

/** Name + verified tick, then "1,248 orders · 98.6% · ⏱ 2 min". */
export function MerchantLine({ name, verified, stats, compact, username }: { name: string; verified?: boolean; stats?: MerchantStats; compact?: boolean; username?: string | null }) {
  const release = formatRelease(stats?.avgReleaseSeconds)
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
        <Avatar name={name} size={compact ? 18 : 22} username={username} />
        <span style={{ fontSize: compact ? 12.5 : 13.5, fontWeight: 700, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
        {verified && <ShieldCheck size={13} color="var(--brand-text)" style={{ flexShrink: 0 }} aria-label="Verified trader" />}
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 3, fontSize: 12, color: 'var(--text-secondary)', flexWrap: 'wrap' }}>
        <span>{stats ? `${stats.orders.toLocaleString()} orders` : 'New trader'}{stats?.completionPct != null ? ` · ${stats.completionPct}%` : ''}</span>
        {release && <span>⏱ {release}</span>}
      </div>
    </div>
  )
}

const inputStyle: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', background: 'color-mix(in srgb, var(--text-primary) 5%, transparent)', border: '1px solid transparent',
  borderRadius: 12, padding: '12px 14px', fontSize: 'max(var(--fs-field, 0px), 14.5px)', color: 'var(--text-primary)', outline: 'none',
}

/** The P2P sheets' shell: the app's bottom sheet (phone) / centred dialog
 *  (desktop) - ActionSheet - with a title row and a close button. Sits above
 *  P2P's own layers (zIndex 201). Also used by Rewards' claim sheet. */
export function P2PSheet({ open, onClose, title, children, id }: { open: boolean; onClose: () => void; title: string; children: ReactNode; id: string }) {
  return (
    <ActionSheet open={open} onClose={onClose} id={id} fixed zIndex={201}>
      <div style={{ overflowY: 'auto', overflowX: 'hidden', padding: '6px 20px calc(var(--safe-bottom) + 22px)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>{title}</h2>
          <button onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 4, display: 'flex' }}>
            <XIcon size={18} color="var(--text-secondary)" />
          </button>
        </div>
        {children}
      </div>
    </ActionSheet>
  )
}

/** Add or edit a saved payment account. Your country's methods come first
 *  ("Popular in India"), the rest under "Other countries". */
export function PaymentMethodSheet({ open, onClose, userId, editing, defaultName, onSaved }: {
  open: boolean; onClose: () => void; userId: string
  editing?: P2PPaymentMethod | null; defaultName?: string
  onSaved: (m: P2PPaymentMethod) => void
}) {
  const [country] = useState(() => savedCountry())
  const groups = methodsForCountry(country)
  const [type, setType] = useState(editing?.method ?? groups.popular[0]?.id ?? 'Bank Transfer')
  const [holder, setHolder] = useState(editing?.holderName ?? defaultName ?? '')
  const [details, setDetails] = useState<Record<string, string>>(editing?.details ?? {})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [showOthers, setShowOthers] = useState(() => !!editing && !groups.popular.some(t => t.id === editing.method))
  const spec = PAYMENT_METHOD_TYPES.find(t => t.id === type) ?? PAYMENT_METHOD_TYPES[0]
  // A bank account keeps the country its code was entered for (an old one: as saved).
  const fields = spec.id === 'Bank Transfer' && editing?.details?.code_label ? spec.fields.map(f => f.key === 'ifsc' ? { ...f, label: editing.details.code_label } : f) : fieldsFor(spec, editing ? null : country)

  const save = async () => {
    setSaving(true); setError('')
    const kept: Record<string, string> = Object.fromEntries(fields.map(f => [f.key, details[f.key] ?? '']))
    if (spec.id === 'Bank Transfer' && kept.ifsc) {
      const label = editing ? editing.details?.code_label : country ? bankCode(country).label : null
      if (label) kept.code_label = label
    }
    const { method, error: err } = await savePaymentMethod(userId, { id: editing?.id, method: type, holderName: holder, details: kept })
    setSaving(false)
    if (!method) { setError(err || 'Could not save'); return }
    onSaved(method); onClose()
  }

  const chip = (t: MethodType) => (
    <button key={t.id} type="button" onClick={() => setType(t.id)} disabled={!!editing && editing.method !== t.id}
      style={{ padding: '6px 11px', borderRadius: 999, fontSize: 13, fontWeight: 600, cursor: 'pointer',
        border: `1.5px solid ${type === t.id ? 'var(--text-primary)' : 'transparent'}`,
        background: type === t.id ? 'var(--surface)' : 'color-mix(in srgb, var(--text-primary) 5%, transparent)',
        color: type === t.id ? 'var(--text-primary)' : 'var(--text-secondary)', opacity: editing && editing.method !== t.id ? 0.4 : 1 }}>
      <MethodTag name={t.id} size={12.5} />
    </button>
  )
  const groupTitle: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', margin: '0 0 7px' }

  return (
    <P2PSheet open={open} onClose={onClose} title={editing ? 'Edit payment method' : 'Add payment method'} id="p2p-pm">
      <p style={groupTitle}>{country ? <>Popular in {countryFlag(country)} {countryName(country)}</> : 'Available everywhere'}</p>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
        {groups.popular.map(chip)}
      </div>
      {showOthers ? (
        <>
          <p style={groupTitle}>{country ? 'Other countries' : 'By country'}</p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14, maxHeight: 168, overflowY: 'auto' }}>
            {groups.others.map(chip)}
          </div>
        </>
      ) : (
        <button type="button" onClick={() => setShowOthers(true)}
          style={{ background: 'none', border: 'none', padding: '0 0 14px', fontSize: 13, fontWeight: 700, color: 'var(--brand-text)', cursor: 'pointer' }}>
          {country ? 'Other countries’ methods' : 'Methods by country'} ›
        </button>
      )}
      <label style={{ display: 'block', fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>Account holder name</label>
      <input value={holder} onChange={e => setHolder(e.target.value)} placeholder="Name as on the account" style={{ ...inputStyle, marginBottom: 12 }} />
      {fields.map(f => (
        <div key={f.key} style={{ marginBottom: 12 }}>
          <label style={{ display: 'block', fontSize: 13, color: 'var(--text-secondary)', marginBottom: 6 }}>{f.label}</label>
          <input value={details[f.key] ?? ''} onChange={e => setDetails(d => ({ ...d, [f.key]: e.target.value }))} placeholder={f.placeholder} style={inputStyle} />
        </div>
      ))}
      <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '2px 0 14px', lineHeight: 1.45 }}>
        Shown only to the buyer of an active order with you - never on your public ad.
      </p>
      {error && <p role="alert" style={{ fontSize: 13, color: 'var(--danger-text)', margin: '0 0 10px' }}>{error}</p>}
      <button onClick={save} disabled={saving}
        style={{ width: '100%', padding: '14px 0', borderRadius: 14, border: 'none', background: 'var(--brand)', color: '#fff', fontSize: 15, fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.6 : 1 }}>
        {saving ? 'Saving…' : 'Save'}
      </button>
    </P2PSheet>
  )
}

export function PaymentMethodPicker({ methods, selected, onToggle, onAdd, single }: {
  methods: P2PPaymentMethod[]; selected: string[]; onToggle: (id: string) => void; onAdd: () => void; single?: boolean
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {methods.map(m => {
        const on = selected.includes(m.id)
        return (
          <button key={m.id} type="button" onClick={() => onToggle(m.id)}
            style={{ textAlign: 'left', borderRadius: 12, padding: '10px 12px', cursor: 'pointer', background: 'var(--surface)',
              border: `1.5px solid ${on ? 'var(--brand)' : 'var(--border)'}`, display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ display: 'block', fontWeight: 700, fontSize: 14, color: 'var(--text-primary)' }}><MethodTag name={m.method} size={13.5} /></span>
              <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{paymentMethodSummary(m)}</span>
            </span>
            <span aria-hidden style={{ width: 20, height: 20, borderRadius: single ? '50%' : 6, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
              background: on ? 'var(--brand)' : 'transparent', border: on ? 'none' : '1.5px solid var(--border)', color: '#fff', fontSize: 12 }}>{on && <Check size={13} strokeWidth={3} />}</span>
          </button>
        )
      })}
      <button type="button" onClick={onAdd}
        style={{ borderRadius: 12, padding: '10px', cursor: 'pointer', background: 'transparent', border: '1.5px dashed var(--border)', color: 'var(--brand-text)', fontWeight: 700, fontSize: 13 }}>
        ＋ Add payment method
      </button>
    </div>
  )
}
