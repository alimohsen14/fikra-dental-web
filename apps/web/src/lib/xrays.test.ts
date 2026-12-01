import { describe, expect, it } from 'vitest'
import { fitWithin, gbToMb, sizeLabel, spaceLabel, usageShare, xrayFileError } from './xrays.ts'

describe('xrays helpers', () => {
  it('accepts only pictures', () => {
    expect(xrayFileError({ type: 'image/jpeg', size: 10 })).toBeNull()
    expect(xrayFileError({ type: 'image/png', size: 10 })).toBeNull()
    expect(xrayFileError({ type: 'application/pdf', size: 10 })).not.toBeNull()
    expect(xrayFileError({ type: 'image/svg+xml', size: 10 })).not.toBeNull()
  })
  it('shrinks big pictures keeping the shape, never enlarges', () => {
    expect(fitWithin(4800, 2400)).toEqual({ width: 2000, height: 1000 })
    expect(fitWithin(2400, 4800)).toEqual({ width: 1000, height: 2000 })
    expect(fitWithin(1000, 800)).toEqual({ width: 1000, height: 800 })
  })
  it('writes the room taken and the room left for people', () => {
    const MB = 1024 * 1024
    expect(spaceLabel(2 * 1024 * MB)).toBe('2 جيجا')
    expect(spaceLabel(1.5 * 1024 * MB)).toBe('1.5 جيجا')
    expect(spaceLabel(300 * MB)).toBe('300 ميجا')
    expect(spaceLabel(0)).toBe('0 ميجا')
    expect(spaceLabel(5000)).toBe('أقل من 1 ميجا')
    expect(usageShare(512, 1024)).toBe(0.5)
    expect(usageShare(2000, 1024)).toBe(1)
    expect(usageShare(5, 0)).toBe(1)
    expect(gbToMb('2')).toBe(2048)
    expect(gbToMb('0,5')).toBe(512)
    expect(gbToMb('1.5')).toBe(1536)
    expect(gbToMb('')).toBeNull()
    expect(gbToMb('abc')).toBeNull()
    expect(gbToMb('0.01')).toBeNull()
    expect(gbToMb('5000')).toBeNull()
  })
  it('writes sizes for people', () => {
    expect(sizeLabel(300)).toBe('1 KB')
    expect(sizeLabel(512 * 1024)).toBe('512 KB')
    expect(sizeLabel(3.5 * 1024 * 1024)).toBe('3.5 MB')
  })
})
