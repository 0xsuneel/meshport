// Payment methods by country (6 Dec 2026). Shared by P2P (saved pay-to
// accounts, buy ads) and a business's cash-out. Each method lists the
// countries where people use it; global ones (bank transfer, Wise, PayPal)
// have none. Your country (Profile → Country) puts its own methods first,
// with everything else one tap away - a method is never hidden for good, as
// people trade across borders.
//
// Stored details keep their keys ('account', 'ifsc', 'bank', …) so every
// account saved before this still reads the same; only the labels follow
// the country (IFSC in India, routing number in the US, sort code in the UK,
// IBAN/BIC in Europe …). A bank account remembers its code's name in
// details.code_label.

export interface MethodField { key: string; label: string; placeholder: string }
export interface MethodType {
  id: string
  color: string
  fields: MethodField[]
  /** ISO 3166 codes where it's used; none = everywhere. */
  countries?: string[]
}

export const EEA = 'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' ')
const SEPA = [...EEA, 'CH', 'GB', 'MC', 'SM', 'AD', 'VA']

const phone = (label: string, placeholder: string): MethodField[] => [{ key: 'phone', label, placeholder }]
const email = (label: string): MethodField[] => [{ key: 'email', label, placeholder: 'you@example.com' }]

export const PAYMENT_METHOD_TYPES: MethodType[] = [
  // Everywhere
  { id: 'Bank Transfer', color: '#16A37A', fields: [
    { key: 'account', label: 'Account number', placeholder: '000123456789' },
    { key: 'ifsc', label: 'SWIFT / routing / IFSC', placeholder: 'e.g. CHASUS33' },
    { key: 'bank', label: 'Bank', placeholder: 'Bank name' }] },
  { id: 'Wise', color: '#9FE870', fields: email('Wise email') },
  { id: 'PayPal', color: '#0070BA', fields: email('PayPal email') },
  // Europe
  { id: 'SEPA', color: '#003399', countries: SEPA, fields: [{ key: 'iban', label: 'IBAN', placeholder: 'DE89 3704 0044 0532 0130 00' }, { key: 'bank', label: 'Bank', placeholder: 'Bank name' }] },
  { id: 'Revolut', color: '#0075EB', countries: [...EEA, 'GB', 'CH', 'US', 'AU', 'NZ', 'SG', 'JP', 'BR', 'MX'], fields: phone('Revolut phone or @tag', '@yourtag') },
  { id: 'Faster Payments', color: '#1D70B8', countries: ['GB'], fields: [
    { key: 'account', label: 'Account number', placeholder: '12345678' },
    { key: 'sort_code', label: 'Sort code', placeholder: '12-34-56' },
    { key: 'bank', label: 'Bank', placeholder: 'Bank name' }] },
  { id: 'Bizum', color: '#05C3DD', countries: ['ES'], fields: phone('Bizum phone', '+34 600 000 000') },
  { id: 'BLIK', color: '#111111', countries: ['PL'], fields: phone('BLIK phone', '+48 500 000 000') },
  { id: 'Swish', color: '#E03C8A', countries: ['SE'], fields: phone('Swish number', '+46 70 000 00 00') },
  { id: 'MobilePay', color: '#5A78FF', countries: ['DK', 'FI'], fields: phone('MobilePay phone', '+45 20 00 00 00') },
  { id: 'Vipps', color: '#FF5B24', countries: ['NO'], fields: phone('Vipps phone', '+47 400 00 000') },
  // Americas
  { id: 'Zelle', color: '#6D1ED4', countries: ['US'], fields: email('Zelle email or phone') },
  { id: 'Cash App', color: '#00D632', countries: ['US', 'GB'], fields: phone('$Cashtag', '$yourtag') },
  { id: 'Venmo', color: '#3D95CE', countries: ['US'], fields: phone('Venmo @username', '@you') },
  { id: 'Interac e-Transfer', color: '#FDB913', countries: ['CA'], fields: email('Interac email or phone') },
  { id: 'Pix', color: '#32BCAD', countries: ['BR'], fields: [{ key: 'pix_key', label: 'Pix key (CPF, phone, email or random key)', placeholder: 'you@example.com' }] },
  { id: 'SPEI', color: '#0B4F8A', countries: ['MX'], fields: [{ key: 'clabe', label: 'CLABE', placeholder: '18 digits' }, { key: 'bank', label: 'Bank', placeholder: 'Bank name' }] },
  { id: 'Mercado Pago', color: '#00B1EA', countries: ['AR', 'MX', 'BR', 'CL', 'CO', 'PE', 'UY'], fields: email('Mercado Pago email or alias') },
  { id: 'Nequi', color: '#E6007E', countries: ['CO'], fields: phone('Nequi phone', '300 000 0000') },
  { id: 'Yape', color: '#742284', countries: ['PE'], fields: phone('Yape phone', '900 000 000') },
  // South Asia
  { id: 'UPI', color: '#F5A524', countries: ['IN'], fields: [{ key: 'upi_id', label: 'UPI ID', placeholder: 'name@okaxis' }] },
  { id: 'IMPS', color: '#1E5AA8', countries: ['IN'], fields: [
    { key: 'account', label: 'Account number', placeholder: '000123456789' },
    { key: 'ifsc', label: 'IFSC', placeholder: 'HDFC0001234' },
    { key: 'bank', label: 'Bank', placeholder: 'HDFC Bank' }] },
  { id: 'PhonePe', color: '#5F259F', countries: ['IN'], fields: phone('PhonePe number or UPI ID', '98765 43210') },
  { id: 'Paytm', color: '#00BAF2', countries: ['IN'], fields: phone('Paytm number or UPI ID', '98765 43210') },
  { id: 'Easypaisa', color: '#3BB54A', countries: ['PK'], fields: phone('Easypaisa number', '0300 0000000') },
  { id: 'JazzCash', color: '#D7182A', countries: ['PK'], fields: phone('JazzCash number', '0300 0000000') },
  { id: 'bKash', color: '#E2136E', countries: ['BD'], fields: phone('bKash number', '01700 000000') },
  // South-east & east Asia
  { id: 'GCash', color: '#007DFE', countries: ['PH'], fields: phone('GCash number', '0917 000 0000') },
  { id: 'Maya', color: '#00B464', countries: ['PH'], fields: phone('Maya number', '0917 000 0000') },
  { id: 'PayNow', color: '#7B2C83', countries: ['SG'], fields: phone('PayNow phone or UEN', '+65 9000 0000') },
  { id: 'DuitNow', color: '#E4002B', countries: ['MY'], fields: phone('DuitNow phone or ID', '+60 12 000 0000') },
  { id: "Touch 'n Go", color: '#005ABB', countries: ['MY'], fields: phone("Touch 'n Go phone", '+60 12 000 0000') },
  { id: 'PromptPay', color: '#113566', countries: ['TH'], fields: phone('PromptPay phone or ID', '081 000 0000') },
  { id: 'DANA', color: '#118EEA', countries: ['ID'], fields: phone('DANA phone', '0812 0000 0000') },
  { id: 'GoPay', color: '#00AA13', countries: ['ID'], fields: phone('GoPay phone', '0812 0000 0000') },
  { id: 'MoMo', color: '#A50064', countries: ['VN'], fields: phone('MoMo phone', '090 000 0000') },
  { id: 'Alipay', color: '#1677FF', countries: ['CN', 'HK'], fields: phone('Alipay phone or email', 'Phone or email') },
  { id: 'WeChat Pay', color: '#07C160', countries: ['CN', 'HK'], fields: phone('WeChat ID', 'wxid_…') },
  { id: 'FPS', color: '#C8102E', countries: ['HK'], fields: phone('FPS phone, email or ID', '+852 9000 0000') },
  // Oceania
  { id: 'PayID', color: '#00A3E0', countries: ['AU'], fields: [{ key: 'payid', label: 'PayID (phone, email or ABN)', placeholder: 'you@example.com' }] },
  // Middle East & Africa
  { id: 'M-Pesa', color: '#43B02A', countries: ['KE', 'TZ', 'MZ', 'GH', 'EG', 'CD', 'LS'], fields: phone('M-Pesa number', '+254 700 000000') },
  { id: 'MTN MoMo', color: '#FFCB05', countries: ['GH', 'UG', 'CM', 'CI', 'RW', 'ZM', 'BJ', 'ZA', 'NG'], fields: phone('MTN MoMo number', '+233 24 000 0000') },
  { id: 'OPay', color: '#1DCF9F', countries: ['NG', 'EG'], fields: phone('OPay number', '0801 000 0000') },
  { id: 'Instapay', color: '#5A2D82', countries: ['EG'], fields: phone('InstaPay address or phone', 'name@instapay') },
]

/** The bank-code field and its placeholder for a country's bank accounts. */
export function bankCode(country: string | null | undefined): { label: string; placeholder: string; accountLabel: string; accountPlaceholder: string } {
  const c = (country || '').toUpperCase()
  if (c === 'IN') return { label: 'IFSC', placeholder: 'HDFC0001234', accountLabel: 'Account number', accountPlaceholder: '000123456789' }
  if (c === 'US') return { label: 'Routing number (ABA)', placeholder: '021000021', accountLabel: 'Account number', accountPlaceholder: '000123456789' }
  if (c === 'GB') return { label: 'Sort code', placeholder: '12-34-56', accountLabel: 'Account number', accountPlaceholder: '12345678' }
  if (c === 'AU') return { label: 'BSB', placeholder: '062-000', accountLabel: 'Account number', accountPlaceholder: '12345678' }
  if (c === 'CA') return { label: 'Transit & institution number', placeholder: '12345-003', accountLabel: 'Account number', accountPlaceholder: '1234567' }
  if (c === 'MX') return { label: 'CLABE', placeholder: '18 digits', accountLabel: 'Account number', accountPlaceholder: '0123456789' }
  if (SEPA.includes(c)) return { label: 'BIC / SWIFT', placeholder: 'DEUTDEFF', accountLabel: 'IBAN', accountPlaceholder: 'DE89 3704 0044 0532 0130 00' }
  return { label: 'SWIFT / BIC', placeholder: 'e.g. CHASUS33', accountLabel: 'Account number', accountPlaceholder: '000123456789' }
}

/** A method's fields as shown to someone in this country. */
export function fieldsFor(type: MethodType, country: string | null | undefined): MethodField[] {
  if (type.id !== 'Bank Transfer' || !country) return type.fields
  const b = bankCode(country)
  return [
    { key: 'account', label: b.accountLabel, placeholder: b.accountPlaceholder },
    { key: 'ifsc', label: b.label, placeholder: b.placeholder },
    { key: 'bank', label: 'Bank', placeholder: 'Bank name' },
  ]
}

export function usedIn(type: MethodType, country: string | null | undefined): boolean {
  return !type.countries || (!!country && type.countries.includes(country.toUpperCase()))
}

/**
 * Methods for this country first (its own, then the global ones), the rest
 * after. With no country: global ones, then the rest in list order.
 */
export function methodsForCountry(country: string | null | undefined): { popular: MethodType[]; others: MethodType[] } {
  const c = (country || '').toUpperCase() || null
  const local = c ? PAYMENT_METHOD_TYPES.filter(t => t.countries?.includes(c)) : []
  const global = PAYMENT_METHOD_TYPES.filter(t => !t.countries)
  const popular = [...local, ...global]
  return { popular, others: PAYMENT_METHOD_TYPES.filter(t => !popular.includes(t)) }
}

/** Method names in order for this country (P2P's method chips). */
export function methodNamesForCountry(country: string | null | undefined): string[] {
  const { popular, others } = methodsForCountry(country)
  return [...popular, ...others].map(t => t.id)
}

const DETAIL_LABELS: Record<string, string> = {
  upi_id: 'UPI ID', account: 'Account no.', ifsc: 'IFSC / SWIFT', bank: 'Bank', iban: 'IBAN', email: 'Email', phone: 'Phone / tag',
  sort_code: 'Sort code', pix_key: 'Pix key', clabe: 'CLABE', payid: 'PayID',
}
/** Details that are notes for the app, not something the payer copies. */
export const HIDDEN_DETAILS = new Set(['code_label'])

/** How a saved detail is labelled to the person paying it. */
export function detailLabel(key: string, details: Record<string, string>): string {
  if (key === 'ifsc' && details.code_label) return details.code_label
  return DETAIL_LABELS[key] ?? key
}

/** The details a payer sees, in saved order, with their labels. */
export function visibleDetails(details: Record<string, string>): { key: string; label: string; value: string }[] {
  return Object.entries(details ?? {}).filter(([k, v]) => !HIDDEN_DETAILS.has(k) && v)
    .map(([k, v]) => ({ key: k, label: detailLabel(k, details), value: v }))
}

// P2P's ad regions (p2pService COUNTRY_REGIONS) by country.
const REGION_BY_COUNTRY: Record<string, string> = {
  US: 'United States', GB: 'United Kingdom', IN: 'India', PK: 'Pakistan', AE: 'United Arab Emirates', SA: 'Saudi Arabia',
  JP: 'Japan', CN: 'China', SG: 'Singapore', AU: 'Australia', CA: 'Canada', CH: 'Switzerland', TR: 'Turkey', BR: 'Brazil',
  NG: 'Nigeria', ZA: 'South Africa', PH: 'Philippines', MY: 'Malaysia', TH: 'Thailand', ID: 'Indonesia',
}
const EU = 'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' ')

/** The P2P ad region for a country; 'Global' when it has none of its own. */
export function regionForCountry(country: string | null | undefined): string {
  const c = (country || '').toUpperCase()
  return REGION_BY_COUNTRY[c] ?? (EU.includes(c) ? 'European Union' : 'Global')
}
