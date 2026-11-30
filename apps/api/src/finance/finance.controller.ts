import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { FinanceCategoryInput, FinanceCategoryPatch, FinanceEntryInput, FinanceEntryQuery, FinanceEntryReverseInput, FinancePostInput, PaymentLedgerQuery, CapitalPurchaseInput, FundReverseInput, FundUseQuery, WithdrawalInput, MonthCloseInput, MonthReopenInput, MonthResultsQuery, SupplierPaymentInput } from "@erp/contracts";
import { Ctx, RequirePermission } from "../common/decorators";
import type { RequestContext } from "../common/request-context";
import { ZodPipe } from "../common/zod.pipe";
import { FinanceEntriesService } from "./entries.service";
import { FinanceFundService } from "./fund.service";
import { PaymentsLedgerService } from "./payments.service";
import { FinanceResultsService } from "./results.service";
import { FinanceService } from "./finance.service";

const uuid = new ParseUUIDPipe();

/** Cuentas por cobrar (sales.read), por pagar (purchases.read) y pagos a proveedores (purchases.pay). El alcance por sucursal lo valida el servicio. */
@Controller("api/v1/finance")
export class FinanceController {
  constructor(
    @Inject(FinanceService) private readonly finance: FinanceService,
    @Inject(FinanceEntriesService) private readonly entries: FinanceEntriesService,
    @Inject(FinanceResultsService) private readonly results: FinanceResultsService,
    @Inject(FinanceFundService) private readonly fund: FinanceFundService,
    @Inject(PaymentsLedgerService) private readonly ledger: PaymentsLedgerService,
  ) {}

  @Get("receivables") @RequirePermission("sales.read")
  receivables(@Ctx() ctx: RequestContext) { return this.finance.receivables(ctx); }
  @Get("receivables/customers/:id") @RequirePermission("sales.read")
  receivableDetail(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string) { return this.finance.receivableDetail(ctx, id); }

  @Get("payables") @RequirePermission("purchases.read")
  payables(@Ctx() ctx: RequestContext) { return this.finance.payables(ctx); }
  @Get("payables/suppliers/:id") @RequirePermission("purchases.read")
  payableDetail(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string) { return this.finance.payableDetail(ctx, id); }

  @Get("supplier-payments") @RequirePermission("purchases.read")
  payments(@Ctx() ctx: RequestContext, @Query("supplierId", new ParseUUIDPipe({ optional: true })) supplierId?: string) { return this.finance.listPayments(ctx, supplierId); }
  // Ingresos y gastos operativos
  @Get("categories") @RequirePermission("finance.entries.read")
  categories(@Ctx() ctx: RequestContext) { return this.entries.categories(ctx); }
  @Post("categories") @RequirePermission("finance.categories.manage")
  createCategory(@Ctx() ctx: RequestContext, @Body(new ZodPipe(FinanceCategoryInput)) b: FinanceCategoryInput) { return this.entries.createCategory(ctx, b); }
  @Patch("categories/:id") @RequirePermission("finance.categories.manage")
  updateCategory(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string, @Body(new ZodPipe(FinanceCategoryPatch)) b: FinanceCategoryPatch) { return this.entries.updateCategory(ctx, id, b); }
  @Get("entries") @RequirePermission("finance.entries.read")
  listEntries(@Ctx() ctx: RequestContext, @Query(new ZodPipe(FinanceEntryQuery)) q: FinanceEntryQuery) { return this.entries.list(ctx, q); }
  @Get("entries/:id") @RequirePermission("finance.entries.read")
  getEntry(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string) { return this.entries.get(ctx, id); }
  @Post("entries") @RequirePermission("finance.entries.create")
  createEntry(@Ctx() ctx: RequestContext, @Body(new ZodPipe(FinanceEntryInput)) b: FinanceEntryInput) { return this.entries.create(ctx, b); }
  @Post("entries/:id/post") @HttpCode(200) @RequirePermission("finance.entries.create")
  postEntry(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string, @Body(new ZodPipe(FinancePostInput)) b: FinancePostInput) { return this.entries.post(ctx, id, b); }
  @Post("entries/:id/cancel") @HttpCode(200) @RequirePermission("finance.entries.create")
  cancelEntry(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string) { return this.entries.cancel(ctx, id); }
  @Post("entries/:id/reverse") @HttpCode(200) @RequirePermission("finance.entries.reverse")
  reverseEntry(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string, @Body(new ZodPipe(FinanceEntryReverseInput)) b: FinanceEntryReverseInput) { return this.entries.reverse(ctx, id, b); }

  // Utilidades mensuales
  @Get("results") @RequirePermission("finance.results.read")
  listResults(@Ctx() ctx: RequestContext, @Query(new ZodPipe(MonthResultsQuery)) q: MonthResultsQuery) { return this.results.list(ctx, q); }
  @Get("results/:period") @RequirePermission("finance.results.read")
  getResult(@Ctx() ctx: RequestContext, @Param("period") period: string) { return this.results.get(ctx, period); }
  @Post("results/:period/close") @HttpCode(200) @RequirePermission("finance.results.close")
  closeMonth(@Ctx() ctx: RequestContext, @Param("period") period: string, @Body(new ZodPipe(MonthCloseInput)) b: MonthCloseInput) { return this.results.close(ctx, period, b); }
  @Post("results/:period/reopen") @HttpCode(200) @RequirePermission("finance.results.reopen")
  reopenMonth(@Ctx() ctx: RequestContext, @Param("period") period: string, @Body(new ZodPipe(MonthReopenInput)) b: MonthReopenInput) { return this.results.reopen(ctx, period, b); }

  // Registro unificado de cobros, pagos y reintegros
  @Get("payments") @RequirePermission("reports.financial.read")
  paymentLedger(@Ctx() ctx: RequestContext, @Query(new ZodPipe(PaymentLedgerQuery)) q: PaymentLedgerQuery) { return this.ledger.list(ctx, q); }

  // Fondo de utilidades
  @Get("fund") @RequirePermission("finance.fund.read")
  fundSummary(@Ctx() ctx: RequestContext) { return this.fund.summary(ctx); }
  @Get("fund/uses") @RequirePermission("finance.fund.read")
  fundUses(@Ctx() ctx: RequestContext, @Query(new ZodPipe(FundUseQuery)) q: FundUseQuery) { return this.fund.list(ctx, q); }
  @Get("fund/uses/:id") @RequirePermission("finance.fund.read")
  fundUse(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string) { return this.fund.get(ctx, id); }
  @Post("fund/capital-purchases") @RequirePermission("finance.capital.create")
  capitalPurchase(@Ctx() ctx: RequestContext, @Body(new ZodPipe(CapitalPurchaseInput)) b: CapitalPurchaseInput) { return this.fund.createCapitalPurchase(ctx, b); }
  @Post("fund/withdrawals") @RequirePermission("finance.withdrawals.create")
  withdrawal(@Ctx() ctx: RequestContext, @Body(new ZodPipe(WithdrawalInput)) b: WithdrawalInput) { return this.fund.createWithdrawal(ctx, b); }
  @Post("fund/uses/:id/reverse") @HttpCode(200) @RequirePermission("finance.fund.reverse")
  reverseFundUse(@Ctx() ctx: RequestContext, @Param("id", uuid) id: string, @Body(new ZodPipe(FundReverseInput)) b: FundReverseInput) { return this.fund.reverse(ctx, id, b); }

  @Post("supplier-payments") @RequirePermission("purchases.pay")
  pay(@Ctx() ctx: RequestContext, @Body(new ZodPipe(SupplierPaymentInput)) b: SupplierPaymentInput) { return this.finance.pay(ctx, b); }
}
