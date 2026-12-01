// Voice alerts: which recorded phrases say an amount, and the device-speech
// fallback when the clips can't play.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type Spoken = { text: string; lang: string; voice: unknown; volume: number }

function fakeBrowser(voiceLangs: string[], opts: { speech?: boolean } = {}) {
  const spoken: Spoken[] = []
  const utterances: Array<{ onend: (() => void) | null }> = []
  const cancel = vi.fn()
  const vibrate = vi.fn()
  const voices = voiceLangs.map(lang => ({ lang, name: lang }))
  class Utterance { text: string; lang = ''; voice: unknown = null; volume = 1; rate = 1; onend: any; onerror: any
    constructor(t: string) { this.text = t } }
  const synth = {
    paused: false, resume: vi.fn(), cancel, getVoices: () => voices, addEventListener: vi.fn(),
    speak: (u: Utterance) => { spoken.push({ text: u.text, lang: u.lang, voice: u.voice, volume: u.volume }); utterances.push(u) },
  }
  // No AudioContext: the clips can't play, so the device speaks instead.
  const win: any = { addEventListener: vi.fn() }
  if (opts.speech !== false) win.speechSynthesis = synth
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { addEventListener: vi.fn(), visibilityState: 'visible' })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
  vi.stubGlobal('navigator', { vibrate })
  vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
  return { spoken, utterances, cancel, vibrate, win }
}

async function load() {
  vi.resetModules()
  return import('./voiceAlerts')
}

describe('phrasesFor', () => {
  it('joins recorded phrases for each part of the amount', async () => {
    const { phrasesFor } = await load()
    expect(phrasesFor(7)).toEqual(['received', 'do7'])
    expect(phrasesFor(1)).toEqual(['received', 'one_dollar_on'])
    expect(phrasesFor(1.25)).toEqual(['received', 'one_dollar_and', 'c25'])
    expect(phrasesFor(24.5)).toEqual(['received', 'da24', 'c50'])
    expect(phrasesFor(312.05)).toEqual(['received', 'h3', 'da12', 'c5'])
    expect(phrasesFor(1250)).toEqual(['received', 't1', 'h2', 'do50'])
    expect(phrasesFor(1000)).toEqual(['received', 't1', 'dollars_on'])
    expect(phrasesFor(1200.4)).toEqual(['received', 't1', 'h2', 'dollars_and', 'c40'])
    expect(phrasesFor(1001)).toEqual(['received', 't1', 'do1'])
    expect(phrasesFor(99_999.99)).toEqual(['received', 't99', 'h9', 'da99', 'c99'])
    expect(phrasesFor(0.5)).toEqual(['received', 'c50'])
    expect(phrasesFor(0.01)).toEqual(['received', 'c1'])
  })

  it('rounds to cents', async () => {
    const { phrasesFor } = await load()
    expect(phrasesFor(24.499)).toEqual(['received', 'da24', 'c50'])
    expect(phrasesFor(0.999)).toEqual(['received', 'one_dollar_on'])
  })

  it('every clip it names exists', async () => {
    const { phrasesFor } = await load()
    const { readdirSync } = await import('node:fs')
    const have = new Set(readdirSync('public/voice/emma2').map(f => f.replace(/\.mp3$/, '')))
    // The chime is the success-screen sound, made in code (feedback.ts) - no file.
    expect(have.has('chime')).toBe(false)
    for (let cents = 1; cents < 10_000_000; cents += 997) {
      for (const name of phrasesFor(cents / 100)!) expect(have.has(name), name).toBe(true)
    }
    for (const amt of [0.01, 0.99, 1, 1.01, 7, 20, 100, 101.01, 1000, 1001, 1200, 12345.67, 99999.99]) {
      for (const name of phrasesFor(amt)!) expect(have.has(name), name).toBe(true)
    }
  })

  it('the voice pack lists exactly the clips in the folder', async () => {
    const { VOICE_CLIPS } = await load()
    const { readdirSync } = await import('node:fs')
    const files = readdirSync('public/voice/emma2').map(f => f.replace(/\.mp3$/, '')).sort()
    expect([...VOICE_CLIPS].sort()).toEqual(files)
  })

  it('leaves amounts the clips do not cover to device speech', async () => {
    const { phrasesFor } = await load()
    expect(phrasesFor(100_000)).toBeNull()
    expect(phrasesFor(0)).toBeNull()
    expect(phrasesFor(Number.NaN)).toBeNull()
  })
})

describe('speakPayment', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  beforeEach(() => { vi.useRealTimers() })
  const flush = () => new Promise(r => setTimeout(r, 0))

  it('falls back to an English device voice, preferring British', async () => {
    const b = fakeBrowser(['en-US', 'en-GB', 'hi-IN'])
    const v = await load()
    v.speakPayment(5.5)
    await flush()
    expect(b.spoken).toEqual([expect.objectContaining({ text: 'Received 5.50 dollars on Mesport', lang: 'en-GB' })])
  })

  it('queues two payments instead of cutting the first off', async () => {
    const b = fakeBrowser(['en-IN'])
    const v = await load()
    v.speakPayment(1)
    v.speakPayment(2)
    await flush()
    expect(b.spoken.map(s => s.text)).toEqual(['Received 1 dollar on Mesport', 'Received 2 dollars on Mesport'])
    expect(b.cancel).not.toHaveBeenCalled()
  })

  it('still vibrates where there is no speech, and stays quiet when off', async () => {
    const b = fakeBrowser([], { speech: false })
    const v = await load()
    v.setVoiceAlerts({ enabled: true })
    v.speakPayment(3)
    expect(b.vibrate).toHaveBeenCalledTimes(1)
    v.setVoiceAlerts({ enabled: false })
    v.speakPayment(3)
    expect(b.vibrate).toHaveBeenCalledTimes(1)
  })

  it('resolves when its alert has finished (the card waits for its voice)', async () => {
    const b = fakeBrowser(['en-GB'])
    const v = await load()
    let done = false
    void v.speakPayment(4).then(() => { done = true })
    await flush(); await flush()
    expect(b.spoken.map(s => s.text)).toEqual(['Received 4 dollars on Mesport'])
    expect(done).toBe(false)
    b.utterances[0].onend?.()
    await flush()
    expect(done).toBe(true)
  })

  it('resolves at once when alerts are off', async () => {
    fakeBrowser(['en-GB'])
    const v = await load()
    v.setVoiceAlerts({ enabled: false })
    await expect(v.speakPayment(4)).resolves.toBeUndefined()
  })

  it('listens for the first tap to unlock sound', async () => {
    const b = fakeBrowser(['en-IN'])
    await load()
    const events = b.win.addEventListener.mock.calls.map((c: unknown[]) => c[0])
    expect(events).toEqual(expect.arrayContaining(['pointerdown', 'touchend', 'keydown']))
  })
})

describe('prefetchVoicePack', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('downloads every clip once, then not again on this device', async () => {
    fakeBrowser([])
    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } })
    const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(1) }))
    vi.stubGlobal('fetch', fetch)
    const v = await load()
    await v.prefetchVoicePack()
    expect(fetch).toHaveBeenCalledTimes(v.VOICE_CLIPS.length)
    expect(new Set(fetch.mock.calls.map((c: unknown[]) => c[0])).size).toBe(v.VOICE_CLIPS.length)
    await v.prefetchVoicePack()
    expect(fetch).toHaveBeenCalledTimes(v.VOICE_CLIPS.length)
  })

  it('a failed clip leaves the pack to be tried again', async () => {
    fakeBrowser([])
    const store: Record<string, string> = {}
    vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } })
    let n = 0
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: n++ !== 3, arrayBuffer: async () => new ArrayBuffer(1) })))
    const v = await load()
    await v.prefetchVoicePack()
    expect(store.meshport_voice_pack).toBeUndefined()
  })
})

describe('spokenLine and payment alert settings', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  it('writes out exactly what the clips say', async () => {
    fakeBrowser([])
    const { spokenLine } = await load()
    expect(spokenLine(24.5)).toBe('Received, twenty four dollars and fifty cents, on MeshPort.')
    expect(spokenLine(1)).toBe('Received, one dollar, on MeshPort.')
    expect(spokenLine(1250)).toBe('Received, one thousand two hundred fifty dollars, on MeshPort.')
    expect(spokenLine(1200.4)).toBe('Received, one thousand two hundred dollars and forty cents, on MeshPort.')
    expect(spokenLine(0.01)).toBe('Received, one cent, on MeshPort.')
    expect(spokenLine(150000)).toBe('Received, 150000 dollars, on MeshPort.')
  })
  it('vibrate off: no buzz; below the minimum: no words, just the chime; a test always speaks', async () => {
    const b = fakeBrowser(['en-GB'])
    const v = await load()
    v.setVoiceAlerts({ enabled: true, vibrate: false, minAmount: 5 })
    expect(v.isSpoken(2)).toBe(false)
    expect(v.isSpoken(5)).toBe(true)
    v.speakPayment(2)
    await new Promise(r => setTimeout(r, 0))
    expect(b.vibrate).not.toHaveBeenCalled()
    expect(b.spoken).toEqual([])
    v.speakPayment(5)
    v.speakPayment(1, { test: true })
    await new Promise(r => setTimeout(r, 0))
    expect(b.spoken).toHaveLength(2)
  })
})

describe('an alert the phone blocks (no tap yet) is said on the next tap', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const flush = () => new Promise(r => setTimeout(r, 0))
  // A tap: every pointerdown listener the page registered (the sound one among them).
  const tapHandler = (win: any) => () => win.addEventListener.mock.calls.filter((c: any[]) => c[0] === 'pointerdown').forEach((c: any[]) => c[1]())

  it('speech refused (not-allowed): reported blocked, spoken on the next tap', async () => {
    const b = fakeBrowser(['en-GB'])
    const v = await load()
    const outcomes: string[] = []
    void v.speakPayment(4, { onOutcome: o => outcomes.push(o) })
    await flush(); await flush()
    ;(b.utterances[0] as any).onerror?.({ error: 'not-allowed' })
    await flush()
    expect(outcomes).toEqual(['blocked'])
    tapHandler(b.win)()
    await flush(); await flush()
    expect(b.spoken.map(s => s.text)).toEqual(['Received 4 dollars on Mesport', 'Received 4 dollars on Mesport'])
    ;(b.utterances[1] as any).onend?.()
    await flush()
    expect(outcomes).toEqual(['blocked', 'tap'])
  })

  it('page never tapped (Chrome blocks speech): not attempted, waits for the tap', async () => {
    const b = fakeBrowser(['en-GB'])
    vi.stubGlobal('navigator', { vibrate: vi.fn(), userActivation: { hasBeenActive: false } })
    const v = await load()
    const outcomes: string[] = []
    void v.speakPayment(7, { onOutcome: o => outcomes.push(o) })
    await flush(); await flush()
    expect(b.spoken).toEqual([])
    expect(outcomes).toEqual(['blocked'])
    vi.stubGlobal('navigator', { vibrate: vi.fn(), userActivation: { hasBeenActive: true } })
    tapHandler(b.win)()
    await flush(); await flush()
    expect(b.spoken.map(s => s.text)).toEqual(['Received 7 dollars on Mesport'])
  })

  it('spoken normally: reported as speech', async () => {
    const b = fakeBrowser(['en-GB'])
    const v = await load()
    const outcomes: string[] = []
    void v.speakPayment(3, { onOutcome: o => outcomes.push(o) })
    await flush(); await flush()
    b.utterances[0].onend?.()
    await flush()
    expect(outcomes).toEqual(['speech'])
  })
})

