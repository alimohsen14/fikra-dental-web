import { describe, expect, it } from 'vitest'
import { DEFAULT_FROM, DEFAULT_TO, gridBounds, isWorking, placeInLanes, rangeLabel, slotStarts, spanOn } from './dayGrid.ts'
import { instantAt } from './schedule.ts'

const MON = '2026-11-09' // a Monday, winter time (UTC+2)
const at = (date: string, minute: number) => instantAt(date, minute).toISOString()

describe('day grid', () => {
  it('reads an appointment as minutes of the clinic day', () => {
    expect(spanOn({ startsAt: at(MON, 540), endsAt: at(MON, 570) }, MON)).toEqual({ startMinute: 540, endMinute: 570 })
    expect(spanOn({ startsAt: at(MON, 540), endsAt: at(MON, 570) }, '2026-11-10')).toBeNull()
    // runs past midnight: only the part on each day
    expect(spanOn({ startsAt: at(MON, 1410), endsAt: at('2026-11-10', 30) }, MON)).toEqual({ startMinute: 1410, endMinute: 1440 })
    expect(spanOn({ startsAt: at(MON, 1410), endsAt: at('2026-11-10', 30) }, '2026-11-10')).toEqual({ startMinute: 0, endMinute: 30 })
  })

  it('shows whole hours from the first working hour or appointment to the last', () => {
    const periods = [
      { weekday: 1, startMinute: 570, endMinute: 780 }, // 9:30 - 1:00 PM
      { weekday: 1, startMinute: 960, endMinute: 1170 }, // 4:00 - 7:30 PM
    ]
    expect(gridBounds(periods, [])).toEqual({ from: 540, to: 1200 })
    expect(gridBounds(periods, [{ startMinute: 480, endMinute: 510 }])).toEqual({ from: 480, to: 1200 }) // an early appointment widens it
    expect(gridBounds([], [{ startMinute: 600, endMinute: 630 }])).toEqual({ from: 600, to: 660 })
    expect(gridBounds([], [])).toEqual({ from: DEFAULT_FROM, to: DEFAULT_TO })
  })

  it('cuts the grid into 30-minute rows', () => {
    expect(slotStarts(540, 660)).toEqual([540, 570, 600, 630])
    expect(slotStarts(540, 540)).toEqual([])
  })

  it('knows the working minutes of a weekday', () => {
    const periods = [{ weekday: 1, startMinute: 540, endMinute: 600 }]
    expect(isWorking(periods, 1, 540)).toBe(true)
    expect(isWorking(periods, 1, 599)).toBe(true)
    expect(isWorking(periods, 1, 600)).toBe(false)
    expect(isWorking(periods, 2, 540)).toBe(false)
  })

  it('puts overlapping appointments side by side, and the rest full width', () => {
    const placed = placeInLanes([
      { startMinute: 540, endMinute: 570, item: 'a' },
      { startMinute: 540, endMinute: 600, item: 'b' }, // overlaps a
      { startMinute: 570, endMinute: 600, item: 'c' }, // after a, still overlaps b: reuses a's lane
      { startMinute: 600, endMinute: 630, item: 'd' }, // touches but does not overlap: alone
    ])
    const by = Object.fromEntries(placed.map((p) => [p.item, [p.lane, p.lanes]]))
    expect(by).toEqual({ b: [0, 2], a: [1, 2], c: [1, 2], d: [0, 1] })
  })
})

describe('range label', () => {
  it('writes AM/PM once when both ends share it', () => {
    expect(rangeLabel(540, 570)).toBe('9:00 – 9:30 AM')
    expect(rangeLabel(690, 750)).toBe('11:30 AM – 12:30 PM')
    expect(rangeLabel(1410, 1440)).toBe('11:30 PM – 12:00 AM')
  })
})
