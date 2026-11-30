import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { zonedMidnight } from "../src/cash/daily.service";
import { call, setup, teardown, tokenFor, world } from "./support";

let admin: string, adminB: string, cashier: string;
let BOX1: string, BOX2: string;
let cat: Record<string, string>;

type M = "GET" | "POST";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body: body ?? (method === "POST" ? {} : undefined) });
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv", { timeZone: "America/La_Paz" });
const entry = (token: string, o: object) => api(token, "POST", "/finance/entries", { branchId: world.a1, kind: "EXPENSE", method: "CASH", description: "Movimiento de prueba", ...o });
const daily = async (token: string, qs = "") => (await api(token, "GET", `/cash/daily${qs}`)).json;

before(async () => {
  await setup();
  [admin, adminB, cashier] = await Promise.all([tokenFor("admin.a@test.local"), tokenFor("admin.b@test.local"), tokenFor("cajero@test.local")]);
  const UND = (await api(admin, "GET", "/catalog/units")).json.find((u: { code: string }) => u.code === "UND").id;
  const W1 = (await api(admin, "POST", "/inventory/warehouses", { branchId: world.a1, code: "W1", name: "Principal" })).json.id;
  const L1 = (await api(admin, "POST", "/pricing/lists", { code: "GEN", name: "General", priceMode: "WITHOUT_TAX" })).json.id;
  const P = (await api(admin, "POST", "/catalog/products", { code: "P1", name: "Producto", baseUnitId: UND })).json.id;
  await call("PUT", `/api/v1/pricing/lists/${L1}/prices/${P}`, { token: admin, body: { tiers: [{ minQuantity: 1, unitPrice: 10 }] } });
  await api(admin, "POST", "/inventory/adjustments", { warehouseId: W1, reason: "Carga", lines: [{ productId: P, quantity: 100, unitCost: 5 }] });
  const cust = (await api(admin, "POST", "/sales/customers", { name: "Cliente", taxId: "1" })).json.id;
  BOX1 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA1", name: "Caja 1" })).json.id;
  BOX2 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA2", name: "Caja 2" })).json.id;
  const cats = (await api(admin, "GET", "/finance/categories")).json as { id: string; code: string }[];
  cat = Object.fromEntries(cats.map((c) => [c.code, c.id]));
  // día de trabajo: el cajero abre con 200, vende 30 en efectivo, y el administrador abre otra caja con 100
  const open = await api(cashier, "POST", "/cash/sessions", { registerId: BOX1, denominations: { "100": 2 } });
  assert.equal(open.status, 201, JSON.stringify(open.json));
  const d = await api(admin, "POST", "/sales/orders", { warehouseId: W1, customerId: cust, lines: [{ productId: P, quantity: 3 }] });
  assert.equal((await api(cashier, "POST", `/sales/orders/${d.json.id}/confirm`, { payments: [{ method: "CASH", amount: 30 }] })).status, 200);
  assert.equal((await api(admin, "POST", "/cash/sessions", { registerId: BOX2, denominations: { "100": 1 } })).status, 201);
});
after(teardown);

describe("límites del día", () => {
  it("el día empieza a medianoche en la zona de la empresa, no del servidor", () => {
    assert.equal(zonedMidnight("2026-11-27", "America/La_Paz").toISOString(), "2026-11-27T04:00:00.000Z");
    assert.equal(zonedMidnight("2026-11-27", "UTC").toISOString(), "2026-11-27T00:00:00.000Z");
    // cambio de hora: el 8 de marzo de 2026 Nueva York adelanta el reloj; el día siguiente ya está en horario de verano
    assert.equal(zonedMidnight("2026-03-08", "America/New_York").toISOString(), "2026-03-08T05:00:00.000Z");
    assert.equal(zonedMidnight("2026-03-09", "America/New_York").toISOString(), "2026-03-09T04:00:00.000Z");
  });
});

describe("caja diaria", () => {
  let foodEntry: string;
  it("arma el día con fondo, cobros, ingresos y gastos por categoría, retiros y otros medios", async () => {
    foodEntry = (await entry(cashier, { categoryId: cat["FOOD"], amount: 25, description: "Almuerzo" })).json.id;
    assert.ok(foodEntry);
    assert.equal((await entry(cashier, { categoryId: cat["TRANSPORT"], amount: 10, description: "Taxi" })).status, 201);
    assert.equal((await entry(cashier, { kind: "INCOME", categoryId: cat["OTHER_INCOME"], amount: 40, description: "Cartón reciclado" })).status, 201);
    assert.equal((await entry(cashier, { categoryId: cat["TRANSPORT"], amount: 5, method: "TRANSFER", description: "Flete por transferencia" })).status, 201);
    const s = (await api(cashier, "GET", "/cash/sessions/mine")).json[0].id;
    assert.equal((await api(cashier, "POST", `/cash/sessions/${s}/movements`, { type: "WITHDRAWAL", amount: 20, note: "Retiro a bóveda" })).status, 200);
    assert.equal((await api(cashier, "POST", `/cash/sessions/${s}/movements`, { type: "EXPENSE", amount: 7, note: "Gasto sin categoría" })).status, 200);

    const r = await daily(admin);
    assert.equal(r.date, day(0));
    const b = r.branches.find((x: { branch: { id: string } }) => x.branch.id === world.a1);
    assert.deepEqual([b.opening, b.cashSales, b.otherIncome.total, b.expenses.total, b.withdrawals], ["300", "30", "40", "42", "20"]);
    assert.deepEqual(b.expenses.byCategory, [{ name: "Alimentación", amount: "25" }, { name: "Transporte", amount: "10" }, { name: "Sin categoría", amount: "7" }]);
    assert.equal(b.cashTotal, "308", "300 + 30 + 40 − 42 − 20");
    assert.deepEqual(b.otherMethods, [{ method: "TRANSFER", income: "0", outflow: "5" }]);
    assert.equal(b.sessions.length, 2);
  });

  it("un reverso resta de su categoría y devuelve el efectivo", async () => {
    assert.equal((await api(admin, "POST", `/finance/entries/${foodEntry}/reverse`, { reason: "Error de digitación" })).status, 200);
    const b = (await daily(admin)).branches.find((x: { branch: { id: string } }) => x.branch.id === world.a1);
    assert.deepEqual(b.expenses.byCategory.find((c: { name: string }) => c.name === "Alimentación"), { name: "Alimentación", amount: "0" });
    assert.equal(b.expenses.total, "17");
    assert.equal(b.cashTotal, "333");
  });

  it("filtra por sucursal y por día; un día sin movimientos no trae sucursales", async () => {
    const a2 = await daily(admin, `?branchId=${world.a2}`);
    assert.equal(a2.branches.length, 1);
    assert.deepEqual([a2.branches[0].cashTotal, a2.branches[0].sessions.length], ["0", 0]);
    const yesterday = await daily(admin, `?date=${day(-1)}`);
    assert.ok(yesterday.branches, JSON.stringify(yesterday));
    assert.equal(yesterday.branches.length, 0);
    assert.equal((await api(admin, "GET", "/cash/daily?date=27-11-2026")).status, 400);
  });

  it("respeta el alcance: el cajero solo ve su sucursal y otra empresa no ve nada", async () => {
    const mine = await daily(cashier);
    assert.deepEqual(mine.branches.map((x: { branch: { id: string } }) => x.branch.id), [world.a1]);
    assert.equal((await daily(cashier, `?branchId=${world.a2}`)).branches.length, 0);
    assert.equal((await daily(adminB)).branches.length, 0);
  });
});
