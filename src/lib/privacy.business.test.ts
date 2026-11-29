import { describe, it, expect, vi, beforeEach } from 'vitest'

// Business chat rules: the app's side (the database decides; these helpers
// must ask it the right thing and never block on a failed check).
const rpc = vi.fn()
vi.mock('@/lib/supabase', () => ({ supabase: { rpc: (...a: any[]) => rpc(...a), from: () => ({}) } }))

import { canMessage, reportUser, REPORT_REASONS, BUSINESS_CANT_MESSAGE } from './privacy'

describe('canMessage', () => {
  beforeEach(() => rpc.mockReset())
  it('asks the server about this person', async () => {
    rpc.mockResolvedValue({ data: false, error: null })
    expect(await canMessage('cust1')).toBe(false)
    expect(rpc).toHaveBeenCalledWith('chat_can_message', { recipient: 'cust1' })
  })
  it('allowed when the server says so', async () => {
    rpc.mockResolvedValue({ data: true, error: null })
    expect(await canMessage('cust1')).toBe(true)
  })
  it('fails open on an error (the server still refuses)', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'network' } })
    expect(await canMessage('cust1')).toBe(true)
  })
})

describe('reportUser', () => {
  beforeEach(() => rpc.mockReset())
  it('sends reason, trimmed note and the block choice', async () => {
    rpc.mockResolvedValue({ data: null, error: null })
    await reportUser('biz1', 'scam', '  took money  ', true)
    expect(rpc).toHaveBeenCalledWith('chat_report', { p_reported: 'biz1', p_reason: 'scam', p_note: 'took money', p_block: true })
  })
  it('an empty note is sent as none', async () => {
    rpc.mockResolvedValue({ data: null, error: null })
    await reportUser('biz1', 'spam', '   ', false)
    expect(rpc).toHaveBeenCalledWith('chat_report', { p_reported: 'biz1', p_reason: 'spam', p_note: null, p_block: false })
  })
  it('a failed report throws (the sheet shows try again)', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'nope' } })
    await expect(reportUser('biz1', 'other', '', false)).rejects.toBeTruthy()
  })
  it('reasons match the database list', () => {
    expect(REPORT_REASONS.map(r => r.key).sort()).toEqual(['abuse', 'other', 'scam', 'spam', 'wrong_charge'])
  })
})

it('the business message matches the server text', async () => {
  const fs = await import('node:fs')
  expect(fs.readFileSync('api/chat.ts', 'utf8')).toContain(`'${BUSINESS_CANT_MESSAGE}'`)
})
