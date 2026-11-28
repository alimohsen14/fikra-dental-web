/** Country codes offered next to a phone field. The clinic's own countries come first. */
export interface PhoneCountry {
  code: string // without "+"
  name: string
  flag: string
}

export const PHONE_COUNTRIES: PhoneCountry[] = [
  { code: '970', name: 'فلسطين', flag: '🇵🇸' },
  { code: '972', name: 'إسرائيل (الداخل)', flag: '🇮🇱' },
  { code: '20', name: 'مصر', flag: '🇪🇬' },
  { code: '966', name: 'السعودية', flag: '🇸🇦' },
  { code: '971', name: 'الإمارات', flag: '🇦🇪' },
  { code: '974', name: 'قطر', flag: '🇶🇦' },
  { code: '965', name: 'الكويت', flag: '🇰🇼' },
  { code: '973', name: 'البحرين', flag: '🇧🇭' },
  { code: '968', name: 'عُمان', flag: '🇴🇲' },
  { code: '962', name: 'الأردن', flag: '🇯🇴' },
  { code: '961', name: 'لبنان', flag: '🇱🇧' },
  { code: '963', name: 'سوريا', flag: '🇸🇾' },
  { code: '964', name: 'العراق', flag: '🇮🇶' },
  { code: '967', name: 'اليمن', flag: '🇾🇪' },
  { code: '218', name: 'ليبيا', flag: '🇱🇾' },
  { code: '212', name: 'المغرب', flag: '🇲🇦' },
  { code: '213', name: 'الجزائر', flag: '🇩🇿' },
  { code: '216', name: 'تونس', flag: '🇹🇳' },
  { code: '249', name: 'السودان', flag: '🇸🇩' },
  { code: '90', name: 'تركيا', flag: '🇹🇷' },
  { code: '44', name: 'بريطانيا', flag: '🇬🇧' },
  { code: '49', name: 'ألمانيا', flag: '🇩🇪' },
  { code: '1', name: 'أمريكا وكندا', flag: '🇺🇸' },
]

export const DEFAULT_PHONE_CODE = '970'

const BY_LENGTH = [...PHONE_COUNTRIES].sort((a, b) => b.code.length - a.code.length)

/** "+970599123456" -> { code: "970", local: "599123456" }. A number without "+" (an old record) is read as Palestinian local. */
export function splitPhone(full: string): { code: string; local: string } {
  const t = full.trim()
  if (!t.startsWith('+')) return { code: DEFAULT_PHONE_CODE, local: t.replace(/^0+/, '') === t ? t : t.replace(/^0+/, '') }
  const digits = t.slice(1).replace(/\D/g, '')
  const hit = BY_LENGTH.find((c) => digits.startsWith(c.code))
  if (!hit) return { code: DEFAULT_PHONE_CODE, local: digits }
  return { code: hit.code, local: digits.slice(hit.code.length) }
}

/** Code + what the person typed -> the full number sent to the server. An empty local part stays empty. */
export function joinPhone(code: string, local: string): string {
  const digits = local.replace(/\D/g, '').replace(/^0+/, '')
  return digits ? `+${code}${digits}` : ''
}
