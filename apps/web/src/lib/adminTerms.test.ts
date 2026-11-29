import { describe, expect, it } from 'vitest'
import { termsStatus } from './admin.ts'

describe('termsStatus', () => {
  it('says the owner has not accepted yet', () => {
    expect(termsStatus(null, null, '2026-11-29.1')).toEqual({ ok: false, label: 'لم يوافق على الشروط بعد' })
  })
  it('is approved only for the current version, with the day in clinic time', () => {
    expect(termsStatus('2026-11-29.1', '2026-11-29T22:30:00.000Z', '2026-11-29.1')).toEqual({ ok: true, label: 'وافق على الشروط 2026-11-30' })
  })
  it('flags an older version that must be accepted again', () => {
    const r = termsStatus('2026-11-12.2', '2026-11-13T10:00:00.000Z', '2026-11-29.1')
    expect(r.ok).toBe(false)
    expect(r.label).toBe('وافق على نسخة قديمة 2026-11-13')
  })
})
