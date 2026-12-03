import { useEffect } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Money } from './admin-ui.tsx'
import { ChequeFields, PhotoPicker } from './cheque-ui.tsx'
import { Alert } from './ui.tsx'
import { emptyChequeForm, listCheques, listOutgoingDueOn } from '../lib/cheques.ts'
import type { ChequeForm, ChequeRow } from '../lib/cheques.ts'
import { useLoad } from '../lib/useLoad.ts'
import { DateText } from './admin-ui.tsx'

export interface ChequePay {
  /** `new`: a cheque we write now. `existing`: cheques patients gave us, handed over. */
  mode: 'new' | 'existing'
  form: ChequeForm
  photo: File | null
  selected: string[]
  /** The face value of the cheques selected in `existing` mode. */
  selectedTotal: number
}
export const emptyChequePay = (): ChequePay => ({ mode: 'new', form: emptyChequeForm(), photo: null, selected: [], selectedTotal: 0 })

/** Warns (never blocks) when another cheque we wrote falls due on the same day. */
function SameDayWarning({ day }: { day: string }) {
  const { data } = useLoad(() => (day ? listOutgoingDueOn(day) : Promise.resolve(null)), [day])
  const same = data?.items ?? []
  if (!day || same.length === 0) return null
  const total = same.reduce((t, c) => t + (c.amount ?? 0), 0)
  return (
    <Alert tone="warning">
      <span data-testid="same-day-warning">
        تنبيه: عندك {same.length} شك صادر بنفس تاريخ الصرف (<DateText value={day} />) مجموعها <Money agorot={total} />. تأكد أن الرصيد يكفي ذلك اليوم.
      </span>
    </Alert>
  )
}

/**
 * Paying a bill with a cheque: write a new one, or hand over cheques patients gave us that are still in hand
 * (one or several, together not more than what is left of the bill).
 */
export function ChequePayPanel({ value, onChange, remaining, onError }: { value: ChequePay; onChange: Dispatch<SetStateAction<ChequePay>>; remaining: number; onError: (m: string | null) => void }) {
  const inHand = useLoad(() => listCheques('direction=INCOMING&status=PENDING'), [])
  const usable = (inHand.data?.items ?? []).filter((c) => !c.incomplete && c.amount !== null)
  const picked = usable.filter((c) => value.selected.includes(c.id))
  const total = picked.reduce((t, c) => t + (c.amount ?? 0), 0)
  // forget a selection that is no longer available
  useEffect(() => {
    if (inHand.data)
      onChange((v) => {
        const selected = v.selected.filter((id) => usable.some((c) => c.id === id))
        return { ...v, selected, selectedTotal: totalOf(usable, selected) }
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inHand.data])
  const toggle = (c: ChequeRow) =>
    onChange((v) => {
      const selected = v.selected.includes(c.id) ? v.selected.filter((x) => x !== c.id) : [...v.selected, c.id]
      return { ...v, selected, selectedTotal: totalOf(usable, selected) }
    })
  const setForm: Dispatch<SetStateAction<ChequeForm>> = (u) => onChange((v) => ({ ...v, form: typeof u === 'function' ? u(v.form) : u }))

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line p-3" data-testid="cheque-pay-panel">
      <div role="tablist" aria-label="نوع الشك" className="flex flex-wrap gap-2">
        {(
          [
            ['new', 'أكتب شكاً جديداً'],
            ['existing', 'من الشكات الواردة (التي لم تُصرف)'],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={value.mode === m}
            onClick={() => {
              onChange((v) => ({ ...v, mode: m }))
              onError(null)
            }}
            className={`h-10 cursor-pointer rounded-full border px-4 text-sm font-semibold ${value.mode === m ? 'border-brand bg-brand text-on-brand' : 'border-line bg-white'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {value.mode === 'new' ? (
        <>
          <ChequeFields f={value.form} setF={setForm} required />
          <p className="-mt-1 text-sm text-muted">اكتب قيمة الشك الحقيقية حتى لو كانت أكبر من المطلوب، وسجّل تحت الباقي الذي أرجعه التاجر. إن تركت المبلغ فارغاً يُعتبر الشك بباقي المطلوب.</p>
          <SameDayWarning day={value.form.dueDate} />
          <PhotoPicker file={value.photo} onChange={(photo) => onChange((v) => ({ ...v, photo }))} onError={onError} />
        </>
      ) : (
        <>
          <p className="text-sm text-muted">اختر شكاً أو أكثر لتسديد المصروف. يُنقل الشك من «لم يُصرف» إلى «محوّل لصادر». المتبقي على المصروف: <Money agorot={remaining} />. إن كانت الشكات أكبر من المطلوب سجّل تحت الباقي الذي أرجعه التاجر.</p>
          {!inHand.data ? (
            <p className="text-sm text-muted">جاري التحميل...</p>
          ) : usable.length === 0 ? (
            <p className="text-sm text-muted">لا توجد شكات واردة مكتملة وبانتظار الصرف.</p>
          ) : (
            <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto" aria-label="الشكات الواردة">
              {usable.map((c) => (
                <li key={c.id}>
                  <label className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-3">
                    <span className="flex items-center gap-3">
                      <input type="checkbox" checked={value.selected.includes(c.id)} onChange={() => toggle(c)} className="size-5" aria-label={`شك ${c.patient?.fullName ?? ''}`} />
                      <span className="flex flex-col">
                        <span className="font-semibold">{c.patient?.fullName ?? 'مريض'}</span>
                        <span className="text-xs text-muted">
                          يُصرف {c.dueDate ? <DateText value={c.dueDate} /> : '-'}
                          {c.chequeNumber ? ` · رقم ${c.chequeNumber}` : ''}
                          {c.bankName ? ` · ${c.bankName}` : ''}
                        </span>
                      </span>
                    </span>
                    <strong>
                      <Money agorot={c.amount ?? 0} />
                    </strong>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm font-semibold" data-testid="picked-total">
            المختار: {picked.length} شك · <Money agorot={total} />
          </p>
        </>
      )}
    </div>
  )
}

const totalOf = (usable: ChequeRow[], ids: string[]) => usable.filter((c) => ids.includes(c.id)).reduce((t, c) => t + (c.amount ?? 0), 0)
