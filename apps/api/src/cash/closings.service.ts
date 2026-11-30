import { Inject, Injectable } from "@nestjs/common";
import type { CashClosingList, CashClosingQuery, CashClosingRow, CashCountList, CashCountQuery } from "@erp/contracts";
import { Prisma, type Tx } from "@erp/db";
import type { RequestContext } from "../common/request-context";
import { zonedMidnight } from "./daily.service";

const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const ZERO = D(0);
const nextDay = (date: string) => new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const MAX_TOTALS = 5000;

type LatestCount = { session_id: string; expected_cash: Prisma.Decimal; counted_cash: Prisma.Decimal; difference: Prisma.Decimal };
type LatestDiff = { session_id: string; status: string; justification: string | null; decision_note: string | null };

/**
 * Cierres y arqueos: el historial de turnos cerrados (o esperando decisión por una diferencia) con lo esperado, lo contado y la diferencia,
 * y el registro de los arqueos. Solo lee lo que ya guarda caja; decidir una diferencia, cerrar o reabrir sigue siendo de Cajas y turnos.
 */
@Injectable()
export class CashClosingsService {
  private async scope(ctx: RequestContext, tx: Tx, branchId?: string): Promise<string[]> {
    const ids = (await ctx.branchScope(tx, { allowAll: true, defaultToAll: true, minLevel: "VIEW" })).branchIds;
    return branchId ? ids.filter((b) => b === branchId) : ids;
  }

  private async names(tx: Tx, ids: string[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids.filter(Boolean))];
    if (uniq.length === 0) return new Map();
    const rows = await tx.membership.findMany({ where: { userId: { in: uniq } }, select: { userId: true, user: { select: { name: true } } } });
    return new Map(rows.map((m) => [m.userId, m.user.name]));
  }

  private async latest(tx: Tx, sessionIds: string[]): Promise<{ counts: Map<string, LatestCount>; diffs: Map<string, LatestDiff> }> {
    if (sessionIds.length === 0) return { counts: new Map(), diffs: new Map() };
    const list = Prisma.join(sessionIds.map((s) => Prisma.sql`${s}::uuid`));
    const counts = await tx.$queryRaw<LatestCount[]>(Prisma.sql`
      SELECT DISTINCT ON (c.session_id) c.session_id, c.expected_cash, c.counted_cash, c.difference
        FROM cash_count c WHERE c.is_closing AND c.session_id IN (${list}) ORDER BY c.session_id, c.counted_at DESC`);
    const diffs = await tx.$queryRaw<LatestDiff[]>(Prisma.sql`
      SELECT DISTINCT ON (d.session_id) d.session_id, d.status::text AS status, d.justification, d.decision_note
        FROM cash_difference d WHERE d.session_id IN (${list}) ORDER BY d.session_id, d.created_at DESC`);
    return { counts: new Map(counts.map((c) => [c.session_id, c])), diffs: new Map(diffs.map((d) => [d.session_id, d])) };
  }

  async list(ctx: RequestContext, q: CashClosingQuery): Promise<CashClosingList> {
    const tz = (await ctx.tenantInfo()).timezone;
    return ctx.run(async (tx) => {
      const ids = await this.scope(ctx, tx, q.branchId);
      const empty: CashClosingList = { items: [], total: 0, page: q.page, pageSize: q.pageSize, totals: { sessions: 0, withDifference: 0, surplus: "0", shortage: "0", pending: 0 } };
      if (ids.length === 0) return empty;
      const where: Prisma.CashSessionWhereInput = {
        branchId: { in: ids }, status: q.status ? q.status : { in: ["CLOSING", "CLOSED"] },
        ...(q.registerId ? { registerId: q.registerId } : {}),
        ...(q.from || q.to ? { openedAt: { ...(q.from ? { gte: zonedMidnight(q.from, tz) } : {}), ...(q.to ? { lt: zonedMidnight(nextDay(q.to), tz) } : {}) } } : {}),
      };
      // Para totales y para «solo con diferencia» se mira todo lo filtrado (con tope), no solo la página.
      const all = await tx.cashSession.findMany({ where, select: { id: true, status: true }, orderBy: { openedAt: "desc" }, take: MAX_TOTALS });
      const { counts, diffs } = await this.latest(tx, all.map((s) => s.id));
      const diffOf = (id: string) => counts.get(id)?.difference ?? ZERO;
      const matching = q.onlyDifferences === "true" ? all.filter((s) => !D(diffOf(s.id)).isZero()) : all;
      let surplus = ZERO, shortage = ZERO, withDifference = 0, pending = 0;
      for (const s of matching) {
        const d = D(diffOf(s.id));
        if (d.gt(0)) surplus = surplus.add(d); else if (d.lt(0)) shortage = shortage.add(d.neg());
        if (!d.isZero()) withDifference++;
        if (diffs.get(s.id)?.status === "PENDING") pending++;
      }

      const pageIds = matching.slice((q.page - 1) * q.pageSize, q.page * q.pageSize).map((s) => s.id);
      const rows = pageIds.length ? await tx.cashSession.findMany({ where: { id: { in: pageIds } }, include: { register: { select: { code: true, name: true } } } }) : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      const branches = new Map((await tx.branch.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } })).map((b) => [b.id, b]));
      const closings = pageIds.length ? await tx.cashClosing.findMany({ where: { sessionId: { in: pageIds } }, orderBy: { version: "asc" }, select: { sessionId: true, version: true, closedById: true, snapshot: true } }) : [];
      const people = await this.names(tx, [...rows.map((r) => r.responsibleId), ...closings.map((c) => c.closedById ?? "")]);

      const items = pageIds.map((id): CashClosingRow => {
        const s = byId.get(id)!;
        const own = closings.filter((c) => c.sessionId === id);
        const last = own.at(-1);
        const snap = last?.snapshot as { expectedCash?: string; countedCash?: string; difference?: string } | undefined;
        const c = counts.get(id);
        const dd = diffs.get(id);
        const expected = snap?.expectedCash ?? c?.expected_cash?.toString() ?? null;
        const counted = snap?.countedCash ?? c?.counted_cash?.toString() ?? null;
        const diff = snap?.difference ?? c?.difference?.toString() ?? null;
        return {
          sessionId: s.id, code: s.code, branch: branches.get(s.branchId)!, register: s.register, responsible: people.get(s.responsibleId) ?? "—", status: s.status,
          openedAt: s.openedAt.toISOString(), closedAt: s.closedAt?.toISOString() ?? null, expectedCash: expected, countedCash: counted, difference: diff,
          differenceStatus: (dd?.status as CashClosingRow["differenceStatus"] | undefined) ?? "NONE", justification: dd?.justification ?? null, decisionNote: dd?.decision_note ?? null,
          closedBy: last?.closedById ? people.get(last.closedById) ?? "—" : null, versions: own.length, reopenedCount: s.reopenedCount,
        };
      });
      return { items, total: matching.length, page: q.page, pageSize: q.pageSize, totals: { sessions: matching.length, withDifference, surplus: surplus.toString(), shortage: shortage.toString(), pending } };
    });
  }

  async counts(ctx: RequestContext, q: CashCountQuery): Promise<CashCountList> {
    const tz = (await ctx.tenantInfo()).timezone;
    return ctx.run(async (tx) => {
      const ids = await this.scope(ctx, tx, q.branchId);
      if (ids.length === 0) return { items: [], total: 0, page: q.page, pageSize: q.pageSize };
      const where: Prisma.CashCountWhereInput = {
        session: { branchId: { in: ids }, ...(q.registerId ? { registerId: q.registerId } : {}) },
        ...(q.from || q.to ? { countedAt: { ...(q.from ? { gte: zonedMidnight(q.from, tz) } : {}), ...(q.to ? { lt: zonedMidnight(nextDay(q.to), tz) } : {}) } } : {}),
      };
      const [rows, total] = await Promise.all([
        tx.cashCount.findMany({ where, orderBy: { countedAt: "desc" }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { session: { select: { id: true, code: true, branchId: true, register: { select: { name: true } } } } } }),
        tx.cashCount.count({ where }),
      ]);
      const branches = new Map((await tx.branch.findMany({ where: { id: { in: ids } }, select: { id: true, code: true, name: true } })).map((b) => [b.id, b]));
      const people = await this.names(tx, rows.map((r) => r.countedById ?? ""));
      return {
        items: rows.map((r) => ({
          id: r.id, at: r.countedAt.toISOString(), sessionId: r.session.id, sessionCode: r.session.code, branch: branches.get(r.session.branchId)!, registerName: r.session.register.name,
          counter: r.countedById ? people.get(r.countedById) ?? "—" : "—", expectedCash: r.expectedCash.toString(), countedCash: r.countedCash.toString(), difference: r.difference.toString(), note: r.note, isClosing: r.isClosing,
        })),
        total, page: q.page, pageSize: q.pageSize,
      };
    });
  }
}
