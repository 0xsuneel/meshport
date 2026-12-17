// Reads a list in pages (the API returns at most 1,000 rows a request), up
// to `limit` rows. Business totals, statements and CSVs used to stop at the
// newest 500 payments without saying so.

/** The most payments, orders, receipts or refunds the Business tab reads. */
export const BUSINESS_ROWS_CAP = 20_000
const PAGE = 1_000

type Page<T> = PromiseLike<{ data: T[] | null; error: { message?: string } | null }>

/** `read(from, to)`: one page, rows from..to inclusive (PostgREST range). */
export async function pageAll<T>(read: (from: number, to: number) => Page<T>, limit: number): Promise<{ rows: T[]; error: { message?: string } | null }> {
  const rows: T[] = []
  while (rows.length < limit) {
    const from = rows.length
    const size = Math.min(PAGE, limit - from)
    const { data, error } = await read(from, from + size - 1)
    if (error) return { rows, error }
    const got = data ?? []
    rows.push(...got)
    if (got.length < size) break
  }
  return { rows, error: null }
}
