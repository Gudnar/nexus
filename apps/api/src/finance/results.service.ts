import { Inject, Injectable } from "@nestjs/common";
import type { MonthCloseInput, MonthReopenInput, MonthResultView, MonthResultsQuery, ResultFigures } from "@erp/contracts";
import { Prisma, uuidv7, writeAudit, type Tx } from "@erp/db";
import { Clock } from "../access/clock";
import { localParts } from "../access/schedule";
import { badRequest, conflict, forbid, notFound } from "../admin/actor";
import type { RequestContext } from "../common/request-context";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_MONTHS = 36;

/** Suma `n` meses a un AAAA-MM. */
export function addMonths(period: string, n: number): string {
  const [y, m] = period.split("-").map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let p = from; p <= to; p = addMonths(p, 1)) out.push(p);
  return out;
}

interface Acc {
  salesNet: Prisma.Decimal; voids: Prisma.Decimal; returns: Prisma.Decimal; cogsSales: Prisma.Decimal; cogsVoids: Prisma.Decimal; cogsReturns: Prisma.Decimal;
  income: Map<string, Prisma.Decimal>; expenses: Map<string, Prisma.Decimal>; count: number;
}
const acc = (): Acc => ({ salesNet: ZERO, voids: ZERO, returns: ZERO, cogsSales: ZERO, cogsVoids: ZERO, cogsReturns: ZERO, income: new Map(), expenses: new Map(), count: 0 });
const bump = (m: Map<string, Prisma.Decimal>, k: string, v: Prisma.Decimal) => { m.set(k, (m.get(k) ?? ZERO).add(v)); };
const total = (m: Map<string, Prisma.Decimal>) => [...m.values()].reduce((s, v) => s.add(v), ZERO);
const byCategory = (m: Map<string, Prisma.Decimal>) => [...m].sort((x, y) => y[1].comparedTo(x[1])).map(([name, amount]) => ({ name, amount: amount.toString() }));

function figures(a: Acc): ResultFigures {
  const revenue = a.salesNet.sub(a.voids).sub(a.returns);
  const cogs = a.cogsSales.sub(a.cogsVoids).sub(a.cogsReturns);
  const gross = revenue.sub(cogs);
  return {
    salesNet: a.salesNet.toString(), voids: a.voids.toString(), returns: a.returns.toString(), revenue: revenue.toString(), cogs: cogs.toString(), gross: gross.toString(),
    otherIncome: { total: total(a.income).toString(), byCategory: byCategory(a.income) },
    expenses: { total: total(a.expenses).toString(), byCategory: byCategory(a.expenses) },
    net: gross.add(total(a.income)).sub(total(a.expenses)).toString(), salesCount: a.count,
  };
}

/** Suma cifras ya calculadas (todas son aditivas): la empresa es la suma de sus sucursales. */
export function sumFigures(list: ResultFigures[]): ResultFigures {
  const sum = (pick: (f: ResultFigures) => string) => list.reduce((s, f) => s.add(pick(f)), ZERO).toString();
  const merge = (pick: (f: ResultFigures) => { name: string; amount: string }[]) => {
    const m = new Map<string, Prisma.Decimal>();
    for (const f of list) for (const c of pick(f)) bump(m, c.name, D(c.amount));
    return byCategory(m);
  };
  return {
    salesNet: sum((f) => f.salesNet), voids: sum((f) => f.voids), returns: sum((f) => f.returns), revenue: sum((f) => f.revenue), cogs: sum((f) => f.cogs), gross: sum((f) => f.gross),
    otherIncome: { total: sum((f) => f.otherIncome.total), byCategory: merge((f) => f.otherIncome.byCategory) },
    expenses: { total: sum((f) => f.expenses.total), byCategory: merge((f) => f.expenses.byCategory) },
    net: sum((f) => f.net), salesCount: list.reduce((s, f) => s + f.salesCount, 0),
  };
}
const empty = (): ResultFigures => figures(acc());

type SnapshotData = { branches: { id: string; code: string; name: string; figures: ResultFigures }[] };

/**
 * Utilidades mensuales (utilidad de gestión, no fiscal). Un mes abierto se calcula al momento desde ventas, devoluciones, costos y los
 * ingresos y gastos operativos; al cerrarlo se guarda una foto inmutable. Reabrirlo exige permiso y motivo y deja rastro: al cerrarlo
 * de nuevo nace una versión nueva. Un mes cerrado no admite movimientos con fecha en él.
 */
@Injectable()
export class FinanceResultsService {
  constructor(@Inject(Clock) private readonly clock: Clock) {}

  private async nowPeriod(ctx: RequestContext): Promise<{ tz: string; period: string }> {
    const tz = (await ctx.tenantInfo()).timezone;
    return { tz, period: localParts(this.clock.now(), tz).date.slice(0, 7) };
  }

  private async scope(ctx: RequestContext, tx: Tx) {
    const ids = (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel: "VIEW" })).branchIds;
    const branches = ids.length ? await tx.branch.findMany({ where: { id: { in: ids } }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }) : [];
    return { ids, branches };
  }

  // ───────────── Cálculo ─────────────

  /** Cifras por mes y sucursal para el rango, desde los datos vivos. */
  private async compute(tx: Tx, tz: string, ids: string[], from: string, to: string): Promise<Map<string, Map<string, Acc>>> {
    const out = new Map<string, Map<string, Acc>>();
    const at = (period: string, branch: string) => {
      let m = out.get(period);
      if (!m) out.set(period, (m = new Map()));
      let a = m.get(branch);
      if (!a) m.set(branch, (a = acc()));
      return a;
    };
    const scope = Prisma.join(ids.map((b) => Prisma.sql`${b}::uuid`));
    const endEx = `${addMonths(to, 1)}-01`;
    const local = (col: Prisma.Sql) => Prisma.sql`to_char((${col} AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM')`;

    // Ventas confirmadas del mes (sin las anuladas dentro del mismo mes) y anulaciones de ventas de meses anteriores.
    const sales = await tx.$queryRaw<{ branch_id: string; period: string; kind: string; net: Prisma.Decimal; cost: Prisma.Decimal; n: number }[]>(Prisma.sql`
      WITH s AS (
        SELECT id, branch_id, net_total, status::text AS status, ${local(Prisma.sql`confirmed_at`)} AS p, ${local(Prisma.sql`cancelled_at`)} AS cp
          FROM sale WHERE confirmed_at IS NOT NULL AND branch_id IN (${scope})
      )
      SELECT s.branch_id, s.p AS period, 'SALE' AS kind, SUM(s.net_total) AS net, SUM(COALESCE(c.cost, 0)) AS cost, COUNT(*)::int AS n
        FROM s LEFT JOIN LATERAL (SELECT SUM(l.cost_total) AS cost FROM sale_line l WHERE l.sale_id = s.id) c ON true
       WHERE s.p BETWEEN ${from} AND ${to} AND (s.status = 'CONFIRMED' OR s.cp > s.p)
       GROUP BY s.branch_id, s.p
      UNION ALL
      SELECT s.branch_id, s.cp AS period, 'VOID' AS kind, SUM(s.net_total) AS net, SUM(COALESCE(c.cost, 0)) AS cost, COUNT(*)::int AS n
        FROM s LEFT JOIN LATERAL (SELECT SUM(l.cost_total) AS cost FROM sale_line l WHERE l.sale_id = s.id) c ON true
       WHERE s.status = 'CANCELLED' AND s.cp > s.p AND s.cp BETWEEN ${from} AND ${to}
       GROUP BY s.branch_id, s.cp`);
    for (const r of sales) {
      const a = at(r.period, r.branch_id);
      if (r.kind === "SALE") { a.salesNet = a.salesNet.add(r.net); a.cogsSales = a.cogsSales.add(r.cost); a.count += r.n; }
      else { a.voids = a.voids.add(r.net); a.cogsVoids = a.cogsVoids.add(r.cost); }
    }

    // Devoluciones del mes: restan ingreso y devuelven el costo al inventario.
    const returns = await tx.$queryRaw<{ branch_id: string; period: string; net: Prisma.Decimal; cost: Prisma.Decimal }[]>(Prisma.sql`
      SELECT x.branch_id, x.p AS period, SUM(x.net_total) AS net, SUM(x.cost) AS cost FROM (
        SELECT r.branch_id, r.net_total, ${local(Prisma.sql`r.created_at`)} AS p, COALESCE((SELECT SUM(l.cost_total) FROM sale_return_line l WHERE l.return_id = r.id), 0) AS cost
          FROM sale_return r WHERE r.branch_id IN (${scope})
      ) x WHERE x.p BETWEEN ${from} AND ${to} GROUP BY x.branch_id, x.p`);
    for (const r of returns) { const a = at(r.period, r.branch_id); a.returns = a.returns.add(r.net); a.cogsReturns = a.cogsReturns.add(r.cost); }

    // Ingresos y gastos operativos (los reversos ya vienen en negativo).
    const entries = await tx.$queryRaw<{ branch_id: string; period: string; kind: string; name: string; amount: Prisma.Decimal }[]>(Prisma.sql`
      SELECT e.branch_id, to_char(e.occurred_on, 'YYYY-MM') AS period, e.kind::text AS kind, k.name, SUM(e.amount) AS amount
        FROM finance_entry e JOIN finance_category k ON k.tenant_id = e.tenant_id AND k.id = e.category_id
       WHERE e.status = 'POSTED' AND e.branch_id IN (${scope}) AND e.occurred_on >= ${`${from}-01`}::date AND e.occurred_on < ${endEx}::date
       GROUP BY e.branch_id, to_char(e.occurred_on, 'YYYY-MM'), e.kind, k.name`);
    for (const r of entries) { const a = at(r.period, r.branch_id); bump(r.kind === "INCOME" ? a.income : a.expenses, r.name, D(r.amount)); }

    // Lo registrado directo en el turno antes de que existieran las categorías.
    const legacy = await tx.$queryRaw<{ branch_id: string; period: string; kind: string; amount: Prisma.Decimal }[]>(Prisma.sql`
      SELECT x.branch_id, x.p AS period, x.kind, SUM(x.amount) AS amount FROM (
        SELECT m.branch_id, m.type::text AS kind, m.amount, ${local(Prisma.sql`m.created_at`)} AS p
          FROM cash_movement m WHERE m.branch_id IN (${scope}) AND m.type IN ('INCOME', 'EXPENSE') AND m.source_type IS NULL
      ) x WHERE x.p BETWEEN ${from} AND ${to} GROUP BY x.branch_id, x.p, x.kind`);
    for (const r of legacy) { const a = at(r.period, r.branch_id); if (r.kind === "INCOME") bump(a.income, "Sin categoría", D(r.amount)); else bump(a.expenses, "Sin categoría", D(r.amount).neg()); }
    return out;
  }

  // ───────────── Consulta ─────────────

  async list(ctx: RequestContext, q: MonthResultsQuery): Promise<MonthResultView[]> {
    const { tz, period: nowP } = await this.nowPeriod(ctx);
    const to = q.to ?? nowP;
    const from = q.from ?? addMonths(to, -11);
    if (from > to) throw badRequest("RANGE_INVALID", "El mes inicial no puede ser posterior al final.");
    const periods = monthsBetween(from, to);
    if (periods.length > MAX_MONTHS) throw badRequest("RANGE_TOO_LONG", `El rango admite hasta ${MAX_MONTHS} meses.`);
    return ctx.run(async (tx) => {
      const { ids, branches } = await this.scope(ctx, tx);
      if (ids.length === 0) return [];
      const rows = new Map((await tx.monthPeriod.findMany({ where: { period: { in: periods } } })).map((r) => [r.period, r]));
      const closed = [...rows.values()].filter((r) => r.status === "CLOSED");
      const snaps = new Map((closed.length ? await tx.monthClosing.findMany({ where: { OR: closed.map((r) => ({ period: r.period, version: r.currentVersion })) } }) : []).map((s) => [s.period, s]));
      const names = new Map((await tx.membership.findMany({ where: { userId: { in: [...new Set(closed.map((r) => r.closedById).filter((x): x is string => !!x))] } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
      const live = periods.some((p) => rows.get(p)?.status !== "CLOSED") ? await this.compute(tx, tz, ids, from, to) : new Map<string, Map<string, Acc>>();

      return periods.map((p): MonthResultView => {
        const row = rows.get(p);
        const snap = row?.status === "CLOSED" ? snaps.get(p) : undefined;
        const base = { period: p, ended: p < nowP, reopenedCount: row?.reopenedCount ?? 0 };
        if (snap) {
          const data = snap.data as unknown as SnapshotData;
          const visible = data.branches.filter((b) => ids.includes(b.id)).map((b) => ({ branch: { id: b.id, code: b.code, name: b.name }, figures: b.figures }));
          return { ...base, status: "CLOSED", version: snap.version, source: "SNAPSHOT", closedAt: snap.closedAt.toISOString(), closedBy: row?.closedById ? names.get(row.closedById) ?? "—" : null, company: visible.length ? sumFigures(visible.map((b) => b.figures)) : empty(), branches: visible };
        }
        const byBranch = live.get(p) ?? new Map<string, Acc>();
        const list = branches.map((b) => ({ branch: b, figures: figures(byBranch.get(b.id) ?? acc()) }));
        return { ...base, status: "OPEN", version: row?.currentVersion ?? 0, source: "LIVE", closedAt: null, closedBy: null, company: sumFigures(list.map((b) => b.figures)), branches: list };
      });
    });
  }

  async get(ctx: RequestContext, period: string): Promise<MonthResultView> {
    if (!PERIOD_RE.test(period)) throw badRequest("PERIOD_INVALID", "Mes inválido (AAAA-MM).");
    return (await this.list(ctx, { from: period, to: period }))[0]!;
  }

  // ───────────── Cierre y reapertura ─────────────

  async close(ctx: RequestContext, period: string, input: MonthCloseInput): Promise<MonthResultView> {
    if (!PERIOD_RE.test(period)) throw badRequest("PERIOD_INVALID", "Mes inválido (AAAA-MM).");
    const { tz, period: nowP } = await this.nowPeriod(ctx);
    if (period >= nowP) throw conflict("PERIOD_NOT_ENDED", "Solo se cierra un mes que ya terminó.");
    await ctx.run(async (tx) => {
      const { ids } = await this.scope(ctx, tx);
      if (ids.length === 0 || ids.length < (await tx.branch.count())) throw forbid("BRANCH_SCOPE", "Para cerrar el mes necesitas acceso a todas las sucursales.");
      let row = await tx.monthPeriod.findUnique({ where: { tenantId_period: { tenantId: ctx.auth.tenantId, period } } });
      row ??= await tx.monthPeriod.create({ data: { id: uuidv7(), tenantId: ctx.auth.tenantId, period } });
      await tx.$queryRaw`SELECT id FROM month_period WHERE tenant_id = ${ctx.auth.tenantId}::uuid AND id = ${row.id}::uuid FOR UPDATE`;
      row = await tx.monthPeriod.findUniqueOrThrow({ where: { id: row.id } });
      if (row.status === "CLOSED") throw conflict("ALREADY_CLOSED", "Ese mes ya está cerrado.");
      const live = (await this.compute(tx, tz, ids, period, period)).get(period) ?? new Map<string, Acc>();
      const branches = await tx.branch.findMany({ orderBy: { code: "asc" }, select: { id: true, code: true, name: true } });
      const data: SnapshotData = { branches: branches.map((b) => ({ id: b.id, code: b.code, name: b.name, figures: figures(live.get(b.id) ?? acc()) })) };
      const net = sumFigures(data.branches.map((b) => b.figures)).net;
      const version = row.currentVersion + 1;
      await tx.monthClosing.create({ data: { id: uuidv7(), tenantId: ctx.auth.tenantId, periodId: row.id, period, version, netProfit: D(net).toDecimalPlaces(2), data: data as unknown as Prisma.InputJsonValue, note: input.note?.trim() || null, closedById: ctx.auth.userId } });
      await tx.monthPeriod.update({ where: { id: row.id }, data: { status: "CLOSED", currentVersion: version, closedAt: this.clock.now(), closedById: ctx.auth.userId } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.month_closed", entityType: "month_period", entityId: row.id, actorUserId: ctx.auth.userId, after: { period, version, netProfit: net } });
    });
    return this.get(ctx, period);
  }

  async reopen(ctx: RequestContext, period: string, input: MonthReopenInput): Promise<MonthResultView> {
    if (!PERIOD_RE.test(period)) throw badRequest("PERIOD_INVALID", "Mes inválido (AAAA-MM).");
    await ctx.run(async (tx) => {
      const { ids } = await this.scope(ctx, tx);
      if (ids.length === 0 || ids.length < (await tx.branch.count())) throw forbid("BRANCH_SCOPE", "Para reabrir el mes necesitas acceso a todas las sucursales.");
      const row = await tx.monthPeriod.findUnique({ where: { tenantId_period: { tenantId: ctx.auth.tenantId, period } } });
      if (!row) throw notFound("Mes");
      await tx.$queryRaw`SELECT id FROM month_period WHERE tenant_id = ${ctx.auth.tenantId}::uuid AND id = ${row.id}::uuid FOR UPDATE`;
      const cur = await tx.monthPeriod.findUniqueOrThrow({ where: { id: row.id } });
      if (cur.status !== "CLOSED") throw conflict("NOT_CLOSED", "Ese mes no está cerrado.");
      const funded = await tx.fundAllocation.aggregate({ _sum: { amount: true }, where: { period } });
      if ((funded._sum.amount ?? new Prisma.Decimal(0)).gt(0)) throw conflict("MONTH_FUNDED", "Ese mes tiene utilidades ya asignadas a compras o retiros: revierte esos usos antes de reabrirlo.");
      await tx.monthPeriod.update({ where: { id: cur.id }, data: { status: "OPEN", closedAt: null, closedById: null, reopenedCount: cur.reopenedCount + 1 } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "finance.month_reopened", entityType: "month_period", entityId: cur.id, actorUserId: ctx.auth.userId, after: { period, version: cur.currentVersion, reason: input.reason } });
    });
    return this.get(ctx, period);
  }

  /** ¿Ese mes está cerrado? Los movimientos con fecha en un mes cerrado se rechazan. */
  async isClosed(tx: Tx, period: string): Promise<boolean> {
    return (await tx.monthPeriod.count({ where: { period, status: "CLOSED" } })) > 0;
  }
}
