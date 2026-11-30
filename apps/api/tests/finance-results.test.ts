import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { createDb, withTenant } from "@erp/db";
import { Clock } from "../src/access/clock";
import { addMonths, monthsBetween, sumFigures } from "../src/finance/results.service";
import { call, owner, setup, teardown, tokenFor, world } from "./support";

let admin: string, adminB: string, manager: string, cashier: string, clock: Clock;
let W1: string, W2: string, P: string, CUST: string;
let FOOD: string, TRANSPORT: string, OTHER_INCOME: string;

type M = "GET" | "POST";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body: body ?? (method === "POST" ? {} : undefined) });
const nowPeriod = () => new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" }).slice(0, 7);
/** El 15 del mes siguiente al real: desde ahí el mes real ya «terminó». */
const nextMonth15 = () => { const [y, m] = nowPeriod().split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m, 15, 16)); };
const sale = async (warehouseId: string, qty: number, paid = true) => {
  const d = await api(admin, "POST", "/sales/orders", { warehouseId, customerId: CUST, lines: [{ productId: P, quantity: qty }] });
  assert.equal(d.status, 201, JSON.stringify(d.json));
  const c = await api(admin, "POST", `/sales/orders/${d.json.id}/confirm`, { payments: paid ? [{ method: "TRANSFER", amount: qty * 10 }] : [] });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  return c.json as { id: string; lines: { id: string }[] };
};
const entry = (o: object) => api(admin, "POST", "/finance/entries", { branchId: world.a1, kind: "EXPENSE", method: "CASH", description: "Movimiento de prueba", ...o });
const results = async (token: string, qs = "") => (await api(token, "GET", `/finance/results${qs}`)).json as { period: string; status: string; version: number; source: string; ended: boolean; reopenedCount: number; company: any; branches: { branch: { id: string }; figures: any }[] }[];
const month = async (token: string, p = nowPeriod()) => (await api(token, "GET", `/finance/results/${p}`)).json;

before(async () => {
  await setup();
  clock = world.app.get(Clock);
  [admin, adminB, manager, cashier] = await Promise.all([tokenFor("admin.a@test.local"), tokenFor("admin.b@test.local"), tokenFor("multi@test.local", "empresa-a"), tokenFor("cajero@test.local")]);
  const UND = (await api(admin, "GET", "/catalog/units")).json.find((u: { code: string }) => u.code === "UND").id;
  W1 = (await api(admin, "POST", "/inventory/warehouses", { branchId: world.a1, code: "W1", name: "Principal" })).json.id;
  W2 = (await api(admin, "POST", "/inventory/warehouses", { branchId: world.a2, code: "W2", name: "Norte" })).json.id;
  const L1 = (await api(admin, "POST", "/pricing/lists", { code: "GEN", name: "General", priceMode: "WITHOUT_TAX" })).json.id;
  P = (await api(admin, "POST", "/catalog/products", { code: "P1", name: "Producto", baseUnitId: UND })).json.id;
  await call("PUT", `/api/v1/pricing/lists/${L1}/prices/${P}`, { token: admin, body: { tiers: [{ minQuantity: 1, unitPrice: 10 }] } });
  for (const w of [W1, W2]) await api(admin, "POST", "/inventory/adjustments", { warehouseId: w, reason: "Carga", lines: [{ productId: P, quantity: 500, unitCost: 5 }] });
  CUST = (await api(admin, "POST", "/sales/customers", { name: "Cliente", taxId: "1" })).json.id;
  const cats = (await api(admin, "GET", "/finance/categories")).json as { id: string; code: string }[];
  FOOD = cats.find((c) => c.code === "FOOD")!.id; TRANSPORT = cats.find((c) => c.code === "TRANSPORT")!.id; OTHER_INCOME = cats.find((c) => c.code === "OTHER_INCOME")!.id;
});
afterEach(() => clock.set(null));
after(async () => { clock.set(null); await teardown(); });

describe("utilidad del mes en curso", () => {
  it("las ventas, el costo, las devoluciones, las anulaciones y los gastos arman la utilidad por sucursal y de la empresa", async () => {
    await sale(W1, 10);                                  // A1: ingreso 100, costo 50
    const s2 = await sale(W1, 4);                        // A1: ingreso 40, costo 20
    const s3 = await sale(W2, 2);                        // A2: ingreso 20, costo 10
    const voided = await sale(W1, 3, false);             // sin cobrar y anulada en el mismo mes: no cuenta
    assert.equal((await api(admin, "POST", `/sales/orders/${voided.id}/void`, { reason: "Error de carga" })).status, 200);
    const ret = await api(admin, "POST", `/sales/orders/${s2.id}/returns`, { reason: "Defecto", lines: [{ saleLineId: s2.lines[0]!.id, quantity: 1 }], refund: { method: "TRANSFER" } });
    assert.equal(ret.status, 201, JSON.stringify(ret.json)); // devuelve 1: ingreso −10, costo −5
    void s3;
    assert.equal((await entry({ categoryId: FOOD, amount: 25, description: "Almuerzo" })).status, 201);
    assert.equal((await entry({ branchId: world.a2, categoryId: TRANSPORT, amount: 15, method: "TRANSFER", description: "Flete" })).status, 201);
    assert.equal((await entry({ kind: "INCOME", categoryId: OTHER_INCOME, amount: 30, description: "Cartón" })).status, 201);

    const m = await month(admin);
    assert.deepEqual([m.status, m.source, m.ended, m.version], ["OPEN", "LIVE", false, 0]);
    const c = m.company;
    assert.deepEqual([c.salesNet, c.returns, c.voids, c.revenue, c.cogs, c.gross], ["160", "10", "0", "150", "75", "75"]);
    assert.deepEqual([c.otherIncome.total, c.expenses.total, c.net, c.salesCount], ["30", "40", "65", 3]);
    assert.deepEqual(c.expenses.byCategory, [{ name: "Alimentación", amount: "25" }, { name: "Transporte", amount: "15" }]);
    const by = (id: string) => m.branches.find((b: { branch: { id: string } }) => b.branch.id === id).figures;
    assert.deepEqual([by(world.a1).net, by(world.a2).net, by(world.a3).net], ["70", "-5", "0"]);
    assert.equal(sumFigures(m.branches.map((b: { figures: unknown }) => b.figures)).net, c.net, "la empresa es la suma de sus sucursales");
  });

  it("la lista trae los meses pedidos y respeta el permiso y el alcance", async () => {
    const list = await results(admin, `?from=${addMonths(nowPeriod(), -2)}&to=${nowPeriod()}`);
    assert.deepEqual(list.map((r) => r.period), monthsBetween(addMonths(nowPeriod(), -2), nowPeriod()));
    assert.equal(list.at(-1)!.company.net, "65");
    assert.equal(list[0]!.company.net, "0");
    assert.equal((await api(cashier, "GET", "/finance/results")).status, 403);
    const mine = await month(manager);
    assert.deepEqual(mine.branches.map((b: { branch: { id: string } }) => b.branch.id).sort(), [world.a1, world.a2].sort());
    assert.equal(mine.company.net, "65", "A1 + A2; A3 no aporta");
    assert.equal((await api(admin, "GET", "/finance/results?from=2020-01&to=2026-12")).status, 400);
    assert.equal((await api(admin, "GET", "/finance/results/2026-13")).status, 400);
    assert.equal((await month(adminB)).company.net, "0", "otra empresa no ve nada de esta");
  });
});

describe("cierre del mes", () => {
  it("solo se cierra un mes que ya terminó, con permiso y con acceso a todas las sucursales", async () => {
    const early = await api(admin, "POST", `/finance/results/${nowPeriod()}/close`, {});
    assert.deepEqual([early.status, early.json.code], [409, "PERIOD_NOT_ENDED"]);
    clock.set(nextMonth15());
    assert.equal((await api(cashier, "POST", `/finance/results/${nowPeriod()}/close`, {})).status, 403);
    const scoped = await api(manager, "POST", `/finance/results/${nowPeriod()}/close`, {});
    assert.deepEqual([scoped.status, scoped.json.code], [403, "BRANCH_SCOPE"]);
  });

  it("cierra y congela: las ventas posteriores no cambian la foto", async () => {
    clock.set(nextMonth15());
    const r = await api(admin, "POST", `/finance/results/${nowPeriod()}/close`, { note: "Cierre de prueba" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.status, r.json.source, r.json.version, r.json.company.net], ["CLOSED", "SNAPSHOT", 1, "65"]);
    assert.equal((await api(admin, "POST", `/finance/results/${nowPeriod()}/close`, {})).json.code, "ALREADY_CLOSED");
    await sale(W1, 5); // otra venta con fecha real en el mes ya cerrado
    clock.set(nextMonth15());
    assert.equal((await month(admin)).company.net, "65", "la foto no se mueve");
    const row = await withTenant(owner, world.tenantA, (tx) => tx.monthClosing.findFirst({ where: { period: nowPeriod() } }));
    assert.equal(row!.netProfit.toString(), "65");
  });

  it("un mes cerrado rechaza movimientos con fecha en él", async () => {
    clock.set(nextMonth15());
    const r = await entry({ categoryId: TRANSPORT, amount: 9, method: "TRANSFER", occurredOn: `${nowPeriod()}-05`, description: "Gasto atrasado" });
    assert.deepEqual([r.status, r.json.code], [409, "PERIOD_CLOSED"]);
    assert.equal((await entry({ categoryId: TRANSPORT, amount: 9, method: "TRANSFER", description: "Gasto de hoy" })).status, 201, "con fecha de hoy (el mes siguiente) sí");
  });

  it("la base impide corregir o borrar la foto", async () => {
    const app = createDb(process.env.DATABASE_URL);
    try {
      await assert.rejects(withTenant(app, world.tenantA, (tx) => tx.$executeRaw`UPDATE month_closing SET net_profit = 999`), /permission denied/);
      await assert.rejects(withTenant(app, world.tenantA, (tx) => tx.$executeRaw`DELETE FROM month_closing`), /permission denied/);
    } finally { await app.$disconnect(); }
  });
});

describe("reapertura", () => {
  it("exige permiso y motivo; al reabrir el mes vuelve a calcularse y al cerrar nace otra versión", async () => {
    clock.set(nextMonth15());
    assert.equal((await api(manager, "POST", `/finance/results/${nowPeriod()}/reopen`, { reason: "Corregir" })).status, 403, "el gerente cierra pero no reabre");
    assert.equal((await api(admin, "POST", `/finance/results/${nowPeriod()}/reopen`, {})).status, 400);
    const r = await api(admin, "POST", `/finance/results/${nowPeriod()}/reopen`, { reason: "Faltaba una venta" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.status, r.json.source, r.json.reopenedCount], ["OPEN", "LIVE", 1]);
    assert.equal(r.json.company.net, "90", "ahora incluye la venta posterior de 5 unidades: 50 de ingreso − 25 de costo = +25 (el gasto de hoy es del mes siguiente)");
    assert.equal((await api(admin, "POST", `/finance/results/${nowPeriod()}/reopen`, { reason: "Otra vez" })).json.code, "NOT_CLOSED");
    const c = await api(admin, "POST", `/finance/results/${nowPeriod()}/close`, {});
    assert.deepEqual([c.json.status, c.json.version], ["CLOSED", 2]);
    const logs = await withTenant(owner, world.tenantA, (tx) => tx.auditLog.findMany({ where: { action: { in: ["finance.month_closed", "finance.month_reopened"] } }, orderBy: { occurredAt: "asc" } }));
    assert.deepEqual(logs.map((l: { action: string }) => l.action), ["finance.month_closed", "finance.month_reopened", "finance.month_closed"]);
    const history = await withTenant(owner, world.tenantA, (tx) => tx.monthClosing.findMany({ where: { period: nowPeriod() }, orderBy: { version: "asc" } }));
    assert.deepEqual(history.map((h: { version: number; netProfit: { toString(): string } }) => [h.version, h.netProfit.toString()]), [[1, "65"], [2, "90"]], "las dos fotos se conservan");
  });
});

describe("utilidades del calendario", () => {
  it("suma meses y arma rangos", () => {
    assert.equal(addMonths("2026-11", 1), "2026-12");
    assert.equal(addMonths("2026-12", 1), "2027-01");
    assert.equal(addMonths("2026-01", -1), "2025-12");
    assert.deepEqual(monthsBetween("2026-11", "2027-02"), ["2026-11", "2026-12", "2027-01", "2027-02"]);
  });
});
