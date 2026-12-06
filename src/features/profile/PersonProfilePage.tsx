// /u/:username - someone's profile, opened from Chats search (6 Dec 2026).
// Same view as a chat's Contact info (components/PersonProfile). Message,
// Request, Search and History continue in your chat with them (made on first
// use); Pay opens Pay with them filled in.
import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { useAuthStore, useUIStore } from '@/store'
import { getOrCreateConversation, getUserByUsername, type DbUser } from '@/lib/supabase'
import { LivePersonProfile } from '@/components/PersonProfile'
import { errorText } from '@/lib/errorText'

export function PersonProfilePage() {
  const { username = '' } = useParams()
  const navigate = useNavigate()
  const myId = useAuthStore(s => s.user?.id)
  const [person, setPerson] = useState<DbUser | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    setPerson(undefined)
    getUserByUsername(username).then(u => { if (!cancelled) setPerson(u) }).catch(() => { if (!cancelled) setPerson(null) })
    return () => { cancelled = true }
  }, [username])

  const toChat = async (state?: Record<string, boolean>) => {
    if (!person || !myId || busy) return
    setBusy(true)
    try {
      const { id, error } = await getOrCreateConversation(myId, person.id)
      if (error || !id) throw new Error('Could not open the chat')
      const { cacheOtherUser } = await import('@/features/chat/ChatPage')
      cacheOtherUser(id, person)
      navigate(`/chat/${id}`, { state })
    } catch (e) {
      useUIStore.getState().showToastMessage(errorText(e, 'Could not open the chat'), 'error')
    } finally { setBusy(false) }
  }

  const handle = `${username.replace(/\.arc$/, '')}.arc`
  return (
    <div className="min-h-full bg-bg" style={{ paddingBottom: 'var(--nav-space)' }}>
      <div className="header-row px-5 pt-header pb-2" style={{ gap: 12, background: 'var(--surface)' }}>
        <button onClick={() => navigate(-1)} className="back-btn" aria-label="Back">
          <ArrowLeft className="w-5 h-5 text-text-primary" />
        </button>
        <h1 className="text-xl font-bold text-text-primary">{person?.account_type === 'business' ? 'Business info' : 'Profile'}</h1>
      </div>
      <div style={{ width: '100%', maxWidth: 560, margin: '0 auto' }}>
        {person === undefined ? (
          <div className="flex flex-col items-center pt-4 pb-6" style={{ background: 'var(--surface)' }}>
            <div className="mp-skel rounded-full" style={{ width: 104, height: 104 }} />
            <div className="mp-skel rounded-lg mt-4" style={{ width: 160, height: 22 }} />
            <div className="mp-skel rounded-lg mt-2" style={{ width: 110, height: 14 }} />
          </div>
        ) : person === null ? (
          <p className="text-center text-text-secondary py-16 px-6">No one on MeshPort is called {handle}.</p>
        ) : (
          <LivePersonProfile
            person={person}
            onMessage={() => { void toChat() }}
            onPay={() => navigate(`/pay?to=${encodeURIComponent(handle)}`)}
            onRequest={() => { void toChat({ openRequest: true }) }}
            onSearch={() => { void toChat({ openSearch: true }) }}
            onHistory={() => { void toChat() }}
          />
        )}
      </div>
    </div>
  )
}
