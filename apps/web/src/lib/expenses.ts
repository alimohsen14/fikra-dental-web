import { request } from './api.ts'
import { dateLabel, formatMoney, FUTURE_DAY_ERROR, isFutureDay, MONTH_AR, paidAtIso, parseShekels } from './format.ts'
import type { PaymentMethod } from './treatments.ts'
import { buildChequeCreate } from './cheques.ts'
import type { ChequeBody, ChequeForm } from './cheques.ts'

export type Period = 'day' | 'week' | 'month' | 'year'
export const PERIOD_LABELS: Record<Period, string> = { day: 'يوم', week: 'أسبوع', month: 'شهر', year: 'سنة' }

export interface Category {
  id: string
  name: string
  isActive: boolean
}
export interface Supplier {
  id: string
  name: string
  phone: string | null
  notes: string | null
  isActive: boolean
  owed: number
  /** What the supplier owes us back from returns, to use on their next bills. */
  credit: number
}
export interface SuppliersResult {
  suppliers: Supplier[]
  owedTotal: number
  owedUnassigned: number
}
export interface ExpensePaymentRow {
  id: string
  amount: number
  method: PaymentMethod
  paidAt: string
  note: string | null
  status: 'ACTIVE' | 'VOIDED'
  voidedAt: string | null
  voidReason: string | null
  /** The cheques behind a payment made by cheque (their full face value, which can be more than `amount` when change came back). */
  cheques?: ChequeChip[]
  /** Paid with cheques bigger than what was owed: the cash the supplier gave back... */
  changeCash?: number
  /** ...and the cheques the supplier gave back (incoming cheques). */
  changeCheques?: ChequeChip[]
}
export interface ChequeChip {
  id: string
  direction: 'INCOMING' | 'OUTGOING'
  status: 'PENDING' | 'CASHED' | 'RETURNED' | 'ENDORSED' | 'CANCELLED'
  amount?: number | null
  dueDate: string | null
  chequeNumber: string | null
}
export interface Expense {
  id: string
  categoryId: string
  supplierId: string | null
  description: string | null
  amount: number
  incurredAt: string
  status: 'ACTIVE' | 'VOIDED'
  voidReason: string | null
  category: { id: string; name: string }
  supplier: { id: string; name: string } | null
  payments: ExpensePaymentRow[]
  returns: ExpenseReturnRow[]
  creditUses: CreditUseRow[]
  paid: number
  /** Value of goods given back to the supplier. */
  returned: number
  /** The part of the returns we had paid for and got back (cash, cheque or credit). */
  refunded: number
  /** Our credit with the supplier used on this bill. */
  creditUsed: number
  remaining: number
}
export type RefundMethod = 'CASH' | 'CHEQUE' | 'CREDIT'
export const REFUND_LABELS: Record<RefundMethod, string> = { CASH: 'رجعت نقداً', CHEQUE: 'رجعت بشك من المورد', CREDIT: 'رصيد لنا عند المورد' }
/** Goods given back to the supplier. */
export interface ExpenseReturnRow {
  id: string
  amount: number
  refundAmount: number
  refundMethod: RefundMethod | null
  returnedAt: string
  reason: string
  status: 'ACTIVE' | 'VOIDED'
  voidReason: string | null
  cheques: ChequeChip[]
}
export interface CreditUseRow {
  id: string
  amount: number
  usedAt: string
  status: 'ACTIVE' | 'VOIDED'
  voidReason: string | null
}
export interface Summary {
  period: Period
  from: string
  to: string
  income: number
  incomeCount: number
  /** How much of the income / of the paid expenses moved by cheque. */
  incomeByCheque: number
  expensesByCheque: number
  expensesPaid: number
  expensesIncurred: number
  /** Money suppliers gave back for returned goods (already taken off expensesPaid). */
  refunds: number
  /** Value of goods given back in the period (already taken off expensesIncurred). */
  returned: number
  profit: number
  byCategory: { categoryId: string; name: string; incurred: number; paid: number }[]
  owedNow: number
}

export interface MonthRow {
  month: string
  income: number
  expensesPaid: number
  salariesPaid: number
  profit: number
}
/** January to December of one year, oldest first (months that have not come yet are all zero). */
export const listYearMonths = (year: number) => request<MonthRow[]>(`/expenses/months?year=${year}`)

/** Newest first, so the current month is on top; months with nothing at all before the first activity are dropped. */
export function monthsForTable(rows: MonthRow[]): MonthRow[] {
  const first = rows.findIndex((r) => r.income !== 0 || r.expensesPaid !== 0 || r.salariesPaid !== 0)
  return first === -1 ? rows.slice(-1) : rows.slice(first).reverse()
}

/** How much the profit moved compared with the month before it; null for the first month shown. */
export function profitChange(oldestFirst: MonthRow[], month: string): number | null {
  const i = oldestFirst.findIndex((r) => r.month === month)
  const here = oldestFirst[i]
  const before = oldestFirst[i - 1]
  return i <= 0 || !here || !before ? null : here.profit - before.profit
}

export const listCategories = () => request<Category[]>('/expense-categories')
export const createCategory = (name: string) => request<Category>('/expense-categories', { method: 'POST', body: { name } })
export const addDefaultCategories = () => request<Category[]>('/expense-categories/defaults', { method: 'POST', body: {} })
export const listSuppliers = () => request<SuppliersResult>('/suppliers')
export const createSupplier = (body: { name: string; phone?: string }) => request<Supplier>('/suppliers', { method: 'POST', body })
export const listExpenses = (q: { from?: string; to?: string; supplierId?: string; unpaid?: boolean }) => {
  const p = new URLSearchParams()
  if (q.from) p.set('from', q.from)
  if (q.to) p.set('to', q.to)
  if (q.supplierId) p.set('supplierId', q.supplierId)
  if (q.unpaid) p.set('unpaid', '1')
  return request<Expense[]>(`/expenses?${p.toString()}`)
}
/** One payment that left the clinic: a bill payment, a salary or an advance; or money a supplier gave back for returned goods (REFUND). */
export interface PaidOutRow {
  id: string
  kind: 'BILL' | 'SALARY' | 'ADVANCE' | 'REFUND'
  title: string
  subtitle: string | null
  amount: number
  method: PaymentMethod
  paidAt: string
  note: string | null
}
export const listPaidOut = (period: Period, date: string) => request<PaidOutRow[]>(`/expenses/paid-out?period=${period}&date=${date}`)
export const getSummary = (period: Period, date: string) => request<Summary>(`/expenses/summary?period=${period}&date=${date}`)
export const createExpense = (body: unknown) => request<SavedExpense>('/expenses', { method: 'POST', body })
export const payExpense = (id: string, body: unknown) => request<Expense>(`/expenses/${id}/payments`, { method: 'POST', body })
/** Saved bill plus the ids of the cheques written / received in the same request (to attach their photos). */
export type SavedExpense = Expense & { issuedChequeIds?: string[]; changeChequeId?: string | null }
export const payExpenseInParts = (id: string, body: unknown) => request<SavedExpense>(`/expenses/${id}/split-payments`, { method: 'POST', body })
export const voidExpense = (id: string, reason: string) => request<Expense>(`/expenses/${id}/void`, { method: 'POST', body: { reason } })
export const returnGoods = (id: string, body: unknown) => request<Expense & { refundChequeId: string | null }>(`/expenses/${id}/returns`, { method: 'POST', body })
export const voidReturn = (id: string, reason: string) => request<Expense>(`/expense-returns/${id}/void`, { method: 'POST', body: { reason } })
export const spendSupplierCredit = (id: string, body: { amount: number; usedAt: string }) => request<Expense>(`/expenses/${id}/use-credit`, { method: 'POST', body })
export const voidCreditUse = (id: string, reason: string) => request<Expense>(`/supplier-credit-uses/${id}/void`, { method: 'POST', body: { reason } })
export const voidExpensePayment = (id: string, reason: string) => request<Expense>(`/expense-payments/${id}/void`, { method: 'POST', body: { reason } })

// ---------------------------------------------------------------- pure helpers
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
const parse = (s: string) => new Date(`${s}T00:00:00Z`)

/** Move a day forward/back by one period ("2026-11-07", 'month', -1 -> "2026-10-07"; short months clamp to their last day). */
export function shiftDate(date: string, period: Period, steps: number): string {
  const d = parse(date)
  if (period === 'day') d.setUTCDate(d.getUTCDate() + steps)
  else if (period === 'week') d.setUTCDate(d.getUTCDate() + 7 * steps)
  else {
    const day = d.getUTCDate()
    d.setUTCDate(1)
    d.setUTCMonth(d.getUTCMonth() + (period === 'month' ? steps : 12 * steps))
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
    d.setUTCDate(Math.min(day, last))
  }
  return iso(d)
}

/** The heading of the period the summary covers. */
export function periodTitle(s: { period: Period; from: string; to: string }): string {
  if (s.period === 'day') return dateLabel(s.from)
  if (s.period === 'week') return `من ${dateLabel(s.from)} إلى ${dateLabel(s.to)}`
  const d = parse(s.from)
  return s.period === 'month' ? `${MONTH_AR[d.getUTCMonth()]} ${d.getUTCFullYear()}` : String(d.getUTCFullYear())
}

/** True when moving forward would go past today (we do not browse the future). */
export const isCurrent = (s: { to: string }, today: string): boolean => s.to >= today

type ExpenseForm = { categoryId: string; supplierId: string; description: string; amount: string; day: string; paid: 'full' | 'none' | 'part'; paidAmount: string; method: PaymentMethod }

export function buildExpenseBody(f: ExpenseForm): { error: string } | { body: Record<string, unknown> } {
  if (!f.categoryId) return { error: 'اختر نوع المصروف' }
  const amount = parseShekels(f.amount)
  if (amount === null || amount < 1) return { error: 'اكتب المبلغ كرقم، مثال: 250' }
  if (!f.day) return { error: 'اختر التاريخ' }
  let paidAmount: number | undefined
  if (f.paid === 'none') paidAmount = 0
  if (f.paid === 'part') {
    const p = parseShekels(f.paidAmount)
    if (p === null || p < 1) return { error: 'اكتب المبلغ المدفوع كرقم' }
    if (p >= amount) return { error: 'يجب أن يكون المدفوع أقل من المبلغ الكامل (أو اختر «مدفوع كامل»)' }
    paidAmount = p
  }
  if (f.paid !== 'none' && !f.method) return { error: 'اختر طريقة الدفع' }
  if (isFutureDay(f.day)) return { error: FUTURE_DAY_ERROR }
  return {
    body: {
      categoryId: f.categoryId,
      ...(f.supplierId ? { supplierId: f.supplierId } : {}),
      ...(f.description.trim() ? { description: f.description.trim() } : {}),
      amount,
      incurredAt: paidAtIso(f.day),
      ...(paidAmount !== undefined ? { paidAmount } : {}),
      ...(f.paid !== 'none' ? { method: f.method } : {}),
    },
  }
}

export function buildExpensePayment(
  f: { amount: string; method: PaymentMethod; day: string; note: string },
  remaining: number,
): { error: string } | { body: { amount: number; method: PaymentMethod; paidAt: string; note?: string } } {
  const amount = parseShekels(f.amount)
  if (amount === null || amount < 1) return { error: 'اكتب مبلغ الدفعة كرقم، مثال: 300' }
  if (amount > remaining) return { error: `المبلغ أكبر من المتبقي (${formatMoney(remaining)})` }
  if (!f.day) return { error: 'اختر تاريخ الدفعة' }
  if (isFutureDay(f.day)) return { error: FUTURE_DAY_ERROR }
  return { body: { amount, method: f.method, paidAt: paidAtIso(f.day), ...(f.note.trim() ? { note: f.note.trim() } : {}) } }
}

// ---------------------------------------------------------------- paying in parts (cash + cheques, with change given back)
/** How a bill is paid: cash only, cheques only, or both in one payment. */
export type PayMode = 'CASH' | 'CHEQUE' | 'MIX'
export const PAY_MODE_LABELS: Record<PayMode, string> = { CASH: 'نقداً', CHEQUE: 'شك', MIX: 'نقداً + شك (تقسيم المبلغ)' }

export interface PaymentParts {
  cash?: number
  cheques?: (ChequeBody & { amount: number; dueDate: string })[]
  handOverChequeIds?: string[]
  change?: { cash?: number; cheque?: ChequeBody & { amount: number; dueDate: string } }
}

export interface SplitInput {
  mode: 'CHEQUE' | 'MIX'
  /** Cash part (MIX only). */
  cash: string
  /** A cheque we write now, or patients' cheques handed over (ids + their total). */
  cheque: { kind: 'new'; form: ChequeForm } | { kind: 'existing'; ids: string[]; total: number }
  /** What the supplier gave back when the cheques were bigger than what was owed. */
  changeCash: string
  changeCheque: ChequeForm | null
}

/** Live figures for the form: the cheques' face value, the change, and what will count on the bill. */
export function splitFigures(i: SplitInput, remaining: number): { cash: number; cheques: number; change: number; applied: number; over: number } {
  const n = (s: string) => (s.trim() === '' ? 0 : (parseShekels(s) ?? 0))
  const cash = i.mode === 'MIX' ? n(i.cash) : 0
  const written = i.cheque.kind === 'new' ? (i.cheque.form.amount.trim() === '' ? Math.max(0, remaining - cash) : n(i.cheque.form.amount)) : i.cheque.total
  const change = n(i.changeCash) + (i.changeCheque ? n(i.changeCheque.amount) : 0)
  const applied = cash + written - change
  return { cash, cheques: written, change, applied, over: Math.max(0, applied - remaining) }
}

const fullCheque = (f: ChequeForm, what: string): { error: string } | { body: ChequeBody & { amount: number; dueDate: string } } => {
  const r = buildChequeCreate(f, Number.MAX_SAFE_INTEGER)
  if ('error' in r) return { error: `${what}: ${r.error}` }
  if (!r.body.amount) return { error: `اكتب مبلغ ${what}` }
  if (!r.body.dueDate) return { error: `اكتب تاريخ صرف ${what}` }
  return { body: { ...r.body, amount: r.body.amount, dueDate: r.body.dueDate } }
}

/**
 * Checks a payment split between cash and cheques and builds what the server takes. `remaining` = what is still owed.
 * An empty amount on a new cheque means "the rest" (what is owed minus the cash part). When the cheques are bigger than what is owed,
 * the change the supplier gave back (cash and/or a cheque) must be recorded, so only what is really owed counts on the bill.
 */
export function buildPaymentParts(i: SplitInput, remaining: number): { error: string } | { parts: PaymentParts; applied: number } {
  const parts: PaymentParts = {}
  if (i.mode === 'MIX') {
    const cash = parseShekels(i.cash)
    if (cash === null || cash < 1) return { error: 'اكتب المبلغ النقدي كرقم، مثال: 300' }
    parts.cash = cash
  }
  const f = splitFigures(i, remaining)
  if (i.cheque.kind === 'new') {
    const form = i.cheque.form.amount.trim() === '' ? { ...i.cheque.form, amount: f.cheques > 0 ? String(f.cheques / 100) : '' } : i.cheque.form
    const c = fullCheque(form, 'الشك')
    if ('error' in c) return c
    parts.cheques = [c.body]
  } else {
    if (i.cheque.ids.length === 0) return { error: 'اختر شكاً واحداً على الأقل' }
    parts.handOverChequeIds = i.cheque.ids
  }
  const change: NonNullable<PaymentParts['change']> = {}
  if (i.changeCash.trim() !== '') {
    const c = parseShekels(i.changeCash)
    if (c === null || c < 1) return { error: 'اكتب الباقي النقدي الذي أرجعه التاجر كرقم' }
    change.cash = c
  }
  if (i.changeCheque) {
    const c = fullCheque(i.changeCheque, 'شك الباقي')
    if ('error' in c) return c
    change.cheque = c.body
  }
  if (change.cash !== undefined || change.cheque) parts.change = change
  if (f.change > 0 && f.change >= f.cheques) return { error: 'الباقي الذي أرجعه التاجر يجب أن يكون أقل من قيمة الشك' }
  if (f.applied < 1) return { error: 'لا يوجد مبلغ مدفوع' }
  if (f.over > 0) return { error: `المدفوع أكبر من المطلوب بـ ${formatMoney(f.over)}. سجّل الباقي الذي أرجعه التاجر (نقداً أو شك وارد).` }
  return { parts, applied: f.applied }
}

// ---------------------------------------------------------------- returns to the supplier
/** Total of the payments (money that left) in a list: a REFUND row is money that came back, so it counts negative. */
export const paidOutTotal = (rows: Pick<PaidOutRow, 'kind' | 'amount'>[]): number => rows.reduce((t, r) => t + (r.kind === 'REFUND' ? -r.amount : r.amount), 0)

/**
 * How a return splits: its value first comes off what is still owed on the bill (`offDebt`); the rest we had already paid for, so the
 * supplier gives it back (`refund`). `net` = the value of goods still on the bill (the most that can be returned).
 */
export function returnSplit(amount: number, bill: Pick<Expense, 'amount' | 'returned' | 'remaining'>): { offDebt: number; refund: number; net: number } {
  const net = bill.amount - bill.returned
  const offDebt = Math.min(amount, bill.remaining)
  return { offDebt, refund: Math.max(0, amount - offDebt), net }
}

export interface ReturnForm {
  amount: string
  day: string
  reason: string
  method: RefundMethod
  cheque: ChequeForm
}

export function buildReturnBody(f: ReturnForm, bill: Pick<Expense, 'amount' | 'returned' | 'remaining' | 'supplier'>): { error: string } | { body: Record<string, unknown>; refund: number } {
  const amount = parseShekels(f.amount)
  if (amount === null || amount < 1) return { error: 'اكتب قيمة البضاعة المرجعة كرقم، مثال: 500' }
  const { refund, net } = returnSplit(amount, bill)
  if (amount > net) return { error: `المرتجع أكبر من قيمة البضاعة على الفاتورة (${formatMoney(net)})` }
  if (!f.day) return { error: 'اختر تاريخ الإرجاع' }
  if (isFutureDay(f.day)) return { error: FUTURE_DAY_ERROR }
  if (f.reason.trim().length < 2) return { error: 'اكتب سبب الإرجاع' }
  const body: Record<string, unknown> = { amount, returnedAt: paidAtIso(f.day), reason: f.reason.trim() }
  if (refund > 0) {
    if ((f.method === 'CHEQUE' || f.method === 'CREDIT') && !bill.supplier) return { error: 'هذه الفاتورة بلا جهة: الشك أو الرصيد يحتاج مورداً. اختر «رجعت نقداً»' }
    if (f.method === 'CHEQUE') {
      const c = fullCheque({ ...f.cheque, amount: f.cheque.amount.trim() === '' ? String(refund / 100) : f.cheque.amount }, 'شك المورد')
      if ('error' in c) return c
      if (c.body.amount !== refund) return { error: `مبلغ شك المورد يجب أن يساوي المبلغ الراجع (${formatMoney(refund)})` }
      body.refund = { method: 'CHEQUE', cheque: c.body }
    } else body.refund = { method: f.method }
  }
  return { body, refund }
}

/** Using our credit with the supplier on a bill: not more than what is owed, nor than the credit. */
export function buildCreditUse(f: { amount: string; day: string }, remaining: number, credit: number): { error: string } | { body: { amount: number; usedAt: string } } {
  const amount = parseShekels(f.amount)
  if (amount === null || amount < 1) return { error: 'اكتب المبلغ كرقم' }
  if (amount > remaining) return { error: `المبلغ أكبر من المتبقي (${formatMoney(remaining)})` }
  if (amount > credit) return { error: `رصيدك عند المورد ${formatMoney(credit)} فقط` }
  if (!f.day) return { error: 'اختر التاريخ' }
  if (isFutureDay(f.day)) return { error: FUTURE_DAY_ERROR }
  return { body: { amount, usedAt: paidAtIso(f.day) } }
}
