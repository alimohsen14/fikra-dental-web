import { describe, expect, it } from 'vitest'
import { checkLogoFile, exportFileName, LOGO_MAX_BYTES } from './clinicSettings.ts'

describe('checkLogoFile', () => {
  it('accepts PNG, JPEG and WebP up to 512 KB', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) expect(checkLogoFile({ type, size: 1000 })).toBeNull()
    expect(checkLogoFile({ type: 'image/png', size: LOGO_MAX_BYTES })).toBeNull()
  })
  it('rejects other types (SVG can carry scripts), too-big and empty files', () => {
    expect(checkLogoFile({ type: 'image/svg+xml', size: 1000 })).toMatch(/PNG/)
    expect(checkLogoFile({ type: 'application/pdf', size: 1000 })).toMatch(/PNG/)
    expect(checkLogoFile({ type: '', size: 1000 })).toMatch(/PNG/)
    expect(checkLogoFile({ type: 'image/png', size: LOGO_MAX_BYTES + 1 })).toMatch(/كبيرة/)
    expect(checkLogoFile({ type: 'image/png', size: 0 })).toMatch(/فارغ/)
  })
})

describe('exportFileName', () => {
  it("uses the clinic's own date, not UTC", () => {
    expect(exportFileName(new Date('2026-12-14T08:00:00Z'))).toBe('fikra-2026-12-14.zip')
    // 23:30 UTC is already the next day in Hebron (UTC+2)
    expect(exportFileName(new Date('2026-12-14T23:30:00Z'))).toBe('fikra-2026-12-15.zip')
  })
})
