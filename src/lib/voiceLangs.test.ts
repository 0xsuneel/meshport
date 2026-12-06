import { describe, it, expect } from 'vitest'
import { spokenLineLang, phrasesForLang, clipTable, frWords, esWords, ptWords, hiWords } from './voiceLangs'

describe('voice alert languages', () => {
  it('Spanish: cien / ciento, apocope', () => {
    expect(spokenLineLang('es', 24.5)).toBe('Recibido, veinticuatro dólares con cincuenta centavos, en MeshPort.')
    expect(spokenLineLang('es', 100)).toBe('Recibido, cien dólares, en MeshPort.')
    expect(spokenLineLang('es', 121)).toBe('Recibido, ciento veintiún dólares, en MeshPort.')
    expect(spokenLineLang('es', 21000)).toBe('Recibido, veintiún mil dólares, en MeshPort.')
    expect(spokenLineLang('es', 1)).toBe('Recibido, un dólar, en MeshPort.')
    expect(spokenLineLang('es', 0.01)).toBe('Recibido, un centavo, en MeshPort.')
    expect(esWords(31)).toBe('treinta y un')
  })
  it('French numbers', () => {
    expect(frWords(71)).toBe('soixante et onze')
    expect(frWords(80)).toBe('quatre-vingts')
    expect(frWords(81)).toBe('quatre-vingt-un')
    expect(frWords(97)).toBe('quatre-vingt-dix-sept')
    expect(frWords(21)).toBe('vingt et un')
    expect(spokenLineLang('fr', 1250.75)).toBe('Reçu, mille deux cent cinquante dollars et soixante-quinze centimes, sur MeshPort.')
    expect(spokenLineLang('fr', 80000)).toBe('Reçu, quatre-vingt mille dollars, sur MeshPort.')
  })
  it('Portuguese joins with "e"', () => {
    expect(spokenLineLang('pt', 1200)).toBe('Recebido, mil e duzentos dólares, no MeshPort.')
    expect(spokenLineLang('pt', 1050)).toBe('Recebido, mil e cinquenta dólares, no MeshPort.')
    expect(spokenLineLang('pt', 1250)).toBe('Recebido, mil duzentos e cinquenta dólares, no MeshPort.')
    expect(spokenLineLang('pt', 100)).toBe('Recebido, cem dólares, no MeshPort.')
    expect(spokenLineLang('pt', 125.5)).toBe('Recebido, cento e vinte e cinco dólares e cinquenta centavos, no MeshPort.')
    expect(ptWords(42)).toBe('quarenta e dois')
  })
  it('Hindi word order', () => {
    expect(spokenLineLang('hi', 24.5)).toBe('मेशपोर्ट पर चौबीस डॉलर और पचास सेंट प्राप्त हुए।')
    expect(spokenLineLang('hi', 1200)).toBe('मेशपोर्ट पर एक हज़ार दो सौ डॉलर प्राप्त हुए।')
    expect(hiWords(99)).toBe('निन्यानवे')
    expect(hiWords(50)).toBe('पचास')
  })
  it('every phrase it asks for exists', () => {
    for (const lang of ['es', 'fr', 'pt', 'hi'] as const) {
      const t = clipTable(lang)
      for (let cents = 1; cents < 10_000_000; cents += 7919) {
        for (const name of phrasesForLang(lang, cents / 100)!) expect(t[name], `${lang} ${name}`).toBeTruthy()
      }
      expect(phrasesForLang(lang, 100000)).toBeNull()
    }
  })
})

describe('voice alerts in the chosen language', () => {
  it('says and writes the amount in that language', async () => {
    const v = await import('./voiceAlerts')
    v.setVoiceAlerts({ lang: 'es' })
    expect(v.spokenLine(24.5)).toBe('Recibido, veinticuatro dólares con cincuenta centavos, en MeshPort.')
    expect(v.spokenText(3)).toBe('Recibido, 3 dólares, en MeshPort')
    v.setVoiceAlerts({ lang: 'en' })
    expect(v.spokenLine(24.5)).toBe('Received, twenty four dollars and fifty cents, on MeshPort.')
  })
})
