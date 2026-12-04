import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/auth.decorators.js';
import { parseBody } from '../auth/auth.dto.js';
import type { AuthUser } from '../auth/auth.types.js';
import { Roles } from '../auth/roles.decorator.js';
import {
  createCategorySchema,
  createExpenseSchema,
  createReturnSchema,
  createSupplierSchema,
  expensePaymentSchema,
  idSchema,
  listExpensesQuerySchema,
  monthsQuerySchema,
  splitPaymentSchema,
  summaryQuerySchema,
  updateCategorySchema,
  updateExpenseSchema,
  updateSupplierSchema,
  useCreditSchema,
  voidSchema,
} from './expenses.dto.js';
import { ExpenseReturnsService } from './expense-returns.service.js';
import { ExpensesService } from './expenses.service.js';

// Only the clinic owner sees or changes anything about expenses.
@Roles('OWNER')
@Controller()
export class ExpensesController {
  constructor(
    private readonly expenses: ExpensesService,
    private readonly returns: ExpenseReturnsService,
  ) {}

  // ---- categories
  @Get('expense-categories')
  categories() {
    return this.expenses.categories();
  }

  @Post('expense-categories')
  createCategory(@Body() body: unknown) {
    return this.expenses.createCategory(parseBody(createCategorySchema, body).name);
  }

  @Post('expense-categories/defaults')
  @HttpCode(200)
  defaults(@CurrentUser() user: AuthUser) {
    return this.expenses.addDefaultCategories(user.clinicId!);
  }

  @Patch('expense-categories/:id')
  updateCategory(@Param('id') id: string, @Body() body: unknown) {
    return this.expenses.updateCategory(parseBody(idSchema, id), parseBody(updateCategorySchema, body));
  }

  // ---- suppliers
  @Get('suppliers')
  suppliers(@CurrentUser() user: AuthUser) {
    return this.expenses.suppliers(user);
  }

  @Post('suppliers')
  createSupplier(@Body() body: unknown) {
    return this.expenses.createSupplier(parseBody(createSupplierSchema, body));
  }

  @Patch('suppliers/:id')
  updateSupplier(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.updateSupplier(user.clinicId!, parseBody(idSchema, id), parseBody(updateSupplierSchema, body));
  }

  // ---- bills
  @Get('expenses')
  list(@CurrentUser() user: AuthUser, @Query() q: unknown) {
    return this.expenses.list(user, parseBody(listExpensesQuerySchema, q));
  }

  @Get('expenses/summary')
  summary(@CurrentUser() user: AuthUser, @Query() q: unknown) {
    const query = parseBody(summaryQuerySchema, q);
    return this.expenses.summary(user, query.period, query.date);
  }

  @Get('expenses/paid-out')
  paidOut(@CurrentUser() user: AuthUser, @Query() q: unknown) {
    const query = parseBody(summaryQuerySchema, q);
    return this.expenses.paidOut(user, query.period, query.date);
  }

  @Get('expenses/months')
  months(@CurrentUser() user: AuthUser, @Query() q: unknown) {
    const query = parseBody(monthsQuerySchema, q);
    return this.expenses.months(user, query.year ? { year: query.year } : { count: query.count ?? 12 });
  }

  @Get('expenses/:id')
  get(@Param('id') id: string) {
    return this.expenses.get(parseBody(idSchema, id));
  }

  @Post('expenses')
  create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    return this.expenses.create(user, parseBody(createExpenseSchema, body));
  }

  @Patch('expenses/:id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.update(user, parseBody(idSchema, id), parseBody(updateExpenseSchema, body));
  }

  @Post('expenses/:id/void')
  @HttpCode(200)
  void(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.void(user, parseBody(idSchema, id), parseBody(voidSchema, body).reason);
  }

  @Post('expenses/:id/payments')
  addPayment(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.addPayment(user, parseBody(idSchema, id), parseBody(expensePaymentSchema, body));
  }

  /** Cash + cheques in one payment, with the change a supplier gave back when the cheques were bigger than the bill. */
  @Post('expenses/:id/split-payments')
  splitPayment(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.splitPayment(user, parseBody(idSchema, id), parseBody(splitPaymentSchema, body));
  }

  @Post('expense-payments/:id/void')
  @HttpCode(200)
  voidPayment(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.expenses.voidPayment(user, parseBody(idSchema, id), parseBody(voidSchema, body).reason);
  }

  // ---- returns to the supplier, and the credit they leave
  /** Goods given back: comes off what is owed; the part already paid comes back as cash, a cheque, or credit with the supplier. */
  @Post('expenses/:id/returns')
  createReturn(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.create(user, parseBody(idSchema, id), parseBody(createReturnSchema, body));
  }

  @Post('expense-returns/:id/void')
  @HttpCode(200)
  voidReturn(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.void(user, parseBody(idSchema, id), parseBody(voidSchema, body).reason);
  }

  @Post('expenses/:id/use-credit')
  useCredit(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.useCredit(user, parseBody(idSchema, id), parseBody(useCreditSchema, body));
  }

  @Post('supplier-credit-uses/:id/void')
  @HttpCode(200)
  voidCreditUse(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: unknown) {
    return this.returns.voidCreditUse(user, parseBody(idSchema, id), parseBody(voidSchema, body).reason);
  }
}
