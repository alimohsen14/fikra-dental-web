import { Module } from '@nestjs/common';
import { ExpenseReturnsService } from './expense-returns.service.js';
import { ExpensesController } from './expenses.controller.js';
import { ExpensesService } from './expenses.service.js';

@Module({ controllers: [ExpensesController], providers: [ExpensesService, ExpenseReturnsService] })
export class ExpensesModule {}
