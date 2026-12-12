import { beforeEach, describe, expect, it, vi } from 'vitest'

const load = vi.fn()
const get = vi.fn()
const rpc = vi.fn()

vi.mock('@fingerprintjs/fingerprintjs', () => ({ default: { load: (o: unknown) => load(o) } }))
vi.mock('./supabase', () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }))

const ID = '0123456789abcdef0123456789abcdef'

async function fresh() {
  vi.resetModules()
  return import('./visitorId')
}

// Tests run in node: a minimal window and localStorage.
const store = new Map<string, string>()
vi.stubGlobal('window', {})
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  clear: () => store.clear(),
})

beforeEach(() => {
  load.mockReset().mockResolvedValue({ get })
  get.mockReset().mockResolvedValue({ visitorId: ID })
  rpc.mockReset().mockResolvedValue({ data: true, error: null })
  localStorage.clear()
})

describe('getVisitorId', () => {
  it('loads the agent once, with its stats request off', async () => {
    const { getVisitorId } = await fresh()
    expect(await getVisitorId()).toBe(ID)
    expect(await getVisitorId()).toBe(ID)
    expect(load).toHaveBeenCalledTimes(1)
    expect(load).toHaveBeenCalledWith({ monitoring: false })
  })

  it('gives null when the library fails or returns something odd', async () => {
    let m = await fresh()
    get.mockRejectedValueOnce(new Error('no canvas'))
    expect(await m.getVisitorId()).toBeNull()
    m = await fresh()
    get.mockResolvedValueOnce({ visitorId: 'not-a-hash' })
    expect(await m.getVisitorId()).toBeNull()
  })
})

describe('noteDevice', () => {
  it('sends the ID once a day per account', async () => {
    const { noteDevice } = await fresh()
    const t = 1_800_000_000_000
    expect(await noteDevice('u1', t)).toBe(true)
    expect(rpc).toHaveBeenCalledWith('note_device', { p_visitor: ID })
    expect(await noteDevice('u1', t + 60_000)).toBe(false)
    expect(await noteDevice('u2', t + 60_000)).toBe(true)
    expect(await noteDevice('u1', t + 25 * 3600_000)).toBe(true)
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it('tries again next time when the server refuses', async () => {
    const { noteDevice } = await fresh()
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'not linked' } })
    expect(await noteDevice('u1', 1000)).toBe(false)
    expect(await noteDevice('u1', 2000)).toBe(true)
  })
})
