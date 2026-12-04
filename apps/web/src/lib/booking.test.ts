import { describe, expect, it } from 'vitest'
import { bookedNote, isPublicBookingPath, groupByMonth, monthCells, monthsBetween, tokenFromLink } from './booking.ts'

describe('booking page helpers', () => {
  it('takes the token from the link whatever the host', () => {
    expect(tokenFromLink('http://localhost:5173/book/abc_DEF-123')).toBe('abc_DEF-123')
    expect(tokenFromLink('https://clinic.example.com/book/xyz')).toBe('xyz')
    expect(tokenFromLink('nothing')).toBe('')
  })
  it('tells a confirmed booking from one that waits for the reminder', () => {
    expect(bookedNote('CONFIRMED')).toContain('مؤكد')
    expect(bookedNote('PENDING')).toContain('تذكير')
    expect(bookedNote('PENDING')).toContain('قبل الموعد بيوم،') // the message goes out 24 hours before, not two days
  })
  it('groups days by month in order', () => {
    const d = (date: string) => ({ date, count: 1 })
    expect(groupByMonth([d('2026-11-28'), d('2026-11-30'), d('2026-12-02')]).map((g) => [g.month, g.days.length])).toEqual([['2026-11', 2], ['2026-12', 1]])
    expect(groupByMonth([])).toEqual([])
  })
  it('lays a month out in a Saturday-first week', () => {
    expect(monthCells('2026-11')).toEqual({ offset: 1, length: 30 }) // 1 November 2026 is a Sunday
    expect(monthCells('2026-12')).toEqual({ offset: 3, length: 31 }) // a Tuesday
    expect(monthCells('2027-02')).toEqual({ offset: 2, length: 28 }) // a Monday
    expect(monthCells('2028-02').length).toBe(29)
  })
  it('lists the months between two months, across a year end', () => {
    expect(monthsBetween('2026-11', '2027-01')).toEqual(['2026-11', '2026-12', '2027-01'])
    expect(monthsBetween('2026-11', '2026-11')).toEqual(['2026-11'])
  })
})

describe('isPublicBookingPath', () => {
  it('only the patient booking page skips the staff login check', () => {
    expect(isPublicBookingPath('/book/abc')).toBe(true)
    expect(isPublicBookingPath('/home')).toBe(false)
    expect(isPublicBookingPath('/booking')).toBe(false)
  })
})
