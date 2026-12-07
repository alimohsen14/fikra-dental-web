import { describe, expect, it } from 'vitest'
import { describeActivity, partnerStatus } from './adminTeam.ts'
import type { AuditRow } from './adminTeam.ts'

const ali = { id: 'a1', username: 'ali', fullName: 'علي' }
const row = (o: Partial<AuditRow>): AuditRow => ({
  id: 'r',
  clinicId: null,
  clinicName: null,
  action: 'X',
  entityType: 'Clinic',
  entityId: 'c1',
  before: null,
  after: null,
  createdAt: '2026-12-07T10:00:00Z',
  actor: ali,
  targetName: null,
  ...o,
})

describe('partnerStatus', () => {
  it('reads each stage of a partner account', () => {
    expect(partnerStatus({ isActive: false, twoFactorEnabled: true, mustChangePassword: false })).toEqual({ label: 'موقوف', tone: 'off' })
    expect(partnerStatus({ isActive: true, twoFactorEnabled: false, mustChangePassword: true }).label).toBe('لم يدخل بعد')
    expect(partnerStatus({ isActive: true, twoFactorEnabled: true, mustChangePassword: true }).label).toBe('لم يغيّر كلمة المرور المؤقتة')
    expect(partnerStatus({ isActive: true, twoFactorEnabled: true, mustChangePassword: false })).toEqual({ label: 'فعّال', tone: 'ok' })
  })
})

describe('describeActivity', () => {
  it('a clinic opened with a billed term: the clinic and the price', () => {
    expect(describeActivity(row({ action: 'CLINIC_CREATED', clinicName: 'عيادة النور', after: { subscriptionPrice: 30000 } }))).toEqual({
      action: 'فتح عيادة جديدة',
      target: 'عيادة النور',
      amount: 30000,
    })
  })
  it('payments: the amount added, and the amount of a voided one', () => {
    expect(describeActivity(row({ action: 'SUBSCRIPTION_PAYMENT_ADDED', clinicName: 'س', after: { amount: 5000 } })).amount).toBe(5000)
    expect(describeActivity(row({ action: 'SUBSCRIPTION_PAYMENT_VOIDED', clinicName: 'س', before: { amount: 7000 }, after: { reason: 'خطأ' } })).amount).toBe(7000)
  })
  it('a partner account names the partner, but your own login names nobody', () => {
    expect(describeActivity(row({ action: 'PLATFORM_ADMIN_CREATED', entityType: 'User', entityId: 'n1', targetName: 'نزار' })).target).toBe('نزار')
    expect(describeActivity(row({ action: 'PLATFORM_ADMIN_LOGIN', entityType: 'User', entityId: 'a1', targetName: 'علي' })).target).toBeNull()
  })
  it('an unknown action shows its code instead of breaking', () => {
    expect(describeActivity(row({ action: 'SOMETHING_NEW' })).action).toBe('SOMETHING_NEW')
  })
})
