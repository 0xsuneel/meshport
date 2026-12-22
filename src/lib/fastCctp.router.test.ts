import { describe, it, expect, vi, beforeEach } from 'vitest'
import { type Hex } from 'viem'

// Transfer USDC from Arc through MeshPortRouter (lib/fastCctp routerBurn):
// ONE signature (an EIP-3009 authorization for exactly amount + fee to the
// router), submitted by MeshPort's relayer - no approve, no wallet transaction.
const ROUTER = '0x7777777777777777777777777777777777777777' as Hex
vi.stubEnv('VITE_ARC_ROUTER', ROUTER)

const GAS_PRICE = 20_000_000_000n // 20 gwei (Arc gas is USDC, 18 dp)
const send = vi.fn()
const iris = vi.fn()
vi.mock('./arc', () => ({ arcRpcJson: async () => ({ result: '0x0' }) }))
vi.mock('./arcService', () => ({ relayArcSend: (...a: any[]) => send(...a), waitForConfirmation: async () => ({ state: 'success' }), currentGasPrice: async () => GAS_PRICE }))
vi.mock('./cctpTracker', async (orig) => ({ ...(await orig<any>()), fetchIrisMessage: (...a: any[]) => iris(...a) }))
vi.mock('./cctpRecovery', () => ({ finishCctpMintViaRelayer: async () => null }))
vi.mock('@/lib/supabase', () => ({ authApiHeaders: async () => ({ 'Content-Type': 'application/json' }) }))

let relayAnswer: () => Promise<Response>
const relayed: any[] = []
vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { relayed.push(JSON.parse(String(init.body))); return relayAnswer() }))

const { routerFee, arcRouterAddress } = await import('./fastCctp')

const H = (n: number) => ('0x' + String(n).padStart(64, '0')) as Hex

describe('MeshPortRouter on Arc (off since 22 Dec 2026)', () => {
  beforeEach(() => {
    send.mockReset(); iris.mockReset(); relayed.length = 0
    relayAnswer = async () => new Response(JSON.stringify({ txHash: H(9) }), { status: 200 })
    iris.mockResolvedValue({ status: 'complete', message: '0xab', attestation: '0xcd', forwardState: 'COMPLETE', forwardTxHash: H(3) })
  })

  it('the Arc router is off: ignored even when VITE_ARC_ROUTER is set, so Transfer goes direct', () => {
    expect(arcRouterAddress()).toBeNull()
  })

  it('the fee: 0.2% of the amount, min $0.01, cap $5 - never below the gas × 1.15', () => {
    expect(routerFee(GAS_PRICE, 10_000_000n)).toBe(20_000n)          // $10 → 0.2% = $0.02
    expect(routerFee(GAS_PRICE, 1_000_000n)).toBe(10_000n)           // $1 → 0.2% = $0.002 → the $0.01 minimum
    expect(routerFee(GAS_PRICE, 1_000_000_000n)).toBe(2_000_000n)    // $1,000 → $2
    expect(routerFee(GAS_PRICE, 10_000_000_000n)).toBe(5_000_000n)   // $10,000 → $20 → the $5 cap
    // Gas alone above the cap (absurd gas price): the fee follows the gas, × 1.15 - never a loss.
    const hugeGas = 100_000_000_000_000n // 100k gwei: 300k gas = 30 USDC
    expect(routerFee(hugeGas, 10_000_000_000n)).toBe(34_500_000n)
  })
})
