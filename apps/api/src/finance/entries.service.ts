import { Inject, Injectable } from "@nestjs/common";
import type {
  FinanceCategoryInput, FinanceCategoryPatch, FinanceCategoryView, FinanceEntryInput, FinanceEntryList, FinanceEntryQuery, FinanceEntryReverseInput,
  FinanceEntryView, FinancePostInput,
} from "@erp/contracts";
import { Prisma, nextSequenceNumber, uuidv7, writeAudit, type BranchAccessLevel, type Tx } from "@erp/db";
import { Clock } from "../access/clock";
import { localParts } from "../access/schedule";
import { badRequest, conflict, forbid, notFound } from "../admin/actor";
import { ApprovalsService } from "../approvals/approvals.service";
import { CashService } from "../cash/cash.service";
import type { RequestContext } from "../common/request-context";
import { approvalRequired } from "./approval-gate";
import { FinanceResultsService } from "./results.service";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const dateOnly = (s: string) => new Date(`${s}T00:00:00Z`);
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Categorías que recibe toda empresa la primera vez que usa el módulo (editables y desactivables después). */
const DEFAULT_CATEGORIES: readonly { kind: "INCOME" | "EXPENSE"; code: string; name: string }[] = [
  { kind: "EXPENSE", code: "FOOD", name: "Alimentación" },
  { kind: "EXPENSE", code: "TRANSPORT", name: "Transporte" },
  { kind: "EXPENSE", code: "MINOR_PURCHASES", name: "Compras menores" },
  { kind: "EXPENSE", code: "UTILITIES", name: "Servicios básicos" },
  { kind: "EXPENSE", code: "CLEANING", name: "Limpieza" },
  { kind: "EXPENSE", code: "STATIONERY", name: "Papelería y útiles" },
  { kind: "EXPENSE", code: "MAINTENANCE", name: "Mantenimiento" },
  { kind: "EXPENSE", code: "OTHER_EXPENSE", name: "Otros gastos" },
  { kind: "INCOME", code: "OTHER_INCOME", name: "Otros ingresos" },
  { kind: "INCOME", code: "RECOVERIES", name: "Recuperos y reembolsos" },
];

const slug = (name: string) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "CATEGORIA";

const include = {
  branch: { select: { id: true, code: true, name: true } },
  category: { select: { id: true, name: true } },
  cashSession: { select: { id: true, code: true, register: { select: { name: true } } } },
  reversals: { select: { id: true } },
} satisfies Prisma.FinanceEntryInclude;
type Row = Prisma.FinanceEntryGetPayload<{ include: typeof include }>;

/**
 * Ingresos y gastos operativos: lo que no es venta ni compra de mercadería (comida, transporte, compras menores, servicios…).
 * Un asiento en efectivo sale del turno de caja abierto de quien lo registra y aparece en la caja diaria; sin turno abierto se
 * rechaza (en sucursales con caja). Un gasto que alcanza el límite del flujo «Gasto sobre el límite» espera aprobación y recién
 * entonces se registra. Lo registrado no se edita: se corrige con un reverso.
 */
@Injectable()
export class FinanceEntriesService {
  constructor(
    @Inject(Clock) private readonly clock: Clock,
    @Inject(CashService) private readonly cash: CashService,
    @Inject(ApprovalsService) private readonly approvals: ApprovalsService,
    @Inject(FinanceResultsService) private readonly results: FinanceResultsService,
  ) {}

  private async today(ctx: RequestContext): Promise<string> {
    return localParts(this.clock.now(), (await ctx.tenantInfo()).timezone).date;
  }
  private async branches(ctx: RequestContext, tx: Tx, minLevel: BranchAccessLevel): Promise<string[]> {
    return (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel })).branchIds;
  }

  // ───────────── Categorías ─────────────

  private async ensureDefaults(tx: Tx, tenantId: string) {
    if ((await tx.financeCategory.count()) > 0) return;
    await tx.financeCategory.createMany({ data: DEFAULT_CATEGORIES.map((c) => ({ id: uuidv7(), tenantId, ...c, isSystem: true })), skipDuplicates: true });
  }

  categories(ctx: RequestContext): Promise<FinanceCategoryView[]> {
    return ctx.run(async (tx) => {
      await this.ensureDefaults(tx, ctx.auth.tenantId);
      const rows = await tx.financeCategory.findMany({ orderBy: [{ kind: "asc" }, { name: "asc" }] });
      return rows.map((c) => ({ id: c.id, kind: c.kind, code: c.code, name: c.name, isSystem: c.isSystem, status: c.status }));
    });
  }

  createCategory(ctx: RequestContext, input: FinanceCategoryInput): Promise<FinanceCategoryView> {
    return ctx.run(async (tx) => {
      await this.ensureDefaults(tx, ctx.auth.tenantId);
      if (await tx.financeCategory.findFirst({ where: { kind: input.kind, name: { equals: input.name, mode: "insensitive" } }, select: { id: true } })) {
        throw conflict("CATEGORY_EXISTS", "Ya existe una categoría con ese nombre.");
      }
      const base = slug(input.name);
      let code = base;
      for (let i = 2; await tx.financeCategory.findFirst({ where: { code }, select: { id: true } }); i++) code = `${base}_${i}`;
      const c = await tx.financeCategory.create({ data: { id: uuidv7(), tenantId: ctx.auth.tenantId, kind: input.kind, code, name: input.name } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.category_created", entityType: "finance_category", entityId: c.id, actorUserId: ctx.auth.userId, after: { kind: input.kind, name: input.name } });
      return { id: c.id, kind: c.kind, code: c.code, name: c.name, isSystem: c.isSystem, status: c.status };
    });
  }

  updateCategory(ctx: RequestContext, id: string, patch: FinanceCategoryPatch): Promise<FinanceCategoryView> {
    return ctx.run(async (tx) => {
      const c = await tx.financeCategory.findUnique({ where: { id } });
      if (!c) throw notFound("Categoría");
      if (patch.name && patch.name.toLowerCase() !== c.name.toLowerCase() && (await tx.financeCategory.findFirst({ where: { kind: c.kind, id: { not: id }, name: { equals: patch.name, mode: "insensitive" } }, select: { id: true } }))) {
        throw conflict("CATEGORY_EXISTS", "Ya existe una categoría con ese nombre.");
      }
      const u = await tx.financeCategory.update({ where: { id }, data: { ...(patch.name ? { name: patch.name } : {}), ...(patch.status ? { status: patch.status } : {}) } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.category_updated", entityType: "finance_category", entityId: id, actorUserId: ctx.auth.userId, before: { name: c.name, status: c.status }, after: patch });
      return { id: u.id, kind: u.kind, code: u.code, name: u.name, isSystem: u.isSystem, status: u.status };
    });
  }

  // ───────────── Consulta ─────────────

  list(ctx: RequestContext, q: FinanceEntryQuery): Promise<FinanceEntryList> {
    return ctx.run(async (tx) => {
      const visible = await this.branches(ctx, tx, "VIEW");
      const where: Prisma.FinanceEntryWhereInput = {
        branchId: { in: q.branchId ? visible.filter((b) => b === q.branchId) : visible },
        ...(q.from || q.to ? { occurredOn: { ...(q.from ? { gte: dateOnly(q.from) } : {}), ...(q.to ? { lte: dateOnly(q.to) } : {}) } } : {}),
        ...(q.kind ? { kind: q.kind } : {}), ...(q.categoryId ? { categoryId: q.categoryId } : {}), ...(q.status ? { status: q.status } : {}),
        ...(q.q ? { OR: [{ description: { contains: q.q, mode: "insensitive" } }, { counterparty: { contains: q.q, mode: "insensitive" } }, { receiptNo: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }] } : {}),
      };
      const [rows, total, sums] = await Promise.all([
        tx.financeEntry.findMany({ where, orderBy: [{ occurredOn: "desc" }, { createdAt: "desc" }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include }),
        tx.financeEntry.count({ where }),
        tx.financeEntry.groupBy({ by: ["kind"], where: { ...where, status: "POSTED" }, _sum: { amount: true } }),
      ]);
      const income = sums.find((s) => s.kind === "INCOME")?._sum.amount ?? D(0);
      const expense = sums.find((s) => s.kind === "EXPENSE")?._sum.amount ?? D(0);
      return { items: await this.views(tx, rows), total, page: q.page, pageSize: q.pageSize, totals: { income: income.toString(), expense: expense.toString(), net: income.sub(expense).toString() } };
    });
  }

  get(ctx: RequestContext, id: string): Promise<FinanceEntryView> {
    return ctx.run(async (tx) => {
      const r = await tx.financeEntry.findUnique({ where: { id }, include });
      if (!r || !(await this.branches(ctx, tx, "VIEW")).includes(r.branchId)) throw notFound("Movimiento");
      return (await this.views(tx, [r]))[0]!;
    });
  }

  private async views(tx: Tx, rows: Row[]): Promise<FinanceEntryView[]> {
    const users = new Map((await tx.membership.findMany({ where: { userId: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
    const ids = rows.map((r) => r.approvalRequestId).filter((x): x is string => !!x);
    const apps = new Map((ids.length ? await tx.approvalRequest.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, status: true } }) : []).map((a) => [a.id, a]));
    return rows.map((r) => {
      const a = r.approvalRequestId ? apps.get(r.approvalRequestId) : undefined;
      return {
        id: r.id, code: r.code, kind: r.kind, branch: r.branch, category: r.category, occurredOn: day(r.occurredOn), amount: r.amount.toString(), method: r.method,
        counterparty: r.counterparty, receiptNo: r.receiptNo, description: r.description, status: r.status,
        cashSession: r.cashSession ? { id: r.cashSession.id, code: r.cashSession.code, registerName: r.cashSession.register.name } : null,
        reversalOfId: r.reversalOfId, reversedById: r.reversals[0]?.id ?? null, createdBy: users.get(r.createdById) ?? "—", createdById: r.createdById, createdAt: r.createdAt.toISOString(),
        approval: a ? { id: a.id, code: a.code, status: a.status } : null,
      };
    });
  }

  // ───────────── Registro ─────────────

  async create(ctx: RequestContext, input: FinanceEntryInput): Promise<FinanceEntryView> {
    const today = await this.today(ctx);
    const r = await ctx.run(async (tx) => {
      if (!(await this.branches(ctx, tx, "OPERATE")).includes(input.branchId)) throw forbid("BRANCH_FORBIDDEN", "No tienes acceso a esa sucursal.");
      await this.ensureDefaults(tx, ctx.auth.tenantId);
      const cat = await tx.financeCategory.findUnique({ where: { id: input.categoryId } });
      if (!cat || cat.status !== "ACTIVE") throw badRequest("CATEGORY_INVALID", "La categoría no existe o está inactiva.");
      if (cat.kind !== input.kind) throw badRequest("CATEGORY_KIND", `Esa categoría es de ${cat.kind === "INCOME" ? "ingresos" : "gastos"}.`);
      if (input.occurredOn && input.occurredOn > today) throw badRequest("FUTURE_DATE", "La fecha no puede ser futura.");
      if (input.method === "CASH" && input.occurredOn && input.occurredOn !== today) throw badRequest("CASH_DATE", "Un movimiento en efectivo es de hoy: entra al turno de caja abierto.");
      const occurredOn = input.method === "CASH" ? today : input.occurredOn ?? today;
      if (await this.results.isClosed(tx, occurredOn.slice(0, 7))) throw conflict("PERIOD_CLOSED", `El mes ${occurredOn.slice(0, 7)} está cerrado: no se registran movimientos con fecha en él.`);
      const id = uuidv7();
      const base = {
        id, tenantId: ctx.auth.tenantId, branchId: input.branchId, code: await this.nextCode(tx, ctx.auth.tenantId), kind: input.kind, categoryId: cat.id, occurredOn: dateOnly(occurredOn),
        amount: D(input.amount), method: input.method, counterparty: input.counterparty?.trim() || null, receiptNo: input.receiptNo?.trim() || null,
        description: input.description, createdById: ctx.auth.userId,
      };
      if (input.kind === "EXPENSE" && (await approvalRequired(tx, "FINANCE_EXPENSE_HIGH", input.amount))) {
        await tx.financeEntry.create({ data: { ...base, status: "PENDING_APPROVAL" } });
        await writeAudit(tx, ctx.auth.tenantId, { action: "finance.entry_pending", entityType: "finance_entry", entityId: id, branchId: input.branchId, actorUserId: ctx.auth.userId, after: { amount: input.amount, category: cat.name } });
        return { id, pending: true as const, description: input.description, amount: input.amount };
      }
      const cashed = await this.cashSide(tx, ctx, { id, branchId: input.branchId, kind: input.kind, method: input.method, amount: base.amount, note: `${cat.name}: ${input.description}`, sessionId: input.cashSessionId });
      await tx.financeEntry.create({ data: { ...base, status: "POSTED", postedAt: this.clock.now(), ...cashed } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.entry_posted", entityType: "finance_entry", entityId: id, branchId: input.branchId, actorUserId: ctx.auth.userId, after: { kind: input.kind, amount: input.amount, category: cat.name, method: input.method } });
      return { id, pending: false as const };
    });
    if (r.pending) {
      try {
        const req = await this.approvals.request(ctx, { eventType: "FINANCE_EXPENSE_HIGH", subjectId: r.id, amount: r.amount, reason: r.description, data: { entryId: r.id } });
        await ctx.run((tx) => tx.financeEntry.update({ where: { id: r.id }, data: { approvalRequestId: req.id } }));
      } catch (e) {
        await ctx.run((tx) => tx.financeEntry.update({ where: { id: r.id }, data: { status: "CANCELLED" } }));
        throw e;
      }
    }
    return this.get(ctx, r.id);
  }

  /** Registra un gasto que ya fue aprobado: lo asienta en el turno de caja abierto de quien lo pidió. */
  async post(ctx: RequestContext, id: string, input: FinancePostInput): Promise<FinanceEntryView> {
    const today = await this.today(ctx);
    await ctx.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_entry WHERE tenant_id = ${ctx.auth.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      const e = await tx.financeEntry.findUnique({ where: { id }, include: { category: { select: { name: true } } } });
      if (!e || !(await this.branches(ctx, tx, "VIEW")).includes(e.branchId)) throw notFound("Movimiento");
      if (e.createdById !== ctx.auth.userId) throw forbid("NOT_REQUESTER", "Solo quien lo pidió puede registrarlo.");
      if (e.status !== "PENDING_APPROVAL") throw conflict("INVALID_STATE", "Ese movimiento no está esperando aprobación.");
      if (!(await this.branches(ctx, tx, "OPERATE")).includes(e.branchId)) throw forbid("BRANCH_FORBIDDEN", "No tienes acceso a esa sucursal.");
      const a = e.approvalRequestId ? await tx.approvalRequest.findUnique({ where: { id: e.approvalRequestId }, select: { status: true, code: true } }) : null;
      if (!a || !["APPROVED", "EXECUTED"].includes(a.status)) {
        throw conflict("NOT_APPROVED", a?.status === "REJECTED" ? `La solicitud ${a.code} fue rechazada.` : `La solicitud ${a?.code ?? ""} aún no está aprobada.`.replace("  ", " "));
      }
      // El gasto en efectivo siempre entra al turno de hoy, aunque se pidió antes.
      const occurredOn = e.method === "CASH" ? dateOnly(today) : e.occurredOn;
      if (await this.results.isClosed(tx, day(occurredOn).slice(0, 7))) throw conflict("PERIOD_CLOSED", `El mes ${day(occurredOn).slice(0, 7)} está cerrado: no se registran movimientos con fecha en él.`);
      const cashed = await this.cashSide(tx, ctx, { id, branchId: e.branchId, kind: e.kind, method: e.method, amount: e.amount, note: `${e.category.name}: ${e.description}`, sessionId: input.cashSessionId });
      await tx.financeEntry.update({ where: { id }, data: { status: "POSTED", postedAt: this.clock.now(), occurredOn, ...cashed } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.entry_posted", entityType: "finance_entry", entityId: id, branchId: e.branchId, actorUserId: ctx.auth.userId, after: { approval: a.code, amount: e.amount.toString() } });
    });
    return this.get(ctx, id);
  }

  async cancel(ctx: RequestContext, id: string): Promise<FinanceEntryView> {
    const approvalId = await ctx.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_entry WHERE tenant_id = ${ctx.auth.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      const e = await tx.financeEntry.findUnique({ where: { id } });
      if (!e || !(await this.branches(ctx, tx, "VIEW")).includes(e.branchId)) throw notFound("Movimiento");
      if (e.createdById !== ctx.auth.userId) throw forbid("NOT_REQUESTER", "Solo quien lo pidió puede cancelarlo.");
      if (e.status !== "PENDING_APPROVAL") throw conflict("INVALID_STATE", "Solo se cancela un movimiento que espera aprobación.");
      await tx.financeEntry.update({ where: { id }, data: { status: "CANCELLED" } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.entry_cancelled", entityType: "finance_entry", entityId: id, branchId: e.branchId, actorUserId: ctx.auth.userId });
      return e.approvalRequestId;
    });
    if (approvalId) await this.approvals.cancel(ctx, approvalId).catch(() => undefined); // ya resuelta: no hay nada que cancelar
    return this.get(ctx, id);
  }

  /** Corrige un movimiento registrado con otro de signo contrario (el original no se toca). En efectivo, sale/entra del turno abierto de quien lo revierte. */
  async reverse(ctx: RequestContext, id: string, input: FinanceEntryReverseInput): Promise<FinanceEntryView> {
    const today = await this.today(ctx);
    const newId = await ctx.run(async (tx) => {
      await tx.$queryRaw`SELECT id FROM finance_entry WHERE tenant_id = ${ctx.auth.tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
      const e = await tx.financeEntry.findUnique({ where: { id }, include: { category: { select: { name: true } }, reversals: { select: { id: true } } } });
      if (!e || !(await this.branches(ctx, tx, "VIEW")).includes(e.branchId)) throw notFound("Movimiento");
      if (!(await this.branches(ctx, tx, "OPERATE")).includes(e.branchId)) throw forbid("BRANCH_FORBIDDEN", "No tienes acceso a esa sucursal.");
      if (e.status !== "POSTED" || e.reversalOfId) throw badRequest("NOT_REVERSIBLE", "Solo se revierte un movimiento registrado (no un reverso).");
      if (e.reversals.length) throw conflict("ALREADY_REVERSED", "Ese movimiento ya fue revertido.");
      const rid = uuidv7();
      let cashed: { cashSessionId: string | null; cashMovementId: string | null } = { cashSessionId: null, cashMovementId: null };
      if (e.cashMovementId) {
        const sid = await this.cash.attach(tx, ctx, {
          branchId: e.branchId, method: e.method, amount: e.amount, direction: e.kind === "INCOME" ? "OUT" : "IN", sourceType: "FINANCE_ENTRY", sourceId: rid,
          note: `Reverso ${e.code}: ${input.reason}`, requestedSessionId: input.cashSessionId, movementType: "REVERSAL", reversalOfId: e.cashMovementId,
        });
        const mv = sid ? await tx.cashMovement.findFirst({ where: { sourceType: "FINANCE_ENTRY", sourceId: rid }, select: { id: true } }) : null;
        cashed = { cashSessionId: sid, cashMovementId: mv?.id ?? null };
      }
      await tx.financeEntry.create({
        data: {
          id: rid, tenantId: ctx.auth.tenantId, branchId: e.branchId, code: await this.nextCode(tx, ctx.auth.tenantId), kind: e.kind, categoryId: e.categoryId, occurredOn: dateOnly(today),
          amount: e.amount.neg(), method: e.method, counterparty: e.counterparty, receiptNo: e.receiptNo, description: `Reverso de ${e.code}: ${input.reason}`,
          status: "POSTED", postedAt: this.clock.now(), reversalOfId: e.id, createdById: ctx.auth.userId, ...cashed,
        },
      });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.entry_reversed", entityType: "finance_entry", entityId: id, branchId: e.branchId, actorUserId: ctx.auth.userId, after: { reason: input.reason, reversal: rid } });
      return rid;
    });
    return this.get(ctx, newId);
  }

  // ───────────── Internos ─────────────

  /** Asienta el efectivo (o el medio de pago) en el turno de caja cuando corresponde; devuelve turno y movimiento. */
  private async cashSide(tx: Tx, ctx: RequestContext, m: { id: string; branchId: string; kind: "INCOME" | "EXPENSE"; method: "CASH" | "TRANSFER" | "QR" | "CARD" | "CHEQUE"; amount: Prisma.Decimal; note: string; sessionId?: string }) {
    const sid = await this.cash.attach(tx, ctx, { branchId: m.branchId, method: m.method, amount: m.amount, direction: m.kind === "INCOME" ? "IN" : "OUT", sourceType: "FINANCE_ENTRY", sourceId: m.id, note: m.note, requestedSessionId: m.sessionId, movementType: m.kind });
    const mv = sid ? await tx.cashMovement.findFirst({ where: { sourceType: "FINANCE_ENTRY", sourceId: m.id, reversalOfId: null }, select: { id: true } }) : null;
    return { cashSessionId: sid, cashMovementId: mv?.id ?? null };
  }

  private async nextCode(tx: Tx, tenantId: string): Promise<string> {
    if (!(await tx.sequence.findFirst({ where: { documentType: "FINANCE_ENTRY", branchId: null }, select: { id: true } }))) {
      await tx.sequence.create({ data: { id: uuidv7(), tenantId, branchId: null, documentType: "FINANCE_ENTRY", prefix: "MV-", padding: 6 } });
    }
    return (await nextSequenceNumber(tx, "FINANCE_ENTRY")).formatted;
  }
}
