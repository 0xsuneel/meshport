// MeshPort's text is English, so dates and times are written in English too -
// but in the order and clock of the phone's region (en-IL, en-DE, en-IN: day
// first, 24-hour where that's the custom). Formatting with the phone's own
// language put Hebrew / Vietnamese month names inside English sentences and
// garbled right-to-left ranges (29 Nov agent test).
let cached: string | null = null

export function appLocale(): string {
  if (cached) return cached
  let out = 'en'
  try {
    const lang = typeof navigator !== 'undefined' ? navigator.language : ''
    const region = lang ? new Intl.Locale(lang).maximize().region : undefined
    if (region) {
      const tag = `en-${region}`
      out = Intl.DateTimeFormat.supportedLocalesOf([tag]).length ? tag : 'en'
    }
  } catch { out = 'en' }
  cached = out
  return out
}

/** Tests only. */
export function _resetAppLocale() { cached = null }
