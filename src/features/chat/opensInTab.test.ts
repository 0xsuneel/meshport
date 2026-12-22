import { describe, it, expect } from 'vitest'
import { opensInTab } from './chatMediaStore'

describe('opensInTab', () => {
  it('opens documents and photos', () => {
    for (const t of ['application/pdf', 'text/plain;charset=utf-8', 'IMAGE/PNG', 'image/jpeg']) expect(opensInTab(t)).toBe(true)
  })
  it('never opens a type that can run script, or an unknown one', () => {
    for (const t of ['text/html', 'image/svg+xml', 'text/xml', 'application/xhtml+xml', '']) expect(opensInTab(t)).toBe(false)
  })
})
