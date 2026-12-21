// Receive → Solana: this account's Solana (devnet) address as a QR, in the
// same card as My QR (QrCard), with its USDC balance (docs/SOLANA.md). The QR
// is a Solana Pay request for USDC, so Phantom / Solflare / Backpack fill in
// the address and the token. Nothing renders until the Solana wallet is open.

import { useEffect, useRef, useState } from 'react'
import { Copy, Check, Share2, ExternalLink } from 'lucide-react'
import { copyToClipboard } from '@/lib/utils'
import { solanaExplorerUrl } from '@/lib/solana'
import { solanaPayUri } from '@/lib/solanaPay'
import { drawMeshportQr } from '@/lib/qrLogo'
import { QrCard, QrInfoBox } from '@/features/business/ui/QrCard'
import { useUIStore } from '@/store'
import { useSolanaWallet } from '@/wallet/useSolanaWallet'

export const SOLANA_WALLETS = 'Phantom · Solflare · Backpack'

export function SolanaReceiveCard({ title }: { title?: string }) {
  const { address, usdc } = useSolanaWallet()
  const { showToastMessage } = useUIStore()
  const [copied, setCopied] = useState(false)
  const [ready, setReady] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!address || !canvasRef.current) return
    setReady(false)
    drawMeshportQr(canvasRef.current, solanaPayUri({ to: address }), 232)
      .then(() => setReady(true))
      .catch(() => {})
  }, [address])

  if (!address) return null

  const copy = async () => {
    const ok = await copyToClipboard(address)
    showToastMessage(ok ? 'Solana address copied' : 'Could not copy the address', ok ? 'success' : 'error')
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 2000) }
  }
  const share = async () => {
    const text = `Send me USDC on Solana (devnet): ${address}`
    if (navigator.share) { try { await navigator.share({ title: 'My Solana address', text }) } catch {} }
    else await copy()
  }

  const btn = {
    flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'clamp(5px, 1.6vw, 8px)',
    background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, padding: '12px 6px', whiteSpace: 'nowrap',
    color: 'var(--text-primary)', fontSize: 'clamp(12.5px, 3.8vw, 14px)', fontWeight: 600, cursor: 'pointer',
  } as const

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, width: '100%', boxSizing: 'border-box' }}>
      <QrCard
        title={title}
        tag="USDC · Solana devnet"
        caption="Scan to send USDC on Solana"
        wallets={SOLANA_WALLETS}
        top={
          <div className="w-full flex gap-2">
            <QrInfoBox label="Solana address" value={`${address.slice(0, 6)}…${address.slice(-6)}`} onCopy={copy} copied={copied} />
            <QrInfoBox label="Balance" value={`${usdc ?? '…'} USDC`} mono={false} />
          </div>
        }>
        <canvas ref={canvasRef} width={236} height={236} style={{ display: 'block', opacity: ready ? 1 : 0, transition: 'opacity 0.2s ease-out' }} />
      </QrCard>

      <div style={{ display: 'flex', width: '100%', maxWidth: 340, gap: 10 }}>
        <button type="button" onClick={copy} style={btn}>
          {copied ? <Check size={17} /> : <Copy size={17} />} Copy address
        </button>
        <button type="button" onClick={share} style={btn}>
          <Share2 size={17} /> Share address
        </button>
      </div>

      <div className="w-full text-center space-y-1" style={{ maxWidth: 340 }}>
        <p className="text-xs text-text-secondary">Only send USDC on Solana devnet to this address. For Arc and other EVM networks, use the Arc + EVM QR.</p>
        <a href={solanaExplorerUrl('address', address)} target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-accent-text">
          View on Solana Explorer <ExternalLink className="w-3 h-3" />
        </a>
      </div>
    </div>
  )
}
