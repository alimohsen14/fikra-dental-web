import { describe, expect, it } from 'vitest'
import { clampMonth, dayAllowed, formatDay, openingMonth, shiftMonth } from './datePicker.ts'

describe('date picker helpers', () => {
  it('writes a day in Arabic with Western digits', () => {
    expect(formatDay('2026-11-29')).toContain('29')
    expect(formatDay('2026-11-29')).toContain('2026')
    expect(formatDay('2026-11-29', false)).not.toContain('،')
  })
  it('respects the allowed range', () => {
    expect(dayAllowed('2026-11-29', '2026-11-30')).toBe(false)
    expect(dayAllowed('2026-11-30', '2026-11-30', '2026-12-01')).toBe(true)
    expect(dayAllowed('2026-12-02', undefined, '2026-12-01')).toBe(false)
    expect(dayAllowed('2026-12-02')).toBe(true)
  })
  it('opens on the chosen day, else today, kept inside the range', () => {
    expect(openingMonth('2020-05-17', '2026-11-29')).toEqual({ y: 2020, m: 5 })
    expect(openingMonth('', '2026-11-29')).toEqual({ y: 2026, m: 11 })
    expect(openingMonth('', '2026-11-29', undefined, '2026-10-15')).toEqual({ y: 2026, m: 10 })
    expect(openingMonth('', '2026-11-29', '2027-01-01')).toEqual({ y: 2027, m: 1 })
  })
  it('moves and clamps months across a year end', () => {
    expect(shiftMonth({ y: 2026, m: 12 }, 1)).toEqual({ y: 2027, m: 1 })
    expect(shiftMonth({ y: 2027, m: 1 }, -1)).toEqual({ y: 2026, m: 12 })
    expect(clampMonth({ y: 2030, m: 3 }, undefined, '2026-11-29')).toEqual({ y: 2026, m: 11 })
    expect(clampMonth({ y: 2020, m: 3 }, '2026-11-29')).toEqual({ y: 2026, m: 11 })
  })
})
