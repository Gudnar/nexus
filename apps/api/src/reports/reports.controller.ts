import { Controller, Get, Inject, Query } from "@nestjs/common";
import { CashflowQuery, SalesReportQuery, TopCustomersQuery } from "@erp/contracts";
import { Ctx, RequirePermission } from "../common/decorators";
import type { RequestContext } from "../common/request-context";
import { ZodPipe } from "../common/zod.pipe";
import { ReportsService } from "./reports.service";

/** Reportes financieros (reports.financial.read): ventas con utilidad bruta y flujo de caja. El alcance por sucursal lo valida el servicio. */
@Controller("api/v1/reports")
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly reports: ReportsService) {}

  @Get("sales") @RequirePermission("reports.financial.read")
  sales(@Ctx() ctx: RequestContext, @Query(new ZodPipe(SalesReportQuery)) q: SalesReportQuery) { return this.reports.sales(ctx, q); }
  @Get("top-customers") @RequirePermission("reports.financial.read")
  topCustomers(@Ctx() ctx: RequestContext, @Query(new ZodPipe(TopCustomersQuery)) q: TopCustomersQuery) { return this.reports.topCustomers(ctx, q); }
  @Get("cashflow") @RequirePermission("reports.financial.read")
  cashflow(@Ctx() ctx: RequestContext, @Query(new ZodPipe(CashflowQuery)) q: CashflowQuery) { return this.reports.cashflow(ctx, q); }
}
