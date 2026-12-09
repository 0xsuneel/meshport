// Stand-in for jsonwebtoken inside the Circle Web SDK (vite.config.ts alias).
// The SDK only calls decode() - reading the Google id_token's nonce, with no
// signature check (Circle's server verifies the token). The real package
// needs Node's crypto and streams in the browser.
export function decode(token: string): Record<string, any> | null {
  try {
    const part = token.split('.')[1]
    if (!part) return null
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=')
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const v = JSON.parse(new TextDecoder().decode(bytes))
    return v && typeof v === 'object' ? v : null
  } catch { return null }
}
export default { decode }
