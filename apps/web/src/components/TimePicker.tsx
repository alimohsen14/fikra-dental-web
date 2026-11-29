import { useState } from 'react'
import { clockMinute, clockParts, minuteLabel12 } from '../lib/schedule.ts'
import type { Period } from '../lib/schedule.ts'

const chip = (on: boolean) => `h-11 cursor-pointer rounded-xl border-[1.5px] text-base font-semibold ${on ? 'border-brand bg-brand text-on-brand' : 'border-[#b4c4d8] bg-white'}`
const STEPS = Array.from({ length: 12 }, (_, i) => i * 5)

/** Picks a time of day by pressing buttons (hour, minute in steps of 5, AM/PM) instead of typing it. `onChange` gets the minute of the day, or null until hour and minute are both chosen. */
export function TimeSelect({ label, value, onChange }: { label: string; value: number | null; onChange: (minute: number | null) => void }) {
  const [p, setP] = useState(() => (value === null ? { h: '', m: '', ap: 'AM' as 'AM' | 'PM' } : clockParts(value)))
  const set = (next: typeof p) => {
    setP(next)
    onChange(clockMinute(next.h, next.m, next.ap))
  }
  // an old appointment may start on a minute that is not a multiple of 5: keep it as its own button
  const minutes = p.m !== '' && Number(p.m) % 5 !== 0 ? [...STEPS, Number(p.m)].sort((a, b) => a - b) : STEPS
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-2 text-sm font-semibold">{label}</legend>
      <div>
        <p className="mb-1.5 text-sm text-muted">الساعة</p>
        <div className="grid grid-cols-6 gap-2">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
            <button key={h} type="button" aria-pressed={p.h === String(h)} onClick={() => set({ ...p, h: String(h) })} className={chip(p.h === String(h))}>
              {h}
            </button>
          ))}
        </div>
      </div>
      <div>
        <p className="mb-1.5 text-sm text-muted">الدقيقة</p>
        <div className="grid grid-cols-6 gap-2">
          {minutes.map((m) => (
            <button key={m} type="button" aria-pressed={p.m === String(m)} onClick={() => set({ ...p, m: String(m) })} className={chip(p.m === String(m))}>
              {String(m).padStart(2, '0')}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(['AM', 'PM'] as const).map((ap) => (
          <button key={ap} type="button" aria-pressed={p.ap === ap} onClick={() => set({ ...p, ap })} className={chip(p.ap === ap)}>
            {ap}
          </button>
        ))}
      </div>
    </fieldset>
  )
}

/** The doctor's working periods for one day, one small box each, stacked. */
export function HoursBoxes({ periods }: { periods: Period[] }) {
  if (periods.length === 0) return <p className="mt-1 text-muted">إجازة</p>
  return (
    <ul className="mt-2 flex flex-col items-start gap-1.5">
      {periods.map((p) => (
        <li key={`${p.startMinute}-${p.endMinute}`} className="rounded-lg border border-line bg-white px-3 py-1.5 font-semibold">
          <bdi dir="ltr">
            {minuteLabel12(p.startMinute)} – {minuteLabel12(p.endMinute)}
          </bdi>
        </li>
      ))}
    </ul>
  )
}
