// The transaction receipt as an image - what Share on a details page sends
// (14 Dec 2026): the same ticket as on screen (TxDetailPage), always the
// light version so it reads anywhere: MeshPort at the top, who / amount /
// status, a torn line, From and To, a torn line, the transaction rows and
// the explorer it can be checked on, then the scalloped till-roll edge.
import { drawMark } from './qrLogo'

const TEAL = '#18212D'
const INK = '#1B1D1F'
const MUTED = '#5B6168'
const LINE = '#E2E7EE'
const PAGE = '#EEF1F6'
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'

export type ReceiptImage = {
  /** The big line under the photo: who / which chain. */
  name: string
  /** Its initials, for the round photo. */
  initials: string
  /** "To yourself · 12:05 PM, 14 Dec 2026". */
  line: string
  amount: string
  unit?: string
  status: 'success' | 'pending' | 'failed'
  incoming: boolean
  /** addressOnly: a cross-chain move - `name` is the short address, the circle shows the chain's initial. */
  parties: { label: string; name: string; handle?: string; address?: string; chain?: string; addressOnly?: boolean }[]
  rows: { label: string; value: string }[]
  /** Explorer links (the share's text carries the full addresses). */
  links: { label: string; href: string }[]
}

// The navy top's colours: white text, status colours lightened to read on it.
const NAVY = '#18212D'
const ON_NAVY_MUTED = 'rgba(255,255,255,0.72)'
const ON_NAVY_STATUS = {
  success: { text: 'Completed', ink: '#7CF0B8', bg: 'rgba(124,240,184,0.16)' },
  pending: { text: 'Processing', ink: '#F5C065', bg: 'rgba(245,192,101,0.16)' },
  failed: { text: 'Failed', ink: '#FF8A8A', bg: 'rgba(255,138,138,0.16)' },
} as const

/** Fits `text` into `max` px by trimming it with "…". */
function fit(g: CanvasRenderingContext2D, text: string, max: number): string {
  if (g.measureText(text).width <= max) return text
  let t = text
  while (t.length > 1 && g.measureText(t + '…').width > max) t = t.slice(0, -1)
  return t + '…'
}

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a)
const hostOf = (href: string) => { try { return new URL(href).host.replace(/^www\./, '') } catch { return href } }

export function drawReceiptImage(o: ReceiptImage): HTMLCanvasElement {
  const W = 720, PAD = 40, X = PAD, CW = W - PAD * 2, IN = 40
  const BRAND = 96, HERO = 420, TEAR = 40, PARTY = 116, ARROW = 34, TITLE = 50, ROW = 58, LINK = 70, SCALLOP = 14, FOOT = 64
  const partiesH = o.parties.length ? TEAR + 22 + o.parties.length * PARTY + Math.max(0, o.parties.length - 1) * ARROW : 0
  const txH = TEAR + TITLE + o.rows.length * ROW + o.links.length * LINK + 6
  const ticketH = BRAND + HERO + partiesH + txH
  const H = PAD + ticketH + SCALLOP + FOOT + PAD - 20

  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d')
  if (!g) throw new Error('No 2D canvas')
  g.fillStyle = PAGE; g.fillRect(0, 0, W, H)

  // The ticket: rounded top, straight sides, a row of half circles at the foot.
  const ticket = () => {
    g.beginPath(); g.roundRect(X, PAD, CW, ticketH, [32, 32, 0, 0])
    const r = 10, n = Math.floor(CW / (r * 2)), step = CW / n
    for (let i = 0; i < n; i++) { g.moveTo(X + i * step + step, PAD + ticketH); g.arc(X + i * step + step / 2, PAD + ticketH, step / 2, 0, Math.PI) }
  }
  g.save(); g.shadowColor = 'rgba(0,0,0,0.09)'; g.shadowBlur = 26; g.shadowOffsetY = 8
  g.fillStyle = '#ffffff'; ticket(); g.fill(); g.restore()
  // The top in the brand navy (14 Dec 2026), as on the app's receipt.
  g.fillStyle = NAVY; g.beginPath(); g.roundRect(X, PAD, CW, BRAND + HERO, [32, 32, 0, 0]); g.fill()

  // A torn line across the ticket at `y`: page-coloured notches at both edges, dashes between.
  const tear = (y: number) => {
    g.fillStyle = PAGE
    g.beginPath(); g.arc(X, y, 15, 0, Math.PI * 2); g.fill()
    g.beginPath(); g.arc(X + CW, y, 15, 0, Math.PI * 2); g.fill()
    g.strokeStyle = LINE; g.lineWidth = 3; g.setLineDash([10, 9])
    g.beginPath(); g.moveTo(X + 30, y); g.lineTo(X + CW - 30, y); g.stroke(); g.setLineDash([])
  }
  const avatar = (cx: number, cy: number, r: number, letters: string, size: number, onNavy = false) => {
    g.fillStyle = onNavy ? 'rgba(255,255,255,0.12)' : '#E6EAF1'; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill()
    g.fillStyle = onNavy ? '#FFFFFF' : TEAL; g.font = `800 ${size}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'
    g.fillText(letters, cx, cy + 1)
  }

  // MeshPort, "Receipt"
  let y = PAD + 50
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(X + IN + 20, y, 20, 0, Math.PI * 2); g.fill()
  drawMark(g, X + IN + 20 - 13, y - 13, 26, NAVY, '#ffffff')
  g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = '#ffffff'; g.font = `800 28px ${FONT}`
  g.fillText('MeshPort', X + IN + 52, y + 1)
  g.textAlign = 'right'; g.fillStyle = ON_NAVY_MUTED; g.font = `600 22px ${FONT}`; g.fillText('Receipt', X + CW - IN, y + 1)
  g.strokeStyle = 'rgba(255,255,255,0.14)'; g.lineWidth = 2; g.beginPath(); g.moveTo(X + IN, PAD + BRAND); g.lineTo(X + CW - IN, PAD + BRAND); g.stroke()

  // Who, what and when, the amount, where it stands
  const st = ON_NAVY_STATUS[o.status]
  y = PAD + BRAND + 34 + 56
  avatar(W / 2, y, 56, o.initials, 38, true)
  g.fillStyle = NAVY; g.beginPath(); g.arc(W / 2 + 42, y + 42, 21, 0, Math.PI * 2); g.fill()
  g.fillStyle = st.bg; g.beginPath(); g.arc(W / 2 + 42, y + 42, 17, 0, Math.PI * 2); g.fill()
  g.strokeStyle = st.ink; g.lineWidth = 3.4; g.lineCap = 'round'; g.lineJoin = 'round'; g.beginPath()
  const bx = W / 2 + 42, by = y + 42
  if (o.status === 'failed') { g.moveTo(bx - 6, by - 6); g.lineTo(bx + 6, by + 6); g.moveTo(bx + 6, by - 6); g.lineTo(bx - 6, by + 6) }
  else if (o.incoming) { g.moveTo(bx + 6, by - 6); g.lineTo(bx - 6, by + 6); g.moveTo(bx - 6, by - 1); g.lineTo(bx - 6, by + 6); g.lineTo(bx + 1, by + 6) }
  else { g.moveTo(bx - 6, by + 6); g.lineTo(bx + 6, by - 6); g.moveTo(bx - 1, by - 6); g.lineTo(bx + 6, by - 6); g.lineTo(bx + 6, by + 1) }
  g.stroke()

  g.textAlign = 'center'; g.textBaseline = 'alphabetic'
  y += 56 + 50; g.fillStyle = '#ffffff'; g.font = `800 34px ${FONT}`; g.fillText(fit(g, o.name, CW - 2 * IN), W / 2, y)
  y += 38; g.fillStyle = ON_NAVY_MUTED; g.font = `500 23px ${FONT}`; g.fillText(fit(g, o.line, CW - 2 * IN), W / 2, y)
  y += 78
  g.font = `900 66px ${FONT}`; const aw = g.measureText(o.amount).width
  g.font = `700 28px ${FONT}`; const uw = o.unit ? g.measureText(o.unit).width + 12 : 0
  const ax = W / 2 - (aw + uw) / 2
  g.textAlign = 'left'; g.font = `900 66px ${FONT}`
  g.fillStyle = o.status === 'failed' ? ON_NAVY_MUTED : o.incoming ? ON_NAVY_STATUS.success.ink : '#ffffff'; g.fillText(o.amount, ax, y)
  if (o.unit) { g.fillStyle = ON_NAVY_MUTED; g.font = `700 28px ${FONT}`; g.fillText(o.unit, ax + aw + 12, y) }
  g.font = `700 22px ${FONT}`; const cw = g.measureText(st.text).width + 44
  y += 28; g.fillStyle = st.bg; g.beginPath(); g.roundRect(W / 2 - cw / 2, y, cw, 44, 22); g.fill()
  g.fillStyle = st.ink; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(st.text, W / 2, y + 23)

  // From and To
  y = PAD + BRAND + HERO
  if (o.parties.length) {
    tear(y); y += TEAR / 2 + 22
    o.parties.forEach((p, i) => {
      if (i) {
        g.fillStyle = '#E6EAF1'; g.beginPath(); g.arc(X + IN + 34, y + ARROW / 2 - 4, 14, 0, Math.PI * 2); g.fill()
        g.strokeStyle = TEAL; g.lineWidth = 2.6; g.beginPath()
        g.moveTo(X + IN + 34, y + 6); g.lineTo(X + IN + 34, y + 20); g.moveTo(X + IN + 28, y + 14); g.lineTo(X + IN + 34, y + 20); g.lineTo(X + IN + 40, y + 14); g.stroke()
        g.strokeStyle = LINE; g.lineWidth = 2; g.beginPath(); g.moveTo(X + IN + 92, y + ARROW / 2 - 4); g.lineTo(X + CW - IN, y + ARROW / 2 - 4); g.stroke()
        y += ARROW
      }
      const letters = (p.addressOnly ? (p.chain ?? '').charAt(0) : p.name.trim().split(/\s+/).slice(0, 2).map(w => w[0] ?? '').join('')).toUpperCase() || '?'
      avatar(X + IN + 34, y + 44, 34, letters, 24)
      const tx = X + IN + 92, tw = X + CW - IN - tx
      g.textAlign = 'left'; g.textBaseline = 'alphabetic'
      g.fillStyle = MUTED; g.font = `600 21px ${FONT}`; g.fillText(p.label, tx, y + 22)
      if (p.chain) { g.textAlign = 'right'; g.fillStyle = TEAL; g.font = `700 20px ${FONT}`; g.fillText(p.chain, X + CW - IN, y + 22); g.textAlign = 'left' }
      g.fillStyle = INK; g.font = `800 28px ${FONT}`; g.fillText(fit(g, p.name, tw), tx, y + 58)
      const sub = [p.handle, p.address && short(p.address)].filter(Boolean).join('  ·  ')
      if (sub) { g.fillStyle = MUTED; g.font = `500 21px ${FONT}`; g.fillText(fit(g, sub, tw), tx, y + 90) }
      y += PARTY
    })
  }

  // The transaction rows, then the explorers it can be checked on
  tear(y); y += TEAR / 2 + 36
  g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = MUTED; g.font = `700 21px ${FONT}`
  g.fillText('TRANSACTION', X + IN, y); y += TITLE - 36 + 4
  o.rows.forEach((r, i) => {
    if (i) { g.strokeStyle = LINE; g.lineWidth = 2; g.beginPath(); g.moveTo(X + IN, y); g.lineTo(X + CW - IN, y); g.stroke() }
    g.textAlign = 'left'; g.fillStyle = MUTED; g.font = `500 23px ${FONT}`; g.fillText(r.label, X + IN, y + 38)
    const lw = g.measureText(r.label).width
    g.textAlign = 'right'; g.fillStyle = INK; g.font = `700 23px ${FONT}`
    g.fillText(fit(g, r.value, CW - 2 * IN - lw - 24), X + CW - IN, y + 38)
    y += ROW
  })
  o.links.forEach(l => {
    y += 12
    g.fillStyle = '#EEF1F6'; g.beginPath(); g.roundRect(X + IN, y, CW - 2 * IN, LINK - 14, 16); g.fill()
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = TEAL; g.font = `700 22px ${FONT}`
    g.fillText(fit(g, `${l.label}  ·  ${hostOf(l.href)}`, CW - 2 * IN - 30), W / 2, y + (LINK - 14) / 2 + 1)
    y += LINK - 12
  })

  // Under the ticket: where it came from
  g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillStyle = MUTED; g.font = `600 21px ${FONT}`
  g.fillText('Sent with MeshPort  ·  meshport.xyz', W / 2, PAD + ticketH + SCALLOP + 44)
  return c
}

/** The receipt as a PNG file (Share). */
export async function receiptFile(o: ReceiptImage, name: string): Promise<File | null> {
  const c = drawReceiptImage(o)
  const blob: Blob | null = await new Promise(r => c.toBlob(b => r(b), 'image/png'))
  return blob ? new File([blob], name, { type: 'image/png' }) : null
}
