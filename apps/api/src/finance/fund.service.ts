import { Inject, Injectable } from "@nestjs/common";
import type { CapitalPurchaseInput, FundMonth, FundReverseInput, FundSummary, FundUseList, FundUseQuery, FundUseView, WithdrawalInput } from "@erp/contracts";
import { Prisma, nextSequenceNumber, uuidv7, writeAudit, type BranchAccessLevel, type Tx } from "@erp/db";
import { Clock } from "../access/clock";
import { localParts } from "../access/schedule";
import { badRequest, conflict, forbid, notFound } from "../admin/actor";
import { CashService } from "../cash/cash.service";
import type { RequestContext } from "../common/request-context";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);
const day = (d: Date) => d.toISOString().slice(0, 10);
const money = (v: Prisma.Decimal) => v.toFixed(2);

const include = {
  branch: { select: { id: true, code: true, name: true } },
  supplier: { select: { id: true, name: true } },
  cashSession: { select: { id: true, code: true, register: { select: { name: true } } } },
  allocations: { select: { period: true, amount: true }, orderBy: { period: "asc" } },
  reversals: { select: { id: true } },
} satisfies Prisma.FundUseInclude;
type Row = Prisma.FundUseGetPayload<{ include: typeof include }>;

interface MonthRow { period: string; netProfit: Prisma.Decimal; profit: Prisma.Decimal; allocated: Prisma.Decimal; available: Prisma.Decimal; closedAt: Date | null }

/**
 * Fondo de utilidades: las utilidades positivas de los meses cerrados, de las que salen las compras de capital (máquinas, equipos…) y los
 * retiros de los socios. Cada uso se asigna a uno o más meses (por defecto del más antiguo al más reciente) y un mes nunca asigna más que
 * su utilidad: lo impone la base, también con usos simultáneos. Un uso no se edita: se revierte y devuelve lo asignado a cada mes.
 * El fondo es de toda la empresa: usarlo exige acceso a todas las sucursales.
 */
@Injectable()
export class FinanceFundService {
  constructor(
    @Inject(Clock) private readonly clock: Clock,
    @Inject(CashService) private readonly cash: CashService,
  ) {}

  private async today(ctx: RequestContext): Promise<string> {
    return localParts(this.clock.now(), (await ctx.tenantInfo()).timezone).date;
  }
  private async scope(ctx: RequestContext, tx: Tx, minLevel: BranchAccessLevel): Promise<string[]> {
    return (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel })).branchIds;
  }
  private async assertAllBranches(ctx: RequestContext, tx: Tx): Promise<void> {
    const ids = await this.scope(ctx, tx, "VIEW");
    if (ids.length === 0 || ids.length < (await tx.branch.count())) throw forbid("BRANCH_SCOPE", "El fondo de utilidades es de toda la empresa: necesitas acceso a todas las sucursales.");
  }

  /** Meses cerrados con su utilidad, lo asignado y lo disponible (del más antiguo al más reciente). */
  private async months(tx: Tx): Promise<MonthRow[]> {
    const periods = await tx.monthPeriod.findMany({ where: { status: "CLOSED" }, orderBy: { period: "asc" } });
    if (periods.length === 0) return [];
    const closings = new Map((await tx.monthClosing.findMany({ where: { OR: periods.map((p) => ({ period: p.period, version: p.currentVersion })) }, select: { period: true, netProfit: true } })).map((c) => [c.period, c.netProfit]));
    const used = new Map((await tx.fundAllocation.groupBy({ by: ["period"], _sum: { amount: true } })).map((u) => [u.period, u._sum.amount ?? ZERO]));
    return periods.map((p) => {
      const net = closings.get(p.period) ?? ZERO;
      const profit = net.gt(0) ? net : ZERO;
      const allocated = used.get(p.period) ?? ZERO;
      return { period: p.period, netProfit: net, profit, allocated, available: profit.sub(allocated), closedAt: p.closedAt };
    });
  }

  // ───────────── Consulta ─────────────

  async summary(ctx: RequestContext): Promise<FundSummary> {
    return ctx.run(async (tx) => {
      await this.assertAllBranches(ctx, tx);
      const months = await this.months(tx);
      const sum = (pick: (m: MonthRow) => Prisma.Decimal) => months.reduce((s, m) => s.add(pick(m)), ZERO);
      const unfunded = await tx.fundUse.aggregate({ _sum: { unfundedAmount: true }, where: { kind: "CAPITAL_PURCHASE", reversalOfId: null, reversals: { none: {} } } });
      return {
        months: months.map((m): FundMonth => ({ period: m.period, netProfit: m.netProfit.toString(), profit: m.profit.toString(), allocated: m.allocated.toString(), available: m.available.toString(), closedAt: m.closedAt?.toISOString() ?? null })),
        totals: { profit: sum((m) => m.profit).toString(), allocated: sum((m) => m.allocated).toString(), available: sum((m) => m.available).toString() },
        unfunded: (unfunded._sum.unfundedAmount ?? ZERO).toString(),
      };
    });
  }

  list(ctx: RequestContext, q: FundUseQuery): Promise<FundUseList> {
    return ctx.run(async (tx) => {
      const visible = await this.scope(ctx, tx, "VIEW");
      const where: Prisma.FundUseWhereInput = {
        branchId: { in: visible }, ...(q.kind ? { kind: q.kind } : {}),
        ...(q.from || q.to ? { occurredOn: { ...(q.from ? { gte: dateOnly(q.from) } : {}), ...(q.to ? { lte: dateOnly(q.to) } : {}) } } : {}),
        ...(q.q ? { OR: [{ title: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }, { receiptNo: { contains: q.q, mode: "insensitive" } }, { supplier: { name: { contains: q.q, mode: "insensitive" } } }] } : {}),
      };
      const [rows, total, sums] = await Promise.all([
        tx.fundUse.findMany({ where, orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include }),
        tx.fundUse.count({ where }),
        tx.fundUse.groupBy({ by: ["kind"], where, _sum: { amount: true } }),
      ]);
      const s = (k: string) => (sums.find((x) => x.kind === k)?._sum.amount ?? ZERO).toString();
      return { items: await this.views(tx, rows), total, page: q.page, pageSize: q.pageSize, totals: { capital: s("CAPITAL_PURCHASE"), withdrawals: s("OWNER_WITHDRAWAL") } };
    });
  }

  get(ctx: RequestContext, id: string): Promise<FundUseView> {
    return ctx.run(async (tx) => {
      const r = await tx.fundUse.findUnique({ where: { id }, include });
      if (!r || !(await this.scope(ctx, tx, "VIEW")).includes(r.branchId)) throw notFound("Registro");
      return (await this.views(tx, [r]))[0]!;
    });
  }

  private async views(tx: Tx, rows: Row[]): Promise<FundUseView[]> {
    const users = new Map((await tx.membership.findMany({ where: { userId: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
    return rows.map((r) => ({
      id: r.id, code: r.code, kind: r.kind, branch: r.branch, title: r.title, assetKind: r.assetKind, supplier: r.supplier,
      amount: r.amount.toString(), method: r.method, occurredOn: day(r.occurredOn), receiptNo: r.receiptNo, notes: r.notes, unfundedAmount: r.unfundedAmount.toString(), overrideReason: r.overrideReason,
      allocations: r.allocations.map((a) => ({ period: a.period, amount: a.amount.toString() })),
      cashSession: r.cashSession ? { id: r.cashSession.id, code: r.cashSession.code, registerName: r.cashSession.register.name } : null,
      reversalOfId: r.reversalOfId, reversedById: r.reversals[0]?.id ?? null, createdBy: users.get(r.createdById) ?? "—", createdAt: r.createdAt.toISOString(),
    }));
  }

  // ───────────── Registro ─────────────

  createCapitalPurchase(ctx: RequestContext, input: CapitalPurchaseInput): Promise<FundUseView> {
    return this.spend(ctx, "CAPITAL_PURCHASE", input);
  }
  createWithdrawal(ctx: RequestContext, input: WithdrawalInput): Promise<FundUseView> {
    return this.spend(ctx, "OWNER_WITHDRAWAL", input);
  }

  private async spend(ctx: RequestContext, kind: "CAPITAL_PURCHASE" | "OWNER_WITHDRAWAL", input: CapitalPurchaseInput | WithdrawalInput): Promise<FundUseView> {
    const today = await this.today(ctx);
    const perms = await ctx.permissions();
    const cap = kind === "CAPITAL_PURCHASE" ? (input as CapitalPurchaseInput) : null;
    const id = await ctx.run(async (tx) => {
      await this.assertAllBranches(ctx, tx);
      if (!(await this.scope(ctx, tx, "OPERATE")).includes(input.branchId)) throw forbid("BRANCH_FORBIDDEN", "No tienes acceso a esa sucursal.");
      if (cap?.supplierId && !(await tx.supplier.findUnique({ where: { id: cap.supplierId }, select: { id: true } }))) throw badRequest("SUPPLIER_UNKNOWN", "El proveedor no existe.");
      if (input.occurredOn && input.occurredOn > today) throw badRequest("FUTURE_DATE", "La fecha no puede ser futura.");
      if (input.method === "CASH" && input.occurredOn && input.occurredOn !== today) throw badRequest("CASH_DATE", "Un pago en efectivo es de hoy: sale del turno de caja abierto.");
      const occurredOn = input.method === "CASH" ? today : input.occurredOn ?? today;

      // Los meses con saldo se bloquean (en orden estable): dos usos simultáneos se turnan y la base vuelve a comprobar el tope.
      await tx.$queryRaw`SELECT id FROM month_period WHERE tenant_id = ${ctx.auth.tenantId}::uuid AND status = 'CLOSED' ORDER BY period FOR UPDATE`;
      const months = await this.months(tx);
      const amount = D(input.amount);
      const plan: { period: string; amount: Prisma.Decimal }[] = [];
      if (input.allocations?.length) {
        const seen = new Set<string>();
        for (const a of input.allocations) {
          if (seen.has(a.period)) throw badRequest("DUPLICATE_ALLOCATION", "No repitas un mes en las asignaciones.");
          seen.add(a.period);
          const m = months.find((x) => x.period === a.period);
          if (!m) throw conflict("MONTH_NOT_CLOSED", `El mes ${a.period} no está cerrado: solo se usan utilidades de meses cerrados.`);
          if (D(a.amount).gt(m.available)) throw conflict("FUND_INSUFFICIENT_MONTH", `El mes ${a.period} solo tiene ${money(m.available)} disponibles.`);
          plan.push({ period: a.period, amount: D(a.amount) });
        }
        if (plan.reduce((s, p) => s.add(p.amount), ZERO).gt(amount)) throw badRequest("ALLOCATION_EXCEEDS", "Lo asignado supera el importe.");
      } else {
        let left = amount;
        for (const m of months) {
          if (left.lte(0)) break;
          const take = Prisma.Decimal.min(left, m.available);
          if (take.gt(0)) { plan.push({ period: m.period, amount: take }); left = left.sub(take); }
        }
      }
      const unfunded = amount.sub(plan.reduce((s, p) => s.add(p.amount), ZERO));
      if (unfunded.gt(0)) {
        const available = months.reduce((s, m) => s.add(m.available), ZERO);
        if (kind === "OWNER_WITHDRAWAL" || !cap?.override) {
          throw conflict("FUND_INSUFFICIENT", `El fondo de utilidades disponible (${money(available)}) no alcanza: faltan ${money(unfunded)}.${kind === "CAPITAL_PURCHASE" ? " Quien tiene el permiso de excepción puede cargar el resto fuera de utilidades, con un motivo." : ""}`);
        }
        if (!perms.has("finance.capital.override")) throw forbid("OVERRIDE_FORBIDDEN", "No tienes permiso para comprar por encima del fondo de utilidades.");
      }

      const useId = uuidv7();
      const note = kind === "CAPITAL_PURCHASE" ? `Compra de capital: ${input.title}` : `Retiro de utilidades: ${input.title}`;
      const sid = await this.cash.attach(tx, ctx, {
        branchId: input.branchId, method: input.method, amount, direction: "OUT", sourceType: "FUND_USE", sourceId: useId, note, requestedSessionId: input.cashSessionId,
        movementType: kind === "CAPITAL_PURCHASE" ? "EXPENSE" : "WITHDRAWAL",
      });
      const mv = sid ? await tx.cashMovement.findFirst({ where: { sourceType: "FUND_USE", sourceId: useId }, select: { id: true } }) : null;
      await tx.fundUse.create({
        data: {
          id: useId, tenantId: ctx.auth.tenantId, branchId: input.branchId, code: await this.nextCode(tx, ctx.auth.tenantId, kind === "CAPITAL_PURCHASE" ? "FUND_ASSET" : "FUND_WITHDRAWAL", kind === "CAPITAL_PURCHASE" ? "AF-" : "RU-"), kind,
          title: input.title, assetKind: cap?.assetKind ?? null, supplierId: cap?.supplierId ?? null, amount, method: input.method, occurredOn: dateOnly(occurredOn),
          receiptNo: input.receiptNo?.trim() || null, notes: input.notes?.trim() || null, unfundedAmount: unfunded, overrideReason: unfunded.gt(0) ? cap!.override!.reason : null,
          cashSessionId: sid, cashMovementId: mv?.id ?? null, createdById: ctx.auth.userId,
        },
      });
      for (const p of plan) await tx.fundAllocation.create({ data: { id: uuidv7(), tenantId: ctx.auth.tenantId, useId, period: p.period, amount: p.amount } });
      await writeAudit(tx, ctx.auth.tenantId, { action: kind === "CAPITAL_PURCHASE" ? "finance.capital_purchase" : "finance.profit_withdrawal", entityType: "fund_use", entityId: useId, branchId: input.branchId, actorUserId: ctx.auth.userId, after: { amount: input.amount, title: input.title, allocations: plan.map((p) => ({ period: p.period, amount: p.amount.toString() })), unfunded: unfunded.toString(), override: unfunded.gt(0) ? cap!.override!.reason : null } });
      return useId;
    });
    return this.get(ctx, id);
  }

  /** Revierte un uso: el dinero vuelve (a la caja si fue en efectivo) y cada mes recupera lo que había aportado. */
  async reverse(ctx: RequestContext, id: string, input: FundReverseInput): Promise<FundUseView> {
    const today = await this.today(ctx);
    const newId = await ctx.run(async (tx) => {
      await this.assertAllBranches(ctx, tx);
      // Sin UPDATE sobre la tabla (es de solo inserción) no se puede usar FOR UPDATE: se serializa con un candado de la transacción.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`fund_use:${ctx.auth.tenantId}:${id}`}, 0))`;
      const u = await tx.fundUse.findUnique({ where: { id }, include: { allocations: true, reversals: { select: { id: true } } } });
      if (!u || !(await this.scope(ctx, tx, "VIEW")).includes(u.branchId)) throw notFound("Registro");
      if (!(await this.scope(ctx, tx, "OPERATE")).includes(u.branchId)) throw forbid("BRANCH_FORBIDDEN", "No tienes acceso a esa sucursal.");
      if (u.reversalOfId) throw badRequest("NOT_REVERSIBLE", "Un reverso no se revierte.");
      if (u.reversals.length) throw conflict("ALREADY_REVERSED", "Ese registro ya fue revertido.");
      const rid = uuidv7();
      let sid: string | null = null;
      let mvId: string | null = null;
      if (u.cashMovementId) {
        sid = await this.cash.attach(tx, ctx, {
          branchId: u.branchId, method: u.method, amount: u.amount, direction: "IN", sourceType: "FUND_USE", sourceId: rid, note: `Reverso ${u.code}: ${input.reason}`,
          requestedSessionId: input.cashSessionId, movementType: "REVERSAL", reversalOfId: u.cashMovementId,
        });
        mvId = sid ? (await tx.cashMovement.findFirst({ where: { sourceType: "FUND_USE", sourceId: rid }, select: { id: true } }))?.id ?? null : null;
      }
      await tx.fundUse.create({
        data: {
          id: rid, tenantId: ctx.auth.tenantId, branchId: u.branchId, code: await this.nextCode(tx, ctx.auth.tenantId, "FUND_REVERSAL", "RF-"), kind: u.kind, title: `Reverso de ${u.code}: ${input.reason}`,
          assetKind: u.assetKind, supplierId: u.supplierId, amount: u.amount.neg(), method: u.method, occurredOn: dateOnly(today), receiptNo: null, notes: null,
          cashSessionId: sid, cashMovementId: mvId, reversalOfId: u.id, createdById: ctx.auth.userId,
        },
      });
      for (const a of u.allocations) await tx.fundAllocation.create({ data: { id: uuidv7(), tenantId: ctx.auth.tenantId, useId: rid, period: a.period, amount: a.amount.neg() } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.fund_use_reversed", entityType: "fund_use", entityId: id, branchId: u.branchId, actorUserId: ctx.auth.userId, after: { reason: input.reason, reversal: rid } });
      return rid;
    });
    return this.get(ctx, newId);
  }

  // ───────────── Internos ─────────────

  private async nextCode(tx: Tx, tenantId: string, docType: string, prefix: string): Promise<string> {
    if (!(await tx.sequence.findFirst({ where: { documentType: docType, branchId: null }, select: { id: true } }))) {
      await tx.sequence.create({ data: { id: uuidv7(), tenantId, branchId: null, documentType: docType, prefix, padding: 6 } });
    }
    return (await nextSequenceNumber(tx, docType)).formatted;
  }
}
