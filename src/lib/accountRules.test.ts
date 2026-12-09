import { describe, it, expect } from 'vitest'
import { decideAccountAccess, foundAccountOf } from './accountRules'

describe('decideAccountAccess', () => {
  describe('log in', () => {
    it('lets a matching type in', () => {
      expect(decideAccountAccess('personal', 'personal', 'login')).toEqual({ kind: 'allow' })
      expect(decideAccountAccess('business', 'business', 'login')).toEqual({ kind: 'allow' })
    })
    it('refuses the other type and names the existing one', () => {
      expect(decideAccountAccess('personal', 'business', 'login')).toEqual({ kind: 'mismatch', existing: 'business' })
      expect(decideAccountAccess('business', 'personal', 'login')).toEqual({ kind: 'mismatch', existing: 'personal' })
    })
    it('never gives access without a MeshPort account', () => {
      expect(decideAccountAccess('personal', 'none', 'login')).toEqual({ kind: 'no_account' })
      expect(decideAccountAccess('business', 'none', 'login')).toEqual({ kind: 'no_account' })
      expect(decideAccountAccess(null, 'none', 'login')).toEqual({ kind: 'no_account' })
    })
    it('with no type chosen, uses the account’s own type', () => {
      expect(decideAccountAccess(null, 'business', 'login')).toEqual({ kind: 'allow' })
      expect(decideAccountAccess(null, 'personal', 'login')).toEqual({ kind: 'allow' })
    })
  })

  describe('create account', () => {
    it('creates only for a login / wallet with no account', () => {
      expect(decideAccountAccess('personal', 'none', 'create')).toEqual({ kind: 'allow' })
      expect(decideAccountAccess('business', 'none', 'create')).toEqual({ kind: 'allow' })
    })
    it('sends an existing account of the same type to log in', () => {
      expect(decideAccountAccess('personal', 'personal', 'create')).toEqual({ kind: 'already_exists', existing: 'personal' })
      expect(decideAccountAccess('business', 'business', 'create')).toEqual({ kind: 'already_exists', existing: 'business' })
      expect(decideAccountAccess(null, 'business', 'create')).toEqual({ kind: 'already_exists', existing: 'business' })
    })
    it('refuses a wallet of the other type', () => {
      expect(decideAccountAccess('business', 'personal', 'create')).toEqual({ kind: 'mismatch', existing: 'personal' })
      expect(decideAccountAccess('personal', 'business', 'create')).toEqual({ kind: 'mismatch', existing: 'business' })
    })
  })
})

describe('foundAccountOf', () => {
  it('needs a row with a username', () => {
    expect(foundAccountOf(null)).toBe('none')
    expect(foundAccountOf(undefined)).toBe('none')
    expect(foundAccountOf({ username: '', account_type: 'business' })).toBe('none')
    expect(foundAccountOf({ username: null })).toBe('none')
  })
  it('reads the type', () => {
    expect(foundAccountOf({ username: 'abhishek', account_type: 'business' })).toBe('business')
    expect(foundAccountOf({ username: 'sam', account_type: 'personal' })).toBe('personal')
    expect(foundAccountOf({ username: 'old' })).toBe('personal')
  })
})

describe('wrong account type notice', () => {
  it('has no way to continue into the other type', async () => {
    const { accountRuleCopy } = await import('@/features/auth/AccountRuleNotice')
    expect(accountRuleCopy({ kind: 'mismatch', existing: 'business' }, 'wallet').action).toBeNull()
    expect(accountRuleCopy({ kind: 'mismatch', existing: 'personal' }, 'wallet').action).toBeNull()
    expect(accountRuleCopy({ kind: 'already_exists', existing: 'personal' }, 'wallet').action).toBe('Log in as Personal')
  })
  it('a wallet with no account is offered an account with that same wallet', async () => {
    const { accountRuleCopy } = await import('@/features/auth/AccountRuleNotice')
    expect(accountRuleCopy({ kind: 'no_account' }, 'wallet').action).toBe('Create account with this wallet')
  })
})

describe('Google sign-in notices', () => {
  it('a business Google account picked as Personal is refused, with no way in as Personal', async () => {
    const { accountRuleCopy } = await import('@/features/auth/AccountRuleNotice')
    const c = accountRuleCopy({ kind: 'mismatch', existing: 'business' }, 'google')
    expect(c.action).toBeNull()
    expect(c.text).toContain('belongs to a business account')
    expect(c.text).toContain('can’t sign in as Personal')
  })
  it('Sign in with no account offers Create account; Create with an account offers Sign in', async () => {
    const { accountRuleCopy } = await import('@/features/auth/AccountRuleNotice')
    expect(accountRuleCopy({ kind: 'no_account' }, 'google').action).toBe('Create account')
    expect(accountRuleCopy({ kind: 'already_exists', existing: 'business' }, 'google').action).toBe('Sign in as Business')
  })
})

describe('one way in (Google, then the picked type)', () => {
  it('no account → claim a username; same type → straight in; other type → refused', async () => {
    const { decideSignIn } = await import('./accountRules')
    expect(decideSignIn('personal', 'none')).toEqual({ kind: 'allow' })
    expect(decideSignIn('business', 'business')).toEqual({ kind: 'allow' })
    expect(decideSignIn('personal', 'business')).toEqual({ kind: 'mismatch', existing: 'business' })
    expect(decideSignIn('business', 'personal')).toEqual({ kind: 'mismatch', existing: 'personal' })
  })
})
