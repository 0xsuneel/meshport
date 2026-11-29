// Typed amounts in any locale: "12,50" and "1.500,50" (decimal comma) must read
// 12.50 and 1500.50, never 1250 / 1.50050 (29 Nov agent test, pt-BR / de-DE /
// vi-VN phones). "1,500.50" (comma thousands) still reads 1500.50.
// Returns the text with a single "." as the decimal mark and no group marks;
// callers keep their own digit / length rules after it.
export function normalizeDecimalInput(raw: string): string {
  const s = String(raw ?? '')
  const lastComma = s.lastIndexOf(',')
  const lastDot = s.lastIndexOf('.')
  const commas = (s.match(/,/g) || []).length
  // One comma after any dots: it's the decimal mark ("12,50", "1.500,50").
  if (commas === 1 && lastComma > lastDot) {
    const afterComma = s.slice(lastComma + 1).replace(/\D/g, '')
    // "1,500" with no dot: three digits after a lone comma reads as thousands
    // in en-US, but as 1.5 in most other places. Without a dot it's ambiguous:
    // treat as decimal only when it isn't exactly 3 digits after it.
    if (lastDot === -1 && afterComma.length === 3) return s.replace(/,/g, '')
    return s.slice(0, lastComma).replace(/\./g, '') + '.' + s.slice(lastComma + 1)
  }
  return s.replace(/,/g, '')
}
