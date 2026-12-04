import { describe, expect, it } from 'vitest'
import { emptyChequeForm } from './cheques.ts'
import { buildCreditUse, buildExpenseBody, buildExpensePayment, buildPaymentParts, buildReturnBody, paidOutTotal, returnSplit, splitFigures, isCurrent, monthsForTable, periodTitle, profitChange, shiftDate } from './expenses.ts'
import type { MonthRow } from './expenses.ts'

const form = { categoryId: 'c', supplierId: '', description: '', amount: '250', day: '2020-01-15', paid: 'full' as const, paidAmount: '', method: 'CASH' as const }

describe('shiftDate', () => {
  it('moves by day, week, month and year', () => {
    expect(shiftDate('2026-11-07', 'day', -1)).toBe('2026-11-06')
    expect(shiftDate('2026-11-07', 'week', 1)).toBe('2026-11-14')
    expect(shiftDate('2026-11-07', 'month', -1)).toBe('2026-10-07')
    expect(shiftDate('2026-01-15', 'month', -1)).toBe('2025-12-15')
    expect(shiftDate('2026-11-07', 'year', -1)).toBe('2025-11-07')
  })
  it('clamps to the end of a shorter month', () => {
    expect(shiftDate('2026-03-31', 'month', -1)).toBe('2026-02-28')
    expect(shiftDate('2024-02-29', 'year', 1)).toBe('2025-02-28')
  })
})

describe('periodTitle / isCurrent', () => {
  it('titles each period', () => {
    expect(periodTitle({ period: 'day', from: '2026-11-07', to: '2026-11-07' })).toBe('7 نوفمبر 2026')
    expect(periodTitle({ period: 'week', from: '2026-11-07', to: '2026-11-13' })).toBe('من 7 نوفمبر 2026 إلى 13 نوفمبر 2026')
    expect(periodTitle({ period: 'month', from: '2026-11-01', to: '2026-11-30' })).toBe('نوفمبر 2026')
    expect(periodTitle({ period: 'year', from: '2026-01-01', to: '2026-12-31' })).toBe('2026')
  })
  it('knows when the period contains today', () => {
    expect(isCurrent({ to: '2026-11-30' }, '2026-11-07')).toBe(true)
    expect(isCurrent({ to: '2026-10-31' }, '2026-11-07')).toBe(false)
  })
})

describe('buildExpenseBody', () => {
  it('paid in full omits paidAmount', () => {
    const r = buildExpenseBody(form)
    expect('body' in r && r.body).toMatchObject({ categoryId: 'c', amount: 25000, method: 'CASH' })
    expect('body' in r && 'paidAmount' in r.body).toBe(false)
  })
  it('on credit sends 0 and no method', () => {
    const r = buildExpenseBody({ ...form, paid: 'none', supplierId: 's' })
    expect('body' in r && r.body).toMatchObject({ paidAmount: 0, supplierId: 's' })
    expect('body' in r && 'method' in r.body).toBe(false)
  })
  it('partly paid needs a smaller paid amount', () => {
    const r = buildExpenseBody({ ...form, paid: 'part', paidAmount: '100' })
    expect('body' in r && r.body).toMatchObject({ paidAmount: 10000 })
    expect(buildExpenseBody({ ...form, paid: 'part', paidAmount: '250' })).toHaveProperty('error')
    expect(buildExpenseBody({ ...form, paid: 'part', paidAmount: '' })).toHaveProperty('error')
  })
  it('refuses missing category, bad amount, missing day', () => {
    expect(buildExpenseBody({ ...form, categoryId: '' })).toHaveProperty('error')
    expect(buildExpenseBody({ ...form, amount: 'abc' })).toHaveProperty('error')
    expect(buildExpenseBody({ ...form, amount: '0' })).toHaveProperty('error')
    expect(buildExpenseBody({ ...form, day: '' })).toHaveProperty('error')
  })
})

describe('buildExpensePayment', () => {
  const f = { amount: '50', method: 'CASH' as const, day: '2020-01-15', note: ' x ' }
  it('builds a payment', () => {
    const r = buildExpensePayment(f, 10000)
    expect('body' in r && r.body).toMatchObject({ amount: 5000, method: 'CASH', note: 'x' })
  })
  it('never above the remaining', () => {
    expect(buildExpensePayment({ ...f, amount: '101' }, 10000)).toHaveProperty('error')
    expect(buildExpensePayment({ ...f, amount: '' }, 10000)).toHaveProperty('error')
  })
})

const row = (month: string, income: number, expensesPaid = 0, salariesPaid = 0): MonthRow => ({ month, income, expensesPaid, salariesPaid, profit: income - expensesPaid - salariesPaid })

describe('monthsForTable', () => {
  it('newest first, skipping the empty months before the first activity', () => {
    const rows = [row('2026-08', 0), row('2026-09', 100), row('2026-10', 0), row('2026-11', 300, 50)]
    expect(monthsForTable(rows).map((r) => r.month)).toEqual(['2026-11', '2026-10', '2026-09'])
  })
  it('keeps the current month when nothing ever happened', () => {
    expect(monthsForTable([row('2026-10', 0), row('2026-11', 0)]).map((r) => r.month)).toEqual(['2026-11'])
  })
})

describe('profitChange', () => {
  const rows = [row('2026-09', 100), row('2026-10', 300, 50), row('2026-11', 0, 40)]
  it('compares with the month before', () => {
    expect(profitChange(rows, '2026-10')).toBe(150)
    expect(profitChange(rows, '2026-11')).toBe(-290)
  })
  it('nothing to compare with for the first month or an unknown one', () => {
    expect(profitChange(rows, '2026-09')).toBeNull()
    expect(profitChange(rows, '1999-01')).toBeNull()
  })
})

describe('buildPaymentParts (cash + cheques, change given back)', () => {
  const cheque = (amount: string, dueDate = '2030-01-01') => ({ ...emptyChequeForm(), amount, dueDate })
  const base = { cash: '', changeCash: '', changeCheque: null }

  it('splits 400 into 300 cash + a 100 cheque', () => {
    const r = buildPaymentParts({ ...base, mode: 'MIX', cash: '300', cheque: { kind: 'new', form: cheque('100') } }, 40_000)
    expect(r).toEqual({ parts: { cash: 30_000, cheques: [{ amount: 10_000, dueDate: '2030-01-01' }] }, applied: 40_000 })
  })
  it('an empty cheque amount means the rest after the cash', () => {
    const r = buildPaymentParts({ ...base, mode: 'MIX', cash: '٣٠٠', cheque: { kind: 'new', form: cheque('') } }, 40_000)
    expect(r).toMatchObject({ parts: { cash: 30_000, cheques: [{ amount: 10_000 }] }, applied: 40_000 })
  })
  it('a 500 cheque for 300 must record the 200 change; cash or an incoming cheque', () => {
    const over = buildPaymentParts({ ...base, mode: 'CHEQUE', cheque: { kind: 'new', form: cheque('500') } }, 30_000)
    expect('error' in over && over.error).toContain('₪200')
    expect(buildPaymentParts({ ...base, mode: 'CHEQUE', changeCash: '200', cheque: { kind: 'new', form: cheque('500') } }, 30_000)).toEqual({
      parts: { cheques: [{ amount: 50_000, dueDate: '2030-01-01' }], change: { cash: 20_000 } },
      applied: 30_000,
    })
    const byCheque = buildPaymentParts({ ...base, mode: 'CHEQUE', changeCheque: { ...cheque('200', '2030-02-01'), chequeNumber: '9' }, cheque: { kind: 'new', form: cheque('500') } }, 30_000)
    expect(byCheque).toMatchObject({ parts: { change: { cheque: { amount: 20_000, dueDate: '2030-02-01', chequeNumber: '9' } } }, applied: 30_000 })
  })
  it('patients cheques handed over, with change', () => {
    expect(buildPaymentParts({ ...base, mode: 'CHEQUE', changeCash: '50', cheque: { kind: 'existing', ids: ['a', 'b'], total: 35_000 } }, 30_000)).toEqual({
      parts: { handOverChequeIds: ['a', 'b'], change: { cash: 5_000 } },
      applied: 30_000,
    })
    expect(buildPaymentParts({ ...base, mode: 'CHEQUE', cheque: { kind: 'existing', ids: [], total: 0 } }, 30_000)).toEqual({ error: 'اختر شكاً واحداً على الأقل' })
  })
  it('refuses what makes no sense', () => {
    expect(buildPaymentParts({ ...base, mode: 'MIX', cash: '', cheque: { kind: 'new', form: cheque('100') } }, 40_000)).toHaveProperty('error')
    expect(buildPaymentParts({ ...base, mode: 'CHEQUE', cheque: { kind: 'new', form: cheque('100', '') } }, 40_000)).toHaveProperty('error')
    expect(buildPaymentParts({ ...base, mode: 'CHEQUE', changeCash: '100', cheque: { kind: 'new', form: cheque('100') } }, 40_000)).toHaveProperty('error')
    expect(buildPaymentParts({ ...base, mode: 'CHEQUE', changeCheque: cheque('50', ''), cheque: { kind: 'new', form: cheque('100') } }, 40_000)).toHaveProperty('error')
  })
  it('splitFigures shows what counts on the bill', () => {
    expect(splitFigures({ ...base, mode: 'MIX', cash: '100', changeCash: '50', cheque: { kind: 'new', form: cheque('500') } }, 40_000)).toEqual({ cash: 10_000, cheques: 50_000, change: 5_000, applied: 55_000, over: 15_000 })
  })
})

describe('returns to the supplier', () => {
  const bill = { amount: 100_000, returned: 0, remaining: 70_000, supplier: { id: 's', name: 'مورد' } }
  const form = { amount: '800', day: '2026-01-05', reason: 'كراسي ما عجبتنا', method: 'CASH' as const, cheque: emptyChequeForm() }

  it('the return comes off what is owed first; only the rest comes back', () => {
    expect(returnSplit(50_000, bill)).toEqual({ offDebt: 50_000, refund: 0, net: 100_000 })
    expect(returnSplit(80_000, bill)).toEqual({ offDebt: 70_000, refund: 10_000, net: 100_000 })
    expect(returnSplit(10_000, { amount: 10_000, returned: 0, remaining: 0 })).toEqual({ offDebt: 0, refund: 10_000, net: 10_000 })
  })

  it('sends how the money came back only when some comes back', () => {
    const r = buildReturnBody(form, bill)
    expect(r).toMatchObject({ refund: 10_000, body: { amount: 80_000, reason: 'كراسي ما عجبتنا', refund: { method: 'CASH' } } })
    const none = buildReturnBody({ ...form, amount: '500' }, bill)
    expect('body' in none && none.body.refund).toBeUndefined()
  })

  it('refuses more than the goods on the bill, no reason, or credit on a bill without a supplier', () => {
    expect(buildReturnBody({ ...form, amount: '1000.01' }, bill)).toHaveProperty('error')
    expect(buildReturnBody({ ...form, reason: ' ' }, bill)).toEqual({ error: 'اكتب سبب الإرجاع' })
    expect(buildReturnBody({ ...form, method: 'CREDIT' }, { ...bill, supplier: null })).toHaveProperty('error')
  })

  it('a supplier cheque defaults to the amount coming back, and must equal it', () => {
    const ok = buildReturnBody({ ...form, method: 'CHEQUE', cheque: { ...emptyChequeForm(), dueDate: '2026-02-01' } }, bill)
    expect(ok).toMatchObject({ body: { refund: { method: 'CHEQUE', cheque: { amount: 10_000, dueDate: '2026-02-01' } } } })
    expect(buildReturnBody({ ...form, method: 'CHEQUE', cheque: { ...emptyChequeForm(), amount: '50', dueDate: '2026-02-01' } }, bill)).toHaveProperty('error')
  })

  it('credit use is capped by what is owed and by the credit', () => {
    expect(buildCreditUse({ amount: '300', day: '2026-01-05' }, 50_000, 20_000)).toHaveProperty('error')
    expect(buildCreditUse({ amount: '600', day: '2026-01-05' }, 50_000, 90_000)).toHaveProperty('error')
    expect(buildCreditUse({ amount: '200', day: '2026-01-05' }, 50_000, 20_000)).toMatchObject({ body: { amount: 20_000 } })
  })

  it('money back counts negative in the paid-out total', () => {
    expect(paidOutTotal([{ kind: 'BILL', amount: 1000 }, { kind: 'REFUND', amount: 300 }])).toBe(700)
  })
})
