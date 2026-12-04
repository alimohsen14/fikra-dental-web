import { describe, expect, it } from 'vitest'
import { buildChequeCreate, buildChequeUpdate, chequeQuery, chequeSource, emptyChequeForm, filterQuery, formOfCheque, missingOf, statusLabelOf } from './cheques.ts'
import type { ChequeRow } from './cheques.ts'

const form = (over: Partial<ReturnType<typeof emptyChequeForm>> = {}) => ({ ...emptyChequeForm(), ...over })

describe('buildChequeCreate', () => {
  it('sends only the boxes that were filled; amount in agorot', () => {
    expect(buildChequeCreate(form({ amount: '300', dueDate: '2026-12-01', chequeNumber: ' 1234 ', bankName: '' }), 100_000)).toEqual({ body: { amount: 30_000, dueDate: '2026-12-01', chequeNumber: '1234' } })
  })
  it('accepts a cheque without amount and date (photographed first)', () => {
    expect(buildChequeCreate(form(), 100_000)).toEqual({ body: {} })
    expect(buildChequeCreate(form({ drawerName: 'سامي' }), 100_000)).toEqual({ body: { drawerName: 'سامي' } })
  })
  it('takes Arabic digits in the amount', () => {
    expect(buildChequeCreate(form({ amount: '٣٠٠' }), 100_000)).toEqual({ body: { amount: 30_000 } })
  })
  it('rejects a bad amount, an amount above what is left, and a bad date', () => {
    expect('error' in buildChequeCreate(form({ amount: 'abc' }), 100_000)).toBe(true)
    expect('error' in buildChequeCreate(form({ amount: '0' }), 100_000)).toBe(true)
    expect('error' in buildChequeCreate(form({ amount: '2000' }), 100_000)).toBe(true) // 2000 shekels > 1000 left
    expect('error' in buildChequeCreate(form({ dueDate: '1/12/2026' }), 100_000)).toBe(true)
  })
  it('a due date in the past is allowed (an old cheque)', () => {
    expect(buildChequeCreate(form({ amount: '10', dueDate: '2020-01-01' }), 100_000)).toEqual({ body: { amount: 1_000, dueDate: '2020-01-01' } })
  })
})

describe('buildChequeUpdate', () => {
  it('an empty text box clears that detail; amount and day are only sent when given', () => {
    expect(buildChequeUpdate(form({ amount: '50', bankName: '' }), Number.MAX_SAFE_INTEGER)).toEqual({
      body: { amount: 5_000, chequeNumber: '', bankName: '', accountNumber: '', drawerName: '', drawerPhone: '', notes: '' },
    })
  })
})

const row = (over: Partial<ChequeRow> = {}): ChequeRow => ({
  id: '1', direction: 'INCOMING', status: 'PENDING', amount: 12_345, dueDate: '2026-12-01', chequeNumber: '9', bankName: null, accountNumber: null, drawerName: null, drawerPhone: null, notes: null,
  hasImage: false, patientId: 'p', treatmentId: 't', paymentId: 'x', forBill: false, bill: null, endorsedAt: null, cashedAt: null, returnedAt: null, returnReason: null, cancelReason: null, cancelledAt: null, createdAt: '2026-11-18T00:00:00Z', patient: null, treatment: null, incomplete: false, due: 'later', ...over,
})

describe('helpers', () => {
  it('the form is filled back from a cheque (agorot -> shekels)', () => {
    expect(formOfCheque(row())).toMatchObject({ amount: '123.45', dueDate: '2026-12-01', chequeNumber: '9', bankName: '' })
    expect(formOfCheque(row({ amount: null, dueDate: null }))).toMatchObject({ amount: '', dueDate: '' })
  })
  it('says what is missing on an incomplete cheque', () => {
    expect(missingOf({ amount: null, dueDate: null })).toBe('ينقصه: المبلغ وتاريخ الصرف')
    expect(missingOf({ amount: 5, dueDate: null })).toBe('ينقصه: تاريخ الصرف')
    expect(missingOf({ amount: 5, dueDate: '2026-01-01' })).toBe('')
  })
  it('filter tabs map to the API query', () => {
    expect(filterQuery('ALL')).toBe('')
    expect(filterQuery('PENDING')).toBe('status=PENDING')
    expect(filterQuery('INCOMPLETE')).toBe('incomplete=true')
  })
})

describe('chequeQuery', () => {
  it('joins the direction tab, the status tab and the search word', () => {
    expect(chequeQuery('ALL', 'ALL', '')).toBe('')
    expect(chequeQuery('OUTGOING', 'PENDING', '')).toBe('direction=OUTGOING&status=PENDING')
    expect(chequeQuery('INCOMING', 'ALL', ' سامي ')).toBe(`direction=INCOMING&q=${encodeURIComponent('سامي')}`)
  })
})

describe('statusLabelOf', () => {
  it('marks outgoing cheques as outgoing, and shows a handed-over incoming cheque as converted', () => {
    expect(statusLabelOf({ direction: 'OUTGOING', status: 'PENDING' })).toBe('صادر · لم يُصرف بعد')
    expect(statusLabelOf({ direction: 'INCOMING', status: 'ENDORSED' })).toBe('وارد · محوّل لصادر')
  })
})

describe('chequeSource', () => {
  const base = { direction: 'INCOMING' as const, status: 'PENDING' as const, isChange: false, isRefund: false, bill: null, patient: { id: 'p', fullName: 'سامي' }, treatment: { id: 't', description: null }, drawerName: null }
  const bill = { id: 'b', description: 'قفازات', category: 'مواد', supplier: { id: 's', name: 'شركة النور' } }
  it('a patient cheque names the patient and the treatment (its types when it has no description)', () => {
    expect(chequeSource({ ...base, origin: { treatment: { description: null, types: ['حشوة'], doctor: 'د', totalCost: 1, status: 'OPEN', startedAt: '' } } })).toBe('من المريض سامي دفعةً عن علاج «حشوة».')
  })
  it('a patient cheque handed on says which bill it paid', () => {
    expect(chequeSource({ ...base, status: 'ENDORSED', bill })).toBe('من المريض سامي دفعةً عن علاج «علاج»، ثم حوّلناه لدفع «مواد · قفازات» للمورّد شركة النور.')
  })
  it('outgoing, change and goods-return cheques name the bill and the supplier', () => {
    expect(chequeSource({ ...base, direction: 'OUTGOING', patient: null, treatment: null, bill })).toBe('شك كتبناه لدفع «مواد · قفازات» للمورّد شركة النور.')
    expect(chequeSource({ ...base, isChange: true, patient: null, treatment: null, bill })).toContain('باقي أعطانا إياه المورّد شركة النور')
    expect(chequeSource({ ...base, isRefund: true, patient: null, treatment: null, bill })).toBe('دفعه لنا المورّد شركة النور عن بضاعة أرجعناها من «مواد · قفازات».')
  })
  it('without the bill (not the owner) it still says what kind of cheque it is', () => {
    expect(chequeSource({ ...base, isRefund: true, patient: null, treatment: null, drawerName: 'أحمد' })).toBe('دفعه لنا أحمد عن بضاعة أرجعناها من مصروف.')
  })
})
