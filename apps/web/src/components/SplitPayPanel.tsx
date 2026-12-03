import { useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { Money } from './admin-ui.tsx'
import { ChequeFields, PhotoPicker } from './cheque-ui.tsx'
import { ChequePayPanel, emptyChequePay } from './ChequePayPanel.tsx'
import type { ChequePay } from './ChequePayPanel.tsx'
import { Alert, TextField } from './ui.tsx'
import { ApiError } from '../lib/api.ts'
import { emptyChequeForm, uploadChequeImage } from '../lib/cheques.ts'
import type { ChequeForm } from '../lib/cheques.ts'
import { splitFigures } from '../lib/expenses.ts'
import type { SavedExpense, SplitInput } from '../lib/expenses.ts'
import { XRAY_MAX_BYTES, prepareXray } from '../lib/xrays.ts'

/** Paying with a cheque (maybe plus cash), and the change the supplier gave back when the cheque was bigger than what was owed. */
export interface SplitPay {
  cash: string
  cheque: ChequePay
  changeCash: string
  /** The supplier gave the change back as a cheque (an incoming cheque). */
  changeByCheque: boolean
  changeCheque: ChequeForm
  changePhoto: File | null
}
export const emptySplitPay = (): SplitPay => ({ cash: '', cheque: emptyChequePay(), changeCash: '', changeByCheque: false, changeCheque: emptyChequeForm(), changePhoto: null })

export function splitInputOf(v: SplitPay, mode: 'CHEQUE' | 'MIX'): SplitInput {
  return {
    mode,
    cash: v.cash,
    cheque: v.cheque.mode === 'new' ? { kind: 'new', form: v.cheque.form } : { kind: 'existing', ids: v.cheque.selected, total: v.cheque.selectedTotal },
    changeCash: v.changeCash,
    changeCheque: v.changeByCheque ? v.changeCheque : null,
  }
}

/**
 * The cash part (when mixing), the cheque part, and, when the cheques are bigger than what is owed, what the supplier gave back.
 * Shows live how much will count on the bill. `remaining` = what is still owed (or the bill amount while creating it).
 */
export function SplitPayPanel({ mode, value, onChange, remaining, onError }: { mode: 'CHEQUE' | 'MIX'; value: SplitPay; onChange: Dispatch<SetStateAction<SplitPay>>; remaining: number; onError: (m: string | null) => void }) {
  const set = (patch: Partial<SplitPay>) => onChange((v) => ({ ...v, ...patch }))
  const setCheque: Dispatch<SetStateAction<ChequePay>> = (u) => onChange((v) => ({ ...v, cheque: typeof u === 'function' ? u(v.cheque) : u }))
  const setChange: Dispatch<SetStateAction<ChequeForm>> = (u) => onChange((v) => ({ ...v, changeCheque: typeof u === 'function' ? u(v.changeCheque) : u }))
  const known = remaining < Number.MAX_SAFE_INTEGER
  const f = splitFigures(splitInputOf(value, mode), known ? remaining : 0)
  const [showChange, setShowChange] = useState(false)
  const changeOpen = showChange || value.changeCash.trim() !== '' || value.changeByCheque || (known && f.over > 0)

  return (
    <div className="flex flex-col gap-3" data-testid="split-pay-panel">
      {mode === 'MIX' && (
        <TextField label="المبلغ النقدي (₪)" inputMode="decimal" dir="ltr" className="text-right" value={value.cash} onChange={(e) => set({ cash: e.target.value })} />
      )}
      <ChequePayPanel value={value.cheque} onChange={setCheque} remaining={remaining} onError={onError} />

      {!changeOpen ? (
        <button type="button" className="cursor-pointer self-start text-sm font-semibold text-brand underline" onClick={() => setShowChange(true)}>
          + الشك أكبر من المطلوب؟ سجّل الباقي الذي أرجعه التاجر
        </button>
      ) : (
        <div className="flex flex-col gap-3 rounded-xl border border-line p-3" data-testid="change-panel">
          <p className="text-sm font-semibold">الباقي الذي أرجعه التاجر (إذا كان الشك أكبر من المطلوب)</p>
          <TextField label="باقي نقدي (₪)" inputMode="decimal" dir="ltr" className="text-right" value={value.changeCash} onChange={(e) => set({ changeCash: e.target.value })} />
          <label className="flex cursor-pointer items-center gap-2 text-sm font-semibold">
            <input type="checkbox" className="size-5" checked={value.changeByCheque} onChange={(e) => set({ changeByCheque: e.target.checked })} />
            أرجع الباقي (أو جزءاً منه) بشك
          </label>
          {value.changeByCheque && (
            <>
              <p className="text-sm text-muted">يُحفظ «شكاً وارداً» من التاجر، مربوطاً بهذا المصروف، ويظهر في صفحة الشكات بانتظار الصرف. لا يُحسب دخلاً: هو باقي مصروف.</p>
              <ChequeFields f={value.changeCheque} setF={setChange} required />
              <PhotoPicker file={value.changePhoto} onChange={(changePhoto) => set({ changePhoto })} onError={onError} />
            </>
          )}
        </div>
      )}

      {known && (f.cheques > 0 || f.cash > 0) && (
        <div className="rounded-xl bg-page p-3 text-sm" data-testid="split-summary">
          <p>
            {f.cash > 0 && (
              <>
                نقداً <Money agorot={f.cash} /> +{' '}
              </>
            )}
            شك <Money agorot={f.cheques} />
            {f.change > 0 && (
              <>
                {' '}
                − باقي مُرجَع <Money agorot={f.change} />
              </>
            )}
            {' '}= يُحسب على الفاتورة <strong><Money agorot={f.applied} /></strong>
          </p>
          {f.over > 0 ? (
            <Alert tone="warning">
              المدفوع أكبر من المطلوب بـ <Money agorot={f.over} />. سجّل الباقي الذي أرجعه التاجر (نقداً أو شك).
            </Alert>
          ) : (
            <p className="text-muted">
              يبقى على الفاتورة بعدها: <Money agorot={remaining - f.applied} />
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** After saving: attach the photos of the cheque we wrote and of the change cheque. Returns an Arabic warning, or null. */
export async function uploadSplitPhotos(saved: SavedExpense, v: SplitPay): Promise<string | null> {
  const jobs: [string | null | undefined, File | null][] = [
    [v.cheque.mode === 'new' ? saved.issuedChequeIds?.[0] : null, v.cheque.mode === 'new' ? v.cheque.photo : null],
    [v.changeByCheque ? saved.changeChequeId : null, v.changeByCheque ? v.changePhoto : null],
  ]
  for (const [id, file] of jobs) {
    if (!id || !file) continue
    try {
      const image = await prepareXray(file)
      if (image.size > XRAY_MAX_BYTES) throw new ApiError(413, 'الصورة كبيرة، الحد الأقصى 5 ميجابايت')
      await uploadChequeImage(id, image)
    } catch (e) {
      return `حُفظت الدفعة لكن تعذّر رفع صورة الشك: ${e instanceof ApiError ? e.message : 'خطأ غير متوقع'}. افتح الشك من صفحة الشكات لإضافتها.`
    }
  }
  return null
}
