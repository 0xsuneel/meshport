/**
 * /api/arc-rpc - Arc Testnet JSON-RPC proxy
 *
 * This is the SINGLE entry point every frontend Arc RPC call goes through
 * (Home balance polling, Swap, Multichain Transfer, Multichain Claim,
 * Rewards - all via src/lib/arc.ts's arcTransport()/arcRpcJson(), which
 * only ever call this route). It tries an authenticated Arc endpoint first
 * (DRPC_KEY and/or ARC_RPC_URL, both plain server-side env vars, never
 * exposed to the client) for its higher rate limits, then fails over to
 * Circle's own official public Arc Testnet RPC endpoints - see ARC_RPCS
 * below and https://docs.arc.io/arc/references/connect-to-arc. The browser
 * only ever sees this same-origin route either way.
 *
 * Failover mechanics (see forward() below): every upstream's success rate,
 * failure count, average latency, and last success time are tracked
 * in-memory, and each request races the endpoints in order of a live
 * health score (success rate first, latency as a secondary penalty) with
 * a small stagger - so the actually-healthiest endpoint is preferred, not
 * just whichever happened to answer most recently. An endpoint that fails
 * is quarantined with exponential backoff and automatically becomes
 * eligible again once the window passes (no separate recovery step). Every
 * outcome is logged with its current health stats. If every endpoint
 * fails, the existing JSON-RPC-shaped 502 error response is returned
 * (handler below) - same as before, callers never see an unhandled
 * exception.
 */

// drpc.live API key - set DRPC_KEY in Vercel environment variables (never
// VITE_-prefixed - this must stay server-side only).
const DRPC_KEY = process.env.DRPC_KEY ?? ''

// Call counters for the admin System page (public.rpc_usage).
const usage = require('./_lib/rpcUsage')
// Background work that must finish after the response (Vercel freezes the
// function otherwise). Outside Vercel (tests, scripts) it just runs.
let keepAlive = (p) => { void p }
try { const { waitUntil } = require('@vercel/functions'); if (typeof waitUntil === 'function') keepAlive = (p) => { try { waitUntil(p) } catch { void p } } } catch { /* not on Vercel */ }

// Optional explicit authenticated RPC URL override - set ARC_RPC_URL (NOT
// VITE_ARC_RPC_URL) in Vercel if you want to point at a specific
// authenticated gateway instead of/in addition to DRPC_KEY. This must never
// be a VITE_-prefixed variable: Vite inlines every VITE_* var into the
// client bundle, so a credential placed there would be visible to anyone
// who opens devtools. A plain (non-VITE_) env var is only readable here,
// server-side.
const CONFIGURED_ARC_RPC_URL = (process.env.ARC_RPC_URL || '').trim()

// Alchemy - Arc's own partnered node provider (see
// https://docs.arc.io/arc/references/rpc-endpoints, "Node providers"). Unlike
// Blockdaemon/dRPC/QuickNode below, Alchemy has no free keyless public
// endpoint for Arc - set ALCHEMY_ARC_KEY in Vercel (get one at
// https://dashboard.alchemy.com/chains/arc) to use it. URL format confirmed
// directly from Alchemy's own Arc Testnet page (alchemy.com/rpc/arc-testnet).
const ALCHEMY_ARC_KEY = (process.env.ALCHEMY_ARC_KEY || '').trim()

// Authenticated endpoint(s) tried first (higher rate limits when configured),
// then Circle's own official public Arc Testnet RPC endpoints as fallback -
// see https://docs.arc.io/arc/references/rpc-endpoints ("RPC endpoints").
// These are free, keyless, and Circle-operated specifically for this use
// case, so they're a legitimate fallback (not a random third-party gateway)
// for when the authenticated endpoint above is empty, down, or rate-limited.
// Previously this list had ONLY the authenticated DRPC_KEY entry, which made
// it a single point of failure - any rate limit on that one key took down
// every Arc-facing feature (Home balance polling, Swap, Multichain Transfer/
// Claim, Rewards) at once, with nothing to fail over to.
// Only *.arc.io endpoints: Arc retired the legacy *.arc.network Testnet
// RPC URLs after October 15, 2026 (Arc v0.8.1 announcement / status.arc.io).
const ARC_RPCS = [
  ...(CONFIGURED_ARC_RPC_URL ? [CONFIGURED_ARC_RPC_URL] : []),
  ...(DRPC_KEY ? [`https://lb.drpc.live/arc-testnet/${DRPC_KEY}`] : []), // dRPC authenticated - tried first
  ...(ALCHEMY_ARC_KEY ? [`https://arc-testnet.g.alchemy.com/v2/${ALCHEMY_ARC_KEY}`] : []),
  // Current official domain (docs.arc.io, as of this writing)
  'https://rpc.testnet.arc.io',             // Circle primary
  'https://rpc.blockdaemon.testnet.arc.io', // Blockdaemon
  'https://rpc.drpc.testnet.arc.io',        // dRPC (Circle-provisioned, keyless)
  'https://rpc.quicknode.testnet.arc.io',   // QuickNode
]

// RELIABILITY FIX: every known Arc testnet RPC provider (Alchemy,
// Blockdaemon, dRPC, QuickNode) is already represented above - there is no
// 5th/6th distinct official provider to add (confirmed against Circle's own
// docs.arc.io/arc/references/rpc-endpoints). What actually varies is that
// the KEYLESS public endpoints (everything below the authenticated block)
// are shared by every app hitting Arc testnet, and get rate-limited (HTTP
// 429) hard under load - visible directly in this function's own logs.
// The authenticated endpoints (DRPC_KEY, ALCHEMY_ARC_KEY, an explicit
// ARC_RPC_URL override) are paid/private capacity, not shared with the
// public internet's traffic, so they should be preferred structurally -
// not just when orderEndpoints()'s learned health score happens to already
// favor them, which only kicks in AFTER they've accumulated a good track
// record on a warm Lambda instance (cold starts get no such head start).
const AUTHENTICATED_RPCS = new Set([
  ...(CONFIGURED_ARC_RPC_URL ? [CONFIGURED_ARC_RPC_URL] : []),
  ...(DRPC_KEY ? [`https://lb.drpc.live/arc-testnet/${DRPC_KEY}`] : []),
  ...(ALCHEMY_ARC_KEY ? [`https://arc-testnet.g.alchemy.com/v2/${ALCHEMY_ARC_KEY}`] : []),
])
function isAuthenticated(url) { return AUTHENTICATED_RPCS.has(url) }
// Log / error label for an endpoint - host only. Authenticated URLs carry
// the provider API key in their path, which must never reach logs or clients.
function label(url) { try { return new URL(url).host } catch { return 'rpc' } }

// ─── Per-endpoint health stats (in-memory, per warm Lambda instance) ───────
// Tracks, for each upstream in ARC_RPCS: how many calls succeeded/failed,
// the running average latency of successful calls, and when it last
// succeeded. Resets on cold start - fine, worst case we just relearn the
// health picture over the next few requests.
function newStats() {
  return {
    success: 0,
    failure: 0,
    totalLatencyMs: 0,   // sum over successful calls; avg = totalLatencyMs / success
    lastSuccessAt: null,
    lastFailureAt: null,
    consecutiveFailures: 0,
    quarantinedUntil: 0,
    head: 0,          // the latest block number it reported
    laggingUntil: 0,  // benched for being behind the chain head (see noteHead)
  }
}
const stats = new Map(ARC_RPCS.map((u) => [u, newStats()]))
function getStats(url) {
  if (!stats.has(url)) stats.set(url, newStats())
  return stats.get(url)
}

const STAGGER_MS = 150
// TUNED: Arc finalizes deterministically in ~780ms per Circle's own docs -
// a genuinely healthy node has no reason to take anywhere near 8s to
// answer a simple eth_call/estimateGas/sendRawTransaction. Cut to 5s so a
// struggling endpoint gets abandoned (and the next-ranked one gets its
// turn) faster, rather than eating most of a user-facing button's patience
// on a single doomed attempt.
const RPC_TIMEOUT_MS = 5000
// Quarantine backs off exponentially with repeated failures (10s, 20s,
// 40s, ... capped at 2min) and is lifted the instant a request succeeds -
// this is the "automatic recovery" path: once the window passes, the
// endpoint is simply eligible again on the next request, no separate
// recovery step needed. A single blip only costs it 10s, a genuinely dead
// node backs off further instead of being retried every request forever.
const BASE_QUARANTINE_MS = 10000
const MAX_QUARANTINE_MS = 120000

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }

// ─── Deterministic on-chain errors are NOT transport failures ─────────────
// THE BUG THIS FIXES: every upstream in ARC_RPCS replays the exact same
// chain state, so a JSON-RPC error that comes from actually EXECUTING the
// call (eth_estimateGas / eth_call hitting a Solidity `require(...)`) is
// not a fluke of one node - it is the correct, authoritative answer, and
// every other endpoint will return the byte-identical message. The old
// code below treated ANY `json.error` (a mis-signed tx, a rate-limit body
// shaped like JSON-RPC, AND a genuine `execution reverted: ...`) the same
// way: throw, quarantine that endpoint, let another one take a turn. For a
// real revert that "another turn" is pointless - it fails the exact same
// way on all 10 endpoints - so every attempt in the race throws, Promise.any
// rejects, and the handler below returns a generic 502 "Bad Gateway".
//
// That 502 is actively misleading: nothing was down. It also produces a
// second-order bug client-side - p2pEscrowContract.ts's own
// isTransientRpcError() sees "502"/"bad gateway" in the message and
// retries the doomed call 2 more times (1s, 2s) before finally giving up,
// throwing away the actual revert reason ("account must already be a
// pauser", "trade not active", "no active escrow for this offer") in favor
// of an opaque gateway error. This is almost entirely a P2P-section
// problem because P2P's admin/dispute/escrow actions are the main place
// this app calls estimateGas against `require()`-heavy contract writes;
// Home/Swap/Transfer mostly do plain reads and transfers that rarely hit
// a revert path at all.
//
// Fix: recognize a revert-shaped JSON-RPC error as a legitimate, authoritative
// answer - record the endpoint as successful (it answered correctly) and
// resolve with that JSON-RPC body immediately, exactly like a real node
// would. Genuinely ambiguous/transient-looking errors (rate limits, range
// limits, malformed bodies) still fall through to the old
// throw-and-fail-over behavior.
function isDeterministicRevertError(errorObj) {
  const msg = String(errorObj?.message ?? '').toLowerCase()
  // eth_estimateGas/eth_call surface a revert this way across every EVM
  // JSON-RPC implementation (Alchemy, dRPC, Blockdaemon, QuickNode, geth,
  // etc.) - it's the one error shape that's actually chain-state, not
  // node-state, so racing/failing over other endpoints can never change it.
  return msg.includes('execution reverted') || msg.includes('always failing transaction')
}

// Arc's primary endpoint is load-balanced across backends at slightly
// different heights (docs.arc.io/arc/references/rpc-endpoints). A request
// for a block at/near the head can come back as -32014 ("block not yet
// imported") from a backend that is just a beat behind. That is a transient,
// node-timing answer - NOT an unhealthy endpoint - so it must not quarantine
// the endpoint, and the whole call is worth retrying after a short backoff.
function isHeadLagError(errorObj) {
  return Number(errorObj?.code) === -32014
}

/**
 * The JSON-RPC answer in a response: any 2xx body, or a 4xx (not 429) whose
 * body is a JSON-RPC error. Null when there is no usable answer.
 */
async function jsonRpcBody(r) {
  if (r.ok) return r.json()
  if (r.status < 400 || r.status >= 500 || r.status === 429) return null
  const j = await r.json().catch(() => null)
  return j && !Array.isArray(j) && j.error && typeof j.error === 'object' ? j : null
}

function isQuarantined(url) {
  return getStats(url).quarantinedUntil > Date.now()
}

// ─── Chain-head freshness ───────────────────────────────────────────────────
// The race below takes whichever endpoint answers FIRST. An endpoint serving
// an old chain state answers fastest (a cached reply - ~15 ms) and so won
// nearly every race: field 13 Nov, 13 of 15 eth_blockNumber answers from this
// proxy were the same block, 320 behind the chain (~5 min old), while Circle's
// node moved on. Payments then waited for receipts that this endpoint didn't
// have yet ("not yet" until another node happened to answer), nonces and
// balances could be read from that old state.
// So every endpoint's reported head is tracked; one more than LAG_BLOCKS
// behind the best head seen is benched for LAG_BENCH_MS - not used while
// any current endpoint is available.
const LAG_BLOCKS = 10        // ~5 s of Arc blocks (~0.48 s each)
const LAG_BENCH_MS = 60_000
let bestHead = 0
function isLagging(url) {
  return getStats(url).laggingUntil > Date.now()
}
/** Record `url`'s reported head; bench it if it is behind the best known one. True when it is behind. */
function noteHead(url, head) {
  if (!Number.isFinite(head) || head <= 0) return false
  const s = getStats(url)
  s.head = head
  if (head > bestHead) bestHead = head
  if (bestHead - head > LAG_BLOCKS) {
    if (!isLagging(url)) console.warn(`[arc-rpc] ${label(url)} is ${bestHead - head} blocks behind the chain head - not used for ${LAG_BENCH_MS / 1000}s`)
    s.laggingUntil = Date.now() + LAG_BENCH_MS
    return true
  }
  s.laggingUntil = 0
  return false
}

function recordSuccess(url, latencyMs) {
  const s = getStats(url)
  s.success += 1
  s.totalLatencyMs += latencyMs
  s.lastSuccessAt = Date.now()
  s.consecutiveFailures = 0
  s.quarantinedUntil = 0
}

function recordFailure(url) {
  const s = getStats(url)
  s.failure += 1
  s.lastFailureAt = Date.now()
  s.consecutiveFailures += 1
  const backoff = Math.min(BASE_QUARANTINE_MS * 2 ** (s.consecutiveFailures - 1), MAX_QUARANTINE_MS)
  s.quarantinedUntil = Date.now() + backoff
}

function successRate(s) {
  const total = s.success + s.failure
  // No data yet → treat as optimistic (1.0) so a fresh/unproven endpoint
  // still gets a fair shot instead of always sorting last.
  return total === 0 ? 1 : s.success / total
}

function avgLatencyMs(s) {
  return s.success === 0 ? 0 : s.totalLatencyMs / s.success
}

// Single score combining success rate and latency so the ranking always
// prefers the actually-healthiest endpoint, not just whichever happened to
// answer last. Success rate dominates (an unreliable-but-fast endpoint
// should still rank below a reliable-but-slower one); latency is a
// secondary tiebreaker/penalty on top of that, capped so one very slow
// outlier can't swing the score more than a reliability difference would.
//
// RELIABILITY FIX: authenticated endpoints get a fixed head-start bonus on
// top of their learned score. Without this, a cold Lambda instance (no
// accumulated stats yet - see successRate()'s "no data = 1.0" default)
// ranks a paid Alchemy/dRPC key EXACTLY the same as a free public endpoint
// that's currently being hammered by every other app on Arc testnet, so
// the race is a coin flip on the very requests where it matters most (right
// after a cold start or a burst of public-endpoint 429s). The bonus is
// smaller than a full reliability tier (0.15, vs. the 0-1 range of rate
// itself) so a genuinely struggling authenticated endpoint can still be
// correctly outranked by a public one with a proven track record - this
// is a thumb on the scale, not an override.
//
// SPEED FIX (2026-10-31): latency used to cost avg/4000 * 0.25 - 60 ms
// between two healthy endpoints moved the score by ~0.004, so in practice
// it never reordered anything, and dRPC (~175 ms) stayed ahead of Alchemy
// (~115 ms). Circle's SDK makes ~30 calls one after another per Arc step
// (approve / burn / deposit / swap), so that 60 ms was ~2 s per step. Now
// avg/1000 * 0.5: 60 ms is ~0.03 - it decides between equally reliable
// endpoints, and still can't outweigh a real reliability gap or the
// authenticated bonus.
function healthScore(url) {
  const s = getStats(url)
  const rate = successRate(s)
  const latencyPenalty = Math.min(avgLatencyMs(s) / 1000, 1) * 0.5
  const authBonus = isAuthenticated(url) ? 0.15 : 0
  return rate - latencyPenalty + authBonus
}

// Healthiest-first: rank every non-quarantined endpoint by live health
// score, quarantined ones excluded - unless EVERY endpoint is quarantined,
// in which case fail open and try them all anyway (ranked the same way)
// rather than erroring out on a stale quarantine.
// Every EXPLORE_EVERY-th call the runner-up goes first. The race starts the
// top pick STAGGER_MS ahead of the next and cancels the losers without timing
// them, so a faster endpoint ranked second would otherwise never win, never
// get a latency, and never move up. This lets it be measured.
const EXPLORE_EVERY = 8
let orderCalls = 0

// ── A provider's plan refusing one kind of request ─────────────────────────
// dRPC / Alchemy free plans refuse wide eth_getLogs ranges ("ranges over 10000
// blocks are not supported on free plan", "Under the Free tier plan, you can
// make eth_getLogs requests with up to a 10 block range"). That's the plan
// limiting ONE method, not the node failing: counting it as a failure benched
// the two keyed providers for every request - receipts, nonces, balances -
// each time an activity scan ran (Vercel logs 13 Nov 15:53, during payments).
// Now the provider is only skipped for that method for a while, and stays in
// use for everything else. If every endpoint is limited for it, all are tried.
const PLAN_LIMIT = /block range|ranges? over \d+ blocks|not supported on (?:the |your )?free|free tier|free plan|upgrade to|upgrade your plan|payg|exceeds? (?:the |your )?(?:plan|limit)|request limit|quota/i
const PLAN_LIMIT_MS = 10 * 60_000
const limitedFor = new Map() // `${url}|${method}` -> until
function isPlanLimitError(errorObj) {
  return !!errorObj && PLAN_LIMIT.test(String(errorObj.message || ''))
}
function notePlanLimit(url, methods) {
  const until = Date.now() + PLAN_LIMIT_MS
  for (const m of methods) limitedFor.set(`${url}|${m}`, until)
  if (limitedFor.size > 500) limitedFor.delete(limitedFor.keys().next().value)
}
function isPlanLimited(url, methods) {
  const now = Date.now()
  return methods.some((m) => (limitedFor.get(`${url}|${m}`) ?? 0) > now)
}

// ── A node rate-limiting log scans only ────────────────────────────────────
// Circle's public node (rpc.testnet.arc.io) answers bursts of eth_getLogs with
// HTTP 429 while serving every other method fine (rpc_usage 11-15 Dec 2026:
// 289 of 1,745 log scans rate-limited, 0 of 2,397 eth_blockNumber). A 429 used
// to quarantine it for everything - balances, receipts - for 10 s+, and the
// next log scan still went to it first because its overall health stayed top.
// Now a 429 on a log scan only skips that node for log scans for
// RATE_LIMIT_MS, so the next ones go to Blockdaemon / keyless dRPC (0 rate
// limits on log scans over the same days).
const RATE_LIMIT_ONLY_METHODS = new Set(['eth_getLogs'])
const RATE_LIMIT_MS = 60_000
function noteRateLimit(url, methods) {
  const until = Date.now() + RATE_LIMIT_MS
  for (const m of methods) {
    const key = `${url}|${m}`
    if ((limitedFor.get(key) ?? 0) < until) limitedFor.set(key, until)
  }
  if (limitedFor.size > 500) limitedFor.delete(limitedFor.keys().next().value)
}

function orderEndpoints(methods = []) {
  // Not limited by its plan for these methods (unless every one is).
  const allowed = ARC_RPCS.filter((u) => !isPlanLimited(u, methods))
  const base = allowed.length ? allowed : ARC_RPCS
  // Current and not quarantined; else not quarantined (a lagging node beats
  // none); else everything (a stale quarantine shouldn't fail every call).
  const current = base.filter((u) => !isQuarantined(u) && !isLagging(u))
  const live = current.length ? current : base.filter((u) => !isQuarantined(u))
  const pool = live.length ? live : base
  const ranked = [...pool].sort((a, b) => healthScore(b) - healthScore(a))
  if (++orderCalls % EXPLORE_EVERY === 0 && ranked.length > 1) [ranked[0], ranked[1]] = [ranked[1], ranked[0]]
  return ranked
}

async function raceOnce(body) {
  if (ARC_RPCS.length === 0) {
    throw new Error('No authenticated Arc RPC configured - set ARC_RPC_URL or DRPC_KEY')
  }

  // PERF: this used to try each endpoint SEQUENTIALLY with a 10s timeout
  // per hop - if the first (authenticated) endpoint was merely slow, not
  // even down, every call through this proxy paid the full 10s before it
  // even started the next one. Since this is the single entry point every
  // Arc-facing feature goes through (see file header), that tax applied to
  // balance polling, nonce fetches, and every RPC call inside Multichain
  // Transfer - not just the rare case where an endpoint is fully dead.
  //
  // Racing every configured endpoint at once and taking whichever answers
  // first fixes both the common case and the rare one: happy path is as
  // fast as the single fastest endpoint (never slower than a healthy
  // primary was before), and a degraded/dead primary just loses the race
  // instead of blocking anything. This mirrors the ethers
  // FallbackProvider(quorum: 1) pattern already used in swap-proxy.js -
  // applied by hand here since this function forwards
  // raw JSON-RPC bodies rather than using ethers Provider objects.
  //
  // Safe for every method here, including eth_sendRawTransaction: sending
  // the same signed tx to multiple nodes at once is a standard broadcast
  // pattern (the network dedupes it) - it's not a double-send risk the way
  // re-signing or re-calling bridge() would be.
  //
  // On top of the pure race, each attempt is staggered by its rank
  // (STAGGER_MS apart) instead of firing simultaneously, and ranked by
  // live health score (see orderEndpoints/healthScore above) rather than
  // just "last one that worked" - an endpoint with a bad success rate or
  // creeping latency gradually sinks in priority even if its most recent
  // call happened to succeed. A healthy top-ranked endpoint still wins in
  // ~1 round trip; a slow/unstable one just loses the race a beat sooner
  // than lower-ranked ones start - without reintroducing the full
  // sequential-timeout tax the comment above describes fixing.
  // PERF/RELIABILITY FIX (live evidence, 2026-09-16): racing the FULL
  // ARC_RPCS list (up to 10 endpoints) on every single call was the actual
  // cause of Pay taking 6-10s despite Arc's own sub-second finality --
  // confirmed directly from this function's own logs, which showed
  // constant HTTP 429s across multiple endpoints and escalating
  // quarantines (10s -> 20s -> 40s -> 80s -> 120s) on nearly every request.
  // waitForTransactionReceipt alone polls this proxy every 250ms, so one
  // Pay could multiply into 50-100+ real outbound RPC requests -- against
  // the SAME shared, rate-limited public endpoints every other app on Arc
  // testnet also hits. That's a self-inflicted feedback loop: more
  // concurrent requests -> more 429s -> more failover attempts -> more
  // requests. Capping the race to the top few (by live health score --
  // see healthScore()/orderEndpoints() above, which already prefers
  // authenticated/fast/reliable endpoints) keeps genuine redundancy
  // (a struggling top pick still fails over) while cutting the
  // self-generated request volume by roughly 3x, which is what was
  // actually driving the rate limits in the first place.
  const MAX_CONCURRENT_RACES = 3
  const ordered = orderEndpoints(usage.methodsOf(body)).slice(0, MAX_CONCURRENT_RACES)

  // Once the race is settled the other attempts are cancelled. Left running,
  // they outlived the response: Vercel freezes the function between
  // requests, so on the next request their 5 s timers had long expired, they
  // "timed out" at once, and healthy endpoints were quarantined - until every
  // endpoint was, and callers saw the service as unavailable. A cancelled
  // attempt is not a failure: nothing is recorded for it.
  const settled = new AbortController()

  const attempts = ordered.map((url, i) => (async () => {
    if (i > 0) await sleep(i * STAGGER_MS)
    if (settled.signal.aborted) throw Object.assign(new Error('race settled'), { cancelled: true })
    const startedAt = Date.now()
    const methods = usage.methodsOf(body)
    const count = (outcome, ms) => methods.forEach((m) => usage.note('upstream', label(url), m, outcome, ms))
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.any([settled.signal, AbortSignal.timeout(RPC_TIMEOUT_MS)]),
      })
      // dRPC and Alchemy answer a JSON-RPC error (an on-chain revert, a
      // refused send) with HTTP 400 and the error in the body. Throwing on the
      // status alone counted a correct answer as a broken endpoint and benched
      // the authenticated nodes (logs 1 Nov: "HTTP 400 from lb.drpc.live /
      // arc-testnet.g.alchemy.com", leaving the rate-limited public node). So
      // a 4xx that carries a JSON-RPC body is read and handled as that answer.
      const json = await jsonRpcBody(r)
      if (!json) throw Object.assign(new Error(`HTTP ${r.status} from ${label(url)}`), { httpStatus: r.status })
      const latencyMs = Date.now() - startedAt
      // The provider answered (an on-chain revert, a node a block behind and
      // "no receipt yet" are all answers): one served call.
      count('ok', latencyMs)
      // A JSON-RPC-shaped error is USUALLY treated the same as a transport
      // failure for a single request - another endpoint may still answer
      // correctly (a mis-shaped body, a rate-limit response dressed up as
      // JSON-RPC, etc). The one exception is a genuine on-chain revert
      // (see isDeterministicRevertError's own comment above) - that IS the
      // correct answer, identical on every endpoint, so it's recorded as a
      // success and returned immediately rather than raced/failed-over.
      // Batch (array) bodies are returned as-is either way; per-item errors
      // are the caller's problem, same as any other JSON-RPC gateway.
      if (!Array.isArray(json) && json?.error) {
        if (isDeterministicRevertError(json.error)) {
          recordSuccess(url, latencyMs)
          console.log(`[arc-rpc] ${label(url)} returned an on-chain revert (${latencyMs}ms) - authoritative, not a failure: ${json.error.message}`)
          return json
        }
        if (isHeadLagError(json.error)) {
          // Endpoint answered correctly, just a block behind - don't count it as a failure.
          console.log(`[arc-rpc] ${label(url)} is a block behind the head (-32014, ${latencyMs}ms) - not quarantining`)
          throw Object.assign(new Error(json.error.message || 'block not yet imported'), { headLag: true })
        }
        if (isPlanLimitError(json.error)) {
          // The plan refusing this method - not a failure (see PLAN_LIMIT).
          notePlanLimit(url, methods)
          console.log(`[arc-rpc] ${label(url)} plan doesn't allow ${methods.join(',')} here - skipping it for that for ${PLAN_LIMIT_MS / 60_000} min (not quarantined)`)
          throw Object.assign(new Error(json.error.message || 'plan limit'), { planLimit: true })
        }
        throw Object.assign(new Error(json.error.message || 'RPC error'), { counted: true })
      }
      recordSuccess(url, latencyMs)
      // "No receipt yet" from a node that's a beat behind shouldn't win the
      // race over another node that already has the receipt - hold it back;
      // it's only returned if every endpoint says null.
      if (!Array.isArray(json) && body?.method === 'eth_getTransactionReceipt' && json?.result == null) {
        throw Object.assign(new Error('receipt not found yet'), { nullResult: json })
      }
      const s = getStats(url)
      console.log(`[arc-rpc] served by ${label(url)} (${latencyMs}ms, ${(successRate(s) * 100).toFixed(0)}% success, avg ${avgLatencyMs(s).toFixed(0)}ms)`)
      return json
    } catch (e) {
      if (e?.headLag || e?.nullResult || e?.planLimit) throw e
      if (settled.signal.aborted) {
        // Sent, then dropped because another endpoint won: still a request the provider saw.
        if (!e?.counted) count('cancelled', 0)
        throw Object.assign(new Error('race settled'), { cancelled: true })
      }
      if (!e?.counted) count(e?.httpStatus === 429 ? 'rate_limited' : 'error', 0)
      if (e?.httpStatus === 429 && methods.length > 0 && methods.every((m) => RATE_LIMIT_ONLY_METHODS.has(m))) {
        // A log scan refused for volume: skip this node for log scans only
        // (see RATE_LIMIT_ONLY_METHODS). It keeps serving everything else.
        noteRateLimit(url, methods)
        console.warn(`[arc-rpc] ${label(url)} rate-limited ${methods.join(',')} - skipping it for that for ${RATE_LIMIT_MS / 1000}s (not quarantined)`)
        throw e
      }
      recordFailure(url)
      console.error(`[arc-rpc] ${label(url)} failed: ${e?.message ?? e} (quarantined ${Math.round((getStats(url).quarantinedUntil - Date.now()) / 1000)}s)`)
      throw e
    }
  })())

  // A held-back null receipt is returned at most NULL_GRACE_MS after it
  // arrived, unless another endpoint produces the real receipt first - so
  // a slow node can't stretch every "not mined yet" poll.
  const NULL_GRACE_MS = 200
  let onNull
  const nullFallback = new Promise((resolve) => { onNull = resolve })
  let nullTimer = null
  attempts.forEach((p) => p.catch((e) => {
    if (e?.nullResult && !nullTimer) nullTimer = setTimeout(() => onNull(e.nullResult), NULL_GRACE_MS)
  }))
  try {
    return await Promise.race([Promise.any(attempts), nullFallback])
  } catch (aggErr) {
    // Promise.any rejects with an AggregateError when every attempt fails -
    // surface the first underlying error rather than the wrapper so
    // callers/logs see an actual RPC error message.
    const errs = (aggErr && aggErr.errors) || []
    const nullAnswer = errs.find((x) => x?.nullResult)
    if (nullAnswer) return nullAnswer.nullResult
    // Prefer a real (non head-lag) failure so the retry wrapper in forward()
    // only retries when EVERY endpoint was merely a block behind.
    const real = errs.find((x) => !x?.headLag)
    throw real || errs[0] || aggErr || new Error('All Arc RPC endpoints failed')
  } finally {
    if (nullTimer) clearTimeout(nullTimer)
    settled.abort()
  }
}

// Retries the whole race a couple of times, but ONLY when every endpoint
// failed purely because it was a block behind the chain head (-32014).
// Anything else (real outage, 429s, bad body) fails exactly as before.
const HEAD_LAG_RETRIES = 2
const HEAD_LAG_BACKOFF_MS = 400

// eth_blockNumber is answered with the HIGHEST head among the endpoints that
// answer within HEAD_SETTLE_MS of the first - never just the fastest one -
// and every answer is recorded (noteHead), which benches the stale ones.
const HEAD_SETTLE_MS = 250
const HEAD_QUERY_TIMEOUT_MS = 2500
async function headQuery(id = 1) {
  const pool = ARC_RPCS.filter((u) => !isQuarantined(u))
  const urls = (pool.length ? pool : ARC_RPCS).slice(0, 4)
  const answers = []
  await new Promise((resolve) => {
    let pending = urls.length, settleTimer = null
    const done = () => { if (settleTimer) clearTimeout(settleTimer); resolve() }
    const hardStop = setTimeout(done, HEAD_QUERY_TIMEOUT_MS)
    for (const url of urls) {
      const startedAt = Date.now()
      fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }), signal: AbortSignal.timeout(HEAD_QUERY_TIMEOUT_MS) })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          const head = typeof j?.result === 'string' ? parseInt(j.result, 16) : NaN
          if (Number.isFinite(head) && head > 0) {
            answers.push({ url, head })
            recordSuccess(url, Date.now() - startedAt)
            usage.note('upstream', label(url), 'eth_blockNumber', 'ok', Date.now() - startedAt)
            if (!settleTimer) settleTimer = setTimeout(() => { clearTimeout(hardStop); done() }, HEAD_SETTLE_MS)
          }
        })
        .catch(() => {})
        .finally(() => { if (--pending === 0) { clearTimeout(hardStop); done() } })
    }
  })
  lastHeadCheckAt = Date.now()
  if (!answers.length) return null
  const best = Math.max(...answers.map((a) => a.head))
  if (best > bestHead) bestHead = best
  for (const a of answers) noteHead(a.url, a.head)
  return { jsonrpc: '2.0', id, result: '0x' + best.toString(16) }
}

// Reads that must come from the current chain state. Every HEAD_CHECK_MS
// (per warm instance) one of them also checks every endpoint's head, at the
// same time as it is answered, so a stale endpoint is benched even when
// nothing asks for eth_blockNumber.
const FRESH_METHODS = new Set(['eth_getTransactionReceipt', 'eth_getTransactionCount', 'eth_getBalance', 'eth_call', 'eth_getTransactionByHash', 'eth_estimateGas'])
const HEAD_CHECK_MS = 20_000
let lastHeadCheckAt = 0

async function forward(body) {
  if (body && !Array.isArray(body) && body.method === 'eth_blockNumber') {
    const answer = await headQuery(body.id ?? 1)
    if (answer) return answer
  }
  if (Date.now() - lastHeadCheckAt > HEAD_CHECK_MS && [].concat(body).some((r) => FRESH_METHODS.has(r?.method))) {
    lastHeadCheckAt = Date.now()
    // Alongside this request, never in its way: the answer goes out as soon
    // as the race has it; the check finishes in the background (waitUntil
    // keeps the function alive for it) and benches stale endpoints for the
    // next requests.
    keepAlive(headQuery().catch(() => null))
  }
  return forwardRaced(body)
}

async function forwardRaced(body) {
  let lastErr
  for (let attempt = 0; attempt <= HEAD_LAG_RETRIES; attempt++) {
    try {
      return await raceOnce(body)
    } catch (e) {
      lastErr = e
      const allHeadLag = e?.headLag === true
      if (!allHeadLag || attempt === HEAD_LAG_RETRIES) throw e
      await sleep(HEAD_LAG_BACKOFF_MS * (attempt + 1))
    }
  }
  throw lastErr
}

// Public proxy guard: only read/broadcast methods a wallet needs. Node admin,
// debug/trace, txpool and signing methods are refused, and batches are capped,
// so the paid upstream keys can't be used as a general-purpose node.
const BLOCKED_METHOD = /^(debug_|trace_|admin_|personal_|txpool_|miner_|engine_|parity_|clique_|les_)|^eth_(sign|signTransaction|signTypedData|sendTransaction|accounts|coinbase|mining|hashrate|submitWork|submitHashrate)/i
const MAX_BATCH = 100 // ethers JsonRpcProvider batches up to 100 by default
function rejectReason(body) {
  const reqs = Array.isArray(body) ? body : [body]
  if (!body || reqs.length === 0) return 'Empty request'
  if (reqs.length > MAX_BATCH) return 'Batch too large'
  for (const r of reqs) {
    if (!r || typeof r.method !== 'string') return 'Invalid request'
    if (BLOCKED_METHOD.test(r.method)) return `Method not allowed: ${r.method.slice(0, 40)}`
  }
  return null
}

// ── Send + confirm in one request (OKX-style) ───────────────────────────────
// meshport_sendRawTransactionAndWait(rawTx, txHash, waitMs)
// The phone signs locally and hands the signed bytes over once. The server
// broadcasts to EVERY Arc endpoint at the same time (one dead or slow node no
// longer loses a payment), then waits for the receipt here - fast server
// network instead of the phone polling over a weak link.
//   result: { hash, status: 'success' | 'failed' | 'pending', blockNumber? }
//   error -32003: every node that answered rejected it - nothing was sent.
// 'pending' is NOT failure (SUBMITTED_UNKNOWN): it may still confirm.
const SEND_METHOD = 'meshport_sendRawTransactionAndWait'
const SEND_WAIT_MAX_MS = 8000
const RECEIPT_POLL_MS = 200 // Arc blocks are ~0.5s
// The node already has THIS transaction (the same signed bytes): it was sent.
const ALREADY_SENT = /already known|known transaction|already imported/i
// The nonce is taken - by this transaction (re-sent after it was mined) or by
// ANOTHER one. Only the hash tells which. Counting it as "sent" unchecked hid a
// stale nonce (field 1 Nov 06:07: Circle's adapter keeps its own nonce counter
// for the session; MeshPort's direct sends moved the chain on, the next kit
// deposit reused a nonce, the relay said "sent" and the screen waited forever
// on "deposit" - while Circle's adapter would have re-synced and re-sent on a
// "nonce too low" error).
const NONCE_TAKEN = /nonce too low|replacement transaction underpriced|transaction nonce is too low|invalid nonce/i
// A provider refusing the REQUEST (its own plan, quota, key or rate limit -
// e.g. dRPC's "User monthly free request limit has been reached") says
// nothing about the transaction: that node simply didn't take part. Only a
// node that looked at the transaction can reject it.
const PROVIDER_REFUSAL = /request limit|free tier|quota|rate.?limit|too many requests|api key|apikey|unauthori[sz]ed|forbidden|payment required|upgrade your plan|exceeded (?:the |your )?(?:plan|limit)/i

async function broadcastToAll(raw) {
  const body = { jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: [raw] }
  // Returns as soon as ONE node accepts it (the others keep going in the
  // background) - waiting for every node meant one slow or dead node added up
  // to RPC_TIMEOUT_MS to every payment. A rejection is only final once every
  // node has answered or failed.
  return new Promise((resolve) => {
    let pending = ARC_RPCS.length, maybeSent = false, rejection = null, anyAnswer = false, done = false, nonceTaken = null
    const finish = (out) => { if (!done) { done = true; resolve(out) } }
    const settle = () => {
      if (--pending === 0) finish({ accepted: false, maybeSent, rejection, anyAnswer, nonceTaken })
    }
    if (pending === 0) return finish({ accepted: false, maybeSent: false, rejection: null, anyAnswer: false, nonceTaken: null })
    for (const url of ARC_RPCS) {
      const startedAt = Date.now()
      fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
      })
        .then(r => {
          usage.note('upstream', label(url), 'eth_sendRawTransaction', r.status === 429 ? 'rate_limited' : r.ok ? 'ok' : 'error', Date.now() - startedAt)
          // An HTTP error (402 out of credits, 401 bad key, 429, 5xx) is the
          // provider failing, not an answer about the transaction - except a
          // 4xx carrying a JSON-RPC error (dRPC / Alchemy send their answer
          // that way): that IS the node's answer about the transaction.
          if (r.ok) return r.json().catch(() => null)
          return jsonRpcBody(r).then(j => { if (!j) throw new Error(`HTTP ${r.status} from ${label(url)}`); return j })
        }, (e) => {
          usage.note('upstream', label(url), 'eth_sendRawTransaction', 'error', 0)
          throw e
        })
        .then(j => {
          if (j && !j.result && j.error && PROVIDER_REFUSAL.test(String(j.error.message || ''))) {
            console.warn(`[arc-rpc] ${label(url)} refused the request: ${String(j.error.message).slice(0, 120)}`)
            return
          }
          if (j) anyAnswer = true
          if (j && j.result) return finish({ accepted: true, maybeSent: true, rejection: null, anyAnswer: true })
          if (j && j.error && ALREADY_SENT.test(String(j.error.message || ''))) {
            maybeSent = true
            return finish({ accepted: false, maybeSent: true, rejection: null, anyAnswer: true })
          }
          // Decided once every node has answered (sendAndWait checks the hash).
          if (j && j.error && NONCE_TAKEN.test(String(j.error.message || ''))) { nonceTaken = nonceTaken || j.error; return }
          if (j && j.error && !rejection) rejection = j.error
        })
        .catch(() => { /* this node failed; others may still accept */ })
        .finally(settle)
    }
  })
}

/** True when Arc has this exact transaction (mined, or pending in a node). */
async function isKnownTransaction(hash) {
  if (await receiptOf(hash)) return true
  try {
    const j = await forward({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [hash] })
    return !!j?.result
  } catch { return false }
}

async function receiptOf(hash) {
  try {
    const j = await forward({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [hash] })
    return j?.result || null
  } catch { return null }
}

// One line per send (5 Dec 2026): a Pay that took 5 s had nothing in the log
// to say whether the request reached this server late or the chain was slow.
// received = when it arrived here; broadcast = until a node took it;
// receipt = until the receipt was seen (or the wait ended).
async function sendAndWait(id, params) {
  const t0 = Date.now()
  const timing = { broadcastMs: -1 }
  const out = await sendAndWaitInner(id, params, timing)
  try {
    const hash = Array.isArray(params) && typeof params[1] === 'string' ? params[1].slice(0, 12) : '?'
    const r = out && out.result
    const what = out && out.error ? `rejected (${String(out.error.message).slice(0, 80)})` : r ? `${r.status}${r.broadcast ? '/' + r.broadcast : ''}` : '?'
    console.log(`[arc-rpc] send ${hash} ${what} broadcast=${timing.broadcastMs}ms total=${Date.now() - t0}ms`)
  } catch { /* logging only */ }
  return out
}
async function sendAndWaitInner(id, params, timing = {}) {
  const [raw, hash, waitMsIn] = Array.isArray(params) ? params : []
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]+$/.test(raw) || raw.length > 262144) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid signed transaction' } }
  }
  if (typeof hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hash)) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid transaction hash' } }
  }
  const started = Date.now()
  // An explicit 0 means "don't wait"; only a missing / invalid value gets the default.
  const asked = waitMsIn == null || waitMsIn === '' ? NaN : Number(waitMsIn)
  const waitMs = Math.min(Math.max(Number.isFinite(asked) ? asked : SEND_WAIT_MAX_MS, 0), SEND_WAIT_MAX_MS)
  const b = await broadcastToAll(raw)
  timing.broadcastMs = Date.now() - started
  if (!b.accepted && !b.maybeSent && b.nonceTaken) {
    // Its nonce is used. By this very transaction (mined already, or still
    // waiting in a node): sent. By another one: NOT sent - answered as the
    // node's rejection, so the caller re-syncs its nonce (Circle's adapter
    // re-sends by itself) instead of waiting for a receipt that never comes.
    if (await isKnownTransaction(hash)) b.maybeSent = true
    else return { jsonrpc: '2.0', id, error: { code: -32003, message: String(b.nonceTaken.message || 'nonce too low').slice(0, 300) } }
  }
  if (!b.accepted && !b.maybeSent) {
    // Answers came back and every one was a rejection: it was not sent.
    if (b.rejection) return { jsonrpc: '2.0', id, error: { code: -32003, message: String(b.rejection.message || 'Transaction rejected').slice(0, 300) } }
    // No node answered at all: unknown - the phone keeps watching it.
    return { jsonrpc: '2.0', id, result: { hash, status: 'pending', broadcast: 'unknown' } }
  }
  while (Date.now() - started < waitMs) {
    const rc = await receiptOf(hash)
    if (rc) return { jsonrpc: '2.0', id, result: { hash, status: rc.status === '0x0' ? 'failed' : 'success', blockNumber: rc.blockNumber } }
    await sleep(RECEIPT_POLL_MS)
  }
  return { jsonrpc: '2.0', id, result: { hash, status: 'pending', broadcast: 'sent' } }
}

// Per-IP budget (per warm instance). The proxy injects keyed upstreams and has
// no sign-in, so without this one script could burn the paid RPC quota and get
// the keyed endpoints rate-limited for every user. Each call in a batch counts
// once, eth_getLogs (the expensive one) counts LOGS_WEIGHT; a send counts 1.
// Generous for the app (balance polls, receipt checks, activity scans).
const IP_BUDGET_PER_MIN = 1200
const LOGS_WEIGHT = 10
const ipUse = new Map()
function callWeight(body) {
  const reqs = Array.isArray(body) ? body : [body]
  let w = 0
  for (const r of reqs) w += r && r.method === 'eth_getLogs' ? LOGS_WEIGHT : 1
  return Math.max(w, 1)
}
function allowIp(ip, weight, now = Date.now()) {
  let e = ipUse.get(ip)
  if (!e || now - e.start >= 60_000) { e = { start: now, used: 0 }; ipUse.delete(ip) }
  if (e.used + weight > IP_BUDGET_PER_MIN) { ipUse.set(ip, e); return false }
  e.used += weight
  ipUse.set(ip, e)
  if (ipUse.size > 5000) ipUse.delete(ipUse.keys().next().value)
  return true
}

module.exports = async function handler(req, res) {
  const origin = req.headers.origin || ''
  const localDev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  // Never '*' in production: this proxy injects signed RPC keys and accepts
  // eth_sendRawTransaction. Use ALLOWED_ORIGIN when set, else fall back to the
  // app's own domain (a fixed, non-wildcard value - cross-origin callers are
  // rejected, same-origin app calls are unaffected).
  const allowedOrigin = process.env.ALLOWED_ORIGIN || 'https://meshport.xyz'
  res.setHeader('Access-Control-Allow-Origin', localDev ? origin : allowedOrigin)
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') return res.status(200).end()
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (!allowIp(ip, callWeight(req.body))) {
    res.setHeader('Retry-After', '30')
    return res.status(429).json({ jsonrpc: '2.0', id: (req.body && !Array.isArray(req.body) && req.body.id) ?? null, error: { code: -32005, message: 'Too many requests - slow down' } })
  }

  const startedAt = Date.now()
  const countClient = async (outcome) => {
    for (const m of usage.methodsOf(req.body)) usage.note('client', 'arc-proxy', m, outcome, Date.now() - startedAt)
    await usage.flushIfDue()
  }

  if (req.body && !Array.isArray(req.body) && req.body.method === SEND_METHOD) {
    try {
      const out = await sendAndWait(req.body.id ?? 1, req.body.params)
      await countClient(out?.error ? 'error' : 'ok')
      return res.status(200).json(out)
    } catch (e) {
      console.error('[arc-rpc] send failed:', e?.message)
      await countClient('error')
      return res.status(502).json({ error: 'Arc RPC upstream unavailable' })
    }
  }

  const bad = rejectReason(req.body)
  if (bad) return res.status(400).json({ jsonrpc: '2.0', id: req.body?.id ?? null, error: { code: -32600, message: bad } })

  try {
    const result = await forward(req.body)
    // An on-chain revert is a correct answer, not a proxy failure.
    await countClient('ok')
    return res.status(200).json(result)
  } catch (e) {
    console.error('[arc-rpc] failed:', e?.message)
    await countClient('error')
    // Generic message only - upstream details stay in the server log.
    return res.status(502).json({ error: 'Arc RPC upstream unavailable' })
  }
}

// Exposed so other server-side functions in this deployment (e.g.
// swap-proxy.js) can call the same health-scored, quarantine-aware racing
// logic directly - a same-process function call, not an extra HTTP hop -
// instead of maintaining their own separate, simpler RPC failover.
module.exports.forward = forward
// For tests: the ranking and the stats it learns from.
module.exports._ranking = { healthScore, orderEndpoints, recordSuccess, isQuarantined, ARC_RPCS }
module.exports.sendAndWait = sendAndWait
module.exports._limits = { allowIp, callWeight, IP_BUDGET_PER_MIN }
module.exports._planLimits = { isPlanLimited, noteRateLimit, RATE_LIMIT_MS }
