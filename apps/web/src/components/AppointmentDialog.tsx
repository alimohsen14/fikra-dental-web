import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/AuthContext.tsx'
import { ApiError } from '../lib/api.ts'
import { createAppointment, listAppointments, updateAppointment } from '../lib/appointments.ts'
import type { Appointment, Doctor } from '../lib/appointments.ts'
import { bookSession } from '../lib/treatments.ts'
import { bookingProblem, dayRange, hoursText, instantAt, isDate, localParts, minuteLabel, timeLabel, todayDate } from '../lib/schedule.ts'
import { useLoad } from '../lib/useLoad.ts'
import { Modal } from './Modal.tsx'
import { PatientPicker } from './PatientPicker.tsx'
import type { PatientPick } from './PatientPicker.tsx'
import { Alert, Button, SelectField, TextAreaField, TextField } from './ui.tsx'

/** Book a new appointment, or move/change an existing one. Staff type any start time and pick the length; a time that clashes or is outside the doctor's hours is refused. */
/** `forSession`: the appointment is for one planned session of a treatment (the patient is fixed). */
export interface SessionBooking {
  treatmentId: string
  number: number
  patient: PatientPick
  doctorId: string
}

export function AppointmentDialog({ doctors, edit, forSession, initialDate, initialDoctorId, onClose, onSaved }: { doctors: Doctor[]; edit?: Appointment; forSession?: SessionBooking; initialDate?: string; initialDoctorId?: string; onClose: () => void; onSaved: () => void }) {
  const { session } = useAuth()
  const ownDoctor = doctors.find((d) => d.userId === session?.user.id)
  const lockedDoctor = session?.user.role === 'DOCTOR'
  const [patient, setPatient] = useState<PatientPick | null>(forSession ? forSession.patient : edit ? { id: edit.patient.id, fullName: edit.patient.fullName, phone: edit.patient.phone } : null)
  const [doctorId, setDoctorId] = useState(edit?.doctor.id ?? forSession?.doctorId ?? initialDoctorId ?? ownDoctor?.id ?? doctors.find((d) => d.workingPeriods.length > 0)?.id ?? doctors[0]?.id ?? '')
  const [date, setDate] = useState(edit ? localParts(edit.startsAt).date : (initialDate ?? todayDate()))
  const [duration, setDuration] = useState<number>(edit?.durationMinutes ?? 30)
  const [time, setTime] = useState<string>(edit ? minuteLabel(localParts(edit.startsAt).minute) : '') // "HH:MM"
  const [notes, setNotes] = useState(edit?.notes ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const doctor = doctors.find((d) => d.id === doctorId)
  const dateOk = isDate(date)
  const day = useLoad(() => (dateOk && doctorId ? listAppointments({ ...dayRange(date), doctorId }) : Promise.resolve([] as Appointment[])), [date, dateOk, doctorId])
  const start = /^\d{2}:\d{2}$/.test(time) ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null
  const periods = doctor?.workingPeriods ?? []
  const live = (day.data ?? []).filter((a) => (a.status === 'PENDING' || a.status === 'CONFIRMED') && a.id !== edit?.id).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  const problem = dateOk && doctor ? bookingProblem({ date, start, duration, periods, busy: day.data ?? [], ...(edit ? { ignoreId: edit.id } : {}) }) : null
  const noHours = doctor !== undefined && doctor.workingPeriods.length === 0

  async function submit() {
    if (!patient) return setError('اختر المريض')
    if (start === null) return setError('اكتب وقت الموعد')
    if (problem) return setError(problem)
    setBusy(true)
    setError(null)
    const startsAt = instantAt(date, start).toISOString()
    try {
      if (forSession) await bookSession(forSession.treatmentId, forSession.number, { doctorId, startsAt, durationMinutes: duration, ...(notes.trim() ? { notes: notes.trim() } : {}) })
      else if (edit) await updateAppointment(edit.id, { doctorId, startsAt, durationMinutes: duration, notes: notes.trim() || null })
      else await createAppointment({ patientId: patient.id, doctorId, startsAt, durationMinutes: duration, ...(notes.trim() ? { notes: notes.trim() } : {}) })
      onSaved()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'حدث خطأ غير متوقع، حاول مرة أخرى')
      setBusy(false)
      day.reload() // somebody may have taken the time meanwhile
    }
  }

  return (
    <Modal title={forSession ? `حجز الجلسة ${forSession.number}` : edit ? 'تعديل الموعد' : 'موعد جديد'} onClose={onClose}>
      {edit || forSession ? (
        <p className="text-[15px]">
          المريض: <strong>{forSession ? forSession.patient.fullName : edit?.patient.fullName}</strong>
        </p>
      ) : (
        <PatientPicker value={patient} onChange={setPatient} />
      )}
      <SelectField
        label="الدكتور"
        value={doctorId}
        disabled={lockedDoctor}
        onChange={(e) => setDoctorId(e.target.value)}
      >
        {doctors.map((d) => (
          <option key={d.id} value={d.id}>
            {d.fullName}
          </option>
        ))}
      </SelectField>
      <TextField
        label="اليوم"
        type="date"
        value={date}
        min={todayDate()}
        onChange={(e) => setDate(e.target.value)}
      />
      {!dateOk ? (
        <p className="text-sm text-muted">اختر يوماً صحيحاً.</p>
      ) : noHours ? (
        <Alert tone="warning">
          ليس لهذا الدكتور أوقات دوام، لذلك لا يمكن الحجز عنده.{' '}
          {session?.user.role === 'OWNER' ? <Link to="/hours" className="font-bold underline">حدد أوقات الدوام</Link> : 'اطلب من المالك تحديد أوقات الدوام.'}
        </Alert>
      ) : (
        <div className="rounded-xl border border-line bg-page p-3 text-sm">
          <p className="font-semibold">
            دوام الدكتور هذا اليوم:{' '}
            {hoursText(periods, date) ? <bdi dir="ltr">{hoursText(periods, date)}</bdi> : 'إجازة'}
          </p>
          {!day.data ? (
            <p className="mt-1 text-muted">جاري التحميل...</p>
          ) : live.length === 0 ? (
            <p className="mt-1 text-muted">لا توجد مواعيد محجوزة، اليوم فاضي.</p>
          ) : (
            <ul className="mt-1 space-y-0.5">
              {live.map((a) => (
                <li key={a.id} className="text-muted">
                  <bdi dir="ltr">
                    {timeLabel(a.startsAt)} – {timeLabel(a.endsAt)}
                  </bdi>{' '}
                  محجوز: {a.patient.fullName}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <TextField label="وقت الموعد" type="time" dir="ltr" className="text-right" value={time} onChange={(e) => setTime(e.target.value)} hint="اكتب الساعة والدقيقة، مثلاً 10:20" />
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-sm font-semibold">المدة</legend>
        <div className="flex flex-wrap items-center gap-2">
          {[15, 30, 45, 60, 90, 120].map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={duration === m}
              onClick={() => setDuration(m)}
              className={`h-11 cursor-pointer rounded-full border px-4 text-sm font-semibold ${duration === m ? 'border-brand bg-brand text-on-brand' : 'border-line bg-white'}`}
            >
              {m === 30 ? 'نصف ساعة' : m === 60 ? 'ساعة' : m === 90 ? 'ساعة ونصف' : m === 120 ? 'ساعتين' : `${m} دقيقة`}
            </button>
          ))}
          <label className="flex items-center gap-2 text-sm">
            أو اكتب:
            <input
              type="number"
              inputMode="numeric"
              min={5}
              max={480}
              dir="ltr"
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="h-11 w-24 rounded-xl border-[1.5px] border-[#b4c4d8] bg-white px-3 text-base outline-none focus:border-brand"
            />
            دقيقة
          </label>
        </div>
        {start !== null && Number.isInteger(duration) && duration >= 5 && (
          <p className="text-sm text-muted">
            من <bdi dir="ltr">{minuteLabel(start)}</bdi> إلى <bdi dir="ltr">{minuteLabel((start + duration) % 1440)}</bdi>
          </p>
        )}
      </fieldset>
      {problem && <Alert tone="warning">{problem}</Alert>}
      <TextAreaField label="ملاحظات (اختياري)" value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Button busy={busy} disabled={busy || problem !== null || start === null} onClick={submit}>
          {edit && !forSession ? 'حفظ التعديل' : 'حجز الموعد'}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          إلغاء
        </Button>
      </div>
    </Modal>
  )
}
