// Admin → Merchants. Review merchant applications: approve, reject (with a
// reason the user sees), or revoke an approved merchant. Applicant identity
// (user, wallet, username) is filled by the database and can't be edited.
import { categoryPath, businessMcc } from '@/lib/businessCategories'
import { useEffect, useState } from 'react'
import { AnimatePresence } from 'framer-motion'
import { DesktopDialogFrame } from '@/components/ui/DesktopDialogFrame'
import { FileText, Store, X } from 'lucide-react'
import { AdminCard } from '@/components/admin/AdminCard'
import { useAdminStore } from '@/store/adminStore'
import { adminListMerchantApplications, adminReviewMerchant, adminListBusinessNameChanges, adminReviewBusinessName, adminListStoreNameChanges, adminReviewStoreName, adminListStoreLogoChanges, adminReviewStoreLogo, adminListChatReports, adminHandleChatReport, type ChatReport, type StoreLogoChange, businessDocUrl, BUSINESS_DOC_KINDS, type BusinessNameChange, type StoreNameChange, type MerchantApplication } from '@/lib/merchant'

const TABS: Array<{ key: 'pending' | 'approved' | 'rejected' | 'all'; label: string }> = [
  { key: 'pending',  label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'all',      label: 'All' },
]

const STATUS_COLOR: Record<MerchantApplication['status'], string> = {
  pending: 'var(--warning)', approved: 'var(--success)', rejected: 'var(--danger)', revoked: 'var(--text-secondary)',
}

const REPORT_LABEL: Record<string, string> = { spam: 'Spam', scam: 'Scam or fraud', abuse: 'Abusive', wrong_charge: 'Wrong charges', other: 'Other' }

export function MerchantApplicationsPage() {
  const { adminEmail } = useAdminStore()
  const [apps, setApps] = useState<MerchantApplication[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<typeof TABS[number]['key']>('pending')
  const [active, setActive] = useState<MerchantApplication | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  // Approved businesses' new names: customers see them only once approved.
  const [names, setNames] = useState<BusinessNameChange[]>([])
  // Reports from customers (Contact info → Report).
  const [reports, setReports] = useState<ChatReport[]>([])
  const loadReports = () => { adminListChatReports().then(setReports).catch(e => setError(e instanceof Error ? e.message : String(e))) }
  useEffect(() => { loadReports() }, [])
  const handleReport = async (r: ChatReport) => {
    setNameBusy('report:' + r.id)
    try { await adminHandleChatReport(r.id); setReports(list => list.filter(x => x.id !== r.id)) }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setNameBusy(null)
  }
  const [nameBusy, setNameBusy] = useState<string | null>(null)
  const [storeNames, setStoreNames] = useState<StoreNameChange[]>([])
  const [storeLogos, setStoreLogos] = useState<StoreLogoChange[]>([])
  const decideLogo = async (c: StoreLogoChange, approve: boolean) => {
    const reason = approve ? null : window.prompt(`Why is this logo for "${c.storeName ?? c.businessName}" not approved? The business sees this.`)
    if (!approve && !reason?.trim()) return
    setNameBusy(c.storeId + ':logo')
    try { await adminReviewStoreLogo(c.storeId, approve, reason); loadNames() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setNameBusy(null)
  }
  const loadNames = () => {
    adminListBusinessNameChanges().then(setNames).catch(e => setError(e instanceof Error ? e.message : String(e)))
    adminListStoreNameChanges().then(setStoreNames).catch(e => setError(e instanceof Error ? e.message : String(e)))
    adminListStoreLogoChanges().then(setStoreLogos).catch(e => setError(e instanceof Error ? e.message : String(e)))
  }
  const decideStore = async (c: StoreNameChange, approve: boolean) => {
    const reason = approve ? null : window.prompt(`Why is the store name "${c.pendingName}" not approved? The business sees this.`)
    if (!approve && !reason?.trim()) return
    setNameBusy(c.storeId)
    try { await adminReviewStoreName(c.storeId, approve, reason); loadNames() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setNameBusy(null)
  }
  useEffect(() => { loadNames() }, [])
  const decideName = async (c: BusinessNameChange, approve: boolean) => {
    const reason = approve ? null : window.prompt(`Why is "${c.pendingName}" not approved? The business sees this.`)
    if (!approve && !reason?.trim()) return
    setNameBusy(c.userId)
    try { await adminReviewBusinessName(c.userId, approve, reason); loadNames() }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setNameBusy(null)
  }

  const load = () => {
    setLoading(true)
    adminListMerchantApplications()
      .then(a => { setApps(a); setError(null) })
      .catch(e => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false))
  }
  useEffect(() => { load() }, [])

  const inTab = (a: MerchantApplication) =>
    tab === 'all' ? true : tab === 'rejected' ? (a.status === 'rejected' || a.status === 'revoked') : a.status === tab
  const filtered = apps.filter(inTab)
  const count = (k: typeof TABS[number]['key']) => apps.filter(a =>
    k === 'all' ? true : k === 'rejected' ? (a.status === 'rejected' || a.status === 'revoked') : a.status === k).length

  // Documents are private: each open makes a 5-minute signed link. The tab
  // opens first (synchronously) so a popup blocker doesn't swallow it.
  const openDoc = async (path: string) => {
    const tabRef = window.open('', '_blank')
    try {
      const url = await businessDocUrl(path, true)
      if (tabRef) tabRef.location.href = url; else window.location.assign(url)
    } catch (e) {
      tabRef?.close()
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const decide = async (status: 'approved' | 'rejected' | 'revoked') => {
    if (!active) return
    if (status !== 'approved' && note.trim().length < 10) { setError('Add a clear reason (at least 10 characters) - the business sees it.'); return }
    setBusy(true)
    try {
      await adminReviewMerchant(active.id, status, note, adminEmail || 'admin')
      setActive(null); setNote(''); load()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }

  if (loading && apps.length === 0) return <p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>Loading applications…</p>

  const row = (label: string, value: string | null) => value ? (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderTop: '1px solid var(--border)', fontSize: 13 }}>
      <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
      <span style={{ color: 'var(--text-primary)', fontWeight: 600, textAlign: 'right', wordBreak: 'break-all' }}>{value}</span>
    </div>
  ) : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {error && <AdminCard><p style={{ margin: 0, fontSize: 13, color: 'var(--danger-text)' }}>{error}</p></AdminCard>}
      {reports.length > 0 && (
        <AdminCard padding={14}>
          <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Reports ({reports.length})</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {reports.map(r => (
              <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-primary)', fontWeight: 600, wordBreak: 'break-word' }}>
                    {r.reportedName || r.reportedUsername} · {REPORT_LABEL[r.reason] ?? r.reason}
                    {r.flagged && <span style={{ marginLeft: 8, padding: '1px 8px', borderRadius: 10, fontSize: 12, background: 'var(--danger)', color: '#fff' }}>Review: {r.reporters30d} people in 30 days</span>}
                  </p>
                  {r.note && <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-primary)', wordBreak: 'break-word' }}>"{r.note}"</p>}
                  <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                    {r.reportedUsername}.arc{r.reportedIsBusiness ? ' (business)' : ''} · by {r.reporterUsername ? `${r.reporterUsername}.arc` : '-'} · {new Date(r.createdAt).toLocaleString()}
                  </p>
                </div>
                <button onClick={() => { void handleReport(r) }} disabled={nameBusy === 'report:' + r.id}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'transparent', color: 'var(--text-primary)', fontSize: 12, fontWeight: 600, border: '1px solid var(--border)', cursor: 'pointer' }}>Mark handled</button>
              </div>
            ))}
          </div>
        </AdminCard>
      )}
      {names.length > 0 && (
        <AdminCard padding={14}>
          <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Business name changes ({names.length})</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {names.map(c => (
              <div key={c.userId} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-primary)', fontWeight: 600, wordBreak: 'break-word' }}>
                    {c.currentName || c.approvedName || c.username} → {c.pendingName}
                  </p>
                  <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                    {c.username}.arc · approved as {c.approvedName ?? '-'} · {new Date(c.pendingSince).toLocaleString()}
                  </p>
                </div>
                <button onClick={() => { void decideName(c, true) }} disabled={nameBusy === c.userId}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'var(--success)', color: '#fff', fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer' }}>Approve</button>
                <button onClick={() => { void decideName(c, false) }} disabled={nameBusy === c.userId}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'transparent', color: 'var(--danger-text)', fontSize: 12, fontWeight: 600, border: '1px solid var(--danger)', cursor: 'pointer' }}>Reject</button>
              </div>
            ))}
          </div>
        </AdminCard>
      )}
      {storeLogos.length > 0 && (
        <AdminCard padding={14}>
          <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Store logo changes ({storeLogos.length})</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {storeLogos.map(c => (
              <div key={c.storeId} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                {c.currentLogo
                  ? <img src={c.currentLogo} alt="Current logo" style={{ width: 40, height: 40, borderRadius: 10, objectFit: 'cover', opacity: 0.6 }} />
                  : <span style={{ width: 40, height: 40, borderRadius: 10, border: '1px dashed var(--border)', display: 'inline-block' }} />}
                <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>→</span>
                <a href={c.pendingLogo} target="_blank" rel="noreferrer">
                  <img src={c.pendingLogo} alt="New logo" style={{ width: 56, height: 56, borderRadius: 12, objectFit: 'cover', border: '1px solid var(--border)' }} />
                </a>
                <div style={{ flex: '1 1 160px', minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-primary)', fontWeight: 600, wordBreak: 'break-word' }}>{c.businessName ?? c.username} · {c.storeName}</p>
                  <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>{c.username ? `${c.username}.arc · ` : ''}{new Date(c.pendingSince).toLocaleString()}</p>
                </div>
                <button onClick={() => { void decideLogo(c, true) }} disabled={nameBusy === c.storeId + ':logo'}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'var(--success)', color: '#fff', fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer' }}>Approve</button>
                <button onClick={() => { void decideLogo(c, false) }} disabled={nameBusy === c.storeId + ':logo'}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'transparent', color: 'var(--danger-text)', fontSize: 12, fontWeight: 600, border: '1px solid var(--danger)', cursor: 'pointer' }}>Reject</button>
              </div>
            ))}
          </div>
        </AdminCard>
      )}
      {storeNames.length > 0 && (
        <AdminCard padding={14}>
          <p style={{ margin: '0 0 8px', fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>Store name changes ({storeNames.length})</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {storeNames.map(c => (
              <div key={c.storeId} style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--text-primary)', fontWeight: 600, wordBreak: 'break-word' }}>
                    {c.businessName ?? c.username} · {c.pendingName}
                  </p>
                  <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                    {c.username ? `${c.username}.arc · ` : ''}customers see now: {c.currentPublic ?? 'business name only'} · {new Date(c.pendingSince).toLocaleString()}
                  </p>
                </div>
                <button onClick={() => { void decideStore(c, true) }} disabled={nameBusy === c.storeId}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'var(--success)', color: '#fff', fontSize: 12, fontWeight: 600, border: 'none', cursor: 'pointer' }}>Approve</button>
                <button onClick={() => { void decideStore(c, false) }} disabled={nameBusy === c.storeId}
                  style={{ padding: '8px 12px', borderRadius: 12, background: 'transparent', color: 'var(--danger-text)', fontSize: 12, fontWeight: 600, border: '1px solid var(--danger)', cursor: 'pointer' }}>Reject</button>
              </div>
            ))}
          </div>
        </AdminCard>
      )}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {TABS.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            style={{
              padding: '6px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600, cursor: 'pointer',
              background: tab === t.key ? 'var(--brand)' : 'var(--surface)',
              color: tab === t.key ? '#fff' : 'var(--text-secondary)', border: '1px solid var(--border)',
            }}>
            {t.label} ({count(t.key)})
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <AdminCard>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '24px 0', gap: 8 }}>
            <Store size={28} color="var(--text-secondary)" />
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: 0 }}>No applications here</p>
          </div>
        </AdminCard>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {filtered.map(a => (
            <AdminCard key={a.id} padding={14} onClick={() => { setActive(a); setNote(a.reviewNote ?? ''); setError(null) }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{a.businessName}</span>
                <span style={{ fontSize: 12, fontWeight: 600, color: STATUS_COLOR[a.status], textTransform: 'capitalize' }}>{a.status}</span>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                {a.username ? `${a.username}` : 'Unknown user'}{a.businessType ? ` · ${categoryPath(a.businessType)}` : ''} · {new Date(a.createdAt).toLocaleString()}
              </p>
            </AdminCard>
          ))}
        </div>
      )}

      <AnimatePresence>
      {active && (
        <DesktopDialogFrame key="application" onClose={() => setActive(null)} maxWidth={480}>
          <div style={{ padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 10 }}>
              <div>
                <p style={{ fontSize: 16, fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>{active.businessName}</p>
                <p style={{ fontSize: 12, color: STATUS_COLOR[active.status], margin: '4px 0 0', fontWeight: 600, textTransform: 'capitalize' }}>{active.status}</p>
              </div>
              <button onClick={() => setActive(null)} style={{ background: 'color-mix(in srgb, var(--text-primary) 6%, transparent)', border: 'none', borderRadius: '50%', width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
                <X size={14} color="var(--text-secondary)" />
              </button>
            </div>

            <div style={{ marginBottom: 14 }}>
              {row('Username', active.username)}
              {row('Wallet', active.walletAddress)}
              {row('Category', active.businessType ? `${categoryPath(active.businessType)} · MCC ${businessMcc(active.businessType)}` : null)}
              {row('Contact', active.contact)}
              {row('Registration no.', active.registrationNumber)}
              {row('Applied', new Date(active.createdAt).toLocaleString())}
              {row('Reviewed', active.reviewedAt ? new Date(active.reviewedAt).toLocaleString() : null)}
            </div>
            {active.description && (
              <div style={{ background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)', borderRadius: 16, padding: 14, marginBottom: 14 }}>
                <p style={{ fontSize: 13, color: 'var(--text-primary)', margin: 0, lineHeight: 1.6 }}>{active.description}</p>
              </div>
            )}

            <div style={{ marginBottom: 14 }}>
              <p style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', margin: '0 0 8px' }}>Documents</p>
              {active.documents.length === 0 ? (
                <p style={{ fontSize: 12, color: 'var(--warning-text)', margin: 0 }}>None attached (applied before documents were asked for)</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {active.documents.map(d => (
                    <button key={d.path} onClick={() => { void openDoc(d.path) }}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12, background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)', border: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left' }}>
                      <FileText size={16} color="var(--text-secondary)" />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ display: 'block', fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{BUSINESS_DOC_KINDS.find(k => k.id === d.kind)?.label ?? 'Document'}</span>
                        <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.name}</span>
                      </span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--brand-text)' }}>Open</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {active.status !== 'rejected' && active.status !== 'revoked' && (
              <>
                <p style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
                  {active.status === 'approved' ? 'Reason for removing business access' : 'Note to the user (required to reject)'}
                </p>
                <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} placeholder="Shown to the user in their notification"
                  style={{ width: '100%', background: 'color-mix(in srgb, var(--text-primary) 4%, transparent)', border: '1px solid var(--border)', borderRadius: 14, padding: 12, fontSize: 'max(var(--fs-field, 0px), 13px)', color: 'var(--text-primary)', outline: 'none', resize: 'none', marginBottom: 12, boxSizing: 'border-box' }} />
              </>
            )}

            <div style={{ display: 'flex', gap: 8 }}>
              {active.status === 'pending' && (
                <>
                  <button onClick={() => decide('approved')} disabled={busy}
                    style={{ flex: 1, padding: 12, borderRadius: 14, background: 'var(--success)', color: '#fff', fontSize: 13, fontWeight: 600, border: '1px solid color-mix(in srgb, black 12%, transparent)', cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
                    Approve
                  </button>
                  <button onClick={() => decide('rejected')} disabled={busy}
                    style={{ flex: 1, padding: 12, borderRadius: 14, background: 'var(--danger)', color: '#fff', fontSize: 13, fontWeight: 600, border: '1px solid color-mix(in srgb, black 12%, transparent)', cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
                    Reject
                  </button>
                </>
              )}
              {active.status === 'approved' && (
                <button onClick={() => decide('revoked')} disabled={busy}
                  style={{ flex: 1, padding: 12, borderRadius: 14, background: 'transparent', color: 'var(--danger-text)', fontSize: 13, fontWeight: 600, border: '1px solid var(--danger)', cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
                  Remove merchant access
                </button>
              )}
            </div>
            {(active.status === 'rejected' || active.status === 'revoked') && active.reviewNote && (
              <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: '8px 0 0' }}>Reason: {active.reviewNote}</p>
            )}
          </div>
        </DesktopDialogFrame>
      )}
      </AnimatePresence>
    </div>
  )
}
