import { Fragment, useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthContext.tsx'
import { Loading } from '../components/admin-ui.tsx'
import { AppointmentDialog } from '../components/AppointmentDialog.tsx'
import { AppointmentCard, StatusBadge, StatusCards } from '../components/appointment-ui.tsx'
import { ClinicBanner } from '../components/clinic-ui.tsx'
import { DateField } from '../components/DateField.tsx'
import { DayGrid, GridLegend } from '../components/DayGrid.tsx'
import type { GridColumn } from '../components/DayGrid.tsx'
import { Icon } from '../components/icons.tsx'
import { Modal } from '../components/Modal.tsx'
import { SimulateIncoming } from '../components/SimulateIncoming.tsx'
import { Button } from '../components/ui.tsx'
import { dayTitle, addDays, dayRange, hoursText, isDate, localParts, timeLabel, todayDate, WEEKDAYS, weekdayOf, weekStart } from '../lib/schedule.ts'
import { filterDay, listAppointments, listDoctors, nextUp, stoppedDoctorsOf } from '../lib/appointments.ts'
import type { Appointment, DayFilter } from '../lib/appointments.ts'
import { useLoad } from '../lib/useLoad.ts'

type View = 'day' | 'week'
/** grid = the timetable (hours down the side), list = the cards with every detail and button. */
type Layout = 'grid' | 'list'

// Only which layout the user likes is remembered on this device; nothing private.
const LAYOUT_KEY = 'fikra.appointments.layout'
const savedLayout = (): Layout => {
  try {
    return localStorage.getItem(LAYOUT_KEY) === 'list' ? 'list' : 'grid'
  } catch {
    return 'grid'
  }
}

/** The current time, refreshed every minute (moves the red "now" line). */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}

function Toggle<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-full border border-line bg-white p-1">
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`h-8 cursor-pointer rounded-full px-4 text-sm font-semibold ${value === v ? 'bg-brand text-on-brand' : 'text-ink'}`}>
          {text}
        </button>
      ))}
    </div>
  )
}

export default function AppointmentsPage() {
  const { session } = useAuth()
  const isDoctor = session?.user.role === 'DOCTOR'
  const [date, setDate] = useState(todayDate())
  const [view, setView] = useState<View>('day')
  const [layout, setLayoutState] = useState<Layout>(savedLayout)
  const [doctorId, setDoctorId] = useState('')
  const [showCancelled, setShowCancelled] = useState(false)
  const [filter, setFilter] = useState<DayFilter>('ALL')
  const [dialog, setDialog] = useState<{ edit?: Appointment; doctorId?: string; date?: string; start?: number } | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const now = useNow()

  const setLayout = (l: Layout) => {
    setLayoutState(l)
    try {
      localStorage.setItem(LAYOUT_KEY, l)
    } catch {
      // private mode: just don't remember
    }
  }

  const doctors = useLoad(listDoctors, [])
  const first = view === 'week' ? weekStart(date) : date
  const range = dayRange(first, view === 'week' ? 7 : 1)
  const list = useLoad(() => listAppointments({ ...range, ...(doctorId ? { doctorId } : {}) }), [range.from, range.to, doctorId])

  const sorted = (list.data ?? []).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  const items = view === 'day' ? filterDay(sorted, filter) : sorted.filter((a) => showCancelled || a.status !== 'CANCELLED')
  const step = view === 'week' ? 7 : 1
  const days = view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(first, i)) : [date]
  // Whose working hours to show: the doctor himself, the chosen doctor, or every doctor.
  const shownDoctors = (doctors.data ?? []).filter((d) => (isDoctor ? d.userId === session?.user.id : doctorId ? d.id === doctorId : true))
  const today = localParts(now).date
  const opened = openId ? sorted.find((a) => a.id === openId) : undefined
  const changed = () => {
    setDialog(null)
    list.reload()
  }

  // ---- the timetable's columns: one per doctor for a day, one per day for a week
  const dayColumns = (): GridColumn[] => {
    const one = shownDoctors.length === 1
    // With every doctor shown, leave out the ones who neither work nor have appointments that day.
    const busy = shownDoctors.filter((d) => one || d.workingPeriods.some((p) => p.weekday === weekdayOf(date)) || items.some((a) => a.doctor.id === d.id))
    const columns: GridColumn[] = (busy.length > 0 ? busy : shownDoctors).map((d) => ({
      key: d.id,
      ...(one ? {} : { title: d.fullName }),
      date,
      periods: d.workingPeriods,
      doctorId: d.id,
      appointments: items.filter((a) => a.doctor.id === d.id),
      today: date === today,
    }))
    // A stopped doctor is not in the doctors list, but his appointments that were not moved yet must still show, so they can be moved.
    if (!isDoctor && !doctorId) {
      const active = new Set((doctors.data ?? []).map((d) => d.id))
      for (const d of stoppedDoctorsOf(items, active)) {
        columns.push({ key: d.id, title: `${d.fullName} (موقوف)`, date, periods: [], appointments: items.filter((a) => a.doctor.id === d.id), today: date === today })
      }
    }
    return columns
  }
  const weekColumns = (): GridColumn[] => {
    const one = shownDoctors.length === 1 ? shownDoctors[0]! : null
    return days.map((d) => ({
      key: d,
      title: `${WEEKDAYS[weekdayOf(d)]} ${Number(d.slice(8))}/${Number(d.slice(5, 7))}`,
      date: d,
      periods: one ? one.workingPeriods : null,
      ...(one ? { doctorId: one.id } : {}),
      appointments: items.filter((a) => localParts(a.startsAt).date === d),
      today: d === today,
    }))
  }
  const onSlot = (col: GridColumn, minute: number) => setDialog({ ...(col.doctorId ? { doctorId: col.doctorId } : {}), date: col.date, start: minute })

  // ---- the list's "now" marker (today only): the line goes before the first appointment that has not ended yet
  const next = view === 'day' && date === today ? nextUp(items, now.getTime()) : null
  const nowAt = view === 'day' && date === today ? items.findIndex((a) => Date.parse(a.endsAt) > now.getTime()) : -1

  return (
    <>
      <ClinicBanner
        title="المواعيد"
        subtitle={view === 'day' ? dayTitle(date) : `أسبوع يبدأ ${dayTitle(first)}`}
        action={
          doctors.data && (
            <button type="button" onClick={() => setDialog({})} className="inline-flex h-12 cursor-pointer items-center gap-2 rounded-xl bg-on-brand px-5 font-bold text-brand">
              <Icon name="plus" size={18} strokeWidth={2.4} />
              موعد جديد
            </button>
          )
        }
      />
      <SimulateIncoming />
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" aria-label="السابق" onClick={() => setDate(addDays(date, -step))}>
            →
          </Button>
          <DateField variant="compact" ariaLabel="اليوم" value={date} onChange={(v) => isDate(v) && setDate(v)} />
          <Button variant="secondary" size="sm" aria-label="التالي" onClick={() => setDate(addDays(date, step))}>
            ←
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setDate(todayDate())}>
            اليوم
          </Button>
        </div>
        <Toggle
          label="المدة"
          value={view}
          options={[
            ['day', 'يوم'],
            ['week', 'أسبوع'],
          ]}
          onChange={setView}
        />
        <Toggle
          label="طريقة العرض"
          value={layout}
          options={[
            ['grid', 'جدول الساعات'],
            ['list', 'قائمة'],
          ]}
          onChange={setLayout}
        />
        {!isDoctor && doctors.data && (
          <label className="flex flex-col gap-1 text-sm font-semibold">
            الدكتور
            <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)} className="h-10 rounded-[10px] border-[1.5px] border-[#b4c4d8] bg-white px-3 font-normal">
              <option value="">كل الأطباء</option>
              {doctors.data.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.fullName}
                </option>
              ))}
            </select>
          </label>
        )}
        {view === 'week' && (
          <label className="flex h-10 items-center gap-2 text-sm">
            <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} />
            إظهار الملغية
          </label>
        )}
      </div>

      {!list.data || !doctors.data ? (
        <Loading error={list.error ?? doctors.error} />
      ) : view === 'day' ? (
        <div className="flex flex-col gap-3">
          <div className="rounded-xl border border-line bg-white p-3 text-sm">
            <p className="mb-1 font-bold">{shownDoctors.length === 1 ? 'دوام الدكتور هذا اليوم' : 'دوام الأطباء هذا اليوم'}</p>
            {shownDoctors.map((d) => {
              const h = hoursText(d.workingPeriods, date)
              return (
                <p key={d.id} className="text-muted">
                  {shownDoctors.length > 1 && <span className="font-semibold text-ink">{d.fullName}: </span>}
                  {h ? <bdi dir="ltr">{h}</bdi> : 'إجازة (لا يوجد دوام)'}
                </p>
              )
            })}
          </div>
          <StatusCards list={sorted} value={filter} onChange={setFilter} />
          {layout === 'grid' ? (
            <>
              <DayGrid columns={dayColumns()} now={now} onOpen={(a) => setOpenId(a.id)} onSlot={onSlot} />
              <GridLegend />
            </>
          ) : (
            <>
              {items.map((a, i) => (
                <Fragment key={a.id}>
                  {i === nowAt && (
                    <div className="flex items-center gap-2 text-sm font-bold text-[#d92d20]" aria-label="الآن">
                      <span className="h-0.5 flex-1 bg-[#d92d20]" />
                      الآن <bdi dir="ltr">{timeLabel(now)}</bdi>
                      <span className="h-0.5 flex-1 bg-[#d92d20]" />
                    </div>
                  )}
                  {a.id === next?.id && <p className="-mb-2 text-sm font-bold text-brand-dark">الموعد التالي</p>}
                  <div className={a.id === next?.id ? 'rounded-[14px] ring-2 ring-brand' : ''}>
                    <AppointmentCard a={a} onChanged={list.reload} onEdit={(x) => setDialog({ edit: x })} showDoctor={shownDoctors.length !== 1} />
                  </div>
                </Fragment>
              ))}
              {items.length === 0 && <p className="text-[15px] text-muted">{filter === 'ALL' ? 'لا توجد مواعيد في هذا اليوم.' : 'لا توجد مواعيد بهذه الحالة في هذا اليوم.'}</p>}
            </>
          )}
        </div>
      ) : layout === 'grid' ? (
        <div className="flex flex-col gap-3">
          <DayGrid columns={weekColumns()} now={now} showDoctor={shownDoctors.length !== 1} onOpen={(a) => setOpenId(a.id)} {...(shownDoctors.length === 1 ? { onSlot } : {})} />
          <GridLegend />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {days.map((d) => {
            const mine = items.filter((a) => localParts(a.startsAt).date === d)
            const live = mine.filter((a) => a.status !== 'CANCELLED').length
            return (
              <section key={d} aria-label={dayTitle(d)} className={`flex flex-col gap-2 rounded-xl border bg-white p-3 ${d === today ? 'border-2 border-brand' : 'border-line'}`}>
                <button
                  type="button"
                  onClick={() => {
                    setDate(d)
                    setView('day')
                  }}
                  className="flex cursor-pointer items-center justify-between gap-2 text-start text-sm font-bold text-brand-dark"
                >
                  <span className="underline">{dayTitle(d)}</span>
                  {d === today && <span className="rounded-full bg-brand px-2 py-0.5 text-xs text-on-brand">اليوم</span>}
                  <span className="text-xs font-semibold text-muted">{live === 0 ? '' : `${live} مواعيد`}</span>
                </button>
                {shownDoctors.length === 1 && (
                  <p className="text-xs text-muted">
                    الدوام: {hoursText(shownDoctors[0]!.workingPeriods, d) ? <bdi dir="ltr">{hoursText(shownDoctors[0]!.workingPeriods, d)}</bdi> : 'إجازة'}
                  </p>
                )}
                {mine.map((a) => (
                  <button key={a.id} type="button" onClick={() => setOpenId(a.id)} className="flex cursor-pointer flex-col gap-1 rounded-lg bg-page p-2 text-start text-sm hover:bg-brand-tint">
                    <span className="flex items-center justify-between gap-2">
                      <bdi dir="ltr" className="font-bold">
                        {timeLabel(a.startsAt)}
                      </bdi>
                      <StatusBadge a={a} />
                    </span>
                    <span>{a.patient.fullName}</span>
                    {!doctorId && !isDoctor && <span className="text-xs text-muted">{a.doctor.fullName}</span>}
                  </button>
                ))}
                {mine.length === 0 && <p className="text-xs text-muted">لا توجد مواعيد</p>}
              </section>
            )
          })}
        </div>
      )}

      {opened && (
        <Modal title="الموعد" onClose={() => setOpenId(null)}>
          <AppointmentCard
            a={opened}
            showDate
            showDoctor={shownDoctors.length !== 1}
            onChanged={list.reload}
            onEdit={(x) => {
              setOpenId(null)
              setDialog({ edit: x })
            }}
          />
        </Modal>
      )}

      {dialog && doctors.data && (
        <AppointmentDialog
          doctors={doctors.data}
          {...(dialog.edit ? { edit: dialog.edit } : {})}
          initialDate={dialog.date ?? date}
          {...(dialog.doctorId || doctorId ? { initialDoctorId: dialog.doctorId ?? doctorId } : {})}
          {...(dialog.start !== undefined ? { initialStart: dialog.start } : {})}
          onClose={() => setDialog(null)}
          onSaved={changed}
        />
      )}
    </>
  )
}
