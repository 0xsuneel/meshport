import { createClient, SupabaseClient } from 'jsr:@supabase/supabase-js@2'
import { isCronOrLegacyServiceCaller, isServerCaller } from '../_shared/cronAuth.ts'
import { getServiceRoleKey } from '../_shared/serviceKey.ts'
const corsHeaders = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function handleOptions(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  return null
}
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}
const DRPC_KEY = Deno.env.get('DRPC_KEY') ?? ''
const CONFIGURED_ARC_RPC_URL = (Deno.env.get('ARC_RPC_URL') ?? '').trim()
const CHAIN_RPCS: Record<string, string[]> = {
  Ethereum_Sepolia:    [`https://lb.drpc.live/sepolia/${DRPC_KEY}`, 'https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.drpc.org'],
  Base_Sepolia:        [`https://lb.drpc.live/base-sepolia/${DRPC_KEY}`, 'https://base-sepolia-rpc.publicnode.com', 'https://sepolia.base.org'],
  Arbitrum_Sepolia:    [`https://lb.drpc.live/arbitrum-sepolia/${DRPC_KEY}`, 'https://arbitrum-sepolia-rpc.publicnode.com', 'https://sepolia-rollup.arbitrum.io/rpc'],
  Optimism_Sepolia:    [`https://lb.drpc.live/optimism-sepolia/${DRPC_KEY}`, 'https://optimism-sepolia-rpc.publicnode.com', 'https://sepolia.optimism.io'],
  Polygon_Sepolia:     [`https://lb.drpc.live/polygon-amoy/${DRPC_KEY}`, 'https://polygon-amoy-bor-rpc.publicnode.com'],
  Avalanche_Fuji:      [`https://lb.drpc.live/avalanche-fuji/${DRPC_KEY}`, 'https://api.avax-test.network/ext/bc/C/rpc', 'https://avalanche-fuji-c-chain-rpc.publicnode.com'],
  HyperEVM_Testnet:    [`https://lb.drpc.live/hyperliquid-testnet/${DRPC_KEY}`, 'https://virtual.hyperliquid-testnet.rpc.tenderly.co', 'https://rpcs.chain.link/hyperevm/testnet'],
  Sei_Testnet:         [`https://lb.drpc.live/sei-testnet/${DRPC_KEY}`, 'https://evm-rpc-testnet.sei-apis.com', 'https://sei-testnet.drpc.org'],
  Sonic_Testnet:       [`https://lb.drpc.live/sonic-testnet-v2/${DRPC_KEY}`, 'https://rpc.testnet.soniclabs.com', 'https://sonic-blaze-rpc.publicnode.com'],
  Unichain_Sepolia:    [`https://lb.drpc.live/unichain-sepolia/${DRPC_KEY}`, 'https://sepolia.unichain.org', 'https://unichain-sepolia.drpc.org'],
  World_Chain_Sepolia: [`https://lb.drpc.live/worldchain-sepolia/${DRPC_KEY}`, 'https://worldchain-sepolia.g.alchemy.com/public', 'https://worldchain-sepolia.drpc.org'],
  Linea_Sepolia:       [`https://lb.drpc.live/linea-sepolia/${DRPC_KEY}`, 'https://rpc.sepolia.linea.build', 'https://linea-sepolia-rpc.publicnode.com'],
  Codex_Testnet:       ['https://rpc.codex-stg.xyz'],
  Monad_Testnet:       [`https://lb.drpc.live/monad-testnet/${DRPC_KEY}`, 'https://testnet-rpc.monad.xyz'],
  XDC_Apothem:         [`https://lb.drpc.live/xdc-testnet/${DRPC_KEY}`, 'https://rpc.apothem.network'],
  Ink_Testnet:         [`https://lb.drpc.live/ink-sepolia/${DRPC_KEY}`, 'https://rpc-gel-sepolia.inkonchain.com', 'https://ink-sepolia.drpc.org'],
  Plume_Testnet:       [`https://lb.drpc.live/plume-testnet/${DRPC_KEY}`, 'https://testnet-rpc.plume.org'],
  Edge_Testnet:        ['https://edge-testnet.g.alchemy.com/public'],
  Injective_Testnet:   ['https://k8s.testnet.json-rpc.injective.network'],
  Morph_Testnet:       [`https://lb.drpc.live/morph-hoodi/${DRPC_KEY}`, 'https://rpc-hoodi.morphl2.io'],
  Pharos_Testnet:      ['https://atlantic.dplabs-internal.com'],
}
const CCTP_DOMAINS: Record<string, number> = {
  Ethereum_Sepolia:    0,
  Base_Sepolia:        6,
  Arbitrum_Sepolia:    3,
  Optimism_Sepolia:    2,
  Polygon_Sepolia:     7,
  Avalanche_Fuji:      1,
  HyperEVM_Testnet:    19,
  Sei_Testnet:         16,
  Sonic_Testnet:       13,
  Unichain_Sepolia:    10,
  World_Chain_Sepolia: 14,
  Linea_Sepolia:       11,
  Codex_Testnet:       12,
  Monad_Testnet:       15,
  XDC_Apothem:         18,
  Ink_Testnet:         21,
  Plume_Testnet:       22,
  Edge_Testnet:        28,
  Injective_Testnet:   29,
  Morph_Testnet:       30,
  Pharos_Testnet:      31,
  // Not EVM (docs/SOLANA.md): the burn is a Solana signature, kept in its
  // own case; Circle's forwarder mints on Arc like the gasless EVM brings.
  Solana_Devnet:       5,
}
const SOLANA_RPC = 'https://api.devnet.solana.com'
const isSolanaSource = (chainId: string) => chainId === 'Solana_Devnet'
const ARC_RPCS = [
  ...(CONFIGURED_ARC_RPC_URL ? [CONFIGURED_ARC_RPC_URL] : []),
  ...(DRPC_KEY ? [`https://lb.drpc.live/arc-testnet/${DRPC_KEY}`] : []), // dRPC authenticated (higher limits)
  'https://rpc.testnet.arc.io',
]
const CIRCLE_IRIS_API = 'https://iris-api-sandbox.circle.com'
// Circle's MessageTransmitterV2 - the same address on every CCTP v2 testnet
// (src/lib/cctpRecovery.ts). Fallback when the env var isn't set (18 Nov 2026:
// it wasn't, so finished claims never matched their mint and sat "settling").
const ARC_MESSAGE_TRANSMITTER =
  (Deno.env.get('ARC_MESSAGE_TRANSMITTER_ADDRESS') || '0xe737e5cebeeba77efe34d4aa090756590b1ce275').trim().toLowerCase()
const MESSAGE_RECEIVED_TOPIC0_V1 =
  '0x58200b4c34ae05ee816d710053fff3fb75af4395915d3d2a771b24aa10e3cc5d'
const MESSAGE_RECEIVED_TOPIC0_V2 =
  '0xff48c13eda96b1cceacc6b9edeedc9e9db9d6226afbc30146b720c19d3addb1c'
async function rpcCall(urls: string[], method: string, params: unknown[]): Promise<any> {
  let lastErr: unknown = null
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) { lastErr = new Error(`RPC ${res.status} from ${url}`); continue }
      const respJson = await res.json()
      if (respJson.error) { lastErr = respJson.error; continue }
      return respJson.result
    } catch (e) {
      lastErr = e
    }
  }
  throw lastErr ?? new Error(`RPC call ${method} failed on all endpoints`)
}
async function getTransactionReceipt(chainId: string, txHash: string) {
  const urls = CHAIN_RPCS[chainId] ?? []
  if (!urls.length) return null
  try {
    return await rpcCall(urls, 'eth_getTransactionReceipt', [txHash])
  } catch {
    return null
  }
}
async function rpcCallSingle(url: string, method: string, params: unknown[]): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`RPC ${res.status} from ${url}`)
  const respJson = await res.json()
  if (respJson.error) throw respJson.error
  return respJson.result
}
function decodeCctpMessageNonce(messageHex: string): { nonce: bigint; sourceDomain: number; version: number } | null {
  try {
    const hex = messageHex.startsWith('0x') ? messageHex.slice(2) : messageHex
    if (hex.length < 116 * 2) return null
    const version = parseInt(hex.slice(0, 4 * 2), 16)
    const sourceDomain = parseInt(hex.slice(4 * 2, 8 * 2), 16)
    const nonceBytes = version === 1 ? 32 : 8
    if (hex.length < (12 + nonceBytes) * 2) return null
    const nonce = BigInt('0x' + hex.slice(12 * 2, (12 + nonceBytes) * 2))
    return { nonce, sourceDomain, version }
  } catch {
    return null
  }
}
type CctpReceiveLog = { transactionHash: string; blockNumber: number; amount: number | null }
type MintTransferLog = { transactionHash: string; blockNumber: number; amount?: number }
const LOG_SCAN_WINDOW_BLOCKS = 50_000
const LOG_SCAN_CHUNK_BLOCKS  = 5_000
const LOG_SCAN_CONCURRENCY   = 5
async function getCurrentArcBlockNumber(): Promise<number> {
  const results = await Promise.allSettled(
    ARC_RPCS.map(url => rpcCallSingle(url, 'eth_blockNumber', []))
  )
  const values = results
    .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled')
    .map(r => Number(BigInt(r.value)))
    .filter(n => Number.isFinite(n) && n > 0)
  if (values.length === 0) {
    const firstError = results.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    throw firstError?.reason ?? new Error('getCurrentArcBlockNumber: all Arc RPC endpoints failed')
  }
  return Math.max(...values)
}
function serializeErrorForRpc(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  try { return JSON.stringify(e) } catch { return String(e) }
}
async function fetchLogsBounded(filterBase: Record<string, unknown>): Promise<any[]> {
  const currentBlock = await getCurrentArcBlockNumber()
  const fromBlock = Math.max(0, currentBlock - LOG_SCAN_WINDOW_BLOCKS)
  const queryChunk = async (from: number, to: number): Promise<{ ok: boolean; logs: any[] }> => {
    const filter = { ...filterBase, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }
    const results = await Promise.allSettled(
      ARC_RPCS.map(url => rpcCallSingle(url, 'eth_getLogs', [filter]))
    )
    const logs = results
      .filter((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled')
      .flatMap(r => (Array.isArray(r.value) ? r.value : []))
    return { ok: results.some(r => r.status === 'fulfilled'), logs }
  }
  const chunks: Array<[number, number]> = []
  for (let from = fromBlock; from <= currentBlock; from += LOG_SCAN_CHUNK_BLOCKS) {
    chunks.push([from, Math.min(from + LOG_SCAN_CHUNK_BLOCKS - 1, currentBlock)])
  }
  const allLogs: any[] = []
  let anyChunkSucceeded = false
  for (let i = 0; i < chunks.length; i += LOG_SCAN_CONCURRENCY) {
    const batch = chunks.slice(i, i + LOG_SCAN_CONCURRENCY)
    const results = await Promise.allSettled(batch.map(([from, to]) => queryChunk(from, to)))
    for (let j = 0; j < results.length; j++) {
      const r = results[j]
      if (r.status === 'fulfilled') {
        if (r.value.ok) anyChunkSucceeded = true
        allLogs.push(...r.value.logs)
      } else {
        const [from, to] = batch[j]
        console.error(`[claim-worker] fetchLogsBounded chunk ${from}-${to} failed:`, serializeErrorForRpc(r.reason))
      }
    }
  }
  if (!anyChunkSucceeded && allLogs.length === 0) {
    throw new Error('fetchLogsBounded: every chunk failed on every Arc RPC endpoint')
  }
  return allLogs
}
const NATIVE_USDC_EMITTER = '0xffffFFFfFFffffffffffffffFfFFFfffFFFfFFfE'
// Newest-first scan, one small range at a time, stopping at the first hit.
// A just-arrived mint is in the first range, so this is usually ONE request -
// unlike fetchLogsBounded's 10 parallel 5k-block ranges per endpoint, which
// Arc's RPCs reject (26 Nov 2026: every range failed, the claim sat
// 'settling' with its funds already on Arc).
const BACKWARD_CHUNK_BLOCKS = 2_000
async function fetchLogsBackward(filterBase: Record<string, unknown>): Promise<any[]> {
  const head = await getCurrentArcBlockNumber()
  const floor = Math.max(0, head - LOG_SCAN_WINDOW_BLOCKS)
  for (let to = head; to >= floor; to -= BACKWARD_CHUNK_BLOCKS) {
    const from = Math.max(floor, to - BACKWARD_CHUNK_BLOCKS + 1)
    const logs = await rpcCall(ARC_RPCS, 'eth_getLogs', [{ ...filterBase, fromBlock: '0x' + from.toString(16), toBlock: '0x' + to.toString(16) }])
    if (Array.isArray(logs) && logs.length) return logs
  }
  return []
}
// CCTP v2: MessageTransmitterV2.usedNonces(nonce) is 1 once the message was
// received on Arc. One eth_call says whether there is anything to look for.
const USED_NONCES_SELECTOR = '0xfeb61724'
async function isNonceUsedOnArc(nonce: bigint): Promise<boolean | null> {
  try {
    const r = await rpcCall(ARC_RPCS, 'eth_call', [{ to: ARC_MESSAGE_TRANSMITTER, data: USED_NONCES_SELECTOR + nonce.toString(16).padStart(64, '0') }, 'latest'])
    return BigInt(r ?? '0x0') !== 0n
  } catch (e) {
    console.error('[claim-worker] usedNonces check failed (non-fatal):', e instanceof Error ? e.message : e)
    return null
  }
}
async function fetchMintAmountForTx(transactionHash: string): Promise<number | null> {
  try {
    const receipt = await rpcCall(ARC_RPCS, 'eth_getTransactionReceipt', [transactionHash])
    const logs = receipt?.logs ?? []
    const nativeLog = logs.find((l: any) =>
      (l.address as string)?.toLowerCase() === NATIVE_USDC_EMITTER.toLowerCase() &&
      (l.topics?.[0] as string)?.toLowerCase() === TRANSFER_TOPIC0.toLowerCase() &&
      (l.topics?.[1] as string)?.toLowerCase() === MINT_FROM_TOPIC.toLowerCase()
    )
    if (nativeLog) return Number(BigInt(nativeLog.data)) / 1e18
    const wrapperLog = logs.find((l: any) =>
      (l.address as string)?.toLowerCase() === ARC_USDC_CONTRACT.toLowerCase() &&
      (l.topics?.[0] as string)?.toLowerCase() === TRANSFER_TOPIC0.toLowerCase() &&
      (l.topics?.[1] as string)?.toLowerCase() === MINT_FROM_TOPIC.toLowerCase()
    )
    return wrapperLog ? Number(BigInt(wrapperLog.data)) / 1e6 : null
  } catch (e) {
    console.error(`[claim-worker] fetchMintAmountForTx: failed for ${transactionHash}:`, e)
    return null
  }
}
async function findCctpReceiveLog(nonce: bigint): Promise<CctpReceiveLog | null> {
  if (!ARC_MESSAGE_TRANSMITTER) return null
  const nonceTopic = '0x' + nonce.toString(16).padStart(64, '0')
  const filter = {
    address: ARC_MESSAGE_TRANSMITTER,
    topics: [[MESSAGE_RECEIVED_TOPIC0_V1, MESSAGE_RECEIVED_TOPIC0_V2], null, nonceTopic],
  }
  const logs = await fetchLogsBackward(filter)
  if (logs.length === 0) return null
  const log = logs[0]
  const transactionHash = log.transactionHash as string
  const blockNumber = Number(BigInt(log.blockNumber))
  const amount = await fetchMintAmountForTx(transactionHash)
  return { transactionHash, blockNumber, amount }
}
const ARC_USDC_CONTRACT = '0x3600000000000000000000000000000000000000'
const TRANSFER_TOPIC0 =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const MINT_FROM_TOPIC = '0x' + '0'.repeat(64)
const MINT_AND_WITHDRAW_TOPIC0 = '0x1b2a7ff080b8cb6ff436ce0372e399692bbfb6d4ae5766fd8d58a7b8cc6142e6'
const ARC_TOKEN_MESSENGER_V2 = '0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa'
async function findMintAndWithdrawLog(recipient: string, amountUsdc: number): Promise<MintTransferLog | null> {
  const recipientTopic = '0x' + recipient.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const filter = { address: ARC_TOKEN_MESSENGER_V2, topics: [MINT_AND_WITHDRAW_TOPIC0, recipientTopic] }
  let logs: any[]
  try {
    logs = await fetchLogsBounded(filter)
  } catch (e) {
    console.error('[claim-worker] MintAndWithdraw scan failed (non-fatal - falling back to Transfer-based detection):', e instanceof Error ? e.message : e)
    return null
  }
  if (logs.length === 0) return null
  const feeFloor = amountUsdc * 0.70
  const roundingSlack = amountUsdc * 0.001
  let best: { log: any; amount: number } | null = null
  for (const log of logs) {
    const mintToken = ((log.topics?.[2] as string) || '').toLowerCase()
    const isNative = mintToken.endsWith(NATIVE_USDC_EMITTER.toLowerCase().slice(-40))
    const decimals = isNative ? 18 : 6
    let amount: number
    try { amount = Number(BigInt(log.data)) / (10 ** decimals) } catch { continue }
    if (amount < feeFloor || amount > amountUsdc + roundingSlack) continue
    if (!best || amount > best.amount) best = { log, amount }
  }
  if (!best) return null
  return {
    transactionHash: best.log.transactionHash,
    blockNumber: Number(BigInt(best.log.blockNumber)),
    amount: best.amount,
  }
}
type MintLookupResult = {
  matches: MintTransferLog[]   // all valid candidates within the fee-tolerance band, best (closest to claimed amount) first
  candidateCount: number       // how many Transfer logs to this recipient existed in range, before amount filtering
  candidateAmounts: string[]   // their raw values (human USDC), for diagnosing amount-mismatch vs range/topic issues
}
async function findIncomingMintByAmount(recipient: string, amountUsdc: number): Promise<MintLookupResult> {
  const recipientTopic = '0x' + recipient.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const KIT_FORWARD_SOURCES = new Set([
    MINT_FROM_TOPIC,
    '0x000000000000000000000000c5567a5e3370d4dbfb0540025078e283e36a363d',
    '0x000000000000000000000000bbd70b01a1cabc96d5b7b129ae1aaabdf50dd40b',
  ])
  const nativeFilter  = { address: NATIVE_USDC_EMITTER, topics: [TRANSFER_TOPIC0, null, recipientTopic] }
  const wrapperFilter = { address: ARC_USDC_CONTRACT,   topics: [TRANSFER_TOPIC0, null, recipientTopic] }
  const [nativeLogsRaw, wrapperLogsRaw] = await Promise.all([
    fetchLogsBounded(nativeFilter).catch(e => {
      console.error('[claim-worker] native-emitter mint scan failed (non-fatal - wrapper-contract scan below still applies):', e instanceof Error ? e.message : e)
      return [] as any[]
    }),
    fetchLogsBounded(wrapperFilter).catch(e => {
      console.error('[claim-worker] wrapper-contract mint scan failed (non-fatal - native-emitter scan above still applies):', e instanceof Error ? e.message : e)
      return [] as any[]
    }),
  ])
  const isAcceptedSource = (log: any) => KIT_FORWARD_SOURCES.has(((log.topics?.[1] as string) || '').toLowerCase())
  const nativeLogs = nativeLogsRaw.filter(isAcceptedSource)
  const wrapperLogs = wrapperLogsRaw.filter(isAcceptedSource)
  const taggedLogs = [
    ...nativeLogs.map(log => ({ log, decimals: 18, source: 'native' as const })),
    ...wrapperLogs.map(log => ({ log, decimals: 6, source: 'wrapper' as const })),
  ]
  if (taggedLogs.length === 0) return { matches: [], candidateCount: 0, candidateAmounts: [] }
  const feeFloor = amountUsdc * 0.70
  const roundingSlack = amountUsdc * 0.001
  const candidateAmounts: string[] = []
  const qualifying: Array<{ log: any; amount: number }> = []
  for (const { log, decimals } of taggedLogs) {
    try {
      const amount = Number(BigInt(log.data)) / (10 ** decimals)
      candidateAmounts.push(amount.toString())
      if (amount >= feeFloor && amount <= amountUsdc + roundingSlack) {
        qualifying.push({ log, amount })
      }
    } catch { /* skip unparseable log */ }
  }
  qualifying.sort((a, b) => b.amount - a.amount)
  return {
    matches: qualifying.map(q => ({
      transactionHash: q.log.transactionHash,
      blockNumber: Number(BigInt(q.log.blockNumber)),
      amount: q.amount,
    })),
    candidateCount: taggedLogs.length,
    candidateAmounts,
  }
}
async function getBlockTimestamp(blockNumber: number): Promise<string | null> {
  try {
    const blockHex = '0x' + blockNumber.toString(16)
    for (const url of ARC_RPCS) {
      try {
        const block = await rpcCallSingle(url, 'eth_getBlockByNumber', [blockHex, false])
        if (block?.timestamp) {
          return new Date(Number(BigInt(block.timestamp)) * 1000).toISOString()
        }
      } catch { /* try next endpoint */ }
    }
    return null
  } catch {
    return null
  }
}
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_KEY = getServiceRoleKey()
const APP_BASE_URL = (Deno.env.get('APP_BASE_URL') || 'https://meshport.xyz').trim()
const PUSH_INTERNAL_SECRET = (Deno.env.get('PUSH_INTERNAL_SECRET') || '').trim()
const MAX_ATTEMPTS        = 90
const SWEEP_DURATION_MS   = 50_000
const SWEEP_INTERVAL_MS   = 8_000
const STALE_LOCK_MS       = 6_000
const FETCH_PAGE_SIZE     = 200
const STUCK_THRESHOLD_MIN = 10
const SETTLING_TIMEOUT_MS = 40 * 60 * 1000
type Claim = {
  id: string
  wallet_address: string
  source_chain: string
  amount: number
  arrived_amount: number | null
  meshport_fee?: number | null
  tx_hash: string
  bridge_tx_hash: string | null
  message_hash: string | null
  destination_tx_hash: string | null
  arc_balance_before: number | null
  attempts: number
  status: 'submitted' | 'bridging' | 'verifying' | 'settling' | 'completed' | 'failed'
  error?: string | null
  created_at?: string
  bridging_at?: string | null
  verifying_at?: string | null
  settling_at?: string | null
  recovery_action?: string | null
  recovery_action_at?: string | null
  delay_reason?: string | null
}
function logSettlementMetrics(claim: Claim) {
  try {
    const now = Date.now()
    const created    = claim.created_at    ? new Date(claim.created_at).getTime()    : null
    const bridging   = claim.bridging_at   ? new Date(claim.bridging_at).getTime()   : null
    const verifying  = claim.verifying_at  ? new Date(claim.verifying_at).getTime()  : null
    const settling   = claim.settling_at   ? new Date(claim.settling_at).getTime()   : null
    const metrics = {
      metric: 'claim_settlement',
      claim_id: claim.id,
      attempts: claim.attempts,
      settlement_duration_ms:  created   ? now - created   : null,
      bridge_duration_ms:      created && bridging  ? bridging  - created   : null,
      attestation_duration_ms: bridging && verifying ? verifying - bridging  : null,
      relay_duration_ms:       verifying && settling ? settling  - verifying : null,
      finality_duration_ms:    settling  ? now - settling : null,
    }
    console.log('[claim-worker] metrics', JSON.stringify(metrics))
  } catch (e) {
    console.error('[claim-worker] logSettlementMetrics failed:', e)
  }
}
function serializeError(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'string') return e
  try {
    const j = JSON.stringify(e)
    if (j && j !== '{}') return j
  } catch { /* circular or non-serializable - fall through */ }
  return String(e)
}
// ── 2026-09-20 duplicate-mint-collision fix ─────────────────────────────────
// Root cause (confirmed live via prod logs + DB): two claims for the SAME
// wallet_address + SAME amount, submitted close together from different
// source chains, can both match the SAME destination mint via the
// amount-fuzzy fallbacks (findMintAndWithdrawLog / findIncomingMintByAmount)
// - those matchers have no per-claim identity stronger than wallet+amount.
// The pre-write "already used?" SELECT is a soft check with a real race
// window: two concurrent claim-worker invocations (single-mode webhook +
// sweep, or two overlapping sweeps) can both pass the SELECT before either
// commits, then both attempt the UPDATE - one wins, the other hits Postgres
// unique constraint `claims_destination_tx_hash_unique` (code 23505).
// Previously that error just fell into the outer catch, which persists a
// generic diagnostic and returns - next sweep pass re-finds the SAME
// already-claimed tx via the SAME amount-fuzzy match and repeats the same
// failing write forever. The claim then sits in 'settling' until
// SETTLING_TIMEOUT_MS falsely marks it 'failed', even though its OWN mint
// may have already landed on-chain separately.
// Fix: detect this specific constraint by name/code and treat it as
// "this candidate belongs to a different claim" rather than a fatal error -
// callers now fall through to the next detection method / next candidate
// instead of retrying the identical doomed write.
function isDuplicateDestinationTxError(e: unknown): boolean {
  const err = e as { code?: string; message?: string } | null
  if (!err) return false
  if (err.code === '23505') return true
  return typeof err.message === 'string' && err.message.includes('claims_destination_tx_hash_unique')
}
async function persistErrorBestEffort(supabase: SupabaseClient, claimId: string, message: string) {
  try {
    const { error } = await supabase
      .from('claims')
      .update({ error: message.slice(0, 250), last_error_at: new Date().toISOString() })
      .eq('id', claimId)
      // A sweep that started before the mint landed must not stamp its
      // "no match yet" on a claim another writer (chain-transfer-webhook)
      // has completed meanwhile.
      .neq('status', 'completed')
    if (error) console.error(`[claim-worker] ALSO failed to persist error for ${claimId}:`, error.message)
  } catch (e) {
    console.error(`[claim-worker] persistErrorBestEffort threw for ${claimId}:`, e)
  }
}
async function updateClaim(supabase: SupabaseClient, claimId: string, patch: Record<string, unknown>) {
  const { error } = await supabase.from('claims').update(patch).eq('id', claimId)
  if (error) {
    if (isDuplicateDestinationTxError(error)) {
      // Not a fatal worker error - a different claim already owns this
      // destination_tx_hash. Let the caller decide how to move on (next
      // candidate / next detection method) instead of persisting a scary
      // diagnostic and throwing.
      throw error
    }
    console.error(`[claim-worker] update failed for ${claimId}:`, error.message, patch)
    await persistErrorBestEffort(supabase, claimId, `update failed: ${error.message}`)
    throw error
  }
}
/** A Solana burn: landed (confirmed), failed, or not seen yet (null). */
async function solanaBurnStatus(signature: string): Promise<'ok' | 'failed' | null> {
  try {
    const res = await fetch(SOLANA_RPC, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSignatureStatuses', params: [[signature], { searchTransactionHistory: true }] }),
    })
    const s = (await res.json().catch(() => null))?.result?.value?.[0]
    if (!s) return null
    if (s.err) return 'failed'
    return s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized' ? 'ok' : null
  } catch { return null }
}
async function bridgeFunds(supabase: SupabaseClient, claim: Claim) {
  if (isSolanaSource(claim.source_chain)) {
    const st = await solanaBurnStatus(claim.tx_hash)
    if (!st) return
    if (st === 'failed') { await markFailed(supabase, claim, 'Burn transaction failed on Solana'); return }
    await updateClaim(supabase, claim.id, { status: 'bridging', bridge_tx_hash: claim.tx_hash, bridging_at: new Date().toISOString() })
    return
  }
  const receipt = await getTransactionReceipt(claim.source_chain, claim.tx_hash)
  if (!receipt) return
  if (receipt.status === '0x0') {
    await markFailed(supabase, claim, 'Burn transaction reverted on source chain')
    return
  }
  await updateClaim(supabase, claim.id, { status: 'bridging', bridge_tx_hash: claim.tx_hash, bridging_at: new Date().toISOString() })
}
async function waitForBridge(supabase: SupabaseClient, claim: Claim) {
  const domain = CCTP_DOMAINS[claim.source_chain]
  if (domain === undefined) {
    await updateClaim(supabase, claim.id, { status: 'verifying', verifying_at: new Date().toISOString() })
    return
  }
  try {
    const url = `${CIRCLE_IRIS_API}/v2/messages/${domain}?transactionHash=${claim.tx_hash}`
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    const data = await res.json().catch(() => ({}))
    const msg = data?.messages?.[0]
    if (msg?.status === 'complete' && msg?.attestation && msg?.message) {
      await updateClaim(supabase, claim.id, { status: 'verifying', message_hash: msg.message, verifying_at: new Date().toISOString() })
    } else {
      // Circle's own reason for holding it (insufficient_fee, amount_above_max,
      // insufficient_allowance_available) - kept on the claim, so a slow Bring
      // can be explained afterwards (27 Nov audit: 4 of 10 Base / Arbitrum
      // Brings took 5-15 min with no record why).
      const delay = typeof msg?.delayReason === 'string' && msg.delayReason ? msg.delayReason.slice(0, 60) : null
      if (delay && delay !== claim.delay_reason) {
        await supabase.from('claims').update({ delay_reason: delay }).eq('id', claim.id).then(() => {}, () => {})
      }
      await persistErrorBestEffort(
        supabase, claim.id,
        `waiting-on-attestation: http=${res.status}, messages=${data?.messages?.length ?? 0}, msgStatus=${msg?.status ?? 'none'}${delay ? `, delay=${delay}` : ''}`
      )
    }
  } catch (e) {
    console.error(`[claim-worker] waitForBridge transient error for ${claim.id}:`, e)
    await persistErrorBestEffort(supabase, claim.id, `waitForBridge: ${serializeError(e)}`)
  }
}
async function settleClaim(supabase: SupabaseClient, claim: Claim) {
  await updateClaim(supabase, claim.id, { status: 'settling', settling_at: new Date().toISOString() })
}
// Gasless bridges (MeshPortRouter) burn with Circle's Forwarding
// Service hook, so Circle itself mints on Arc and Iris reports that mint as
// forwardTxHash. That is the exact destination tx for THIS message - no log
// scanning or amount matching needed - so it is checked first.
async function findForwardedMint(claim: Claim): Promise<CctpReceiveLog | null> {
  const domain = CCTP_DOMAINS[claim.source_chain]
  if (domain === undefined || !claim.tx_hash) return null
  try {
    const res = await fetch(`${CIRCLE_IRIS_API}/v2/messages/${domain}?transactionHash=${claim.tx_hash}`, { signal: AbortSignal.timeout(8000) })
    const data = await res.json().catch(() => ({}))
    const hash = data?.messages?.[0]?.forwardTxHash
    if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) return null
    const receipt = await rpcCall(ARC_RPCS, 'eth_getTransactionReceipt', [hash])
    if (receipt?.status !== '0x1') return null
    return { transactionHash: hash.toLowerCase(), blockNumber: Number(BigInt(receipt.blockNumber)), amount: await fetchMintAmountForTx(hash) }
  } catch (e) {
    console.error(`[claim-worker] findForwardedMint failed for ${claim.id} (non-fatal):`, e instanceof Error ? e.message : e)
    return null
  }
}
// Attested but not minted on Arc 45 s later: MeshPort's relayer mints it
// (api/bridge-relay arc_mint_claim) instead of waiting for the app to come
// back - a hookless Bring otherwise sat 5-15 min once Circle attested after
// the relay call's own 60 s. An expired fast attestation is re-attested there
// (Circle's POST /v2/reattest), at most once every 10 min per claim.
const CATCH_UP_AFTER_MS = 45_000
const REATTEST_EVERY_MS = 10 * 60_000
async function arcMintCatchUp(supabase: SupabaseClient, claim: Claim) {
  if (!PUSH_INTERNAL_SECRET || !claim.tx_hash) return
  const since = Date.parse(claim.settling_at ?? claim.verifying_at ?? '')
  if (!since || Date.now() - since < CATCH_UP_AFTER_MS) return
  const reattestAt = claim.recovery_action === 'reattest' && claim.recovery_action_at ? Date.parse(claim.recovery_action_at) : 0
  try {
    const r = await fetch(`${APP_BASE_URL}/api/bridge-relay`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${PUSH_INTERNAL_SECRET}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'arc_mint_claim', chain: claim.source_chain, burnTx: claim.tx_hash, reattest: Date.now() - reattestAt > REATTEST_EVERY_MS }),
      signal: AbortSignal.timeout(20_000),
    })
    const j = await r.json().catch(() => null) as { state?: string; txHash?: string } | null
    if (j?.state === 'minted') console.log(`[claim-worker] catch-up mint for ${claim.id}: ${j.txHash}`)
    if (j?.state === 'reattest_requested') {
      await supabase.from('claims').update({
        recovery_action: 'reattest', recovery_action_at: new Date().toISOString(), recovery_action_by: 'meshport',
      }).eq('id', claim.id).then(() => {}, () => {})
    }
  } catch (e) {
    console.error(`[claim-worker] catch-up mint call failed for ${claim.id} (non-fatal):`, e instanceof Error ? e.message : e)
  }
}
async function confirmArrival(supabase: SupabaseClient, claim: Claim) {
  try {
    if (claim.destination_tx_hash) {
      const arrivedAmount = claim.arrived_amount ?? await fetchMintAmountForTx(claim.destination_tx_hash)
      await updateClaim(supabase, claim.id, {
        status: 'completed', completed_at: new Date().toISOString(), error: null,
        ...(claim.arrived_amount == null && arrivedAmount != null ? { arrived_amount: arrivedAmount } : {}),
      })
      logSettlementMetrics(claim)
      await recordClaimActivity(supabase, claim, 'completed', arrivedAmount ?? undefined, claim.destination_tx_hash)
      await notifyClaimComplete(supabase, claim, arrivedAmount ?? claim.amount)
      return
    }

    const forwarded = await findForwardedMint(claim)
    if (forwarded) {
      try {
        const relayTimestamp = await getBlockTimestamp(forwarded.blockNumber)
        await updateClaim(supabase, claim.id, {
          status:              'completed',
          destination_tx_hash: forwarded.transactionHash,
          receiver_block:      forwarded.blockNumber,
          relay_timestamp:     relayTimestamp,
          completed_at:        new Date().toISOString(),
          error:               null,
          arrived_amount:      forwarded.amount ?? null,
        })
        await recordClaimActivity(supabase, claim, 'completed', forwarded.amount ?? undefined, forwarded.transactionHash)
        await notifyClaimComplete(supabase, claim, forwarded.amount ?? claim.amount)
        logSettlementMetrics(claim)
        return
      } catch (e) {
        if (!isDuplicateDestinationTxError(e)) throw e
      }
    }

    // Nonce-based match FIRST - decoded straight from this claim's own CCTP
    // message, so it's collision-proof by construction (unlike the
    // amount-fuzzy matchers below, which only know wallet+amount and can
    // pick up a DIFFERENT claim's already-consumed mint when two claims for
    // the same wallet+amount are in flight together - see the 2026-09-20
    // fix note above updateClaim for the full root-cause writeup).
    if (claim.message_hash) {
      const decoded = decodeCctpMessageNonce(claim.message_hash)
      if (decoded && ARC_MESSAGE_TRANSMITTER) {
        // v2 message not received on Arc yet: nothing to find - skip every
        // scan below until it is (keeps this sweep to one RPC call).
        if (decoded.version === 1 && await isNonceUsedOnArc(decoded.nonce) === false) {
          await arcMintCatchUp(supabase, claim)
          await persistErrorBestEffort(supabase, claim.id, 'waiting: CCTP message not yet received on Arc')
          return
        }
        const log = await findCctpReceiveLog(decoded.nonce)
        if (log) {
          try {
            const relayTimestamp = await getBlockTimestamp(log.blockNumber)
            await updateClaim(supabase, claim.id, {
              status:              'completed',
              destination_tx_hash: log.transactionHash,
              receiver_block:      log.blockNumber,
              relay_timestamp:     relayTimestamp,
              completed_at:        new Date().toISOString(),
              error:               null,
              arrived_amount:      log.amount ?? null,
            })
            await recordClaimActivity(supabase, claim, 'completed', log.amount ?? undefined, log.transactionHash)
            await notifyClaimComplete(supabase, claim, log.amount ?? claim.amount)
            logSettlementMetrics(claim)
            return
          } catch (e) {
            if (!isDuplicateDestinationTxError(e)) throw e
            // Own nonce matched a tx some other claim already owns - should
            // be effectively impossible (nonce is unique per message), but
            // fall through defensively rather than loop forever on it.
            await persistErrorBestEffort(supabase, claim.id, `nonce-matched tx ${log.transactionHash} already claimed by another row - investigate`)
          }
        }
      }
    }

    const mawLog = await findMintAndWithdrawLog(claim.wallet_address, Number(claim.amount))
    if (mawLog) {
      const { data: alreadyUsed } = await supabase
        .from('claims')
        .select('id')
        .eq('destination_tx_hash', mawLog.transactionHash)
        .neq('id', claim.id)
        .maybeSingle()
      if (!alreadyUsed) {
        try {
          const relayTimestamp = await getBlockTimestamp(mawLog.blockNumber)
          await updateClaim(supabase, claim.id, {
            status:              'completed',
            destination_tx_hash: mawLog.transactionHash,
            receiver_block:      mawLog.blockNumber,
            relay_timestamp:     relayTimestamp,
            completed_at:        new Date().toISOString(),
            error:               null,
            arrived_amount:      mawLog.amount ?? null,
          })
          await recordClaimActivity(supabase, claim, 'completed', mawLog.amount ?? undefined, mawLog.transactionHash)
          await notifyClaimComplete(supabase, claim, mawLog.amount ?? claim.amount)
          logSettlementMetrics(claim)
          return
        } catch (e) {
          if (!isDuplicateDestinationTxError(e)) throw e
          // Lost the race to another claim for this same wallet+amount -
          // don't keep retrying the same collision. Wait for THIS claim's
          // own mint (nonce-based match above will pick it up once it's
          // found) instead of hammering an already-claimed tx every sweep.
          await persistErrorBestEffort(
            supabase, claim.id,
            `amount-match collision: ${mawLog.transactionHash} already claimed by another row (same wallet+amount) - waiting for own mint`
          )
          return
        }
      }
    }

    const result = await findIncomingMintByAmount(claim.wallet_address, Number(claim.amount))
    let claimed = false
    const skippedAlreadyUsed: string[] = []
    for (const mint of result.matches) {
      const { data: alreadyUsed } = await supabase
        .from('claims')
        .select('id')
        .eq('destination_tx_hash', mint.transactionHash)
        .neq('id', claim.id)
        .maybeSingle()

      if (alreadyUsed) {
        skippedAlreadyUsed.push(`${mint.transactionHash}->${alreadyUsed.id}`)
        continue
      }

      try {
        const relayTimestamp = await getBlockTimestamp(mint.blockNumber)
        await updateClaim(supabase, claim.id, {
          status:              'completed',
          destination_tx_hash: mint.transactionHash,
          receiver_block:      mint.blockNumber,
          relay_timestamp:     relayTimestamp,
          completed_at:        new Date().toISOString(),
          error:               null,
          arrived_amount:      mint.amount ?? null,
        })
        await recordClaimActivity(supabase, claim, 'completed', mint.amount, mint.transactionHash)
        await notifyClaimComplete(supabase, claim, mint.amount ?? claim.amount)
        logSettlementMetrics(claim)
        claimed = true
        break
      } catch (e) {
        if (!isDuplicateDestinationTxError(e)) throw e
        // Race: another claim's write landed between our SELECT and our
        // UPDATE. Same fix as findMintAndWithdrawLog above - move on to the
        // next ranked candidate instead of throwing out of the loop.
        skippedAlreadyUsed.push(`${mint.transactionHash}->(race)`)
        continue
      }
    }

    if (!claimed) {
      const diag = result.candidateCount === 0
        ? 'no-match: 0 Transfer logs found to this recipient in scanned range (topic/address/window issue)'
        : skippedAlreadyUsed.length > 0
          ? `no-match: all ${skippedAlreadyUsed.length} qualifying candidate(s) already claimed: [${skippedAlreadyUsed.join(', ')}]`
          : `no-match: ${result.candidateCount} candidate log(s) found, amounts=[${result.candidateAmounts.join(',')}], expected>=${(Number(claim.amount) * 0.99).toFixed(6)}`
      await persistErrorBestEffort(supabase, claim.id, diag)
    }
  } catch (error) {
    console.error(`[claim-worker] confirmArrival error for claim ${claim.id}:`, error)
    await persistErrorBestEffort(supabase, claim.id, `confirmArrival: ${serializeError(error)}`)
  }
}
const ARC_EXPLORER = 'https://explorer.testnet.arc.io' // Arc's official explorer (docs.arc.io)
const CHAIN_EXPLORER: Record<string, string> = {
  Ethereum_Sepolia:    'https://sepolia.etherscan.io',
  Base_Sepolia:        'https://sepolia.basescan.org',
  Arbitrum_Sepolia:    'https://sepolia.arbiscan.io',
  Optimism_Sepolia:    'https://sepolia-optimism.etherscan.io',
  Polygon_Sepolia:     'https://amoy.polygonscan.com',
  Avalanche_Fuji:      'https://testnet.snowtrace.io',
  Unichain_Sepolia:    'https://sepolia.uniscan.xyz',
  HyperEVM_Testnet:    'https://explore-testnet.hyperpc.app',
  Sei_Testnet:         'https://testnet.seiscan.io',
  Sonic_Testnet:       'https://testnet.sonicscan.org',
  World_Chain_Sepolia: 'https://sepolia.worldscan.org',
  Linea_Sepolia:       'https://sepolia.lineascan.build',
  Ink_Testnet:         'https://explorer-sepolia.inkonchain.com',
  XDC_Apothem:         'https://testnet.xdcscan.com',
  Injective_Testnet:   'https://testnet.explorer.injective.network',
  Plume_Testnet:       'https://testnet-explorer.plume.org',
  Monad_Testnet:       'https://monad-testnet.socialscan.io',
  Morph_Testnet:       'https://explorer-hoodi.morph.network',
}
/**
 * Settle all (settlement record): the networks of one settlement send ONE
 * push, when the last of them ends - not one per network. The database keeps
 * the settlement's totals (trigger on claims); `notified_at` is claimed with a
 * conditional update so two worker runs can't both send it.
 * Returns true when the claim belongs to a settlement (its own push is skipped).
 */
async function notifySettlementIfDone(supabase: SupabaseClient, claimId: string): Promise<boolean> {
  try {
    const { data: c } = await supabase.from('claims').select('settlement_id').eq('id', claimId).maybeSingle()
    const sid = (c as { settlement_id?: string | null } | null)?.settlement_id
    if (!sid) return false
    if (!PUSH_INTERNAL_SECRET) return true
    const { data: claimed } = await supabase.from('settlements')
      .update({ notified_at: new Date().toISOString() })
      .eq('id', sid).neq('status', 'running').is('notified_at', null)
      .select('wallet_address, status, arrived_total')
      .maybeSingle()
    if (!claimed) return true // still running, or already sent
    const { count } = await supabase.from('settlement_legs').select('id', { count: 'exact', head: true })
      .eq('settlement_id', sid).eq('status', 'arrived')
    const { data: user } = await supabase.from('users').select('id')
      .eq('wallet_address', String(claimed.wallet_address).toLowerCase()).maybeSingle()
    if (!user?.id) return true
    const n = count ?? 0
    const total = Number(claimed.arrived_total) || 0
    const body = claimed.status === 'failed'
      ? 'Nothing was moved. Your funds are still on their networks.'
      : `$${total.toFixed(2)} USDC from ${n} network${n === 1 ? '' : 's'}${claimed.status === 'partial' ? ' · some networks need attention' : ''}`
    await fetch(`${APP_BASE_URL}/api/push?action=send-internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${PUSH_INTERNAL_SECRET}` },
      body: JSON.stringify({
        userId: user.id,
        title: claimed.status === 'failed' ? 'Settlement not completed' : 'Settled to Arc',
        body,
        url: `/biz/balance?settlement=${sid}`,
        tag: `settlement-${sid}`,
      }),
    })
    return true
  } catch (e) {
    console.warn('[claim-worker] settlement push failed (non-fatal):', e instanceof Error ? e.message : e)
    return true
  }
}

async function notifyClaimComplete(supabase: SupabaseClient, claim: Claim, amount: number): Promise<void> {
  // Part of a settlement: one push for the whole settlement instead.
  if (await notifySettlementIfDone(supabase, claim.id)) return
  if (!PUSH_INTERNAL_SECRET) {
    console.warn('[claim-worker] PUSH_INTERNAL_SECRET not set - skipping completion push, claim itself is unaffected')
    return
  }
  try {
    const { data: user, error } = await supabase
      .from('users')
      .select('id')
      .eq('wallet_address', claim.wallet_address.toLowerCase())
      .maybeSingle()
    if (error || !user?.id) return
    // A business's claim moves its other-chain money to Arc - same wording as the app.
    const { data: m } = await supabase.from('merchant_applications').select('status')
      .eq('wallet_address', claim.wallet_address.toLowerCase()).eq('status', 'approved').limit(1)
    const merchant = (m?.length ?? 0) > 0
    const chainLabel = (claim.source_chain || '').replace(/_Sepolia|_Testnet|_Fuji|_Devnet/g, '').replace(/_/g, ' ')
    await fetch(`${APP_BASE_URL}/api/push?action=send-internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${PUSH_INTERNAL_SECRET}` },
      body: JSON.stringify({
        userId: user.id,
        ...(merchant
          ? { title: 'Settled to Arc', body: `$${amount.toFixed(2)} USDC from ${chainLabel} is in your Arc balance` }
          : { title: `Bring from ${chainLabel}`, body: `$${amount.toFixed(2)} USDC arrived on Arc from ${chainLabel}` }),
        url:    '/multichain',
        tag:    `claim-complete-${claim.id}`,
      }),
    })
  } catch (e) {
    console.warn('[claim-worker] notifyClaimComplete failed (non-fatal):', e instanceof Error ? e.message : e)
  }
}
async function recordClaimActivity(supabase: SupabaseClient, claim: Claim, status: 'completed' | 'failed', arrivedAmount?: number, destinationTxHash?: string | null) {
  try {
    const txHash = (claim.tx_hash || '').toLowerCase()
    if (!txHash) return
    const displayAmount = arrivedAmount ?? claim.amount
    const base = CHAIN_EXPLORER[claim.source_chain] ?? ARC_EXPLORER
    const destHash = (destinationTxHash ?? claim.destination_tx_hash ?? null)
    const destHashLower = destHash ? destHash.toLowerCase() : null
    const { error } = await supabase
      .from('activity')
      .upsert({
        wallet_address:    claim.wallet_address.toLowerCase(),
        tx_hash:           txHash,
        destination_tx_hash: destHashLower,
        activity_type:     'claim',
        amount:            displayAmount,
        usd_value:         displayAmount,
        arrived_amount:    arrivedAmount ?? null,
        token_symbol:      'USDC',
        source_chain:      claim.source_chain,
        destination_chain: 'Arc_Testnet',
        status,
        // Solana signatures are case-sensitive: the link uses the original.
        explorer_url:      isSolanaSource(claim.source_chain)
          ? `https://explorer.solana.com/tx/${claim.tx_hash}?cluster=devnet`
          : `${base}/tx/${txHash}`,
        metadata:          { claimed_amount: claim.amount, ...(claim.meshport_fee != null ? { meshport_fee: Number(claim.meshport_fee) } : {}) },
      }, { onConflict: 'tx_hash,wallet_address', ignoreDuplicates: true })
    if (error) console.error(`[claim-worker] recordClaimActivity failed for ${claim.id}:`, error.message)
  } catch (e) {
    console.error(`[claim-worker] recordClaimActivity threw for ${claim.id}:`, e)
  }
}
async function markFailed(supabase: SupabaseClient, claim: Claim, errorMsg: string) {
  const { data: latest, error: fetchErr } = await supabase
    .from('claims').select('status').eq('id', claim.id).single()
  if (fetchErr) {
    console.error(`[claim-worker] markFailed: couldn't re-check status for ${claim.id}:`, fetchErr.message)
    return
  }
  if (latest?.status === 'completed') return
  await updateClaim(supabase, claim.id, { status: 'failed', error: errorMsg.slice(0, 250) })
  await recordClaimActivity(supabase, claim, 'failed')
  // The last network of a settlement can end in a failure: its push goes then.
  await notifySettlementIfDone(supabase, claim.id)
}
async function advanceClaim(supabase: SupabaseClient, claim: Claim) {
  for (let i = 0; i < 4; i++) {
    const { data: latest, error: fetchErr } = await supabase
      .from('claims').select('*').eq('id', claim.id).single()
    if (fetchErr) {
      console.error(`[claim-worker] couldn't re-fetch claim ${claim.id} before advancing:`, fetchErr.message)
      return
    }
    if (latest.status === 'completed' || latest.status === 'failed') return
    const { data: incrementedRaw, error: incErr } = await supabase.rpc('increment_claim_attempts', {
      p_claim_id: claim.id,
    })
    if (incErr) {
      console.error(`[claim-worker] attempts increment failed for ${claim.id}:`, incErr.message)
      await persistErrorBestEffort(supabase, claim.id, `attempts increment failed: ${incErr.message}`)
      return
    }
    const incremented = Array.isArray(incrementedRaw) ? incrementedRaw[0] : incrementedRaw
    if (latest.status === 'settling') {
      const settlingStartMs = latest.settling_at ? new Date(latest.settling_at).getTime() : Date.now()
      if (Date.now() - settlingStartMs >= SETTLING_TIMEOUT_MS) {
        await confirmArrival(supabase, latest)
        const { data: afterCheck } = await supabase
          .from('claims').select('status').eq('id', latest.id).single()
        if (afterCheck?.status === 'completed') return
        await markFailed(supabase, latest, 'Timed out waiting for funds to arrive on Arc')
        return
      }
    } else if (latest.status === 'bridging') {
    } else if ((incremented?.attempts ?? latest.attempts) >= MAX_ATTEMPTS) {
      await markFailed(supabase, latest, 'Timed out waiting for bridge to complete')
      return
    }
    switch (latest.status) {
      case 'submitted': await bridgeFunds(supabase, latest); break
      case 'bridging':  await waitForBridge(supabase, latest); break
      case 'verifying': await settleClaim(supabase, latest); break
      case 'settling':  await confirmArrival(supabase, latest); break
      default: return
    }
    const { data: after } = await supabase.from('claims').select('status').eq('id', claim.id).single()
    if (!after || after.status === latest.status) return
  }
}
async function fetchDueClaims(supabase: SupabaseClient, claimId?: string): Promise<Claim[]> {
  if (claimId) {
    const { data, error } = await supabase.rpc('fetch_and_lock_due_claims', { p_claim_id: claimId })
    if (error) { console.error('[claim-worker] fetch error (single)', error.message); return [] }
    return (data ?? []) as Claim[]
  }
  const cutoff = new Date(Date.now() - STALE_LOCK_MS).toISOString()
  const all: Claim[] = []
  let offset = 0
  while (true) {
    const { data, error } = await supabase.rpc('fetch_and_lock_due_claims', {
      p_stale_cutoff: cutoff,
      p_limit: FETCH_PAGE_SIZE,
    })
    if (error) { console.error('[claim-worker] fetch error (sweep)', error.message); break }
    if (!data || data.length === 0) break
    all.push(...(data as Claim[]))
    if (data.length < FETCH_PAGE_SIZE) break
    offset += FETCH_PAGE_SIZE
    if (offset > 10_000) break // sane upper bound - this many non-terminal claims would indicate something else is wrong
  }
  return all
}
async function checkStuckClaims(supabase: SupabaseClient) {
  const cutoff = new Date(Date.now() - STUCK_THRESHOLD_MIN * 60_000).toISOString()
  const { data, error } = await supabase
    .from('claims')
    .select('id, status, updated_at, attempts')
    .in('status', ['submitted', 'bridging', 'verifying', 'settling'])
    .lt('updated_at', cutoff)
    .eq('needs_review', false)
  if (error) { console.error('[claim-worker] watchdog query failed:', error.message); return }
  if (!data || data.length === 0) return
  console.warn(`[claim-worker] WATCHDOG: ${data.length} claim(s) stuck > ${STUCK_THRESHOLD_MIN}min`, data)
  const ids = data.map(c => c.id)
  const { error: flagErr } = await supabase.from('claims').update({ needs_review: true }).in('id', ids)
  if (flagErr) console.error('[claim-worker] watchdog: failed to flag needs_review:', flagErr.message)
  const webhookUrl = Deno.env.get('ALERT_WEBHOOK_URL')
  if (webhookUrl) {
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `[MeshPort] ${data.length} claim(s) stuck > ${STUCK_THRESHOLD_MIN}min: ${ids.join(', ')}`,
          claims: data,
        }),
        signal: AbortSignal.timeout(5000),
      })
    } catch (e) {
      console.error('[claim-worker] watchdog: alert webhook failed:', e)
    }
  }
}
async function processPass(supabase: SupabaseClient, claimId?: string) {
  const claims = await fetchDueClaims(supabase, claimId)
  await Promise.all(claims.map(c => advanceClaim(supabase, c).catch(e => {
    console.error(`[claim-worker] advance ${c.id} failed:`, serializeError(e))
    return persistErrorBestEffort(supabase, c.id, `advanceClaim threw: ${serializeError(e)}`)
  })))
  return claims.length
}
Deno.serve(async (req: Request) => {
  const preflight = handleOptions(req)
  if (preflight) return preflight
  if (req.method !== 'POST') {
    return json({ success: false, error: 'Method not allowed' }, 405)
  }
  const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
  let body: any = {}
  try { body = await req.json() } catch { /* sweep may send no body */ }
  const mode = body?.mode === 'single' ? 'single' : 'sweep'
  // Cron-only gate on the sweep path. Key-migration cutover: accepts
  // CRON_SECRET or the legacy service_role key - see _shared/cronAuth.ts.
  if (mode === 'sweep' && !isCronOrLegacyServiceCaller(req)) {
    return json({ success: false, error: 'Forbidden' }, 403)
  }
  // 'single' is for MeshPort's servers only (claim-submit's kick, and
  // /api/bridge-relay kick_claim_worker after checking the claim is the
  // caller's): the public anon key would let anyone run the worker with the
  // service key for any claim (audit H11).
  if (mode === 'single' && !(await isServerCaller(req))) {
    return json({ success: false, error: 'Forbidden' }, 403)
  }
  if (mode === 'single' && body?.claimId) {
    const start = Date.now()
    let totalProcessed = 0
    while (Date.now() - start < SWEEP_DURATION_MS) {
      const { data, error } = await supabase.from('claims').select('status').eq('id', body.claimId).maybeSingle()
      if (error) { console.error('[claim-worker] single mode status check failed:', error.message); break }
      if (!data || data.status === 'completed' || data.status === 'failed') break
      totalProcessed += await processPass(supabase, body.claimId)
      await new Promise(r => setTimeout(r, SWEEP_INTERVAL_MS))
    }
    return json({ success: true, mode, processed: totalProcessed })
  }
  await checkStuckClaims(supabase)
  const totalProcessed = await processPass(supabase)
  return json({ success: true, mode, totalProcessed, idleExit: totalProcessed === 0 })
})
