// Math for the appointments timetable (the "جدول الساعات" view): which hours the grid shows, where each
// appointment sits, and how appointments that overlap share a column. Everything is in minutes of the clinic's
// wall clock (see schedule.ts), never pixels; the component turns minutes into pixels.

import { localParts, SLOT_MINUTES } from './schedule.ts'
import type { Period } from './schedule.ts'

/** Hours shown when there is nothing to fit (no working hours and no appointments): 8 AM to 8 PM. */
export const DEFAULT_FROM = 8 * 60
export const DEFAULT_TO = 20 * 60

export interface Span {
  startMinute: number
  endMinute: number
}

/** The part of an appointment that falls on `date`, in minutes of that day (an appointment never spans days in practice, but be safe). */
export function spanOn(a: { startsAt: string; endsAt: string }, date: string): Span | null {
  const s = localParts(a.startsAt)
  const e = localParts(a.endsAt)
  if (s.date > date || e.date < date) return null
  const startMinute = s.date < date ? 0 : s.minute
  const endMinute = e.date > date ? 1440 : e.minute
  return endMinute > startMinute ? { startMinute, endMinute } : null
}

/**
 * First and last minute of the grid: from the earliest working hour or appointment to the latest one, widened to
 * whole hours so the hour lines look clean. With nothing at all, 8 AM to 8 PM.
 */
export function gridBounds(periods: Period[], spans: Span[]): { from: number; to: number } {
  const all = [...periods.map((p) => ({ startMinute: p.startMinute, endMinute: p.endMinute })), ...spans]
  if (all.length === 0) return { from: DEFAULT_FROM, to: DEFAULT_TO }
  const from = Math.floor(Math.min(...all.map((x) => x.startMinute)) / 60) * 60
  const to = Math.ceil(Math.max(...all.map((x) => x.endMinute)) / 60) * 60
  return { from, to: Math.max(to, from + 60) }
}

/** The start of every 30-minute row between `from` and `to`. */
export const slotStarts = (from: number, to: number): number[] => Array.from({ length: Math.max(0, Math.ceil((to - from) / SLOT_MINUTES)) }, (_, i) => from + i * SLOT_MINUTES)

/** Is `minute` inside one of the working periods of `weekday`? */
export const isWorking = (periods: Period[], weekday: number, minute: number): boolean => periods.some((p) => p.weekday === weekday && p.startMinute <= minute && minute < p.endMinute)

export interface Placed<T> extends Span {
  item: T
  /** which side-by-side column inside the day column (0 = first) */
  lane: number
  /** how many side-by-side columns its overlap group needs */
  lanes: number
}

/**
 * Puts each item in a lane so that items that overlap in time sit side by side instead of on top of each other.
 * (A doctor's live appointments never overlap, but a cancelled or completed one can share a time with a live one,
 * and the week view mixes several doctors in one column.)
 */
export function placeInLanes<T>(items: (Span & { item: T })[]): Placed<T>[] {
  const sorted = [...items].sort((a, b) => a.startMinute - b.startMinute || b.endMinute - a.endMinute)
  const out: Placed<T>[] = []
  let group: Placed<T>[] = []
  let laneEnds: number[] = []
  let groupEnd = -1
  const close = () => {
    for (const p of group) p.lanes = laneEnds.length
    group = []
    laneEnds = []
  }
  for (const x of sorted) {
    if (x.startMinute >= groupEnd) close()
    let lane = laneEnds.findIndex((end) => end <= x.startMinute)
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = x.endMinute
    const p: Placed<T> = { ...x, lane, lanes: 1 }
    group.push(p)
    out.push(p)
    groupEnd = Math.max(groupEnd, x.endMinute)
  }
  close()
  return out
}

/** "9:00 – 9:30 AM", or "11:30 AM – 12:30 PM" when the two ends are on different sides of noon. */
export function rangeLabel(start: number, end: number): string {
  const side = (m: number) => (Math.floor(m / 60) % 24 < 12 ? 'AM' : 'PM')
  const clock = (m: number) => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')}`
  return side(start) === side(end) ? `${clock(start)} – ${clock(end)} ${side(end)}` : `${clock(start)} ${side(start)} – ${clock(end)} ${side(end)}`
}
