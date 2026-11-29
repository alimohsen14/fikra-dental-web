import { monthCells } from './booking.ts'

const FULL = new Intl.DateTimeFormat('ar-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const SHORT = new Intl.DateTimeFormat('ar-u-nu-latn', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** "الأحد، 29 نوفمبر 2026" (or without the weekday), digits 0-9. */
export const formatDay = (date: string, withWeekday = true): string => (withWeekday ? FULL : SHORT).format(new Date(`${date}T00:00:00Z`))

/** The 12 month names, January first. */
export const MONTH_NAMES: string[] = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('ar-u-nu-latn', { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, i, 1))))

export const dayAllowed = (date: string, min?: string, max?: string): boolean => (!min || date >= min) && (!max || date <= max)

const isDay = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v)

/** The month the calendar opens on: the chosen day's, otherwise today's, kept inside the allowed range. */
export function openingMonth(value: string, today: string, min?: string, max?: string): { y: number; m: number } {
  let day = isDay(value) ? value : today
  if (max && day > max) day = max
  if (min && day < min) day = min
  return { y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)) }
}

/** Moves a month by `by` months. */
export function shiftMonth(v: { y: number; m: number }, by: number): { y: number; m: number } {
  const i = v.y * 12 + (v.m - 1) + by
  return { y: Math.floor(i / 12), m: (i % 12) + 1 }
}

/** Keeps a month inside the allowed range (comparing "YYYY-MM"). */
export function clampMonth(v: { y: number; m: number }, min?: string, max?: string): { y: number; m: number } {
  const key = (x: { y: number; m: number }) => `${x.y}-${String(x.m).padStart(2, '0')}`
  if (max && key(v) > max.slice(0, 7)) return { y: Number(max.slice(0, 4)), m: Number(max.slice(5, 7)) }
  if (min && key(v) < min.slice(0, 7)) return { y: Number(min.slice(0, 4)), m: Number(min.slice(5, 7)) }
  return v
}

export { monthCells }
