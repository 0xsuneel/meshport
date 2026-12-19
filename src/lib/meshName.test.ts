import { describe, it, expect } from 'vitest'
import { looksLikeMeshName, cleanMeshName } from './businessLedger'

describe('looksLikeMeshName', () => {
  it('flags typed MeshPort names', () => {
    expect(looksLikeMeshName('sundhd.arc')).toBe(true)
    expect(looksLikeMeshName(' Ravi.ARC ')).toBe(true)
    expect(looksLikeMeshName('@ravi')).toBe(true)
  })
  it('lets real names through', () => {
    expect(looksLikeMeshName('John K')).toBe(false)
    expect(looksLikeMeshName('Arc Hardware')).toBe(false)
    expect(looksLikeMeshName('Priya Shah')).toBe(false)
  })
  it('cleans a MeshPort name to its bare form', () => {
    expect(cleanMeshName('@Ravi.arc')).toBe('ravi')
    expect(cleanMeshName('')).toBe(null)
  })
})
