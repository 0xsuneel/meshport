// supabase/functions/merchant-pay/directDb.ts
//
// The watch loop's frequent reads, straight over Postgres instead of the REST
// API (18 Dec 2026). Every REST call from an edge function is one API log
// line (~3 KB), and the watch loop's 4-second passes made ~17,000 of them a
// day - most of the project's Log Ingestion, the one Free Plan quota it was
// about to go over. A direct query writes no log line (log_statement is
// 'ddl' and connections are not logged).
//
// Same data, same shape: each read selects coalesce(json_agg(t), '[]') - the
// JSON encoding PostgREST itself uses - and parses it, so numbers, bigints,
// timestamps and nulls reach the caller exactly as the REST rows did.
// A JSON value passed in is cast ::text first (`${JSON.stringify(x)}::text::jsonb`):
// with a bare ::jsonb the server types the parameter as jsonb and postgres.js
// encodes the string a second time, so it arrives as one JSON string.
//
// The REST call stays as the fallback: no SUPABASE_DB_URL, a failed connect
// or a failed query means that read goes over the API (as before), and the
// direct path is skipped for DOWN_MS before it is tried again. Nothing here
// changes what is read or when.

import postgres from 'npm:postgres@3.4.5'

const DB_URL = (Deno.env.get('SUPABASE_DB_URL') ?? '').trim()
const DOWN_MS = 60_000

// deno-lint-ignore no-explicit-any
type Sql = any
let client: Sql | null = null
let downUntil = 0

function sqlClient(): Sql | null {
  if (!DB_URL || Date.now() < downUntil) return null
  if (!client) {
    client = postgres(DB_URL, {
      max: 2,               // the two watch groups and the Solana pass overlap
      prepare: false,       // works through the transaction pooler too
      idle_timeout: 20,     // let go of the connection soon after a loop ends
      connect_timeout: 5,
      onnotice: () => {},
      // Same limit the REST API runs with, so a stuck query can't hold a pass.
      connection: { statement_timeout: 8000 },
    })
  }
  return client
}

/** Run `direct` over Postgres; on any failure (or no DB URL) run `viaApi` instead. */
export async function viaSql<T>(tag: string, direct: (sql: Sql) => Promise<T>, viaApi: () => PromiseLike<T>): Promise<T> {
  const sql = sqlClient()
  if (!sql) return await viaApi()
  try {
    return await direct(sql)
  } catch (e) {
    downUntil = Date.now() + DOWN_MS
    console.warn(`[merchant-pay/db] ${tag}: direct query failed, using the API for ${DOWN_MS / 1000}s:`, e instanceof Error ? e.message : e)
    return await viaApi()
  }
}

/** The rows of `inner` (a full SELECT) as PostgREST would return them. */
// deno-lint-ignore no-explicit-any
export async function jsonRows(rows: Promise<any[]>): Promise<any[]> {
  const out = await rows
  const text = out?.[0]?.j
  if (typeof text !== 'string') throw new Error('unexpected result shape')
  const parsed = JSON.parse(text)
  if (!Array.isArray(parsed)) throw new Error('unexpected result shape')
  return parsed
}
