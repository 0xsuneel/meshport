import { movedMicro, type ReceiptLog } from './amount.ts'

function assertEquals(actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`)
}

const ME = '0x0baf9b2c44f377208b3c5f833afbab8414d69d5d'
const FRIEND = '0x1111111111111111111111111111111111111111'
const ROUTER = '0xc5567a5e3370d4dbfb0540025078e283e36a363d'
const MINTER = '0xb43db544e2c27092c107639ad201b3defabcf192'
const GATEWAY = '0x0077777d7eba4688bdef3e311b846f25870a19b9'
const ZERO = '0x' + '0'.repeat(40)
const USDC = '0x3600000000000000000000000000000000000000'
const EURC = '0x89b50855aa3be2f677cd6303cec089b5f319d72a'
const pad = (a: string) => '0x' + a.slice(2).padStart(64, '0')
const t = (from: string, to: string, micro: number, address = USDC): ReceiptLog => ({
  address, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', pad(from), pad(to)],
  data: '0x' + micro.toString(16).padStart(64, '0'),
})
const message: ReceiptLog = {
  address: '0xe737E5cEBEEBa77EFE34D4aa090756590b1CE275',
  topics: ['0x8c5261668696ce22758910d05bab8f186d6eb247ceac2af2e82c7dc17669b036'], data: '0x',
}

Deno.test('a real transfer through the router counts in full (Arc tx 0x2bf502f0…)', () => {
  assertEquals(movedMicro([t(ME, ROUTER, 10120121), t(ROUTER, MINTER, 10120121), t(MINTER, ZERO, 10120121), message], ME), 10120121n)
})
Deno.test('a Gateway deposit counts', () => {
  assertEquals(movedMicro([t(ME, GATEWAY, 5_000_000)], ME), 5_000_000n)
})
Deno.test('EURC burned over CCTPx counts', () => {
  assertEquals(movedMicro([t(ME, ZERO, 2_000_000, EURC), message], ME), 2_000_000n)
})
Deno.test('a tiny burn next to large transfers counts as tiny', () => {
  assertEquals(movedMicro([t(ME, ME, 500_000_000), t(ME, FRIEND, 200_000_000), t(ME, ZERO, 1), message], ME), 1n)
})
Deno.test('a tiny Gateway deposit next to a large transfer counts as tiny', () => {
  assertEquals(movedMicro([t(ME, FRIEND, 200_000_000), t(ME, GATEWAY, 1)], ME), 1n)
})
Deno.test('money that comes back in the same transaction does not count', () => {
  assertEquals(movedMicro([t(ME, GATEWAY, 100_000_000), t(FRIEND, ME, 100_000_000)], ME), 0n)
})
Deno.test('another token cannot stand in for the one that was burned', () => {
  assertEquals(movedMicro([t(ME, FRIEND, 100_000_000), t(FRIEND, ZERO, 100_000_000, EURC), message], ME), 0n)
})
Deno.test('an ordinary payment is not a transfer; bad data does not throw', () => {
  assertEquals(movedMicro([t(ME, FRIEND, 1_000_000)], ME), null)
  assertEquals(movedMicro([{ ...t(ME, GATEWAY, 1), data: '0xzz' }], ME), null)
})
