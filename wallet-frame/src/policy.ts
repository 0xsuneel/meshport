// wallet-frame/src/policy.ts
//
// What a signature request can move out of the wallet, read by the frame
// itself. Two uses:
//
//   spend limits ('confirm:begin' with a scope): the person approved "up to
//   N USDC / EURC / cirBTC may leave my wallet in the next 2 minutes" on
//   confirm.html. Each request in that window is decoded here - token
//   transfers, approvals and permits, transfer authorizations, Gateway burn
//   intents, Arc's native USDC - and counted against the limit. A request
//   this file can't read is allowed only when it can't move tokens by itself
//   (no token-moving call, no unlimited approval, not Permit2, not a Safe)
//   and goes to a contract the scope names. Anything else is refused, and
//   the app asks for that exact request on confirm.html.
//
//   exact requests ('confirm:begin' with a request): what confirm.html shows
//   for one signature request, read from its own fields.
//
// Tokens are known by address (USDC on every chain MeshPort uses, Arc's
// EURC and cirBTC); their decimals come from this bundle, never the app.

import { decodeFunctionData, encodeAbiParameters, formatUnits, getAddress, keccak256, toBytes, type Hex } from 'viem'
import { ARC_TOKENS, EXTERNAL_CHAINS } from '@/blockchain/chains'
import { ARC_CHAIN_ID, describeIntent, type IntentView } from './intent'

export type Asset = 'USDC' | 'EURC' | 'cirBTC'
export const ASSETS: Asset[] = ['USDC', 'EURC', 'cirBTC']
/** Spends are counted in 18-decimal units, whatever the token's own decimals. */
export const SCALE = 18

const TOKENS = new Map<string, { asset: Asset; decimals: number }>()
TOKENS.set(ARC_TOKENS.USDC.contract.toLowerCase(), { asset: 'USDC', decimals: 6 })
TOKENS.set(ARC_TOKENS.EURC.contract.toLowerCase(), { asset: 'EURC', decimals: ARC_TOKENS.EURC.decimals })
TOKENS.set(ARC_TOKENS.cirBTC.contract.toLowerCase(), { asset: 'cirBTC', decimals: ARC_TOKENS.cirBTC.decimals })
for (const c of Object.values(EXTERNAL_CHAINS)) TOKENS.set(c.usdc.toLowerCase(), { asset: 'USDC', decimals: c.decimals })
TOKENS.set('0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', { asset: 'USDC', decimals: 6 }) // Ethereum mainnet

/**
 * EURC / cirBTC on the chains MeshPort brings them FROM (Bring signs a
 * ReceiveWithAuthorization / Permit for the token on the SOURCE chain). Pinned
 * here, never taken from the app: the frame must know the contract and its
 * decimals itself to count the signature against the person's limit. Missing
 * here, Bring of EURC/cirBTC was refused as "a signature this wallet can't
 * read" and asked for the passcode a second time.
 * EURC: Circle's published testnet addresses
 * (developers.circle.com/stablecoins/eurc-contract-addresses).
 * cirBTC: Circle publishes Arc (ARC_TOKENS) and Ethereum Sepolia only; add
 * another source chain's contract below once Circle lists it.
 */
const EXTERNAL_TOKEN_DEPLOYMENTS: ReadonlyArray<readonly [string, Asset, number]> = [
  ['0x5E44db7996c682E92a960b65AC713a54AD815c6B', 'EURC', 6], // Avalanche Fuji
  ['0x08210F9170F89Ab7658F0B5E3fF39b0E03C594D4', 'EURC', 6], // Ethereum Sepolia
  ['0x808456652fdb597867f38412077A9182bf77359F', 'EURC', 6], // Base Sepolia
  ['0xe479EcA5740Ac65d6E1823bea2f1C08Bc14e954F', 'EURC', 6], // World Chain Sepolia
  // cirBTC (8 decimals): developers.circle.com/assets/cirbtc-contract-addresses
  ['0x3a3fe695F684Bf9b9e43CF43C2b895Ea5e392bB3', 'cirBTC', 8], // Ethereum Sepolia
]
for (const [address, asset, decimals] of EXTERNAL_TOKEN_DEPLOYMENTS) TOKENS.set(address.toLowerCase(), { asset, decimals })

/** Circle's contracts MeshPort's flows call (App Kit's swap adapter, CCTP v2, Gateway). Named by this bundle. */
export const CIRCLE_CONTRACTS = new Map<string, string>([
  ['0xbbd70b01a1cabc96d5b7b129ae1aaabdf50dd40b', 'Circle swap'],
  ['0x7fb8c7260b63934d8da38af902f87ae6e284a845', 'Circle swap'],
  ['0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa', 'Circle CCTP'],
  ['0x28b5a0e9c621a5badaa536219b3a228c8168cf5d', 'Circle CCTP'],
  ['0xe737e5cebeeba77efe34d4aa090756590b1ce275', 'Circle CCTP'],
  ['0x81d40f21f12a8f0e3252bccb954d722d4c464b64', 'Circle CCTP'],
  ['0x0077777d7eba4688bdef3e311b846f25870a19b9', 'Circle Gateway'],
  ['0x77777777dcc4d5a8b6e418fd04d8997ef11000ee', 'Circle Gateway'],
  ['0x0022222abe238cc2c7bb1f21003f0a260052475b', 'Circle Gateway'],
  ['0x2222222d7164433c4c09b0b0d809a9b52c04c205', 'Circle Gateway'],
  // Circle Bridge Kit's bridge contract (@circle-fin/bridge-kit chains:
  // BRIDGE_CONTRACT_EVM_TESTNET / _MAINNET): kit.bridge() burns through it.
  // It moves USDC only through the approval the person gave it, which the
  // limit counts. Missing here, a CCTP transfer (Arc -> Solana, 13 Nov) asked
  // for the passcode a second time mid-burn: "A contract this wallet does
  // not recognise".
  // Circle's CrossChainTokenService (CCTPx; testnet, the same address on every
  // chain): an EURC / cirBTC transfer approves the token to it and calls
  // crossChainTransfer with the fee as the chain's native coin. Missing here,
  // those transfers were refused mid-way and asked for the passcode again.
  ['0x63753e722bd2c2a5df6ee19c5106662208b81077', 'Circle CCTPx'],
  ['0xc5567a5e3370d4dbfb0540025078e283e36a363d', 'Circle Bridge Kit'],
  ['0xb3fa262d0fb521cc93be83d87b322b8a23daf3f0', 'Circle Bridge Kit'],
])
/**
 * Circle contracts that take the person's tokens through an allowance (the
 * swap adapter, CCTP's TokenMessenger, Bridge Kit, CCTPx and its token
 * managers). Counting the approval and leaving the call at nothing let an
 * allowance left over from before - a swap or burn that failed after its
 * approval, or an old one for another token - be spent again by a call the
 * limit didn't count (audit 7 Dec). So it's the other way round: an approval
 * or Permit to one of these counts as nothing (an unlimited one still counts
 * in full), and the call itself is read - which token, how much - and counted.
 * A call to one of them the wallet can't read is refused.
 */
const SWAP_ADAPTERS = ['0xbbd70b01a1cabc96d5b7b129ae1aaabdf50dd40b', '0x7fb8c7260b63934d8da38af902f87ae6e284a845']
const TOKEN_MESSENGERS = ['0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa', '0x28b5a0e9c621a5badaa536219b3a228c8168cf5d']
const BRIDGE_KITS = ['0xc5567a5e3370d4dbfb0540025078e283e36a363d', '0xb3fa262d0fb521cc93be83d87b322b8a23daf3f0']
const CCTPX_SERVICE = '0x63753e722bd2c2a5df6ee19c5106662208b81077'
/**
 * CCTPx's token managers - what an EURC / cirBTC transfer approves
 * (CrossChainTokenService.resolveTokenManager, read 7 Dec 2026 on Arc testnet,
 * Ethereum Sepolia, Base Sepolia, Avalanche Fuji and World Chain Sepolia:
 * the same two addresses on every one).
 * The service pulls through them, so the transfer call is what is counted.
 */
const CCTPX_MANAGERS = ['0xe5d6eacf2ed5a7f81cc89d2a216f004092c0c2e0', '0xb995f4060c38b7608626d0ccabe547cdc2c7390a']
/** CCTPx token ids (src/lib/gaslessToken CCTPX_TOKEN_IDS) → what they are. */
const CCTPX_TOKENS = new Map<string, { asset: Asset; decimals: number }>([
  ['0x2587821a0ee7daa174b95436b5dab1731cfa1844775b010217d3c0dd02a4eecd', { asset: 'EURC', decimals: 6 }],
  ['0x7c27b7b6485f3ea49b7d1a439e288d3c3116f533302afabb7e372dfc0770cc7d', { asset: 'cirBTC', decimals: 8 }],
])
/** Spenders whose approval counts as nothing: the call that uses it is read and counted instead. */
export const PULL_SPENDERS = new Set([...SWAP_ADAPTERS, ...TOKEN_MESSENGERS, ...BRIDGE_KITS, CCTPX_SERVICE, ...CCTPX_MANAGERS])

/** Multicall3 (the same address on every chain): Bulk Pay / Pay staff. It holds no allowance from the wallet. */
export const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11'

/**
 * MeshPort's own contracts on Arc - named on the confirm screen so they never
 * read as "a contract this wallet does not recognise". Display only: unlike
 * CIRCLE_CONTRACTS this list never lets a spend limit cover anything more.
 */
export const MESHPORT_CONTRACTS = new Map<string, string>([
  ['0x8921fae7322305011aff1c7409472f5c74eaaf15', 'MeshPort Rewards'],
  ['0xda51a32edfc723e3de9aaf0a452fd2f71e6019f1', 'MeshPort Checkout'],
  ['0x3010518f036ee1bf95da787eee3aaffad95a1794', 'MeshPort Router'],
  ['0x5f88b9edc2d6805ea7a6975aeb151ceebb334022', 'MeshPort P2P Escrow'],
  ['0x53e5c71290dc5147089b7b40679f3d6a164c8c2b', 'MeshPort Refunds'],
])
/**
 * MeshPort's P2P escrow. A buyer marks an order paid, or cancels one, by
 * signing a digest the escrow defines (P2PMeshportEscrowV3.markPaidDigest /
 * cancelDigest): keccak256(abi.encode(escrow, chainId, keccak256(tag),
 * tradeKey)). The app says which order and step; the wallet recomputes the
 * digest from that and names the step only when it is exactly what is signed.
 */
const P2P_ESCROWS = ['0x5f88b9edc2d6805ea7a6975aeb151ceebb334022']
const P2P_STEPS: Record<string, string> = { MARK_PAID: 'Mark order as paid', CANCEL: 'Cancel order' }
function describeP2pDigest(raw: unknown, p2p: unknown): IntentView | null {
  const q = (p2p ?? {}) as { purpose?: unknown; tradeKey?: unknown }
  const purpose = typeof q.purpose === 'string' ? q.purpose : ''
  if (!P2P_STEPS[purpose] || typeof q.tradeKey !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(q.tradeKey)) return null
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw)) return null
  const tag = keccak256(toBytes(`MESHPORT_P2P_${purpose}`))
  for (const escrow of P2P_ESCROWS) {
    const digest = keccak256(encodeAbiParameters(
      [{ type: 'address' }, { type: 'uint256' }, { type: 'bytes32' }, { type: 'bytes32' }],
      [getAddress(escrow), BigInt(ARC_CHAIN_ID), tag, q.tradeKey as Hex]))
    if (digest.toLowerCase() !== raw.toLowerCase()) continue
    return {
      action: P2P_STEPS[purpose], amount: '', token: '', to: MESHPORT_CONTRACTS.get(escrow)!,
      rows: [{ label: 'Moves', value: 'No money - it only records this step on the escrow' }], warnings: [],
    }
  }
  return null
}
const REWARDS_ABI = [{
  type: 'function', name: 'claimRewards', stateMutability: 'nonpayable', outputs: [{ name: 'usdcAmount', type: 'uint256' }],
  inputs: [{ name: 'points', type: 'uint256' }, { name: 'claimId', type: 'bytes32' }, { name: 'signature', type: 'bytes' }],
}] as const
const PERMIT2 = '0x000000000022d473030f116ddee9f6b43ac78ba3'
/**
 * Circle Gateway's wallet contract (testnet, mainnet). Money deposited there
 * is still the person's - their Unified Balance - and only leaves when a
 * burn intent spends it, which is counted. So a deposit to their own
 * balance, and the approval it needs, don't count against a spend limit
 * (a Unified Balance transfer used to count the same money twice and ask
 * for the passcode again). A deposit credited to someone else does count,
 * and any other Gateway wallet call (adding a delegate who could spend the
 * balance, withdrawing) is confirmed on its own.
 */
const GATEWAY_WALLETS = new Set(['0x0077777d7eba4688bdef3e311b846f25870a19b9', '0x77777777dcc4d5a8b6e418fd04d8997ef11000ee'])
const GATEWAY_ABI = [
  { type: 'function', name: 'deposit', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'token', type: 'address' }, { name: 'value', type: 'uint256' }] },
  { type: 'function', name: 'depositFor', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'token', type: 'address' }, { name: 'depositor', type: 'address' }, { name: 'value', type: 'uint256' }] },
  // With a permit / transfer authorization the person signed (Circle's kit
  // uses these on Arc): credited to `owner` / `from`.
  { type: 'function', name: 'depositWithPermit', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'token', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] },
  { type: 'function', name: 'depositWithPermit', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'token', type: 'address' }, { name: 'owner', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'signature', type: 'bytes' }] },
  { type: 'function', name: 'depositWithAuthorization', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'token', type: 'address' }, { name: 'from', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }, { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] },
  { type: 'function', name: 'depositWithAuthorization', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'token', type: 'address' }, { name: 'from', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }, { name: 'signature', type: 'bytes' }] },
] as const
/**
 * Most a single transaction may spend on fees inside a spend limit (native
 * units). On Arc 0.5 USDC: a Circle swap asks for about 1M gas at ~260 gwei
 * (≈0.26 USDC at most, 7 Dec) - the old 0.1 cap refused it mid-swap and asked
 * for the passcode a second time. All fees in one window share FEE_BUDGET_ARC.
 */
const MAX_FEE_ARC = 500_000_000_000_000_000n // 0.5 USDC
/** Most all of one spend limit's Arc transactions may spend on fees together (main.ts counts it). */
export const FEE_BUDGET_ARC = 1_000_000_000_000_000_000n // 1 USDC
const MAX_FEE_OTHER = 10_000_000_000_000_000n // 0.01 of that chain's coin

const TOKEN_ABI = [
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }] },
  { type: 'function', name: 'approve', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'spender', type: 'address' }, { name: 'amount', type: 'uint256' }] },
  { type: 'function', name: 'increaseAllowance', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'spender', type: 'address' }, { name: 'added', type: 'uint256' }] },
  { type: 'function', name: 'transferFrom', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'amount', type: 'uint256' }] },
  { type: 'function', name: 'permit', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'owner', type: 'address' }, { name: 'spender', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] },
  { type: 'function', name: 'transferWithAuthorization', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }, { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] },
  { type: 'function', name: 'receiveWithAuthorization', stateMutability: 'nonpayable', outputs: [], inputs: [{ name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }, { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] },
] as const
// Calls that move tokens or hand out control, whatever contract they go to.
const MOVING = new Set(['0xa9059cbb', '0x095ea7b3', '0x39509351', '0x23b872dd', '0xd505accf', '0xe3ee160e', '0xef55bec6',
  '0xa22cb465', // setApprovalForAll
  '0x6a761202', // Safe execTransaction
  '0x42842e0e', '0xb88d4fde', '0xf242432a', '0x2eb2c2d6', // NFT safe transfers
])

const big = (v: unknown): bigint => (v == null ? 0n : BigInt(v as bigint | string | number))
const to18 = (raw: bigint, decimals: number) => raw * 10n ** BigInt(SCALE - decimals)
const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : '')

export type Spends = Partial<Record<Asset, bigint>>
/**
 * calls: contracts the request calls, which the limit must allow.
 * arcFee: the most an Arc transaction may pay in fees (counted per window).
 * bySignature: the call is a typed-data signature a contract checks (MeshPort's
 * BridgePermit), not a transaction this wallet sends to it.
 */
export type Classified = { ok: true; spends: Spends; calls: string[]; bySignature?: boolean; arcFee?: bigint } | { ok: false; reason: string }
const add = (s: Spends, asset: Asset, amount: bigint) => { s[asset] = (s[asset] ?? 0n) + amount }
const refuse = (reason: string): Classified => ({ ok: false, reason })

const BRIDGE_PARAMS = { name: 'bridgeParams', type: 'tuple', components: [
  { name: 'amount', type: 'uint256' }, { name: 'maxFee', type: 'uint256' }, { name: 'fee', type: 'uint256' },
  { name: 'mintRecipient', type: 'bytes32' }, { name: 'destinationCaller', type: 'bytes32' }, { name: 'burnToken', type: 'address' },
  { name: 'feeRecipient', type: 'address' }, { name: 'destinationDomain', type: 'uint32' }, { name: 'minFinalityThreshold', type: 'uint32' },
] } as const
const PERMIT_PARAMS = { name: 'permitParams', type: 'tuple', components: [{ name: 'deadline', type: 'uint256' }, { name: 'v', type: 'uint8' }, { name: 'r', type: 'bytes32' }, { name: 's', type: 'bytes32' }] } as const
const BURN_ARGS = [
  { name: 'amount', type: 'uint256' }, { name: 'destinationDomain', type: 'uint32' }, { name: 'mintRecipient', type: 'bytes32' },
  { name: 'burnToken', type: 'address' }, { name: 'destinationCaller', type: 'bytes32' }, { name: 'maxFee', type: 'uint256' },
  { name: 'minFinalityThreshold', type: 'uint32' },
] as const
// Circle's own ABIs (@circle-fin/adapter-viem-v2 adapterContractAbi, bridge contract; fastCctpx SERVICE_ABI).
const PULL_ABI = [
  { type: 'function', name: 'execute', stateMutability: 'payable', outputs: [], inputs: [
    { name: 'params', type: 'tuple', components: [
      { name: 'instructions', type: 'tuple[]', components: [
        { name: 'target', type: 'address' }, { name: 'data', type: 'bytes' }, { name: 'value', type: 'uint256' }, { name: 'tokenIn', type: 'address' },
        { name: 'amountToApprove', type: 'uint256' }, { name: 'tokenOut', type: 'address' }, { name: 'minTokenOut', type: 'uint256' },
      ] },
      { name: 'tokens', type: 'tuple[]', components: [{ name: 'token', type: 'address' }, { name: 'beneficiary', type: 'address' }] },
      { name: 'execId', type: 'uint256' }, { name: 'deadline', type: 'uint256' }, { name: 'metadata', type: 'bytes' },
    ] },
    { name: 'tokenInputs', type: 'tuple[]', components: [
      { name: 'permitType', type: 'uint8' }, { name: 'token', type: 'address' }, { name: 'amount', type: 'uint256' }, { name: 'permitCalldata', type: 'bytes' },
    ] },
    { name: 'signature', type: 'bytes' },
  ] },
  { type: 'function', name: 'depositForBurn', stateMutability: 'nonpayable', outputs: [], inputs: BURN_ARGS },
  { type: 'function', name: 'depositForBurnWithHook', stateMutability: 'nonpayable', outputs: [], inputs: [...BURN_ARGS, { name: 'hookData', type: 'bytes' }] },
  { type: 'function', name: 'bridgeWithPreapproval', stateMutability: 'nonpayable', outputs: [], inputs: [BRIDGE_PARAMS] },
  { type: 'function', name: 'bridgeWithPreapprovalAndHook', stateMutability: 'nonpayable', outputs: [], inputs: [BRIDGE_PARAMS, { name: 'hookData', type: 'bytes' }] },
  { type: 'function', name: 'bridgeWithPermit', stateMutability: 'nonpayable', outputs: [], inputs: [BRIDGE_PARAMS, PERMIT_PARAMS] },
  { type: 'function', name: 'bridgeWithPermitAndHook', stateMutability: 'nonpayable', outputs: [], inputs: [BRIDGE_PARAMS, PERMIT_PARAMS, { name: 'hookData', type: 'bytes' }] },
  { type: 'function', name: 'crossChainTransfer', stateMutability: 'payable', outputs: [], inputs: [
    { name: 'tokenId', type: 'bytes32' }, { name: 'amount', type: 'uint256' }, { name: 'destinationDomain', type: 'uint32' },
    { name: 'destinationAddress', type: 'bytes' }, { name: 'destinationCaller', type: 'bytes32' }, { name: 'minFinalityThreshold', type: 'uint32' },
    { name: 'claim', type: 'tuple', components: [{ name: 'signedQuote', type: 'bytes' }, { name: 'refundAddress', type: 'address' }] },
    { name: 'autoExecuteHookData', type: 'bool' }, { name: 'hookData', type: 'bytes' },
  ] },
] as const
/** Which functions each pulling contract may be called with. */
const PULL_FUNCTIONS = new Map<string, Set<string>>([
  ...SWAP_ADAPTERS.map(a => [a, new Set(['execute'])] as const),
  ...TOKEN_MESSENGERS.map(a => [a, new Set(['depositForBurn', 'depositForBurnWithHook'])] as const),
  ...BRIDGE_KITS.map(a => [a, new Set(['bridgeWithPreapproval', 'bridgeWithPreapprovalAndHook', 'bridgeWithPermit', 'bridgeWithPermitAndHook'])] as const),
  [CCTPX_SERVICE, new Set(['crossChainTransfer'])],
])

// Calls that move tokens FROM the address in their first argument:
// ERC-20 transferFrom, ERC-721 / ERC-1155 safeTransferFrom (and batch).
const FROM_FIRST = new Set(['0x23b872dd', '0x42842e0e', '0xb88d4fde', '0xf242432a', '0x2eb2c2d6'])
/** Whether a call (made by a contract this wallet has approved) takes from `self` directly. */
export function takesFrom(self: string, target: string, data: string): boolean {
  const d = lower(data)
  // Permit2 moves whatever allowances the wallet gave there: never from inside a swap.
  if (lower(target) === PERMIT2) return true
  if (!FROM_FIRST.has(d.slice(0, 10))) return false
  return d.length < 74 || '0x' + d.slice(34, 74) === self
}

/** What a call to one of Circle's pulling contracts takes from the wallet, or a reason it can't be read. */
function readPull(self: string, to: string, data: string, spends: Spends): string | null {
  let d: ReturnType<typeof decodeFunctionData<typeof PULL_ABI>>
  try { d = decodeFunctionData({ abi: PULL_ABI, data: data as Hex }) } catch { return 'a call to a Circle contract this wallet can\'t read' }
  if (!PULL_FUNCTIONS.get(to)?.has(d.functionName)) return 'a call to a Circle contract this wallet can\'t read'
  const take = (token: unknown, amount: bigint): string | null => {
    const t = TOKENS.get(lower(token))
    if (!t) return 'a Circle call with a token this wallet doesn\'t know'
    add(spends, t.asset, to18(amount, t.decimals))
    return null
  }
  const a = d.args as readonly any[]
  switch (d.functionName) {
    case 'execute': {
      for (const ti of a[1] as readonly { token: string; amount: bigint }[]) { const r = take(ti.token, big(ti.amount)); if (r) return r }
      // The swap's own steps run from the swap contract's balance. One that
      // takes from this wallet directly (an allowance it holds) would move
      // more than tokenInputs says: refused, whatever Circle signed.
      for (const ins of (a[0] as { instructions: readonly { target: string; data: string }[] }).instructions) {
        if (takesFrom(self, ins.target, ins.data)) return 'a swap step that takes from your wallet directly'
      }
      return null
    }
    case 'depositForBurn': case 'depositForBurnWithHook':
      return take(a[3], big(a[0]))
    case 'crossChainTransfer': {
      const t = CCTPX_TOKENS.get(lower(a[0]))
      if (!t) return 'a CCTPx transfer of a token this wallet doesn\'t know'
      add(spends, t.asset, to18(big(a[1]), t.decimals))
      return null
    }
    default: { // Bridge Kit: the amount and Circle's fee, in the token it burns
      const b = a[0] as { amount: bigint; fee: bigint; burnToken: string }
      return take(b.burnToken, big(b.amount) + big(b.fee))
    }
  }
}

function classifyTransaction(self: string, tx: Record<string, unknown>): Classified {
  if (tx.authorizationList != null || tx.type === 'eip7702' || tx.blobs != null || tx.blobVersionedHashes != null) return refuse('a delegation or blob transaction')
  const chainId = Number(tx.chainId)
  const onArc = chainId === ARC_CHAIN_ID
  const fee = big(tx.gas ?? 0) * big(tx.maxFeePerGas ?? tx.gasPrice)
  if (fee > (onArc ? MAX_FEE_ARC : MAX_FEE_OTHER)) return refuse('an unusually high network fee')
  const spends: Spends = {}
  const value = big(tx.value)
  if (value > 0n) {
    if (!onArc) return refuse("this chain's own coin")
    add(spends, 'USDC', value) // Arc's native coin is USDC (18 decimals)
  }
  const to = lower(tx.to)
  if (!to) return refuse('a contract deployment')
  const data = tx.data == null ? '0x' : lower(tx.data)
  if (data === '0x') return { ok: true, spends, calls: [] }
  const selector = data.slice(0, 10)
  const token = TOKENS.get(to)
  if (token) {
    try {
      const d = decodeFunctionData({ abi: TOKEN_ABI, data: data as Hex })
      const a = d.args as readonly unknown[]
      let amount = 0n
      if (d.functionName === 'approve' || d.functionName === 'increaseAllowance') {
        // Letting Gateway take a set amount for a deposit to this wallet's own
        // Unified Balance (the deposit and its spend are read below / counted
        // as burn intents), or one of Circle's pulling contracts take what the
        // call it makes is counted for (PULL_SPENDERS). An unlimited one still counts in full.
        const spender = lower(a[0])
        amount = (GATEWAY_WALLETS.has(spender) || PULL_SPENDERS.has(spender)) && big(a[1]) < 2n ** 255n ? 0n : big(a[1])
      } else if (d.functionName === 'transfer') amount = big(a[1])
      else if (d.functionName === 'transferFrom') amount = lower(a[0]) === self ? big(a[2]) : 0n
      else if (d.functionName === 'permit' && PULL_SPENDERS.has(lower(a[1])) && big(a[2]) < 2n ** 255n) amount = 0n
      else amount = lower(a[0]) === self ? big(a[2]) : 0n // permit / *WithAuthorization: the owner's value
      add(spends, token.asset, to18(amount, token.decimals))
      return { ok: true, spends, calls: [] }
    } catch { return refuse(`an unrecognised call to the ${token.asset} contract`) }
  }
  if (GATEWAY_WALLETS.has(to)) {
    try {
      const d = decodeFunctionData({ abi: GATEWAY_ABI, data: data as Hex })
      const a = d.args as readonly unknown[]
      const t = TOKENS.get(lower(a[0]))
      if (!t) return refuse('a Gateway deposit of a token this wallet doesn\'t know')
      // Into this wallet's own Unified Balance: still its money. (deposit takes
      // from and credits the sender; the others credit their 2nd argument.)
      if (d.functionName === 'deposit' || lower(a[1]) === self) return { ok: true, spends, calls: [] }
      add(spends, t.asset, to18(big(a[2]), t.decimals)) // credited to someone else
      return { ok: true, spends, calls: [] }
    } catch { return refuse('a Gateway call other than a deposit') }
  }
  if (PULL_FUNCTIONS.has(to)) {
    const why = readPull(self, to, data, spends)
    return why ? refuse(why) : { ok: true, spends, calls: [] }
  }
  if (MOVING.has(selector)) return refuse('a token transfer or approval this wallet can\'t read')
  if (to === PERMIT2) return refuse('a Permit2 call')
  return { ok: true, spends, calls: [to] }
}

function bytes32Address(v: unknown): string {
  const s = lower(v)
  return /^0x[0-9a-f]{64}$/.test(s) ? '0x' + s.slice(26) : ''
}

function classifyTypedData(self: string, td: Record<string, unknown>): Classified {
  const domain = (td.domain ?? {}) as Record<string, unknown>
  const message = (td.message ?? {}) as Record<string, unknown>
  const type = String(td.primaryType ?? '')
  const contract = lower(domain.verifyingContract)
  const spends: Spends = {}
  if (type === 'Permit' || type === 'TransferWithAuthorization' || type === 'ReceiveWithAuthorization') {
    const token = TOKENS.get(contract)
    if (!token) return refuse(`a ${type} for a token this wallet doesn't know`)
    const owner = lower(type === 'Permit' ? message.owner : message.from)
    if (owner !== self) return refuse(`a ${type} for another account`)
    // For a deposit into this wallet's own Unified Balance (Gateway credits the
    // owner): still its money - the burn intent that spends it is counted.
    // An unlimited one still counts in full.
    const toGateway = GATEWAY_WALLETS.has(lower(type === 'Permit' ? message.spender : message.to))
    if (toGateway && big(message.value) < 2n ** 255n) return { ok: true, spends, calls: [] }
    // A Permit for one of Circle's pulling contracts: the call that uses it is counted.
    if (type === 'Permit' && PULL_SPENDERS.has(lower(message.spender)) && big(message.value) < 2n ** 255n) return { ok: true, spends, calls: [] }
    add(spends, token.asset, to18(big(message.value), token.decimals))
    return { ok: true, spends, calls: [] }
  }
  if (type === 'BurnIntent' || type === 'BurnIntentSet') {
    const intents = type === 'BurnIntentSet' ? (message.intents as unknown[] | undefined) ?? [] : [message]
    if (!Array.isArray(intents) || intents.length === 0 || intents.length > 32) return refuse('a malformed Gateway transfer')
    for (const i of intents as Array<Record<string, unknown>>) {
      const spec = (i.spec ?? {}) as Record<string, unknown>
      const token = TOKENS.get(bytes32Address(spec.sourceToken))
      if (!token) return refuse('a Gateway transfer of a token this wallet doesn\'t know')
      add(spends, token.asset, to18(big(spec.value) + big(i.maxFee), token.decimals))
    }
    return { ok: true, spends, calls: [] }
  }
  // MeshPort's router: pairs with a Permit (counted) for the same funds.
  if (type === 'BridgePermit' && domain.name === 'MeshPortRouter' && contract) {
    if (lower(message.from) !== self) return refuse('a bridge permit for another account')
    return { ok: true, spends, calls: [contract], bySignature: true }
  }
  return refuse(`a ${type || 'typed-data'} signature this wallet can't read`)
}

/** What `method(params)` spends from the wallet at `self`, or why a spend limit can't cover it. */
export function classify(self: string, method: string, params: Record<string, unknown>): Classified {
  const me = self.toLowerCase()
  try {
    if (method === 'sign:transaction') {
      const tx = (params.transaction ?? {}) as Record<string, unknown>
      const c = classifyTransaction(me, tx)
      // The most an Arc transaction may pay in fees (USDC): counted against the window's FEE_BUDGET_ARC.
      if (c.ok && Number(tx.chainId) === ARC_CHAIN_ID) c.arcFee = big(tx.gas ?? 0) * big(tx.maxFeePerGas ?? tx.gasPrice)
      return c
    }
    if (method === 'sign:typed-data') return classifyTypedData(me, (params.typedData ?? {}) as Record<string, unknown>)
  } catch { return refuse('a request this wallet can\'t read') }
  if (method === 'solana:sign') return refuse('a Solana transaction')
  if (method === 'passkey:begin') return refuse('a passkey signature')
  return refuse('a message signature')
}

// ── Showing one exact request (confirm.html) ────────────────────────────────
const units = (v: bigint, decimals: number) => {
  const s = formatUnits(v, decimals)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}
const clean = (v: unknown, max = 80) => String(v ?? '').replace(/[^\x20-\x7E]/g, '').slice(0, max)
const named = (address: string) => CIRCLE_CONTRACTS.get(address.toLowerCase()) ?? MESHPORT_CONTRACTS.get(address.toLowerCase()) ?? null
function addrText(a: unknown): string {
  try { const g = getAddress(String(a)); const n = named(g); return n ? `${n} (${g})` : g } catch { return clean(a) }
}

const REWARDS = '0x8921fae7322305011aff1c7409472f5c74eaaf15'
/** claimRewards(uint256,bytes32,bytes) */
const REWARDS_CLAIM = '0x0ed667bc'
function describeTransaction(tx: Record<string, unknown>): IntentView {
  const chainId = Number(tx.chainId)
  const onArc = chainId === ARC_CHAIN_ID
  const fee = big(tx.gas ?? 0) * big(tx.maxFeePerGas ?? tx.gasPrice)
  if (onArc && typeof tx.to === 'string') {
    try {
      const v = describeIntent({ chainId, to: getAddress(tx.to), value: String(big(tx.value)), data: (tx.data ?? '0x') as Hex, maxFee: String(fee > 0n ? fee : 1n) })
      if (v.action !== 'Contract call') return v
    } catch { /* below */ }
  }
  const to = lower(tx.to)
  const data = tx.data == null ? '0x' : lower(tx.data)
  const token = TOKENS.get(to)
  const rows: IntentView['rows'] = [{ label: 'Network', value: onArc ? 'Arc' : `chain ${chainId}` }]
  const warnings: string[] = []
  let action = data === '0x' ? 'Send' : 'Contract call'
  let amount = units(big(tx.value), 18)
  let symbol = onArc ? 'USDC' : 'native coin'
  let recipient = addrText(tx.to)
  if (token && data !== '0x') {
    try {
      const d = decodeFunctionData({ abi: TOKEN_ABI, data: data as Hex })
      const a = d.args as readonly unknown[]
      symbol = token.asset
      if (d.functionName === 'approve' || d.functionName === 'increaseAllowance') {
        action = 'Allow spending'
        const max = big(a[1]) >= 2n ** 255n
        amount = max ? 'Unlimited' : units(big(a[1]), token.decimals)
        recipient = addrText(a[0])
        if (max) warnings.push(`Lets ${recipient} take any amount of your ${token.asset}`)
      } else if (d.functionName === 'transfer') { action = 'Send'; amount = units(big(a[1]), token.decimals); recipient = addrText(a[0]) }
      else { action = d.functionName; amount = units(big(a[2]), token.decimals); recipient = addrText(a[1]) }
    } catch { warnings.push(`An unrecognised call to the ${token.asset} contract`) }
  } else if (to === REWARDS && data.startsWith(REWARDS_CLAIM) && big(tx.value) === 0n) {
    // A rewards claim: MeshPort's rewards contract pays USDC into this wallet
    // for points - nothing leaves it but the network fee.
    try {
      const d = decodeFunctionData({ abi: REWARDS_ABI, data: data as Hex })
      action = 'Claim rewards'
      amount = String(d.args[0])
      symbol = 'points'
      rows.push({ label: 'You receive', value: 'USDC from the MeshPort rewards treasury' })
    } catch { warnings.push('An unrecognised call to the MeshPort rewards contract') }
  } else if (data !== '0x') {
    rows.push({ label: 'Data', value: `${(data.length - 2) / 2} bytes` })
    if (!named(to)) warnings.push('A contract this wallet does not recognise - only continue if you started this')
    if (MOVING.has(data.slice(0, 10))) warnings.push('This moves tokens or hands out control of them')
  }
  rows.push({ label: 'Network fee', value: `at most ${units(fee, 18)} ${onArc ? 'USDC' : 'of the chain\'s coin'}` })
  return { action, amount, token: symbol, to: recipient, rows, warnings }
}

function describeTypedData(td: Record<string, unknown>): IntentView {
  const domain = (td.domain ?? {}) as Record<string, unknown>
  const message = (td.message ?? {}) as Record<string, unknown>
  const type = clean(td.primaryType, 40)
  const token = TOKENS.get(lower(domain.verifyingContract))
  const rows: IntentView['rows'] = [{ label: 'Signing for', value: `${clean(domain.name, 40) || 'unnamed'}${domain.chainId != null ? ` · chain ${clean(domain.chainId, 12)}` : ''}` }]
  if ((type === 'Permit' || type.endsWith('WithAuthorization')) && token) {
    const isPermit = type === 'Permit'
    return {
      action: isPermit ? 'Allow spending' : 'Authorise transfer', amount: units(big(message.value), token.decimals), token: token.asset,
      to: addrText(isPermit ? message.spender : message.to), rows, warnings: [],
    }
  }
  if (type === 'BurnIntent' || type === 'BurnIntentSet') {
    const intents = (type === 'BurnIntentSet' ? (message.intents as unknown[]) : [message]) as Array<Record<string, unknown>>
    let total = 0n; let symbol = 'USDC'; let decimals = 6; let recipient = ''
    for (const i of intents ?? []) {
      const spec = (i.spec ?? {}) as Record<string, unknown>
      const t = TOKENS.get(bytes32Address(spec.sourceToken))
      if (t) { symbol = t.asset; decimals = t.decimals }
      total += big(spec.value) + big(i.maxFee)
      recipient = addrText(bytes32Address(spec.destinationRecipient))
    }
    return { action: 'Gateway transfer', amount: units(total, decimals), token: symbol, to: recipient, rows: [...rows, { label: 'Transfers', value: String(intents?.length ?? 0) }], warnings: [] }
  }
  for (const [k, v] of Object.entries(message).slice(0, 8)) rows.push({ label: clean(k, 24), value: typeof v === 'object' ? '…' : clean(v, 66) })
  return { action: `Sign ${type || 'data'}`, amount: '', token: '', to: addrText(domain.verifyingContract), rows, warnings: ['A signature this wallet can\'t read - it may authorise moving your money. Only continue if you started this.'] }
}

/** What confirm.html shows for one exact request. */
export function describeRequest(method: string, params: Record<string, unknown>): IntentView {
  const source = 'Read from the request by your wallet; approving signs only this, once.'
  return { ...describeRequestView(method, params), source }
}
function describeRequestView(method: string, params: Record<string, unknown>): IntentView {
  try {
    if (method === 'sign:transaction') return describeTransaction((params.transaction ?? {}) as Record<string, unknown>)
    if (method === 'sign:typed-data') return describeTypedData((params.typedData ?? {}) as Record<string, unknown>)
  } catch { /* below */ }
  if (method === 'sign:message') {
    const m = params.message
    if (typeof m === 'string') return { action: 'Sign message', amount: '', token: '', to: '', rows: [{ label: 'Message', value: clean(m.replace(/\n/g, ' '), 300) }], warnings: [] }
    // A P2P order step whose digest the wallet has checked itself.
    const p2p = describeP2pDigest((m as { raw?: unknown })?.raw, params.p2p)
    if (p2p) return p2p
    return { action: 'Sign raw data', amount: '', token: '', to: '', rows: [{ label: 'Data', value: clean((m as { raw?: unknown })?.raw, 70) }], warnings: ['Raw data can authorise anything - only continue if you started this.'] }
  }
  if (method === 'solana:sign') {
    return { action: 'Solana transaction', amount: '', token: '', to: '', rows: [{ label: 'Size', value: `${(String(params.message ?? '').length - 2) / 2} bytes` }], warnings: ["Solana transactions can't be read here - only continue if you started this."] }
  }
  if (method === 'passkey:begin') {
    return { action: 'Passkey signature', amount: '', token: '', to: '', rows: [{ label: 'For', value: clean(params.label, 120) || 'your Safe wallet' }], warnings: [] }
  }
  return { action: 'Signature', amount: '', token: '', to: '', rows: [], warnings: ['Only continue if you started this.'] }
}

/** Requests that may be confirmed one by one. */
export const CONFIRMABLE = new Set(['sign:transaction', 'sign:typed-data', 'sign:message', 'solana:sign', 'passkey:begin'])

/** A stable text form of a request's params, to bind a confirmation to exactly it. */
export function canonical(method: string, params: Record<string, unknown>): string {
  const norm = (v: unknown): unknown => {
    if (typeof v === 'bigint') return `${v}n`
    if (typeof v === 'string') return /^0x[0-9a-fA-F]*$/.test(v) ? v.toLowerCase() : v
    if (Array.isArray(v)) return v.map(norm)
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, norm((v as Record<string, unknown>)[k])]))
    return v
  }
  const { confirmation: _confirmation, ...rest } = params
  return JSON.stringify([method, norm(rest)])
}

/** A scope from the app, checked: limits per asset (18-decimal units), extra contracts it may call. */
export interface Scope { limits: Spends; contracts: Map<string, string>; solana: number }
const DECIMAL = /^(0|[1-9][0-9]{0,15})(\.[0-9]{1,18})?$/
export function parseScope(raw: unknown): Scope {
  const r = (raw ?? {}) as { limits?: unknown; contracts?: unknown; solana?: unknown }
  const limits: Spends = {}
  if (!Array.isArray(r.limits) || r.limits.length === 0 || r.limits.length > ASSETS.length) throw new Error('No spend limit')
  for (const l of r.limits as Array<{ asset?: unknown; amount?: unknown }>) {
    if (!ASSETS.includes(l.asset as Asset) || typeof l.amount !== 'string' || !DECIMAL.test(l.amount)) throw new Error('Bad spend limit')
    const [w, f = ''] = l.amount.split('.')
    limits[l.asset as Asset] = BigInt(w) * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18))
  }
  const contracts = new Map<string, string>()
  if (r.contracts != null) {
    if (!Array.isArray(r.contracts) || r.contracts.length > 16) throw new Error('Too many contracts')
    for (const c of r.contracts as Array<{ address?: unknown; label?: unknown }>) {
      if (typeof c.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(c.address)) throw new Error('Bad contract')
      if (TOKENS.has(c.address.toLowerCase()) || c.address.toLowerCase() === PERMIT2) throw new Error('Not a contract a limit may name')
      contracts.set(c.address.toLowerCase(), clean(c.label, 40) || 'Contract')
    }
  }
  const solana = r.solana == null ? 0 : Number(r.solana)
  if (!Number.isInteger(solana) || solana < 0 || solana > 4) throw new Error('Bad Solana allowance')
  return { limits, contracts, solana }
}

/** confirm.html's lines for a spend limit. */
export function describeScope(scope: Scope): IntentView {
  const parts = ASSETS.filter(a => scope.limits[a]).map(a => `${units(scope.limits[a]!, SCALE)} ${a}`)
  const rows: IntentView['rows'] = [{ label: 'For', value: 'the next 2 minutes' }]
  const contracts = [...scope.contracts.entries()].map(([a, l]) => {
    const own = MESHPORT_CONTRACTS.get(a) ?? (a === MULTICALL3 ? 'Multicall3' : null)
    return own ? `${own} (${getAddress(a)})` : `${l} (${getAddress(a)}, named by the app)`
  })
  if (contracts.length) rows.push({ label: 'May also call', value: contracts.join(', ') })
  const source = 'Your wallet counts what every signature in that time moves; anything more, or anything it can\'t read, asks you again.'
  // A limit of nothing (a P2P order or release: the money moves from the
  // escrow, not this wallet) - say so, not a "Nothing" where an amount goes.
  if (scope.solana) rows.push({ label: 'Solana', value: `${scope.solana} signature${scope.solana > 1 ? 's' : ''} from your own Solana wallet (can't be read here)` })
  if (!parts.length) return { action: 'No money leaves your wallet', amount: '', token: '', to: '', rows, warnings: [], source }
  return { action: 'Up to', amount: parts.join(' + '), token: '', to: 'may leave your wallet', rows, warnings: [], source }
}

/**
 * A contract the app names in a limit that a transaction may call: only one
 * this bundle knows (MeshPort's own, Multicall3). The app's list is the app's
 * word, and a compromised app could name a contract that holds an old
 * allowance from this wallet (audit 7 Dec). Others - MeshPort's routers on
 * other chains, which this bundle doesn't list - still fit for the bridge
 * permit they check (a signature; the funds move by the counted Permit).
 */
export const CALLABLE_IN_LIMIT = new Set([...MESHPORT_CONTRACTS.keys(), MULTICALL3])

/** Whether `c` fits what's left of `scope` (a copy of the remaining limits), and the remainder. */
export function fits(scope: Scope, remaining: Spends, c: Extract<Classified, { ok: true }>): Spends | null {
  for (const call of c.calls) {
    if (CIRCLE_CONTRACTS.has(call)) continue
    if (!scope.contracts.has(call)) return null
    if (!c.bySignature && !CALLABLE_IN_LIMIT.has(call)) return null
  }
  const next: Spends = { ...remaining }
  for (const a of ASSETS) {
    const s = c.spends[a]
    if (!s) continue
    if (next[a] == null || next[a]! < s) return null
    next[a] = next[a]! - s
  }
  return next
}

