// The partners' platform admin accounts, and the activity log ("who did what"). /admin/team and /admin/audit.
import { request } from './api.ts'
import type { Actor } from './admin.ts'

export interface Partner {
  id: string
  username: string
  fullName: string
  isActive: boolean
  mustChangePassword: boolean
  twoFactorEnabled: boolean
  setupDone: boolean // scanned the QR code and changed the temporary password
  createdAt: string
  createdBy: Actor | null
  lastLoginAt: string | null
}

/** Shown ONCE: the server never stores or returns the plain password again. */
export interface PartnerCredentials {
  admin: { id: string; username: string; fullName: string }
  temporaryPassword: string
  temporaryPasswordExpiresAt: string
}

export const listPartners = () => request<{ items: Partner[] }>('/admin/team')
export const createPartner = (body: { fullName: string; username: string }) => request<PartnerCredentials>('/admin/team', { method: 'POST', body })
export const setPartnerActive = (id: string, active: boolean) =>
  request<{ items: Partner[] }>(`/admin/team/${id}/${active ? 'activate' : 'deactivate'}`, { method: 'POST' })
export const resetPartnerLogin = (id: string) => request<PartnerCredentials>(`/admin/team/${id}/reset-login`, { method: 'POST' })

/** Where a partner stands, in words. */
export function partnerStatus(p: Pick<Partner, 'isActive' | 'twoFactorEnabled' | 'mustChangePassword'>): { label: string; tone: 'ok' | 'wait' | 'off' } {
  if (!p.isActive) return { label: 'موقوف', tone: 'off' }
  if (!p.twoFactorEnabled) return { label: 'لم يدخل بعد', tone: 'wait' }
  if (p.mustChangePassword) return { label: 'لم يغيّر كلمة المرور المؤقتة', tone: 'wait' }
  return { label: 'فعّال', tone: 'ok' }
}

export interface AuditRow {
  id: string
  clinicId: string | null
  clinicName: string | null
  action: string
  entityType: string
  entityId: string
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  createdAt: string
  actor: Actor | null
  targetName: string | null // the partner or clinic owner the action was done to
}

export interface AuditPage {
  items: AuditRow[]
  nextBefore: string | null
}

/** The platform admins' own actions (never what happens inside a clinic). actorId = only one partner. */
export function listActivity(opts: { actorId?: string; before?: string | null } = {}) {
  const p = new URLSearchParams({ platformOnly: 'true', limit: '50' })
  if (opts.actorId) p.set('actorId', opts.actorId)
  if (opts.before) p.set('before', opts.before)
  return request<AuditPage>(`/admin/audit?${p.toString()}`)
}

const ACTIONS: Record<string, string> = {
  CLINIC_CREATED: 'فتح عيادة جديدة',
  CLINIC_UPDATED: 'عدّل بيانات العيادة',
  CLINIC_LOGO_UPDATED: 'غيّر شعار العيادة',
  CLINIC_LOGO_REMOVED: 'حذف شعار العيادة',
  CLINIC_STORAGE_LIMIT_SET: 'غيّر مساحة الصور',
  CLINIC_SUSPENDED: 'أوقف العيادة',
  CLINIC_ACTIVATED: 'أعاد تفعيل العيادة',
  SUBSCRIPTION_RENEWED: 'جدّد الاشتراك',
  OWNER_PASSWORD_RESET: 'عيّن كلمة مرور مؤقتة للمالك',
  SUBSCRIPTION_PAYMENT_ADDED: 'سجّل دفعة',
  SUBSCRIPTION_PAYMENT_VOIDED: 'ألغى دفعة',
  SUBSCRIPTION_CHEQUE_UPDATED: 'عدّل بيانات شك',
  SUBSCRIPTION_CHEQUE_CASHED: 'صرف شك',
  SUBSCRIPTION_CHEQUE_RETURNED: 'سجّل شكاً مرتجعاً',
  SUBSCRIPTION_CHEQUE_IMAGE_SET: 'أضاف صورة شك',
  WHATSAPP_SET: 'ضبط رقم واتساب',
  WHATSAPP_REMOVED: 'حذف رقم واتساب',
  PLATFORM_ADMIN_LOGIN: 'دخل إلى لوحة المنصة',
  PLATFORM_ADMIN_CREATED: 'أضاف حساب شريك',
  PLATFORM_ADMIN_DEACTIVATED: 'أوقف حساب شريك',
  PLATFORM_ADMIN_ACTIVATED: 'أعاد تفعيل حساب شريك',
  PLATFORM_ADMIN_LOGIN_RESET: 'أعاد تعيين دخول شريك',
  TWO_FACTOR_ENABLED: 'فعّل التحقق بخطوتين',
  PASSWORD_CHANGED: 'غيّر كلمة المرور',
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** One line of the log in words: the action, what it was done to, and the amount when there is one (agorot, for <Money>). */
export function describeActivity(r: AuditRow): { action: string; target: string | null; amount: number | null } {
  const action = ACTIONS[r.action] ?? r.action
  // the partner or owner the action was about; the admin's own login / password needs no target
  const self = r.actor && r.entityType === 'User' && r.entityId === r.actor.id
  const target = r.clinicName ?? (r.entityType === 'User' && !self ? r.targetName : null)
  const amount = r.action === 'SUBSCRIPTION_PAYMENT_ADDED' || r.action === 'SUBSCRIPTION_CHEQUE_CASHED' || r.action === 'SUBSCRIPTION_CHEQUE_RETURNED'
    ? num(r.after?.amount)
    : r.action === 'SUBSCRIPTION_PAYMENT_VOIDED'
      ? num(r.before?.amount)
      : r.action === 'SUBSCRIPTION_RENEWED' || r.action === 'CLINIC_CREATED'
        ? num(r.after?.price ?? r.after?.subscriptionPrice)
        : null
  return { action, target, amount }
}
