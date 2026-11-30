import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { addMember, createDb, withTenant } from "@erp/db";
import { PasswordService } from "../src/auth/password.service";
import { Clock } from "../src/access/clock";
import { addMonths } from "../src/finance/results.service";
import { call, owner, PW, setup, teardown, tokenFor, world } from "./support";

let admin: string, adminB: string, cashier: string, manager: string, fullManager: string, clock: Clock;
let BOX1: string;
let INCOME: string, FOOD: string;

type M = "GET" | "POST";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body: body ?? (method === "POST" ? {} : undefined) });
const P = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" }).slice(0, 7);
const PREV = addMonths(P, -1);
const nextMonth15 = () => { const [y, m] = P.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m, 15, 16)); };
const entry = (o: object) => api(admin, "POST", "/finance/entries", { branchId: world.a1, kind: "EXPENSE", method: "TRANSFER", description: "Movimiento de prueba", ...o });
const buy = (token: string, o: object = {}) => api(token, "POST", "/finance/fund/capital-purchases", { branchId: world.a1, title: "Horno industrial", assetKind: "MACHINE", amount: 100, method: "TRANSFER", ...o });
const withdraw = (token: string, o: object = {}) => api(token, "POST", "/finance/fund/withdrawals", { branchId: world.a1, title: "Socio mayoritario", amount: 100, method: "TRANSFER", ...o });
const fund = async (token = admin) => (await api(token, "GET", "/finance/fund")).json;
const avail = async () => Object.fromEntries((await fund()).months.map((m: { period: string; available: string }) => [m.period, m.available]));
const alloc = (u: { allocations: { period: string; amount: string }[] }) => u.allocations.map((a) => [a.period, a.amount]);

before(async () => {
  await setup();
  clock = world.app.get(Clock);
  const hash = await world.app.get(PasswordService).hash(PW);
  await addMember(owner, { tenantId: world.tenantA, email: "gerente.todo@test.local", name: "Gerente de todo", passwordHash: hash, roleCode: "manager", branches: "ALL" });
  [admin, adminB, cashier, manager, fullManager] = await Promise.all([
    tokenFor("admin.a@test.local"), tokenFor("admin.b@test.local"), tokenFor("cajero@test.local"), tokenFor("multi@test.local", "empresa-a"), tokenFor("gerente.todo@test.local"),
  ]);
  const cats = (await api(admin, "GET", "/finance/categories")).json as { id: string; code: string }[];
  INCOME = cats.find((c) => c.code === "OTHER_INCOME")!.id; FOOD = cats.find((c) => c.code === "FOOD")!.id;
  // dos meses con utilidad: el anterior deja 300 (400 − 100) y el actual 800 (1000 − 200)
  for (const o of [
    { kind: "INCOME", categoryId: INCOME, amount: 400, occurredOn: `${PREV}-10` }, { categoryId: FOOD, amount: 100, occurredOn: `${PREV}-11` },
    { kind: "INCOME", categoryId: INCOME, amount: 1000, occurredOn: `${P}-01` }, { categoryId: FOOD, amount: 200, occurredOn: `${P}-01` },
  ]) assert.equal((await entry(o)).status, 201);
  BOX1 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA1", name: "Caja 1" })).json.id;
});
afterEach(() => clock.set(null));
after(async () => { clock.set(null); await teardown(); });

describe("fondo de utilidades: quién lo ve y de dónde sale", () => {
  it("exige permiso y acceso a todas las sucursales", async () => {
    assert.equal((await api(cashier, "GET", "/finance/fund")).status, 403);
    const scoped = await api(manager, "GET", "/finance/fund");
    assert.deepEqual([scoped.status, scoped.json.code], [403, "BRANCH_SCOPE"]);
    assert.equal(((await fund(fullManager)).months).length, 0);
    assert.deepEqual((await fund(adminB)).totals, { profit: "0", allocated: "0", available: "0" });
  });

  it("solo los meses cerrados con utilidad positiva forman el fondo", async () => {
    assert.equal((await fund()).months.length, 0, "ningún mes está cerrado todavía");
    assert.deepEqual((await buy(admin)).json.code, "FUND_INSUFFICIENT");
    clock.set(nextMonth15());
    for (const p of [PREV, P]) assert.equal((await api(admin, "POST", `/finance/results/${p}/close`, {})).status, 200);
    const f = await fund();
    assert.deepEqual(f.months.map((m: { period: string; profit: string }) => [m.period, m.profit]), [[PREV, "300"], [P, "800"]]);
    assert.deepEqual(f.totals, { profit: "1100", allocated: "0", available: "1100" });
  });
});

describe("compras de capital y retiros", () => {
  let first: { id: string; code: string };
  it("una compra sale de los meses más antiguos primero y deja registro del activo", async () => {
    const r = await buy(admin, { amount: 500, title: "Horno industrial", supplierId: undefined, receiptNo: "F-77" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    first = r.json;
    assert.deepEqual(alloc(r.json), [[PREV, "300"], [P, "200"]]);
    assert.deepEqual([r.json.kind, r.json.assetKind, r.json.unfundedAmount, r.json.code.startsWith("AF-")], ["CAPITAL_PURCHASE", "MACHINE", "0", true]);
    assert.deepEqual(await avail(), { [PREV]: "0", [P]: "600" });
  });

  it("un retiro de socios también sale del fondo, pero solo con su permiso", async () => {
    assert.equal((await withdraw(fullManager)).status, 403, "el gerente compra pero no retira utilidades");
    const r = await withdraw(admin);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.kind, r.json.code.startsWith("RU-"), alloc(r.json)], ["OWNER_WITHDRAWAL", true, [[P, "100"]]]);
    assert.equal((await avail())[P], "500");
  });

  it("se puede elegir de qué mes sale, y no de uno cerrado sin saldo ni de uno sin cerrar", async () => {
    const ok = await buy(fullManager, { amount: 50, allocations: [{ period: P, amount: 50 }] });
    assert.equal(ok.status, 201, JSON.stringify(ok.json));
    assert.equal((await avail())[P], "450");
    assert.equal((await buy(admin, { amount: 50, allocations: [{ period: addMonths(P, -3), amount: 50 }] })).json.code, "MONTH_NOT_CLOSED");
    assert.equal((await buy(admin, { amount: 600, allocations: [{ period: P, amount: 600 }] })).json.code, "FUND_INSUFFICIENT_MONTH");
    assert.equal((await buy(admin, { amount: 50, allocations: [{ period: P, amount: 25 }, { period: P, amount: 25 }] })).json.code, "DUPLICATE_ALLOCATION");
    assert.equal((await buy(admin, { amount: 50, allocations: [{ period: P, amount: 60 }] })).json.code, "ALLOCATION_EXCEEDS");
  });

  it("validaciones básicas: sucursal, proveedor, fecha, importe", async () => {
    assert.equal((await buy(admin, { branchId: world.b1 })).status, 403);
    assert.equal((await buy(admin, { supplierId: "00000000-0000-4000-8000-000000000001" })).json.code, "SUPPLIER_UNKNOWN");
    const future = new Date(Date.now() + 5 * 86_400_000).toLocaleDateString("sv", { timeZone: "America/La_Paz" });
    assert.equal((await buy(admin, { occurredOn: future })).json.code, "FUTURE_DATE");
    assert.equal((await buy(admin, { amount: 0 })).status, 400);
    assert.equal((await buy(admin, { title: "x" })).status, 400);
    assert.equal((await buy(cashier)).status, 403);
  });

  let cashBuy: { id: string };
  it("en efectivo sale del turno de caja, se ve como compra de capital y no es un gasto operativo", async () => {
    const s = await api(admin, "POST", "/cash/sessions", { registerId: BOX1, denominations: { "100": 2 } });
    assert.equal(s.status, 201, JSON.stringify(s.json));
    const r = await buy(admin, { amount: 50, method: "CASH", title: "Balanza electrónica", assetKind: "EQUIPMENT" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    cashBuy = r.json;
    assert.equal(r.json.cashSession.id, s.json.id);
    const sess = (await api(admin, "GET", `/cash/sessions/${s.json.id}`)).json;
    assert.equal(sess.expectedCash, "150");
    const mv = sess.movements.find((m: { sourceType: string }) => m.sourceType === "FUND_USE");
    assert.deepEqual([mv.type, mv.amount], ["EXPENSE", "-50"]);
    const daily = (await api(admin, "GET", "/cash/daily")).json.branches.find((b: { branch: { id: string } }) => b.branch.id === world.a1);
    assert.deepEqual([daily.capitalPurchases, daily.expenses.total, daily.cashTotal], ["50", "0", "150"]);
    assert.equal((await avail())[P], "400");
  });

  it("dos compras a la vez no pueden gastar más de lo que hay (la base lo impide)", async () => {
    const [a, b] = await Promise.all([buy(admin, { amount: 300, title: "Compresor A" }), buy(fullManager, { amount: 300, title: "Compresor B" })]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409], JSON.stringify([a.json, b.json]));
    assert.equal([a, b].find((x) => x.status === 409)!.json.code, "FUND_INSUFFICIENT");
    assert.equal((await avail())[P], "100");
  });

  it("si el fondo no alcanza, solo quien tiene el permiso de excepción compra el resto, con motivo", async () => {
    const plain = await buy(admin, { amount: 400 });
    assert.equal(plain.json.code, "FUND_INSUFFICIENT");
    assert.ok(plain.json.detail.includes("faltan 300"), plain.json.detail);
    assert.equal((await buy(admin, { amount: 400, override: { reason: "x" } })).status, 400, "el motivo es obligatorio");
    const denied = await buy(fullManager, { amount: 400, override: { reason: "Reposición urgente de maquinaria" } });
    assert.deepEqual([denied.status, denied.json.code], [403, "OVERRIDE_FORBIDDEN"]);
    const r = await buy(admin, { amount: 400, title: "Horno de repuesto", override: { reason: "Reposición urgente de maquinaria" } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.unfundedAmount, alloc(r.json), r.json.overrideReason], ["300", [[P, "100"]], "Reposición urgente de maquinaria"]);
    const f = await fund();
    assert.deepEqual([f.totals.available, f.unfunded], ["0", "300"]);
    // un retiro de socios no tiene excepción
    assert.equal((await withdraw(admin, { amount: 10, override: { reason: "No aplica" } })).json.code, "FUND_INSUFFICIENT");
  });

  it("la lista trae las compras y los retiros con sus totales y filtros", async () => {
    const all = (await api(admin, "GET", "/finance/fund/uses")).json;
    assert.ok(all.total >= 6);
    assert.ok(all.items.every((u: { code: string }) => !!u.code));
    const caps = (await api(admin, "GET", "/finance/fund/uses?kind=CAPITAL_PURCHASE")).json;
    assert.ok(caps.items.every((u: { kind: string }) => u.kind === "CAPITAL_PURCHASE"));
    assert.equal((await api(admin, "GET", "/finance/fund/uses?q=balanza")).json.total, 1);
    assert.equal((await api(admin, "GET", `/finance/fund/uses/${first.id}`)).json.title, "Horno industrial");
    assert.equal((await api(adminB, "GET", `/finance/fund/uses/${first.id}`)).status, 404);
  });

  it("revertir libera lo asignado y devuelve el efectivo a la caja", async () => {
    assert.equal((await api(fullManager, "POST", `/finance/fund/uses/${cashBuy.id}/reverse`, { reason: "Se devolvió" })).status, 403, "el gerente no revierte");
    const before = await fund();
    const r = await api(admin, "POST", `/finance/fund/uses/${cashBuy.id}/reverse`, { reason: "Se devolvió la balanza" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.amount, alloc(r.json), r.json.reversalOfId], ["-50", [[P, "-50"]], cashBuy.id]);
    assert.equal(Number((await fund()).totals.available), Number(before.totals.available) + 50);
    const s = (await api(admin, "GET", "/cash/sessions/mine")).json[0];
    assert.equal(s.expectedCash, "200", "el efectivo vuelve a la caja");
    assert.equal((await api(admin, "POST", `/finance/fund/uses/${cashBuy.id}/reverse`, { reason: "Otra vez" })).json.code, "ALREADY_REVERSED");
    assert.equal((await api(admin, "POST", `/finance/fund/uses/${r.json.id}/reverse`, { reason: "Del reverso" })).json.code, "NOT_REVERSIBLE");
  });
});

describe("integridad", () => {
  it("un mes con utilidades asignadas no se reabre; sin ellas, sí", async () => {
    clock.set(nextMonth15());
    const r = await api(admin, "POST", `/finance/results/${P}/reopen`, { reason: "Corregir" });
    assert.deepEqual([r.status, r.json.code], [409, "MONTH_FUNDED"]);
    // el mes anterior quedó con 300 asignados al horno: tampoco
    assert.equal((await api(admin, "POST", `/finance/results/${PREV}/reopen`, { reason: "Corregir" })).json.code, "MONTH_FUNDED");
  });

  it("la base rechaza una asignación que supere la utilidad del mes o un mes sin cerrar", async () => {
    const use = (await api(admin, "GET", "/finance/fund/uses?kind=CAPITAL_PURCHASE")).json.items[0].id;
    await assert.rejects(withTenant(owner, world.tenantA, (tx) => tx.$executeRaw`INSERT INTO fund_allocation (id, tenant_id, use_id, period, amount) VALUES (gen_random_uuid(), ${world.tenantA}::uuid, ${use}::uuid, ${P}, 99999)`), /supera la utilidad/);
    await assert.rejects(withTenant(owner, world.tenantA, (tx) => tx.$executeRaw`INSERT INTO fund_allocation (id, tenant_id, use_id, period, amount) VALUES (gen_random_uuid(), ${world.tenantA}::uuid, ${use}::uuid, ${addMonths(P, 5)}, 1)`), /no está cerrado/);
  });

  it("los usos del fondo no se editan ni se borran", async () => {
    const app = createDb(process.env.DATABASE_URL);
    try {
      await assert.rejects(withTenant(app, world.tenantA, (tx) => tx.$executeRaw`UPDATE fund_use SET amount = 1`), /permission denied/);
      await assert.rejects(withTenant(app, world.tenantA, (tx) => tx.$executeRaw`DELETE FROM fund_allocation`), /permission denied/);
    } finally { await app.$disconnect(); }
  });

  it("lo que sale del fondo no cuenta como gasto en la utilidad de los meses abiertos", async () => {
    // el mes siguiente está en curso: una compra en efectivo de hoy no es un gasto operativo
    const m = (await api(admin, "GET", `/finance/results/${addMonths(P, 1)}`)).json;
    assert.equal(m.company.expenses.total, "0");
  });
});
