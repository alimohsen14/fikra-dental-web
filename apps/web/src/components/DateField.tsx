import { useEffect, useId, useRef, useState } from 'react'
import { todayInput } from '../lib/format.ts'
import { clampMonth, dayAllowed, formatDay, MONTH_NAMES, monthCells, openingMonth, shiftMonth } from '../lib/datePicker.ts'

// Saturday first, the way the week is laid out on Arabic calendars.
const HEADERS = ['سبت', 'أحد', 'اثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة']
const pad = (n: number) => String(n).padStart(2, '0')
const arrow = 'flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[#b4c4d8] bg-white text-lg disabled:cursor-default disabled:opacity-30'
const pickSelect = 'h-11 min-w-0 cursor-pointer rounded-lg border border-[#b4c4d8] bg-white px-2 text-[13px] font-semibold'

function CalendarIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
    </svg>
  )
}

/**
 * Picks a day from a calendar instead of typing it. `value` and `onChange` use "YYYY-MM-DD" ('' for none).
 * `field` opens the calendar right under the button (safe inside dialogs); `compact` floats it, for toolbars.
 */
export function DateField({ value, onChange, min, max, label, hint, ariaLabel, id, variant = 'field' }: { value: string; onChange: (v: string) => void; min?: string; max?: string; label?: string; hint?: string; ariaLabel?: string; id?: string; variant?: 'field' | 'compact' }) {
  const auto = useId()
  const fieldId = id ?? auto
  const today = todayInput()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => clampMonth(openingMonth(value, today, min, max), min, max))
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const toggle = () => {
    if (!open) setView(clampMonth(openingMonth(value, today, min, max), min, max))
    setOpen((o) => !o)
  }
  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
  }

  const yearNow = Number(today.slice(0, 4))
  const yFrom = min ? Number(min.slice(0, 4)) : yearNow - 100
  const yTo = max ? Number(max.slice(0, 4)) : yearNow + 10
  const years: number[] = []
  for (let y = yTo; y >= yFrom; y--) years.push(y)
  const { offset, length } = monthCells(`${view.y}-${pad(view.m)}`)
  const compact = variant === 'compact'

  const panel = (
    <div role="dialog" aria-label="اختيار التاريخ" className={`flex flex-col gap-4 rounded-2xl border border-line bg-white p-3 shadow-lg sm:p-4 ${compact ? 'absolute start-0 top-full z-30 mt-2 w-[21rem] max-w-[90vw]' : 'w-full max-w-[22rem]'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap sm:gap-1.5">
        <button type="button" aria-label="الشهر السابق" className={`${arrow} order-1`} disabled={!!min && `${view.y}-${pad(view.m)}` <= min.slice(0, 7)} onClick={() => setView(shiftMonth(view, -1))}>
          ›
        </button>
        <div className="order-3 flex basis-full gap-1.5 sm:order-2 sm:basis-auto sm:flex-1">
          <select aria-label="الشهر" className={`${pickSelect} flex-[3]`} value={view.m} onChange={(e) => setView(clampMonth({ y: view.y, m: Number(e.target.value) }, min, max))}>
            {MONTH_NAMES.map((n, i) => (
              <option key={n} value={i + 1}>
                {i + 1} - {n}
              </option>
            ))}
          </select>
          <select aria-label="السنة" className={`${pickSelect} flex-[2]`} value={view.y} onChange={(e) => setView(clampMonth({ y: Number(e.target.value), m: view.m }, min, max))}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
        <button type="button" aria-label="الشهر التالي" className={`${arrow} order-2 sm:order-3`} disabled={!!max && `${view.y}-${pad(view.m)}` >= max.slice(0, 7)} onClick={() => setView(shiftMonth(view, 1))}>
          ‹
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1.5 text-center">
        {HEADERS.map((h) => (
          <span key={h} className="pb-1.5 text-xs font-semibold text-muted">
            {h}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={`b${i}`} />
        ))}
        {Array.from({ length }, (_, i) => {
          const date = `${view.y}-${pad(view.m)}-${pad(i + 1)}`
          const ok = dayAllowed(date, min, max)
          const selected = date === value
          return (
            <button
              key={date}
              type="button"
              disabled={!ok}
              aria-pressed={selected}
              onClick={() => pick(date)}
              className={`h-11 rounded-lg text-sm ${selected ? 'cursor-pointer bg-brand font-bold text-on-brand' : ok ? `cursor-pointer hover:bg-brand/10 ${date === today ? 'border-[1.5px] border-brand font-bold' : ''}` : 'text-muted/40'}`}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
      <div className="flex items-center justify-between border-t border-line pt-3">
        <button type="button" disabled={!dayAllowed(today, min, max)} onClick={() => pick(today)} className="cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold text-brand disabled:cursor-default disabled:opacity-30">
          اليوم
        </button>
        {value && (
          <button type="button" onClick={() => pick('')} className="cursor-pointer rounded-lg px-3 py-2 text-sm text-muted">
            مسح
          </button>
        )}
      </div>
    </div>
  )

  const button = (
    <button
      type="button"
      id={fieldId}
      aria-label={ariaLabel}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={toggle}
      className={compact ? 'flex h-10 cursor-pointer items-center gap-2 rounded-[10px] border-[1.5px] border-brand bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-brand/25' : 'flex h-13 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border-[1.5px] border-[#b4c4d8] bg-white px-3.5 text-start text-base outline-none focus:border-brand focus:ring-2 focus:ring-brand/25'}
    >
      <span className={value ? 'text-ink' : 'text-muted'}>{value ? formatDay(value, !compact) : 'اختر التاريخ'}</span>
      <CalendarIcon />
    </button>
  )

  if (compact) {
    return (
      <div ref={box} className="relative inline-block">
        {button}
        {open && panel}
      </div>
    )
  }
  return (
    <div ref={box} className="flex flex-col gap-2">
      {label && (
        <label htmlFor={fieldId} className="text-sm font-semibold">
          {label}
        </label>
      )}
      {button}
      {open && panel}
      {hint && <p className="text-[13px] text-muted">{hint}</p>}
    </div>
  )
}
