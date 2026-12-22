import { isServerCaller } from './cronAuth.ts'

function assertEquals(actual: unknown, expected: unknown): void {
  if (actual !== expected) throw new Error(`expected ${expected}, got ${actual}`)
}
const jwt = (role: string) => `h.${btoa(JSON.stringify({ role }))}.sig`
const req = (token?: string) => new Request('http://x', { headers: token ? { Authorization: `Bearer ${token}` } : {} })

async function withAuth(status: number, run: () => Promise<void>): Promise<number> {
  const real = globalThis.fetch
  let calls = 0
  globalThis.fetch = (() => { calls++; return Promise.resolve(new Response('{}', { status })) }) as typeof fetch
  Deno.env.set('SUPABASE_URL', 'http://auth.test')
  Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'sb_secret_known')
  try { await run() } finally { globalThis.fetch = real }
  return calls
}

Deno.test('the known service key passes without a lookup', async () => {
  assertEquals(await withAuth(401, async () => assertEquals(await isServerCaller(req('sb_secret_known')), true)), 0)
})
Deno.test('a forged service_role token is refused', async () => {
  assertEquals(await withAuth(401, async () => assertEquals(await isServerCaller(req(jwt('service_role'))), false)), 1)
})
Deno.test('a service_role token Supabase confirms passes', async () => {
  await withAuth(200, async () => assertEquals(await isServerCaller(req(jwt('service_role'))), true))
})
Deno.test('users and callers without a token are refused without a lookup', async () => {
  assertEquals(await withAuth(200, async () => {
    assertEquals(await isServerCaller(req(jwt('authenticated'))), false)
    assertEquals(await isServerCaller(req(jwt('anon'))), false)
    assertEquals(await isServerCaller(req()), false)
  }), 0)
})
