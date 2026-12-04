import type { CSSProperties } from 'react'
import { STATUS_LABELS, STATUS_STYLE } from '../lib/appointments.ts'
import type { Appointment, AppointmentStatus } from '../lib/appointments.ts'
import { gridBounds, isWorking, placeInLanes, rangeLabel, slotStarts, spanOn } from '../lib/dayGrid.ts'
import { localParts, minuteLabel, SLOT_MINUTES, weekdayOf } from '../lib/schedule.ts'
import type { Period } from '../lib/schedule.ts'

/** Height of one 30-minute row, in pixels. */
const ROW = 46
const PX = ROW / SLOT_MINUTES

export interface GridColumn {
  key: string
  /** shown above the column (a doctor's name, or a day); leave out for a single column */
  title?: string
  date: string
  /** working periods (any weekdays: only the column's weekday is used). Hours outside them are greyed. null = unknown (several doctors): nothing is greyed. */
  periods: Period[] | null
  /** the doctor of this column, so pressing a free row books with him */
  doctorId?: string
  appointments: Appointment[]
  today?: boolean
}

// Stronger edge colors for the block's side stripe, matching STATUS_STYLE.
const EDGE: Record<AppointmentStatus, string> = { PENDING: '#d08a00', CONFIRMED: '#0560c8', COMPLETED: '#1a8a4c', CANCELLED: '#8a97a8' }

const OFF_HOURS: CSSProperties = { backgroundImage: 'repeating-linear-gradient(135deg, #f3f5f8 0 8px, #eaeef3 8px 16px)' }

/**
 * A timetable: the hours down the side in 30-minute rows, one column per doctor (or per day), and each appointment as a
 * block with the patient's name and its time. Pressing a block opens it; pressing a free row books that time.
 */
export function DayGrid({ columns, now, showDoctor = false, onOpen, onSlot }: { columns: GridColumn[]; now: Date; showDoctor?: boolean; onOpen: (a: Appointment) => void; onSlot?: (col: GridColumn, minute: number) => void }) {
  const placed = columns.map((c) =>
    placeInLanes(
      c.appointments.flatMap((a) => {
        const s = spanOn(a, c.date)
        return s ? [{ ...s, item: a }] : []
      }),
    ),
  )
  const periodsShown = columns.flatMap((c) => (c.periods ?? []).filter((p) => p.weekday === weekdayOf(c.date)))
  const { from, to } = gridBounds(periodsShown, placed.flat())
  const rows = slotStarts(from, to)
  const height = rows.length * ROW
  const nowParts = localParts(now)
  const nowTop = nowParts.minute >= from && nowParts.minute <= to ? (nowParts.minute - from) * PX : null
  const showNow = (c: GridColumn) => nowTop !== null && c.date === nowParts.date
  const hasHeader = columns.some((c) => c.title)
  const template = { gridTemplateColumns: `4.75rem repeat(${columns.length}, minmax(${columns.length > 4 ? '7rem' : columns.length > 1 ? '9.5rem' : '0'}, 1fr))` }

  return (
    <div className="overflow-x-auto rounded-2xl border border-line bg-white" data-testid="day-grid">
      <div className="grid min-w-full" style={template}>
        {hasHeader && (
          <>
            <div className="border-b border-line bg-page" />
            {columns.map((c) => (
              <div key={c.key} className={`border-b border-s border-line px-2 py-3 text-center text-sm font-bold ${c.today ? 'bg-brand-tint text-brand-dark' : 'bg-page'}`}>
                {c.title}
                <span className="ms-1 font-normal text-muted">({c.appointments.filter((a) => a.status !== 'CANCELLED').length})</span>
              </div>
            ))}
          </>
        )}

        {/* the hours, down the side */}
        <div className="relative" style={{ height }} aria-hidden>
          {rows.map((m) => (
            <div key={m} className={`flex items-start justify-center pt-1 ${m % 60 === 0 ? 'border-t border-[#c9d3df]' : 'border-t border-dashed border-[#e3e8ee]'}`} style={{ height: ROW }}>
              <bdi dir="ltr" className={m % 60 === 0 ? 'text-[13px] font-bold text-ink' : 'text-[11px] text-muted'}>
                {m % 60 === 0 ? minuteLabel(m) : minuteLabel(m).replace(/ (AM|PM)$/, '')}
              </bdi>
            </div>
          ))}
          {nowTop !== null && columns.some(showNow) && <span className="absolute end-0 size-2.5 -translate-y-1/2 rounded-full bg-[#d92d20]" style={{ top: nowTop }} />}
        </div>

        {columns.map((c, ci) => {
          const weekday = weekdayOf(c.date)
          const nowMs = now.getTime()
          return (
            <div key={c.key} className="relative border-s border-line" style={{ height }} aria-label={c.title ?? 'المواعيد'} role="group">
              {rows.map((m) => {
                const working = c.periods === null || isWorking(c.periods, weekday, m)
                const past = c.date < nowParts.date || (c.date === nowParts.date && m + SLOT_MINUTES <= nowParts.minute)
                const bookable = onSlot && c.doctorId && working && !past
                const line = m % 60 === 0 ? 'border-t border-[#c9d3df]' : 'border-t border-dashed border-[#e3e8ee]'
                return bookable ? (
                  <button
                    key={m}
                    type="button"
                    aria-label={`موعد جديد ${minuteLabel(m)}`}
                    onClick={() => onSlot(c, m)}
                    className={`group block w-full cursor-pointer text-center text-lg text-transparent hover:bg-brand-tint hover:text-brand-dark ${line}`}
                    style={{ height: ROW }}
                  >
                    +
                  </button>
                ) : (
                  <div key={m} className={line} style={{ height: ROW, ...(working ? {} : OFF_HOURS) }} />
                )
              })}

              {placed[ci]!.map((p) => {
                const a = p.item
                const top = (p.startMinute - from) * PX
                const h = Math.max((p.endMinute - p.startMinute) * PX, 22)
                const short = h < 40
                const width = 100 / p.lanes
                const done = a.status === 'COMPLETED'
                const cancelled = a.status === 'CANCELLED'
                const isNow = Date.parse(a.startsAt) <= nowMs && nowMs < Date.parse(a.endsAt) && !cancelled
                return (
                  <button
                    key={a.id}
                    type="button"
                    data-status={a.status}
                    onClick={() => onOpen(a)}
                    title={`${a.patient.fullName} · ${rangeLabel(p.startMinute, p.endMinute)} · ${STATUS_LABELS[a.status]}`}
                    className={`absolute z-10 flex cursor-pointer overflow-hidden rounded-lg border-s-4 px-2 text-start shadow-sm transition hover:z-20 hover:shadow-md ${short ? 'flex-row items-center gap-2' : 'flex-col justify-center gap-0.5'} ${cancelled ? 'opacity-60' : ''} ${isNow ? 'ring-2 ring-[#d92d20]/60' : ''} ${a.overdue ? 'outline-2 outline-[#f0cf8f] outline-dashed' : ''}`}
                    style={{ top: top + 2, height: h - 4, insetInlineStart: `calc(${p.lane * width}% + 3px)`, width: `calc(${width}% - 6px)`, background: STATUS_STYLE[a.status].bg, borderInlineStartColor: EDGE[a.status], color: STATUS_STYLE[a.status].fg }}
                  >
                    <span className={`truncate text-[14px] leading-tight font-bold ${cancelled ? 'line-through' : ''}`}>
                      {done && '✓ '}
                      {a.patient.medicalAlerts && <span className="text-[#c0262d]" aria-label="تنبيه طبي">⚠ </span>}
                      {a.patient.fullName}
                    </span>
                    <bdi dir="ltr" className="max-w-full self-start truncate text-[12px] leading-tight font-semibold opacity-85">
                      {rangeLabel(p.startMinute, p.endMinute)}
                    </bdi>
                    {showDoctor && !short && h >= 60 && <span className="truncate text-[11px] leading-tight opacity-80">{a.doctor.fullName}</span>}
                  </button>
                )
              })}

              {showNow(c) && <div className="pointer-events-none absolute inset-x-0 z-30 border-t-2 border-[#d92d20]" style={{ top: nowTop! }} aria-label="الآن" />}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** The colors of the blocks, under the grid. */
export function GridLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
      {(['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED'] as const).map((s) => (
        <span key={s} className="inline-flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm border-s-4" style={{ background: STATUS_STYLE[s].bg, borderInlineStartColor: EDGE[s] }} />
          {STATUS_LABELS[s]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-block size-3 rounded-sm" style={OFF_HOURS} />
        خارج الدوام
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-block h-0.5 w-4 bg-[#d92d20]" />
        الآن
      </span>
      <span>اضغط على موعد لفتحه، أو على وقت فارغ لحجز موعد.</span>
    </div>
  )
}
