import { useState } from 'react'
import { monthCells, monthsBetween, monthTitle } from '../lib/booking.ts'

// Saturday first, the way the week is laid out on Arabic calendars.
const HEADERS = ['سبت', 'أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة']

/** A month calendar for picking a day: days with free time are pressable, every other day is greyed out. */
export function MonthCalendar({ days, value, onPick }: { days: { date: string }[]; value: string; onPick: (date: string) => void }) {
  const free = new Set(days.map((d) => d.date))
  const first = days[0]!.date.slice(0, 7)
  const last = days[days.length - 1]!.date.slice(0, 7)
  const months = monthsBetween(first, last)
  const [month, setMonth] = useState(first)
  const at = Math.max(0, months.indexOf(month))
  const { offset, length } = monthCells(months[at]!)

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <button type="button" aria-label="الشهر السابق" disabled={at === 0} onClick={() => setMonth(months[at - 1]!)} className="flex size-11 cursor-pointer items-center justify-center rounded-xl border-[1.5px] border-[#b4c4d8] bg-white text-xl disabled:cursor-default disabled:opacity-30">
          ›
        </button>
        <h3 className="text-base font-bold">{monthTitle(months[at]!)}</h3>
        <button type="button" aria-label="الشهر التالي" disabled={at === months.length - 1} onClick={() => setMonth(months[at + 1]!)} className="flex size-11 cursor-pointer items-center justify-center rounded-xl border-[1.5px] border-[#b4c4d8] bg-white text-xl disabled:cursor-default disabled:opacity-30">
          ‹
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1.5 text-center">
        {HEADERS.map((h) => (
          <span key={h} className="pb-1 text-xs font-semibold text-muted">
            {h}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={`b${i}`} />
        ))}
        {Array.from({ length }, (_, i) => {
          const date = `${months[at]!}-${String(i + 1).padStart(2, '0')}`
          const open = free.has(date)
          const selected = date === value
          return (
            <button
              key={date}
              type="button"
              disabled={!open}
              aria-pressed={selected}
              aria-label={open ? date : undefined}
              onClick={() => onPick(date)}
              className={`h-12 rounded-xl text-base ${selected ? 'cursor-pointer border-[1.5px] border-brand bg-brand font-bold text-on-brand' : open ? 'cursor-pointer border-[1.5px] border-[#b4c4d8] bg-white font-bold' : 'text-muted/40'}`}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
    </div>
  )
}
