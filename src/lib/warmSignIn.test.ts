import { describe, it, expect, vi, beforeEach } from 'vitest'

const sb = {
  getUserByWalletAddress: vi.fn(),
  syncAuthUidToProfile: vi.fn(),
  fetchConversations: vi.fn(),
}
const prefetchActivity = vi.fn()
const writeRewardsCache = vi.fn()
const auth = { walletAddress: '0xabc' as string | null }
vi.mock('./supabase', () => sb)
vi.mock('@/hooks/useActivity', () => ({ prefetchActivity }))
vi.mock('./rewardsCache', () => ({ writeRewardsCache }))
vi.mock('@/store', () => ({ useAuthStore: { getState: () => auth } }))
vi.mock('./rewards', () => ({
  fetchUserPoints: async () => ({ totalPoints: 120, lifetimePoints: 300 }),
  fetchClaimsHistory: async () => [], fetchPointHistory: async () => [],
  fetchDailyClaimedPoints: async () => 10, getDailyClaimedOnChain: async () => 40,
}))

import { warmReturningSignIn } from './warmSignIn'
const account = {} as any

beforeEach(() => {
  vi.clearAllMocks()
  auth.walletAddress = '0xabc'
  sb.fetchConversations.mockResolvedValue([])
  prefetchActivity.mockResolvedValue(undefined)
})

describe('warmReturningSignIn', () => {
  it('links a returning account, then loads chats, activity and rewards', async () => {
    sb.getUserByWalletAddress.mockResolvedValue({ id: 'u1', username: 'suneel.arc' })
    sb.syncAuthUidToProfile.mockResolvedValue(true)
    await warmReturningSignIn('0xabc', account)
    expect(sb.syncAuthUidToProfile).toHaveBeenCalledWith('u1', account)
    expect(sb.fetchConversations).toHaveBeenCalledWith('u1')
    expect(prefetchActivity).toHaveBeenCalledWith('0xabc')
    expect(writeRewardsCache).toHaveBeenCalledWith('u1', expect.objectContaining({ totalPoints: 120, dailyClaimed: 40 }))
  })

  it('does nothing for a new account', async () => {
    sb.getUserByWalletAddress.mockResolvedValue(null)
    await warmReturningSignIn('0xabc', account)
    expect(sb.syncAuthUidToProfile).not.toHaveBeenCalled()
    expect(sb.fetchConversations).not.toHaveBeenCalled()
  })

  it('loads nothing when the session could not be linked', async () => {
    sb.getUserByWalletAddress.mockResolvedValue({ id: 'u1', username: 'suneel.arc' })
    sb.syncAuthUidToProfile.mockResolvedValue(false)
    await warmReturningSignIn('0xabc', account)
    expect(sb.fetchConversations).not.toHaveBeenCalled()
    expect(writeRewardsCache).not.toHaveBeenCalled()
  })

  it('keeps no rewards copy if the person signed out meanwhile', async () => {
    sb.getUserByWalletAddress.mockResolvedValue({ id: 'u1', username: 'suneel.arc' })
    sb.syncAuthUidToProfile.mockResolvedValue(true)
    auth.walletAddress = null
    await warmReturningSignIn('0xabc', account)
    expect(writeRewardsCache).not.toHaveBeenCalled()
  })
})
