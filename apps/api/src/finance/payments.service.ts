import { Injectable } from "@nestjs/common";
import type { PaymentLedgerList, PaymentLedgerQuery, PaymentLedgerRow } from "@erp/contracts";
import { Prisma } from "@erp/db";
import { zonedMidnight } from "../cash/daily.service";
import type { RequestContext } from "../common/request-context";

const nextDay = (date: string) => new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

interface Row { kind: string; id: string; at: Date; branch_id: string | null; branch_name: string | null; method: string; amount: Prisma.Decimal; direction: string; document: string | null; party: string | null; reference: string | null; register: string | null }

/**
 * Pagos: un solo registro con los cobros a clientes, los pagos a proveedores y los reintegros por devoluciones, con filtros y totales
 * por medio de pago. Solo lee lo que ya guardan ventas y compras; no cambia nada.
 */
@Injectable()
export class PaymentsLedgerService {
  async list(ctx: RequestContext, q: PaymentLedgerQuery): Promise<PaymentLedgerList> {
    const tz = (await ctx.tenantInfo()).timezone;
    return ctx.run(async (tx) => {
      const visible = (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel: "VIEW" })).branchIds;
      const ids = q.branchId ? visible.filter((b) => b === q.branchId) : visible;
      const empty: PaymentLedgerList = { items: [], total: 0, page: q.page, pageSize: q.pageSize, totals: { in: "0", out: "0", net: "0", byMethod: [] } };
      if (ids.length === 0) return empty;

      const scope = Prisma.join(ids.map((b) => Prisma.sql`${b}::uuid`));
      const union = Prisma.sql`
        SELECT 'SALE_PAYMENT'::text AS kind, 'IN'::text AS direction, p.id, p.received_at AS at, p.branch_id, p.method::text AS method, p.amount, p.reference,
               s.code AS document, COALESCE(c.name, 'Consumidor final') AS party, p.cash_session_id
          FROM payment p JOIN sale s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id LEFT JOIN customer c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
        UNION ALL
        SELECT 'SUPPLIER_PAYMENT', 'OUT', sp.id, sp.paid_at, sp.branch_id, sp.method::text, sp.amount, sp.reference, sp.code, su.name, sp.cash_session_id
          FROM supplier_payment sp JOIN supplier su ON su.tenant_id = sp.tenant_id AND su.id = sp.supplier_id
        UNION ALL
        SELECT 'REFUND', 'OUT', r.id, r.created_at, r.branch_id, r.method::text, r.amount, r.reference, sr.code, COALESCE(c.name, 'Consumidor final'), r.cash_session_id
          FROM refund r JOIN sale_return sr ON sr.tenant_id = r.tenant_id AND sr.id = r.return_id JOIN sale s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id
          LEFT JOIN customer c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id`;
      const needle = q.q ? `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
      const filters = Prisma.sql`u.branch_id IN (${scope})
        ${q.from ? Prisma.sql`AND u.at >= ${zonedMidnight(q.from, tz).toISOString()}::timestamp` : Prisma.empty}
        ${q.to ? Prisma.sql`AND u.at < ${zonedMidnight(nextDay(q.to), tz).toISOString()}::timestamp` : Prisma.empty}
        ${q.method ? Prisma.sql`AND u.method = ${q.method}` : Prisma.empty}
        ${q.kind ? Prisma.sql`AND u.kind = ${q.kind}` : Prisma.empty}
        ${needle ? Prisma.sql`AND (u.document ILIKE ${needle} OR u.party ILIKE ${needle} OR u.reference ILIKE ${needle})` : Prisma.empty}`;

      const [rows, count, sums] = await Promise.all([
        tx.$queryRaw<Row[]>(Prisma.sql`
          WITH u AS (${union})
          SELECT u.kind, u.id, u.at, u.branch_id, b.name AS branch_name, u.method, ROUND(u.amount, 2) AS amount, u.direction, u.document, u.party, u.reference, cr.name AS register
            FROM u LEFT JOIN branch b ON b.id = u.branch_id
                   LEFT JOIN cash_session cs ON cs.id = u.cash_session_id LEFT JOIN cash_register cr ON cr.tenant_id = cs.tenant_id AND cr.id = cs.register_id
           WHERE ${filters} ORDER BY u.at DESC, u.id LIMIT ${q.pageSize} OFFSET ${(q.page - 1) * q.pageSize}`),
        tx.$queryRaw<{ n: number }[]>(Prisma.sql`WITH u AS (${union}) SELECT COUNT(*)::int AS n FROM u WHERE ${filters}`),
        tx.$queryRaw<{ method: string; direction: string; amount: Prisma.Decimal }[]>(Prisma.sql`
          WITH u AS (${union}) SELECT u.method, u.direction, ROUND(SUM(u.amount), 2) AS amount FROM u WHERE ${filters} GROUP BY u.method, u.direction ORDER BY u.method`),
      ]);

      let tin = D(0), tout = D(0);
      const by = new Map<string, { in: Prisma.Decimal; out: Prisma.Decimal }>();
      for (const s of sums) {
        const m = by.get(s.method) ?? { in: D(0), out: D(0) };
        if (s.direction === "IN") { m.in = m.in.add(s.amount); tin = tin.add(s.amount); } else { m.out = m.out.add(s.amount); tout = tout.add(s.amount); }
        by.set(s.method, m);
      }
      return {
        items: rows.map((r): PaymentLedgerRow => ({
          kind: r.kind as PaymentLedgerRow["kind"], id: r.id, at: r.at.toISOString(), branch: r.branch_id ? { id: r.branch_id, name: r.branch_name ?? "—" } : null, method: r.method as PaymentLedgerRow["method"],
          amount: r.amount.toString(), direction: r.direction as "IN" | "OUT", document: r.document, party: r.party, reference: r.reference, register: r.register,
        })),
        total: count[0]?.n ?? 0, page: q.page, pageSize: q.pageSize,
        totals: { in: tin.toString(), out: tout.toString(), net: tin.sub(tout).toString(), byMethod: [...by].map(([method, v]) => ({ method: method as PaymentLedgerRow["method"], in: v.in.toString(), out: v.out.toString() })) },
      };
    });
  }
}
