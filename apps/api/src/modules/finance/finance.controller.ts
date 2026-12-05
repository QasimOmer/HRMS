import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { FINANCE_CATEGORIES, PERMISSIONS as P, companyEntrySchema, financeQuerySchema, type CompanyEntryInput, type FinanceCategory, type FinanceQuery } from '@hrms/shared';
import { z } from 'zod';
import { currentUser } from '../../common/context';
import { Audit, RequireAny, RequireModule } from '../../common/decorators';
import { forbidden } from '../../common/errors';
import { zp } from '../../common/zod.pipe';
import { FinanceService } from './finance.service';

const categoryParam = zp(z.enum(FINANCE_CATEGORIES));

/**
 * Financial reports (part of Payroll). Company-wide figures need "View financial reports" (Company Admin, and by
 * default HR and Operations). Everyone can read their own statement; nobody else's without that permission.
 */
@RequireModule('PAYROLL')
@Controller('finance')
export class FinanceController {
  constructor(private readonly svc: FinanceService) {}

  @Get('summary')
  @RequireAny(P.FINANCE_READ)
  summary(@Query(zp(financeQuerySchema)) q: FinanceQuery) {
    return this.svc.summary(q);
  }

  /** Employee-level breakdown behind a card or department figure. */
  @Get('transactions/:category')
  @RequireAny(P.FINANCE_READ)
  transactions(@Param('category', categoryParam) category: FinanceCategory, @Query(zp(financeQuerySchema)) q: FinanceQuery) {
    return this.svc.transactions(category, q);
  }

  @Get('payroll')
  @RequireAny(P.FINANCE_READ)
  payroll(@Query(zp(financeQuerySchema)) q: FinanceQuery) {
    return this.svc.payroll(q);
  }

  @Get('employees/:id/statement')
  statement(@Param('id', ParseUUIDPipe) id: string, @Query(zp(financeQuerySchema)) q: FinanceQuery) {
    const u = currentUser();
    if (u.employeeId !== id && !u.permissions.has(P.FINANCE_READ)) throw forbidden('You can only see your own financial statement');
    return this.svc.statement(id, q);
  }

  /** The signed-in employee's own statement. */
  @Get('me/statement')
  mine(@Query(zp(financeQuerySchema)) q: FinanceQuery) {
    const id = currentUser().employeeId;
    if (!id) throw forbidden('Only employees have a financial statement');
    return this.svc.statement(id, q);
  }

  @Get('entries')
  @RequireAny(P.FINANCE_READ)
  entries(@Query(zp(financeQuerySchema)) q: FinanceQuery) {
    return this.svc.listEntries(q);
  }

  @Post('entries')
  @RequireAny(P.FINANCE_MANAGE)
  @Audit('finance.entry_added', 'company_entry')
  addEntry(@Body(zp(companyEntrySchema)) body: CompanyEntryInput) {
    return this.svc.addEntry(body);
  }

  @Delete('entries/:id')
  @RequireAny(P.FINANCE_MANAGE)
  @Audit('finance.entry_deleted', 'company_entry')
  removeEntry(@Param('id', ParseUUIDPipe) id: string) {
    return this.svc.removeEntry(id);
  }
}
