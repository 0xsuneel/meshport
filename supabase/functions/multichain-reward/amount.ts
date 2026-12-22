// How much a transaction really moved off Arc, read from its receipt.

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const MESSAGE_SENT = '0x8c5261668696ce22758910d05bab8f186d6eb247ceac2af2e82c7dc17669b036'
const MESSAGE_TRANSMITTER_V2 = '0xe737e5cebeeba77efe34d4aa090756590b1ce275'
const GATEWAY_WALLET = '0x0077777d7eba4688bdef3e311b846f25870a19b9'
const ZERO = '0x' + '0'.repeat(40)
// Tokens a transfer can move (6 decimals on their ERC-20 interface).
const TOKENS = [
  '0x3600000000000000000000000000000000000000', // USDC
  '0x89b50855aa3be2f677cd6303cec089b5f319d72a', // EURC
]
/** Less than 1 cent (6 decimals) earns nothing. */
export const MIN_MICRO = 10_000n

export interface ReceiptLog { address?: string; topics?: string[]; data?: string }

const lower = (v: unknown) => String(v ?? '').toLowerCase()
const topicAddr = (t: string | undefined) => (t ? lower('0x' + t.slice(-40)) : '')

/**
 * Micro-units that left Arc for `wallet`; null when it isn't a cross-chain
 * transfer. Per token the smaller of
 *   - what crossed: burned next to a CCTP / CCTPx message (Circle's contracts
 *     burn with a Transfer to the zero address, also through MeshPort's
 *     router), or paid by the wallet into Circle's Gateway,
 *   - what the wallet is down by: sent minus received, so sending to yourself,
 *     or getting it back in the same transaction, counts for nothing.
 * A tiny burn next to a large ordinary payment therefore counts as tiny.
 */
export function movedMicro(logs: ReceiptLog[], wallet: string): bigint | null {
  const me = lower(wallet)
  const message = logs.some(l => lower(l.address) === MESSAGE_TRANSMITTER_V2 && lower(l.topics?.[0]) === MESSAGE_SENT)
  let toGateway = false
  let total = 0n
  for (const token of TOKENS) {
    let crossed = 0n
    let net = 0n
    for (const l of logs) {
      if (lower(l.address) !== token || lower(l.topics?.[0]) !== TRANSFER) continue
      let value: bigint
      try { value = BigInt(l.data || '0x') } catch { continue }
      const from = topicAddr(l.topics?.[1])
      const to = topicAddr(l.topics?.[2])
      if (from === me) net += value
      if (to === me) net -= value
      if (to === ZERO && message) crossed += value
      if (to === GATEWAY_WALLET && from === me) { crossed += value; toGateway = true }
    }
    const moved = crossed < net ? crossed : net
    if (moved > 0n) total += moved
  }
  return message || toGateway ? total : null
}
