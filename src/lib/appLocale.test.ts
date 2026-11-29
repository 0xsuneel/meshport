import { describe, it, expect, afterEach, vi } from 'vitest'
import { appLocale, _resetAppLocale } from './appLocale'

const setLang = (l: string) => vi.spyOn(navigator, 'language', 'get').mockReturnValue(l)

describe('appLocale', () => {
  afterEach(() => { vi.restoreAllMocks(); _resetAppLocale() })
  it('keeps English with the phone region', () => {
    setLang('he-IL'); expect(appLocale()).toBe('en-IL')
    _resetAppLocale(); setLang('de-DE'); expect(appLocale()).toBe('en-DE')
  })
  it('falls back to English', () => {
    setLang('en-US'); expect(appLocale()).toBe('en-US')
    _resetAppLocale(); setLang(''); expect(appLocale()).toBe('en')
  })
  it('writes English month names', () => {
    setLang('he-IL')
    expect(new Date(2026, 10, 29).toLocaleDateString(appLocale(), { month: 'short' })).toMatch(/Nov/)
  })
})
