// meshport.xyz/privacy is a plain page (public/privacy.html) so it reads in
// full without the app's scripts (Google's OAuth branding review needs that).
// Its text must be the app's own Privacy Policy: run `npm run privacy:page`
// after changing PrivacyContent.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { PrivacyContent } from '@/features/profile/TermsPrivacyPage'

describe('public/privacy.html', () => {
  const page = readFileSync(resolve(__dirname, '../../public/privacy.html'), 'utf8')
  it('has the same Privacy Policy as the app (run npm run privacy:page)', () => {
    const inPage = page.split('<!-- privacy-content:start -->')[1]?.split('<!-- privacy-content:end -->')[0]
    expect(inPage).toBe(renderToStaticMarkup(<PrivacyContent />))
  })
  it('says how Google sign-in data is used', () => {
    expect(page).toContain('Google sign-in and your Google data')
    expect(page).toContain('Google API Services User Data Policy')
  })
})
