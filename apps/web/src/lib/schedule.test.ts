import { describe, expect, it } from 'vitest'
import { addDays, bookingProblem, dayRange, hoursText, freeStarts, instantAt, isDate, localParts, clockMinute, clockParts, minuteLabel, minuteLabel12, periodsFromWeek, periodsOn, timeLabel, weekdayOf, weekFromPeriods, weekStart } from './schedule.ts'

const MON = '2026-11-09' // a Monday, winter time (UTC+2)
const periods = [
  { weekday: 1, startMinute: 540, endMinute: 660 }, // 09:00-11:00
  { weekday: 1, startMinute: 960, endMinute: 1020 }, // 16:00-17:00
]
const before = new Date('2026-11-01T00:00:00Z')

describe('clinic time', () => {
  it('reads the clinic wall clock, winter and summer', () => {
    expect(localParts('2026-01-15T07:00:00Z')).toEqual({ date: '2026-01-15', weekday: 4, minute: 540 })
    expect(localParts('2026-07-16T06:00:00Z')).toEqual({ date: '2026-07-16', weekday: 4, minute: 540 })
    expect(localParts('2026-11-08T22:30:00Z')).toEqual({ date: '2026-11-09', weekday: 1, minute: 30 }) // crosses midnight
  })
  it('instantAt is the exact inverse, in both seasons', () => {
    for (const [d, m] of [['2026-01-15', 540], ['2026-07-16', 540], ['2026-11-09', 0], ['2026-11-09', 1410]] as const) {
      const p = localParts(instantAt(d, m))
      expect([p.date, p.minute]).toEqual([d, m])
    }
    expect(instantAt('2026-01-15', 540).toISOString()).toBe('2026-01-15T07:00:00.000Z')
  })
  it('a day range is 24h in winter', () => {
    const r = dayRange(MON)
    expect((Date.parse(r.to) - Date.parse(r.from)) / 3_600_000).toBe(24)
  })
  it('date helpers', () => {
    expect(weekdayOf(MON)).toBe(1)
    expect(weekStart(MON)).toBe('2026-11-08')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(isDate('2026-02-31')).toBe(false)
    expect(isDate('2026-02-28')).toBe(true)
    expect(minuteLabel(570)).toBe('9:30 AM')
    expect(timeLabel('2026-01-15T07:30:00Z')).toBe('9:30 AM')
  })
})

describe('freeStarts', () => {
  it('lists every half hour that fits a 30-minute visit', () => {
    expect(freeStarts({ date: MON, periods, busy: [], duration: 30, now: before })).toEqual([540, 570, 600, 630, 960, 990])
  })
  it('a 60-minute visit must fit before the period ends', () => {
    expect(freeStarts({ date: MON, periods, busy: [], duration: 60, now: before })).toEqual([540, 570, 600, 960])
  })
  it('a booking of 30 min at 09:00 makes 09:30 the next free time', () => {
    const busy = [{ startsAt: instantAt(MON, 540).toISOString(), endsAt: instantAt(MON, 570).toISOString(), status: 'PENDING' }]
    expect(freeStarts({ date: MON, periods, busy, duration: 30, now: before })).toEqual([570, 600, 630, 960, 990])
    expect(freeStarts({ date: MON, periods, busy, duration: 60, now: before })).toEqual([570, 600, 960])
  })
  it('cancelled appointments free the slot; the appointment being moved ignores itself', () => {
    const b = { id: 'x', startsAt: instantAt(MON, 540).toISOString(), endsAt: instantAt(MON, 600).toISOString(), status: 'CANCELLED' }
    expect(freeStarts({ date: MON, periods, busy: [b], duration: 30, now: before })).toContain(540)
    expect(freeStarts({ date: MON, periods, busy: [{ ...b, status: 'CONFIRMED' }], duration: 30, now: before, ignoreId: 'x' })).toContain(540)
  })
  it('completed appointments free the slot too (the server only blocks pending and confirmed)', () => {
    const b = { id: 'x', startsAt: instantAt(MON, 540).toISOString(), endsAt: instantAt(MON, 600).toISOString(), status: 'COMPLETED' }
    expect(freeStarts({ date: MON, periods, busy: [b], duration: 30, now: before })).toContain(540)
  })
  it('hides the past and days without hours', () => {
    const now = instantAt(MON, 620)
    expect(freeStarts({ date: MON, periods, busy: [], duration: 30, now })).toEqual([600, 630, 960, 990]) // 10:00 still running (30 min grace)
    expect(freeStarts({ date: '2026-11-10', periods, busy: [], duration: 30, now: before })).toEqual([])
  })
})

describe('hoursText', () => {
  it('lists the periods of the day, or null for a day off', () => {
    expect(hoursText(periods, MON)).toBe('9:00 AM – 11:00 AM · 4:00 PM – 5:00 PM')
    expect(hoursText(periods, '2026-11-10')).toBeNull()
  })
})

describe('bookingProblem', () => {
  const busyOne = [{ id: 'a', startsAt: instantAt(MON, 600).toISOString(), endsAt: instantAt(MON, 630).toISOString(), status: 'CONFIRMED', patient: { fullName: 'سامي' } }]
  const ok = { date: MON, periods, now: before }
  it('any minute is fine when free and inside the hours', () => {
    expect(bookingProblem({ ...ok, start: 10 * 60 + 40, duration: 20, busy: busyOne })).toBeNull()
    expect(bookingProblem({ ...ok, start: 9 * 60 + 5, duration: 45, busy: busyOne })).toBeNull()
  })
  it('refuses a clash and names the other patient', () => {
    expect(bookingProblem({ ...ok, start: 10 * 60 + 15, duration: 30, busy: busyOne })).toContain('سامي')
    expect(bookingProblem({ ...ok, start: 9 * 60 + 45, duration: 30, busy: busyOne })).toContain('يتعارض')
  })
  it('a cancelled appointment or the one being moved does not clash', () => {
    expect(bookingProblem({ ...ok, start: 10 * 60 + 15, duration: 30, busy: [{ ...busyOne[0]!, status: 'CANCELLED' }] })).toBeNull()
    expect(bookingProblem({ ...ok, start: 10 * 60 + 15, duration: 30, busy: busyOne, ignoreId: 'a' })).toBeNull()
  })
  it('refuses outside the hours, a bad length, and the past', () => {
    expect(bookingProblem({ ...ok, start: 12 * 60, duration: 30, busy: [] })).toContain('دوام')
    expect(bookingProblem({ ...ok, start: 10 * 60 + 30, duration: 30, busy: [] })).toBeNull() // ends exactly at 11:00
    expect(bookingProblem({ ...ok, start: 10 * 60 + 45, duration: 30, busy: [] })).toContain('دوام')
    expect(bookingProblem({ ...ok, start: 10 * 60 + 50, duration: 30, busy: [] })).toContain('دوام') // would run past 11:00
    expect(bookingProblem({ ...ok, start: 600, duration: 2, busy: [] })).toContain('مدة')
    expect(bookingProblem({ ...ok, start: 600, duration: 30, busy: [], now: instantAt(MON, 900) })).toContain('مضى')
    expect(bookingProblem({ ...ok, start: null, duration: 30, busy: [] })).toBeNull()
  })
})

describe('working hours editor', () => {
  it('round-trips and validates', () => {
    expect(weekFromPeriods(periods)[1]).toEqual([{ start: 540, end: 660 }, { start: 960, end: 1020 }])
    const w = weekFromPeriods(periods)
    expect(periodsFromWeek(w)).toEqual({ ok: true, periods })
    w[1] = [{ start: 540, end: 660 }, { start: 600, end: 700 }]
    expect(periodsFromWeek(w).ok).toBe(false)
    w[1] = [{ start: 600, end: 600 }]
    expect(periodsFromWeek(w).ok).toBe(false)
  })
  it('writes the 12-hour clock for the booking page', () => {
    expect(minuteLabel12(0)).toBe('12:00 AM')
    expect(minuteLabel12(9 * 60)).toBe('9:00 AM')
    expect(minuteLabel12(12 * 60)).toBe('12:00 PM')
    expect(minuteLabel12(16 * 60 + 30)).toBe('4:30 PM')
    expect(minuteLabel12(23 * 60 + 5)).toBe('11:05 PM')
  })
  it('writes the end of the day as 12:00 AM', () => {
    expect(minuteLabel12(24 * 60)).toBe('12:00 AM')
  })
  it('turns the staff picks (hour, minute, AM/PM) into a minute of the day and back', () => {
    expect(clockMinute('', '30', 'AM')).toBeNull()
    expect(clockMinute('10', '', 'AM')).toBeNull()
    expect(clockMinute('12', '0', 'AM')).toBe(0)
    expect(clockMinute('12', '5', 'PM')).toBe(12 * 60 + 5)
    expect(clockMinute('4', '30', 'PM')).toBe(16 * 60 + 30)
    for (const m of [0, 5, 725, 12 * 60, 16 * 60 + 30, 23 * 60 + 59]) {
      const c = clockParts(m)
      expect(clockMinute(c.h, c.m, c.ap)).toBe(m)
    }
  })
  it('lists a date\'s periods earliest first', () => {
    const periods = [
      { weekday: 1, startMinute: 960, endMinute: 1200 },
      { weekday: 1, startMinute: 540, endMinute: 780 },
      { weekday: 2, startMinute: 0, endMinute: 60 },
    ]
    expect(periodsOn(periods, MON).map((p) => p.startMinute)).toEqual([540, 960])
  })
})
