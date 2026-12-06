// Voice alert languages (6 Dec 2026): Hindi, Spanish, French and Portuguese
// packs beside the English one (voiceAlerts.ts). Same idea - a few short
// recorded phrases joined per payment - with each language's own number
// grammar. scripts/gen_voice_clips_lang.py records exactly the clips listed
// here (it reads clipTable()), so what plays always matches what's written.
//
// Slots, like English: received · t<n> thousand · h<n> hundred · da<n> "n
// dollars and" · do<n> "n dollars, on MeshPort" · c<n> cents, plus:
//   es  h1x  "ciento" (before tens; "cien" alone)
//   pt  he<n> "duzentos e" (before tens) · te<n> "mil e" (before a lone
//       hundred or lone tens: "mil e duzentos", "mil e cinquenta")
//   fr  "centimes" for cents ("cents" is also how hundreds are written)
//   hi  word order "MeshPort पर … प्राप्त हुए": received is "मेशपोर्ट पर".

export type VoiceLang = 'en' | 'hi' | 'es' | 'fr' | 'pt'
export type ClipLang = Exclude<VoiceLang, 'en'>

export const VOICE_LANGS: { id: VoiceLang; label: string; native: string; bcp47: string }[] = [
  { id: 'en', label: 'English', native: 'English', bcp47: 'en-GB' },
  { id: 'hi', label: 'Hindi', native: 'हिन्दी', bcp47: 'hi-IN' },
  { id: 'es', label: 'Spanish', native: 'Español', bcp47: 'es-ES' },
  { id: 'fr', label: 'French', native: 'Français', bcp47: 'fr-FR' },
  { id: 'pt', label: 'Portuguese', native: 'Português', bcp47: 'pt-BR' },
]

/** A new folder for each new recording (the service worker keeps clips by URL). */
export const LANG_DIRS: Record<ClipLang, string> = { hi: '/voice/hi1/', es: '/voice/es1/', fr: '/voice/fr1/', pt: '/voice/pt1/' }

// ── Number words ────────────────────────────────────────────────────────────
const ES1 = ['', 'un', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince',
  'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiún', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco',
  'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve']
const ES10 = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa']
/** Spanish, before a noun ("veintiún dólares", "treinta y un mil"). */
export const esWords = (n: number) => n < 30 ? ES1[n] : ES10[Math.floor(n / 10)] + (n % 10 ? ` y ${ES1[n % 10]}` : '')

const FR1 = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize']
const FR10 = ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante']
export function frWords(n: number): string {
  if (n < 17) return FR1[n]
  if (n < 20) return `dix-${FR1[n - 10]}`
  const t = Math.floor(n / 10), o = n % 10
  if (t === 7) return o === 1 ? 'soixante et onze' : `soixante-${frWords(10 + o)}`
  if (t === 8) return o === 0 ? 'quatre-vingts' : `quatre-vingt-${FR1[o]}`
  if (t === 9) return `quatre-vingt-${frWords(10 + o)}`
  return FR10[t] + (o === 0 ? '' : o === 1 ? ' et un' : `-${FR1[o]}`)
}

const PT1 = ['', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze',
  'dezesseis', 'dezessete', 'dezoito', 'dezenove']
const PT10 = ['', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta', 'oitenta', 'noventa']
export const ptWords = (n: number) => n < 20 ? PT1[n] : PT10[Math.floor(n / 10)] + (n % 10 ? ` e ${PT1[n % 10]}` : '')
const PT100 = ['', 'cem', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos', 'seiscentos', 'setecentos', 'oitocentos', 'novecentos']

const HI = ('एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस '
  + 'इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस '
  + 'इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ '
  + 'इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी '
  + 'इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे').split(' ')
export const hiWords = (n: number) => HI[n - 1]

// ── Clip texts ──────────────────────────────────────────────────────────────
type Lang = {
  received: string; on: string
  thousand: (n: number) => string; hundred: (n: number) => string
  dollarsAnd: (n: number) => string; dollarsOn: (n: number) => string; cents: (n: number) => string
  extras?: Record<string, string>
}
const L: Record<ClipLang, Lang> = {
  es: {
    received: 'Recibido,', on: 'en MeshPort.',
    thousand: n => n === 1 ? 'mil' : `${esWords(n)} mil`,
    hundred: n => ['', 'cien', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'][n],
    dollarsAnd: n => n === 0 ? 'dólares con' : `${esWords(n)} dólares con`,
    dollarsOn: n => n === 0 ? 'dólares, en MeshPort.' : `${esWords(n)} dólares, en MeshPort.`,
    cents: n => n === 1 ? 'un centavo, en MeshPort.' : `${esWords(n)} centavos, en MeshPort.`,
    extras: { h1x: 'ciento', one_dollar_and: 'un dólar con', one_dollar_on: 'un dólar, en MeshPort.' },
  },
  fr: {
    received: 'Reçu,', on: 'sur MeshPort.',
    thousand: n => n === 1 ? 'mille' : `${frWords(n).replace(/quatre-vingts$/, 'quatre-vingt')} mille`,
    hundred: n => n === 1 ? 'cent' : `${FR1[n]} cent`,   // said the same as "cents"; one word for one sound
    dollarsAnd: n => n === 0 ? 'dollars et' : `${frWords(n)} dollars et`,
    dollarsOn: n => n === 0 ? 'dollars, sur MeshPort.' : `${frWords(n)} dollars, sur MeshPort.`,
    cents: n => `${frWords(n)} ${n === 1 ? 'centime' : 'centimes'}, sur MeshPort.`,
    extras: { one_dollar_and: 'un dollar et', one_dollar_on: 'un dollar, sur MeshPort.' },
  },
  pt: {
    received: 'Recebido,', on: 'no MeshPort.',
    thousand: n => n === 1 ? 'mil' : `${ptWords(n)} mil`,
    hundred: n => PT100[n],
    dollarsAnd: n => n === 0 ? 'dólares e' : `${ptWords(n)} dólares e`,
    dollarsOn: n => n === 0 ? 'dólares, no MeshPort.' : `${ptWords(n)} dólares, no MeshPort.`,
    cents: n => n === 1 ? 'um centavo, no MeshPort.' : `${ptWords(n)} centavos, no MeshPort.`,
    extras: {
      one_dollar_and: 'um dólar e', one_dollar_on: 'um dólar, no MeshPort.',
      ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`he${i + 1}`, `${i === 0 ? 'cento' : PT100[i + 1]} e`])),
      ...Object.fromEntries(Array.from({ length: 99 }, (_, i) => [`te${i + 1}`, `${i === 0 ? 'mil' : `${ptWords(i + 1)} mil`} e`])),
    },
  },
  hi: {
    received: 'मेशपोर्ट पर', on: 'प्राप्त हुए.',
    thousand: n => `${hiWords(n)} हज़ार`,
    hundred: n => `${hiWords(n)} सौ`,
    dollarsAnd: n => n === 0 ? 'डॉलर और' : `${hiWords(n)} डॉलर और`,
    dollarsOn: n => n === 0 ? 'डॉलर प्राप्त हुए.' : `${hiWords(n)} डॉलर प्राप्त हुए.`,
    cents: n => `${hiWords(n)} सेंट प्राप्त हुए.`,
    extras: { one_dollar_and: 'एक डॉलर और', one_dollar_on: 'एक डॉलर प्राप्त हुए.' },
  },
}

/** Every clip of a language and its words (the generator records these). */
export function clipTable(lang: ClipLang): Record<string, string> {
  const l = L[lang]
  const out: Record<string, string> = { received: l.received, dollars_and: l.dollarsAnd(0), dollars_on: l.dollarsOn(0), ...l.extras }
  for (let n = 1; n < 100; n++) { out[`t${n}`] = l.thousand(n); out[`da${n}`] = l.dollarsAnd(n); out[`do${n}`] = l.dollarsOn(n); out[`c${n}`] = l.cents(n) }
  for (let n = 1; n < 10; n++) out[`h${n}`] = l.hundred(n)
  return out
}
const tables = new Map<ClipLang, Record<string, string>>()
export const clipTextOf = (lang: ClipLang, name: string) => {
  if (!tables.has(lang)) tables.set(lang, clipTable(lang))
  return tables.get(lang)![name] ?? ''
}

/** The clips that say an amount in a language, in order, or null when they don't cover it. */
export function phrasesForLang(lang: ClipLang, amount: number): string[] | null {
  const cents = Math.round(amount * 100)
  if (!Number.isFinite(cents) || cents <= 0) return null
  const dollars = Math.floor(cents / 100), c = cents % 100
  if (dollars >= 100_000) return null
  const out = ['received']
  if (dollars === 1) out.push(c ? 'one_dollar_and' : 'one_dollar_on')
  else if (dollars > 0) {
    const k = Math.floor(dollars / 1000), h = Math.floor((dollars % 1000) / 100), t = dollars % 100
    if (k) out.push(lang === 'pt' && ((h && !t) || (!h && t)) ? `te${k}` : `t${k}`)
    if (h) out.push(lang === 'es' && h === 1 && t ? 'h1x' : lang === 'pt' && t ? `he${h}` : `h${h}`)
    out.push(t ? `${c ? 'da' : 'do'}${t}` : (c ? 'dollars_and' : 'dollars_on'))
  }
  if (c) out.push(`c${c}`)
  return out
}

/** The words, as shown on the alert card. */
export function spokenLineLang(lang: ClipLang, amount: number): string {
  const names = phrasesForLang(lang, amount)
  const line = names ? names.map(n => clipTextOf(lang, n)).join(' ') : spokenTextLang(lang, amount)
  return lang === 'hi' ? line.replace(/\.$/, '।') : line
}

/** For the device's own speech, when clips can't play. */
export function spokenTextLang(lang: VoiceLang, amount: number): string {
  const amt = amount.toFixed(2).replace(/\.00$/, '')
  switch (lang) {
    case 'hi': return `मेशपोर्ट पर ${amt} डॉलर प्राप्त हुए`
    case 'es': return `Recibido, ${amt} dólares, en MeshPort`
    case 'fr': return `Reçu, ${amt} dollars, sur MeshPort`
    case 'pt': return `Recebido, ${amt} dólares, no MeshPort`
    default: return `Received ${amt} ${amt === '1' ? 'dollar' : 'dollars'} on Mesport`
  }
}
