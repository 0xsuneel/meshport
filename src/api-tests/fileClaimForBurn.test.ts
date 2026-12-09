// A gasless Bring is filed in History by the relay itself, right after the
// burn - so an app closed in between still shows it (9 Dec).
import { describe, it, expect, vi } from 'vitest'

vi.stubEnv('SUPABASE_URL', 'https://db.example')
vi.stubEnv('SUPABASE_ANON_KEY', 'anon')
vi.mock('@vercel/functions', () => ({ waitUntil: () => {} }))
const { fileClaimForBurn } = await import('../../api/bridge-relay')

const WALLET = '0x0BAF9B2C44F377208B3C5F833AFBAB8414D69D5D'
const TX = '0x25ae174cbe93effc726dc7c3781eb541da3798ea878ad2c280a20e242d800118'

describe('fileClaimForBurn', () => {
  it('files the claim as the person, with the burned amount and the fee', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }))
    await fileClaimForBurn('Bearer user-jwt', WALLET, 'Ethereum_Sepolia', TX, 2_000_000n, 50_000n, f as any)
    expect(f).toHaveBeenCalledTimes(1)
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://db.example/functions/v1/claim-submit')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer user-jwt')
    expect(JSON.parse(String(init.body))).toEqual({
      walletAddress: WALLET.toLowerCase(), sourceChain: 'Ethereum_Sepolia', amount: 1.95, txHash: TX, meshportFee: 0.05,
    })
  })

  it('does nothing without a sign-in, and never throws', async () => {
    const f = vi.fn(async () => { throw new Error('offline') })
    await fileClaimForBurn('', WALLET, 'Ethereum_Sepolia', TX, 2_000_000n, 50_000n, f as any)
    expect(f).not.toHaveBeenCalled()
    await expect(fileClaimForBurn('Bearer x', WALLET, 'Ethereum_Sepolia', TX, 2_000_000n, 50_000n, f as any)).resolves.toBeUndefined()
  })
})
