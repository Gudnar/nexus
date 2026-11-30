import { Inject, Injectable } from "@nestjs/common";
import type { DailyCashBranch, DailyCashQuery, DailyCashReport } from "@erp/contracts";
import { Prisma, type BranchAccessLevel } from "@erp/db";
import { Clock } from "../access/clock";
import { localParts } from "../access/schedule";
import type { RequestContext } from "../common/request-context";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);

/** Instante en que empieza `date` (AAAA-MM-DD) en la zona horaria dada, sin depender de la zona del servidor. */
export function zonedMidnight(date: string, tz: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const offsetAt = (t: number) => {
    const p = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t));
    const g = (k: string) => Number(p.find((x) => x.type === k)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour"), g("minute"), g("second")) - t;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t); // segunda pasada: corrige si el cambio de hora cae entre las dos
  return new Date(t);
}
const nextDay = (date: string) => new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);

/**
 * Caja diaria: lo que pasó en las cajas de cada sucursal en un día (en la hora de la empresa), armado desde el libro de movimientos.
 * Los ingresos y gastos operativos salen por categoría; sus reversos restan de su categoría. Lo que se registró antes de que existieran
 * las categorías figura como «Sin categoría».
 */
@Injectable()
export class CashDailyService {
  constructor(@Inject(Clock) private readonly clock: Clock) {}

  async report(ctx: RequestContext, q: DailyCashQuery, minLevel: BranchAccessLevel = "VIEW"): Promise<DailyCashReport> {
    const tz = (await ctx.tenantInfo()).timezone;
    const date = q.date ?? localParts(this.clock.now(), tz).date;
    const from = zonedMidnight(date, tz);
    const to = zonedMidnight(nextDay(date), tz);
    return ctx.run(async (tx) => {
      const scope = (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel })).branchIds;
      const ids = q.branchId ? scope.filter((b) => b === q.branchId) : scope;
      if (ids.length === 0) return { date, branches: [] };
      const moves = await tx.cashMovement.findMany({
        where: { branchId: { in: ids }, createdAt: { gte: from, lt: to } },
        select: { branchId: true, sessionId: true, type: true, method: true, amount: true, sourceType: true, sourceId: true },
      });
      const entryIds = moves.filter((m) => m.sourceType === "FINANCE_ENTRY" && m.sourceId).map((m) => m.sourceId!);
      const entries = entryIds.length ? await tx.financeEntry.findMany({ where: { id: { in: entryIds } }, select: { id: true, kind: true, category: { select: { name: true } } } }) : [];
      const entry = new Map(entries.map((e) => [e.id, e]));
      const sessionIds = [...new Set(moves.map((m) => m.sessionId))];
      const sessions = sessionIds.length ? await tx.cashSession.findMany({ where: { id: { in: sessionIds } }, orderBy: { openedAt: "asc" }, include: { register: { select: { name: true } } } }) : [];
      const people = new Map((await tx.membership.findMany({ where: { userId: { in: [...new Set(sessions.map((s) => s.responsibleId))] } }, select: { userId: true, user: { select: { name: true } } } })).map((m) => [m.userId, m.user.name]));
      const branches = await tx.branch.findMany({ where: { id: { in: ids } }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } });

      return {
        date,
        branches: branches.filter((b) => q.branchId || moves.some((m) => m.branchId === b.id)).map((b): DailyCashBranch => {
          const mine = moves.filter((m) => m.branchId === b.id);
          const cash = mine.filter((m) => m.method === "CASH");
          const sum = (f: (m: (typeof cash)[number]) => boolean) => cash.filter(f).reduce((s, m) => s.add(m.amount), ZERO);
          const bucket = (kind: "INCOME" | "EXPENSE") => {
            const by = new Map<string, Prisma.Decimal>();
            const legacy = kind === "INCOME" ? "INCOME" : "EXPENSE";
            for (const m of cash) {
              const e = m.sourceType === "FINANCE_ENTRY" && m.sourceId ? entry.get(m.sourceId) : undefined;
              if (e ? e.kind !== kind : m.type !== legacy || m.sourceType !== null) continue;
              const name = e?.category.name ?? "Sin categoría";
              by.set(name, (by.get(name) ?? ZERO).add(kind === "EXPENSE" ? m.amount.neg() : m.amount));
            }
            const byCategory = [...by].sort((x, y) => y[1].comparedTo(x[1])).map(([name, amount]) => ({ name, amount: amount.toString() }));
            return { total: [...by.values()].reduce((s, v) => s.add(v), ZERO).toString(), byCategory };
          };
          const withEntry = (m: (typeof cash)[number]) => m.sourceType === "FINANCE_ENTRY";
          const other = new Map<string, { income: Prisma.Decimal; outflow: Prisma.Decimal }>();
          for (const m of mine.filter((x) => x.method !== "CASH")) {
            const o = other.get(m.method) ?? { income: ZERO, outflow: ZERO };
            if (m.amount.gt(0)) o.income = o.income.add(m.amount); else o.outflow = o.outflow.add(m.amount.neg());
            other.set(m.method, o);
          }
          return {
            branch: b,
            sessions: sessions.filter((s) => s.branchId === b.id).map((s) => ({
              id: s.id, code: s.code, registerName: s.register.name, responsible: people.get(s.responsibleId) ?? "—", status: s.status, openedAt: s.openedAt.toISOString(), closedAt: s.closedAt?.toISOString() ?? null,
            })),
            opening: sum((m) => m.type === "OPENING").toString(),
            cashSales: sum((m) => m.type === "SALE_PAYMENT").toString(),
            otherIncome: bucket("INCOME"),
            expenses: bucket("EXPENSE"),
            withdrawals: sum((m) => m.type === "WITHDRAWAL").neg().toString(),
            capitalPurchases: sum((m) => m.type === "EXPENSE" && m.sourceType === "FUND_USE").neg().toString(),
            supplierPayments: sum((m) => m.type === "SUPPLIER_PAYMENT").neg().toString(),
            refunds: sum((m) => m.type === "REFUND").neg().toString(),
            transfersNet: sum((m) => m.type === "TRANSFER_IN" || m.type === "TRANSFER_OUT").toString(),
            // Reversos de movimientos que no pasan por finanzas (p. ej. un retiro revertido).
            adjustments: sum((m) => m.type === "REVERSAL" && !withEntry(m)).toString(),
            cashTotal: sum(() => true).toString(),
            otherMethods: [...other].map(([method, v]) => ({ method: method as DailyCashBranch["otherMethods"][number]["method"], income: v.income.toString(), outflow: v.outflow.toString() })),
          };
        }),
      };
    });
  }
}
