// Profile → Merchant account (business accounts only).
// A business account applies at sign-up; this page shows that application's
// status (pending / approved / rejected / revoked), lets a rejected or
// revoked business apply again, and lets a business whose sign-up
// application didn't go through send it. Every application needs a reason.
// A personal account can apply too (a business profile on top of the
// personal account): it stays personal while MeshPort reviews it and becomes
// a business account - same username, wallet and history - once approved.
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Clock, CheckCircle2, XCircle } from 'lucide-react'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { useMerchant } from '@/lib/merchant'
import { categoryPath } from '@/lib/businessCategories'
import { useAuthStore } from '@/store'
import { ApplyFlow } from './ApplyFlow'
import { appLocale } from '@/lib/appLocale'

export function MerchantApplyPage() {
  const isDesktop = useMediaQuery('(min-width: 980px)')
  const navigate = useNavigate()
  const { loaded, status, application, accountType, storeName } = useMerchant()
  const username = useAuthStore(s => s.user?.username ?? '')
  // Store name and type typed at sign-up (this device), to prefill the form.
  const draft = (() => { try { return JSON.parse(localStorage.getItem('meshport_business_draft') || 'null') as { storeName?: string; storeType?: string } | null } catch { return null } })()
  const [reapply, setReapply] = useState(false)
  const showForm = status === 'none' || ((status === 'rejected' || status === 'revoked') && reapply)
  const upgrading = accountType === 'personal'

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="header-row mp-glass-header sticky top-0 z-20 px-5 pt-header pb-header">
        <div className="flex items-center gap-3">
          {!isDesktop && (
            <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
              <ArrowLeft className="w-5 h-5 text-text-primary" />
            </button>
          )}
          <h1 className="text-xl font-bold text-text-primary">{showForm ? 'Verify your business'
            : upgrading && status !== 'approved' ? 'Get a business account' : 'Business account'}</h1>
        </div>
      </div>

      <div className="px-5 pb-10 pt-2 space-y-5 lg:max-w-[560px]">
        {!loaded ? (
          <div className="text-center py-10 text-sm text-text-secondary">Loading…</div>
        ) : showForm ? (
          // Verify your business in 3 steps (29 Nov): category, details, check and submit.
          <ApplyFlow draft={{ businessType: draft?.storeType, businessName: storeName || draft?.storeName, contact: null }}
            handle={username ? `${username.replace(/\.arc$/i, '')}.arc` : ''} onSent={() => setReapply(false)}
            onExit={reapply ? () => setReapply(false) : undefined} />
        ) : application && (
          <div className="bg-surface border border-card-border rounded-3xl p-6 flex flex-col items-center text-center gap-3">
            {status === 'pending' && <Clock className="w-10 h-10 text-warning" />}
            {status === 'approved' && <CheckCircle2 className="w-10 h-10 text-success" />}
            {(status === 'rejected' || status === 'revoked') && <XCircle className="w-10 h-10 text-danger" />}
            <p className="text-base font-bold text-text-primary">
              {status === 'pending' ? 'Application under review'
                : status === 'approved' ? 'Business account approved'
                : status === 'revoked' ? 'Business access removed'
                : 'Application not approved'}
            </p>
            <p className="text-sm text-text-secondary">{application.businessName}{application.businessType ? ` · ${categoryPath(application.businessType)}` : ''}</p>
            <p className="text-xs text-text-secondary leading-relaxed max-w-[340px]">
              {status === 'pending' && 'MeshPort is reviewing your application. You’ll get a notification when it’s decided.'}
              {status === 'approved' && 'Your collections, payments and settlements are in the Business tab. Payments on other chains wait in Settlements until you tap Settle now.'}
              {status === 'rejected' && (application.reviewNote || 'You can keep using MeshPort as usual.')}
              {status === 'revoked' && `${application.reviewNote ? application.reviewNote + ' ' : ''}You can still send and withdraw your funds; new payments are turned off.`}
            </p>
            <p className="text-[11px] text-text-secondary">Applied {new Date(application.createdAt).toLocaleDateString(appLocale())}</p>
            {status === 'approved' && (
              <button onClick={() => navigate('/business')}
                className="mt-2 px-5 py-3 rounded-2xl text-white text-sm font-semibold"
                style={{ background: 'var(--brand)', border: '1px solid color-mix(in srgb, black 12%, transparent)' }}>
                Open Business
              </button>
            )}
            {(status === 'rejected' || status === 'revoked') && (
              <button onClick={() => setReapply(true)}
                className="mt-2 px-5 py-3 rounded-2xl text-sm font-semibold text-text-primary border border-border">
                Apply again
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
