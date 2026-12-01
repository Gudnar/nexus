import { Inject, Injectable } from "@nestjs/common";
import type { CashflowQuery, CashflowReport, CashflowRow, SalesReport, SalesReportQuery, SalesReportRow, TopCustomersQuery, TopCustomersReport } from "@erp/contracts";
import { Prisma, type Tx } from "@erp/db";
import { Clock } from "../access/clock";
import { localParts } from "../access/schedule";
import { badRequest } from "../admin/actor";
import type { RequestContext } from "../common/request-context";

const D = (v: Prisma.Decimal.Value | null | undefined) => new Prisma.Decimal(v ?? 0);
const ZERO = D(0);
const MAX_DAYS = 400;
const addDays = (date: string, n: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000);

/**
 * Reportes financieros de lectura: ventas (con costo y utilidad bruta) y flujo de caja. Solo suman lo que ya está registrado, en la hora de
 * la empresa y dentro de las sucursales a las que el usuario tiene acceso.
 */
@Injectable()
export class ReportsService {
  constructor(@Inject(Clock) private readonly clock: Clock) {}

  private async range(ctx: RequestContext, from?: string, to?: string): Promise<{ tz: string; from: string; to: string }> {
    const tz = (await ctx.tenantInfo()).timezone;
    const today = localParts(this.clock.now(), tz).date;
    const end = to ?? today;
    const start = from ?? addDays(end, -29);
    if (start > end) throw badRequest("RANGE_INVALID", "La fecha inicial no puede ser posterior a la final.");
    if (daysBetween(start, end) > MAX_DAYS) throw badRequest("RANGE_TOO_LONG", `El rango admite hasta ${MAX_DAYS} días.`);
    return { tz, from: start, to: end };
  }
  private async scope(ctx: RequestContext, tx: Tx, branchId?: string): Promise<string[]> {
    const ids = (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel: "VIEW" })).branchIds;
    return branchId ? ids.filter((b) => b === branchId) : ids;
  }

  // ───────────── Ventas ─────────────

  async sales(ctx: RequestContext, q: SalesReportQuery): Promise<SalesReport> {
    const { tz, from, to } = await this.range(ctx, q.from, q.to);
    const empty: SalesReport = { from, to, groupBy: q.groupBy, rows: [], totals: { count: 0, net: "0", tax: "0", total: "0", discount: "0", cost: "0", gross: "0", returnsNet: "0", returnsCost: "0" } };
    return ctx.run(async (tx) => {
      const ids = await this.scope(ctx, tx, q.branchId);
      if (ids.length === 0) return empty;
      const scope = Prisma.join(ids.map((b) => Prisma.sql`${b}::uuid`));
      const lo = `${from} 00:00:00`;
      const hi = `${addDays(to, 1)} 00:00:00`;
      const local = (col: string) => Prisma.sql`((${Prisma.raw(col)} AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`;
      const f = Prisma.sql`f AS (
        SELECT s.id, s.branch_id, s.seller_id, s.customer_id, s.net_total, s.tax_total, s.total, s.discount_total, ${local("s.confirmed_at")} AS lt
          FROM sale s WHERE s.status = 'CONFIRMED' AND s.confirmed_at IS NOT NULL AND s.branch_id IN (${scope})
      ), g AS (SELECT * FROM f WHERE lt >= ${lo}::timestamp AND lt < ${hi}::timestamp)`;
      const cost = Prisma.sql`LEFT JOIN LATERAL (SELECT SUM(l.cost_total) AS cost FROM sale_line l WHERE l.sale_id = g.id) c ON true`;

      type R = { key: string; label: string | null; n: number; qty: Prisma.Decimal | null; net: Prisma.Decimal; tax: Prisma.Decimal; total: Prisma.Decimal; discount: Prisma.Decimal; cost: Prisma.Decimal };
      let rows: R[];
      if (q.groupBy === "day" || q.groupBy === "month") {
        const fmt = q.groupBy === "day" ? "YYYY-MM-DD" : "YYYY-MM";
        rows = await tx.$queryRaw<R[]>(Prisma.sql`WITH ${f} SELECT to_char(g.lt, ${fmt}) AS key, NULL::text AS label, COUNT(*)::int AS n, NULL::numeric AS qty, SUM(g.net_total) AS net, SUM(g.tax_total) AS tax, SUM(g.total) AS total, SUM(g.discount_total) AS discount, COALESCE(SUM(c.cost), 0) AS cost FROM g ${cost} GROUP BY 1 ORDER BY 1`);
      } else if (q.groupBy === "branch") {
        rows = await tx.$queryRaw<R[]>(Prisma.sql`WITH ${f} SELECT g.branch_id::text AS key, b.name AS label, COUNT(*)::int AS n, NULL::numeric AS qty, SUM(g.net_total) AS net, SUM(g.tax_total) AS tax, SUM(g.total) AS total, SUM(g.discount_total) AS discount, COALESCE(SUM(c.cost), 0) AS cost FROM g JOIN branch b ON b.id = g.branch_id ${cost} GROUP BY g.branch_id, b.name ORDER BY SUM(g.net_total) DESC`);
      } else if (q.groupBy === "seller") {
        rows = await tx.$queryRaw<R[]>(Prisma.sql`WITH ${f} SELECT COALESCE(g.seller_id::text, '-') AS key, NULL::text AS label, COUNT(*)::int AS n, NULL::numeric AS qty, SUM(g.net_total) AS net, SUM(g.tax_total) AS tax, SUM(g.total) AS total, SUM(g.discount_total) AS discount, COALESCE(SUM(c.cost), 0) AS cost FROM g ${cost} GROUP BY 1 ORDER BY SUM(g.net_total) DESC`);
        const names = new Map((await tx.membership.findMany({ where: { userId: { in: rows.map((r) => r.key).filter((k) => k !== "-") } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
        for (const r of rows) r.label = r.key === "-" ? "Sin vendedor" : names.get(r.key) ?? "—";
      } else if (q.groupBy === "customer") {
        rows = await tx.$queryRaw<R[]>(Prisma.sql`WITH ${f} SELECT COALESCE(g.customer_id::text, '-') AS key, COALESCE(cu.code || ' · ' || cu.name, 'Sin cliente') AS label, COUNT(*)::int AS n, NULL::numeric AS qty, SUM(g.net_total) AS net, SUM(g.tax_total) AS tax, SUM(g.total) AS total, SUM(g.discount_total) AS discount, COALESCE(SUM(c.cost), 0) AS cost FROM g LEFT JOIN customer cu ON cu.id = g.customer_id ${cost} GROUP BY g.customer_id, cu.code, cu.name ORDER BY SUM(g.net_total) DESC`);
      } else if (q.groupBy === "product") {
        rows = await tx.$queryRaw<R[]>(Prisma.sql`WITH ${f} SELECT p.id::text AS key, p.code || ' · ' || p.name AS label, COUNT(DISTINCT l.sale_id)::int AS n, SUM(l.quantity) AS qty, SUM(l.net_amount) AS net, SUM(l.tax_amount) AS tax, SUM(l.total_amount) AS total, 0::numeric AS discount, COALESCE(SUM(l.cost_total), 0) AS cost FROM g JOIN sale_line l ON l.sale_id = g.id JOIN product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id GROUP BY p.id, p.code, p.name ORDER BY SUM(l.net_amount) DESC LIMIT 500`);
      } else {
        rows = await tx.$queryRaw<R[]>(Prisma.sql`WITH ${f} SELECT pay.method::text AS key, NULL::text AS label, COUNT(*)::int AS n, NULL::numeric AS qty, 0::numeric AS net, 0::numeric AS tax, SUM(pay.amount) AS total, 0::numeric AS discount, 0::numeric AS cost FROM g JOIN payment pay ON pay.sale_id = g.id GROUP BY pay.method ORDER BY SUM(pay.amount) DESC`);
      }

      const tot = await tx.$queryRaw<{ n: number; net: Prisma.Decimal; tax: Prisma.Decimal; total: Prisma.Decimal; discount: Prisma.Decimal; cost: Prisma.Decimal }[]>(Prisma.sql`
        WITH ${f} SELECT COUNT(*)::int AS n, COALESCE(SUM(g.net_total), 0) AS net, COALESCE(SUM(g.tax_total), 0) AS tax, COALESCE(SUM(g.total), 0) AS total, COALESCE(SUM(g.discount_total), 0) AS discount, COALESCE(SUM(c.cost), 0) AS cost FROM g ${cost}`);
      const ret = await tx.$queryRaw<{ net: Prisma.Decimal; cost: Prisma.Decimal }[]>(Prisma.sql`
        SELECT COALESCE(SUM(r.net_total), 0) AS net, COALESCE(SUM((SELECT SUM(l.cost_total) FROM sale_return_line l WHERE l.return_id = r.id)), 0) AS cost
          FROM sale_return r WHERE r.branch_id IN (${scope}) AND ${local("r.created_at")} >= ${lo}::timestamp AND ${local("r.created_at")} < ${hi}::timestamp`);
      const t = tot[0]!;
      const toRow = (r: R): SalesReportRow => ({
        key: r.key, label: r.label ?? r.key, count: r.n, qty: r.qty?.toString() ?? null, net: D(r.net).toString(), tax: D(r.tax).toString(), total: D(r.total).toString(),
        discount: D(r.discount).toString(), cost: D(r.cost).toString(), gross: D(r.net).sub(D(r.cost)).toString(),
      });
      return {
        from, to, groupBy: q.groupBy, rows: rows.map(toRow),
        totals: { count: t.n, net: D(t.net).toString(), tax: D(t.tax).toString(), total: D(t.total).toString(), discount: D(t.discount).toString(), cost: D(t.cost).toString(), gross: D(t.net).sub(D(t.cost)).toString(), returnsNet: D(ret[0]?.net).toString(), returnsCost: D(ret[0]?.cost).toString() },
      };
    });
  }

  // ───────────── Ranking de clientes ─────────────

  /**
   * Clientes que más compran. Compra = ventas confirmadas sin impuestos del periodo menos las devoluciones del mismo periodo hechas sobre esas
   * ventas. Las ventas sin cliente (mostrador) no entran al ranking pero se informan aparte. Ordena por monto o por cantidad de compras.
   */
  async topCustomers(ctx: RequestContext, q: TopCustomersQuery): Promise<TopCustomersReport> {
    const { tz, from, to } = await this.range(ctx, q.from, q.to);
    const zero = { customers: 0, count: 0, net: "0", returns: "0", purchases: "0", anonymousCount: 0, anonymousNet: "0", periodNet: "0", topPurchases: "0" };
    return ctx.run(async (tx) => {
      const ids = await this.scope(ctx, tx, q.branchId);
      if (ids.length === 0) return { from, to, rankBy: q.rankBy, limit: q.limit, rows: [], totals: zero };
      const scope = Prisma.join(ids.map((b) => Prisma.sql`${b}::uuid`));
      const lo = `${from} 00:00:00`;
      const hi = `${addDays(to, 1)} 00:00:00`;
      const local = (col: string) => Prisma.sql`((${Prisma.raw(col)} AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`;
      type R = { id: string | null; n: number; net: Prisma.Decimal; cost: Prisma.Decimal; last: string };
      const sales = await tx.$queryRaw<R[]>(Prisma.sql`
        WITH f AS (SELECT s.id, s.customer_id, s.net_total, ${local("s.confirmed_at")} AS lt FROM sale s WHERE s.status = 'CONFIRMED' AND s.confirmed_at IS NOT NULL AND s.branch_id IN (${scope})),
             g AS (SELECT * FROM f WHERE lt >= ${lo}::timestamp AND lt < ${hi}::timestamp)
        SELECT g.customer_id::text AS id, COUNT(*)::int AS n, SUM(g.net_total) AS net,
               COALESCE(SUM((SELECT SUM(l.cost_total) FROM sale_line l WHERE l.sale_id = g.id)), 0) AS cost, to_char(MAX(g.lt), 'YYYY-MM-DD') AS last
          FROM g GROUP BY g.customer_id`);
      const rets = await tx.$queryRaw<{ id: string; net: Prisma.Decimal }[]>(Prisma.sql`
        SELECT s.customer_id::text AS id, SUM(r.net_total) AS net
          FROM sale_return r JOIN sale s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id
         WHERE r.branch_id IN (${scope}) AND s.customer_id IS NOT NULL
           AND ${local("r.created_at")} >= ${lo}::timestamp AND ${local("r.created_at")} < ${hi}::timestamp
         GROUP BY s.customer_id`);
      const retBy = new Map(rets.map((r) => [r.id, D(r.net)]));
      const anon = sales.find((r) => r.id === null);
      const named = sales.filter((r) => r.id !== null);
      const periodNet = sales.reduce((s, r) => s.add(r.net), ZERO);
      const rowsAll = named.map((r) => {
        const returns = retBy.get(r.id!) ?? ZERO;
        return { r, returns, purchases: D(r.net).sub(returns) };
      });
      rowsAll.sort((a, b) => (q.rankBy === "count" ? b.r.n - a.r.n || b.purchases.cmp(a.purchases) : b.purchases.cmp(a.purchases) || b.r.n - a.r.n));
      const top = rowsAll.slice(0, q.limit);
      const info = top.length
        ? await tx.customer.findMany({ where: { id: { in: top.map((x) => x.r.id!) } }, select: { id: true, code: true, name: true, taxId: true } })
        : [];
      const byId = new Map(info.map((c) => [c.id, c]));
      const rows = top.map((x, i) => {
        const c = byId.get(x.r.id!);
        return {
          rank: i + 1, customerId: x.r.id!, code: c?.code ?? "—", name: c?.name ?? "—", taxId: c?.taxId ?? null,
          count: x.r.n, net: D(x.r.net).toString(), returns: x.returns.toString(), purchases: x.purchases.toString(), cost: D(x.r.cost).toString(),
          gross: D(x.r.net).sub(D(x.r.cost)).toString(), avgTicket: x.r.n ? D(x.r.net).div(x.r.n).toDecimalPlaces(2).toString() : "0",
          share: periodNet.gt(0) ? x.purchases.div(periodNet).mul(100).toDecimalPlaces(1).toString() : "0", lastPurchase: x.r.last,
        };
      });
      const sum = (pick: (x: (typeof rowsAll)[number]) => Prisma.Decimal) => rowsAll.reduce((s, x) => s.add(pick(x)), ZERO);
      return {
        from, to, rankBy: q.rankBy, limit: q.limit, rows,
        totals: {
          customers: named.length, count: named.reduce((s, r) => s + r.n, 0), net: sum((x) => D(x.r.net)).toString(), returns: sum((x) => x.returns).toString(),
          purchases: sum((x) => x.purchases).toString(), anonymousCount: anon?.n ?? 0, anonymousNet: D(anon?.net).toString(), periodNet: periodNet.toString(),
          topPurchases: top.reduce((s, x) => s.add(x.purchases), ZERO).toString(),
        },
      };
    });
  }

  // ───────────── Flujo de caja ─────────────

  /** Entradas y salidas de las cajas por período y concepto. No incluye el fondo inicial ni los traspasos entre cajas (no son flujo del negocio). */
  async cashflow(ctx: RequestContext, q: CashflowQuery): Promise<CashflowReport> {
    const { tz, from, to } = await this.range(ctx, q.from, q.to);
    const figs = (a: Record<string, Prisma.Decimal>) => {
      const inflow = Object.values(a).reduce((s, v) => (v.gt(0) ? s.add(v) : s), ZERO);
      const outflow = Object.values(a).reduce((s, v) => (v.lt(0) ? s.add(v.neg()) : s), ZERO);
      const g = (k: string) => (a[k] ?? ZERO).toString();
      return { sales: g("SALES"), income: g("INCOME"), expenses: g("EXPENSE"), capital: g("CAPITAL"), withdrawals: g("WITHDRAWAL"), suppliers: g("SUPPLIERS"), refunds: g("REFUNDS"), reversals: g("REVERSALS"), inflow: inflow.toString(), outflow: outflow.toString(), net: inflow.sub(outflow).toString() };
    };
    return ctx.run(async (tx) => {
      const ids = await this.scope(ctx, tx, q.branchId);
      const zero = figs({});
      if (ids.length === 0) return { from, to, groupBy: q.groupBy, rows: [], totals: zero };
      const scope = Prisma.join(ids.map((b) => Prisma.sql`${b}::uuid`));
      const fmt = q.groupBy === "day" ? "YYYY-MM-DD" : "YYYY-MM";
      const lt = Prisma.sql`((m.created_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`;
      const rows = await tx.$queryRaw<{ k: string; concept: string; amount: Prisma.Decimal }[]>(Prisma.sql`
        SELECT to_char(${lt}, ${fmt}) AS k,
               CASE WHEN m.type = 'SALE_PAYMENT' THEN 'SALES' WHEN m.type = 'INCOME' THEN 'INCOME'
                    WHEN m.type = 'EXPENSE' AND m.source_type = 'FUND_USE' THEN 'CAPITAL' WHEN m.type = 'EXPENSE' THEN 'EXPENSE'
                    WHEN m.type = 'WITHDRAWAL' THEN 'WITHDRAWAL' WHEN m.type = 'SUPPLIER_PAYMENT' THEN 'SUPPLIERS' WHEN m.type = 'REFUND' THEN 'REFUNDS' ELSE 'REVERSALS' END AS concept,
               SUM(m.amount) AS amount
          FROM cash_movement m
         WHERE m.branch_id IN (${scope}) AND m.type NOT IN ('OPENING', 'TRANSFER_IN', 'TRANSFER_OUT')
           AND ${lt} >= ${`${from} 00:00:00`}::timestamp AND ${lt} < ${`${addDays(to, 1)} 00:00:00`}::timestamp
           ${q.method ? Prisma.sql`AND m.method = ${q.method}::"PaymentMethod"` : Prisma.empty}
         GROUP BY 1, 2 ORDER BY 1`);
      const byPeriod = new Map<string, Record<string, Prisma.Decimal>>();
      for (const r of rows) {
        const p = byPeriod.get(r.k) ?? {};
        p[r.concept] = (p[r.concept] ?? ZERO).add(r.amount);
        byPeriod.set(r.k, p);
      }
      const sumRows = [...byPeriod].map(([period, a]): CashflowRow => ({ period, ...figs(a) }));
      const sum = (pick: (r: CashflowRow) => string) => sumRows.reduce((s, r) => s.add(pick(r)), ZERO).toString();
      return {
        from, to, groupBy: q.groupBy, rows: sumRows,
        totals: { sales: sum((r) => r.sales), income: sum((r) => r.income), expenses: sum((r) => r.expenses), capital: sum((r) => r.capital), withdrawals: sum((r) => r.withdrawals), suppliers: sum((r) => r.suppliers), refunds: sum((r) => r.refunds), reversals: sum((r) => r.reversals), inflow: sum((r) => r.inflow), outflow: sum((r) => r.outflow), net: sum((r) => r.net) },
      };
    });
  }
}
