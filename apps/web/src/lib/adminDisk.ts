import { request } from './api.ts'

/** The server's disk, from GET /admin/disk. */
export interface DiskInfo {
  totalBytes: number
  freeBytes: number
  usedBytes: number
  picturesBytes: number // X-rays + cheque photos of all clinics
}

export const getDisk = () => request<DiskInfo>('/admin/disk')

export type DiskLevel = 'ok' | 'plan' | 'urgent'

/** Under 60% used: fine. 60-80%: time to plan more space. 80% and over: add space now. */
export function diskLevel(d: Pick<DiskInfo, 'usedBytes' | 'totalBytes'>): DiskLevel {
  const share = d.totalBytes > 0 ? d.usedBytes / d.totalBytes : 0
  if (share >= 0.8) return 'urgent'
  if (share >= 0.6) return 'plan'
  return 'ok'
}

export const DISK_LEVELS: Record<DiskLevel, { color: string; text: string }> = {
  ok: { color: '#0b6b3a', text: 'المساحة جيدة.' },
  plan: { color: '#b7791f', text: 'تجاوز 60%: خطّط لإضافة مساحة (Hetzner Volume) قريباً.' },
  urgent: { color: '#9b1c1c', text: 'تجاوز 80%: أضف مساحة الآن قبل أن يمتلئ القرص وتتوقف النسخ الاحتياطية ورفع الصور.' },
}
