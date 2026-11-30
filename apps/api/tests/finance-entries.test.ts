import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { withTenant } from "@erp/db";
import { call, owner, setup, teardown, tokenFor, world } from "./support";

let admin: string, adminB: string, manager: string, cashier: string;
let roleManager: string;
let BOX1: string, BOX2: string;
let FOOD: string, TRANSPORT: string, OTHER_INCOME: string;
let cashSession: string, adminSession: string;

type M = "GET" | "POST" | "PATCH" | "PUT";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body: body ?? (method === "POST" ? {} : undefined) });
const ten = (fn: (tx: any) => Promise<any>): Promise<any> => withTenant(owner, world.tenantA, fn);
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("sv", { timeZone: "America/La_Paz" });
const entry = (token: string, o: object = {}) => api(token, "POST", "/finance/entries", { branchId: world.a1, kind: "EXPENSE", categoryId: FOOD, amount: 30, method: "CASH", description: "Almuerzo del personal", ...o });
const expected = async (id: string) => Number((await api(admin, "GET", `/cash/sessions/${id}`)).json.expectedCash);
const setFlow = (enabled: boolean, minAmount?: number) => api(admin, "PUT", "/approvals/workflows/FINANCE_EXPENSE_HIGH", { enabled, config: { forbidSelfApproval: true, ...(minAmount !== undefined ? { minAmount } : {}), steps: [{ name: "Gerencia", roleIds: [roleManager], userIds: [] }] } });

before(async () => {
  await setup();
  [admin, adminB, manager, cashier] = await Promise.all([tokenFor("admin.a@test.local"), tokenFor("admin.b@test.local"), tokenFor("multi@test.local", "empresa-a"), tokenFor("cajero@test.local")]);
  roleManager = (await ten((tx) => tx.role.findMany())).find((r: any) => r.code === "manager").id;
  BOX1 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA1", name: "Caja 1" })).json.id;
  BOX2 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA2", name: "Caja 2" })).json.id;
  const cats = (await api(admin, "GET", "/finance/categories")).json as { id: string; code: string }[];
  FOOD = cats.find((c) => c.code === "FOOD")!.id;
  TRANSPORT = cats.find((c) => c.code === "TRANSPORT")!.id;
  OTHER_INCOME = cats.find((c) => c.code === "OTHER_INCOME")!.id;
});
after(teardown);

describe("categorías", () => {
  it("cada empresa recibe las categorías base, y quien administra crea y desactiva las suyas", async () => {
    const cats = (await api(cashier, "GET", "/finance/categories")).json as { code: string; kind: string; isSystem: boolean }[];
    assert.equal(cats.length, 10);
    assert.ok(cats.some((c) => c.code === "FOOD" && c.kind === "EXPENSE" && c.isSystem) && cats.some((c) => c.code === "OTHER_INCOME" && c.kind === "INCOME"));
    assert.equal((await api(cashier, "POST", "/finance/categories", { kind: "EXPENSE", name: "Capacitación" })).status, 403);
    const c = await api(admin, "POST", "/finance/categories", { kind: "EXPENSE", name: "Capacitación" });
    assert.equal(c.status, 201, JSON.stringify(c.json));
    assert.equal(c.json.code, "CAPACITACION");
    assert.equal((await api(admin, "POST", "/finance/categories", { kind: "EXPENSE", name: "capacitación" })).status, 409);
    assert.equal((await api(admin, "PATCH", `/finance/categories/${c.json.id}`, { status: "INACTIVE" })).json.status, "INACTIVE");
    const r = await entry(admin, { categoryId: c.json.id });
    assert.deepEqual([r.status, r.json.code], [400, "CATEGORY_INVALID"]);
  });
  it("otra empresa tiene sus propias categorías", async () => {
    assert.equal((await api(adminB, "GET", "/finance/categories")).json.length, 10);
    assert.ok(!(await api(adminB, "GET", "/finance/categories")).json.some((c: { id: string }) => c.id === FOOD));
  });
  it("el cajero puede registrar y consultar, pero no revertir ni administrar", async () => {
    const perms = (await api(cashier, "GET", "/me")).json.permissions as string[];
    assert.ok(perms.includes("finance.entries.create") && perms.includes("finance.entries.read"));
    assert.ok(!perms.includes("finance.entries.reverse") && !perms.includes("finance.categories.manage"));
  });
});

describe("efectivo y caja diaria", () => {
  it("en una sucursal con cajas, un gasto en efectivo exige un turno abierto", async () => {
    const r = await entry(cashier);
    assert.deepEqual([r.status, r.json.code], [409, "CASH_SESSION_REQUIRED"]);
    assert.equal((await api(cashier, "GET", "/finance/entries")).json.total, 0, "no deja nada a medias");
  });

  it("con turno abierto, el gasto sale de la caja y queda en el turno con su categoría", async () => {
    const o = await api(cashier, "POST", "/cash/sessions", { registerId: BOX1, denominations: { "100": 2 } });
    assert.equal(o.status, 201, JSON.stringify(o.json));
    cashSession = o.json.id;
    const r = await entry(cashier, { counterparty: "Restaurante Sol", receiptNo: "F-123" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.status, r.json.amount, r.json.category.name, r.json.cashSession.id, r.json.code.startsWith("MV-")], ["POSTED", "30", "Alimentación", cashSession, true]);
    assert.equal(await expected(cashSession), 170);
    const mv = (await api(admin, "GET", `/cash/sessions/${cashSession}`)).json.movements.find((m: { sourceType: string }) => m.sourceType === "FINANCE_ENTRY");
    assert.deepEqual([mv.type, mv.amount, mv.note], ["EXPENSE", "-30", "Alimentación: Almuerzo del personal"]);
  });

  it("un ingreso en efectivo suma a la caja", async () => {
    const r = await entry(cashier, { kind: "INCOME", categoryId: OTHER_INCOME, amount: 50, description: "Venta de cartón reciclado" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(await expected(cashSession), 220);
  });

  it("no se puede gastar más efectivo del que hay", async () => {
    const r = await entry(cashier, { amount: 10_000 });
    assert.deepEqual([r.status, r.json.code], [409, "INSUFFICIENT_CASH"]);
    assert.equal(await expected(cashSession), 220);
  });

  it("transferencia: queda registrada con su fecha pero no mueve el efectivo", async () => {
    const r = await entry(cashier, { categoryId: TRANSPORT, method: "TRANSFER", amount: 80, occurredOn: day(-1), description: "Flete de ayer" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.occurredOn, day(-1));
    assert.equal(await expected(cashSession), 220);
  });

  it("validaciones: fecha futura, efectivo de otro día, categoría de otro tipo, importe", async () => {
    assert.equal((await entry(cashier, { method: "TRANSFER", occurredOn: day(1) })).json.code, "FUTURE_DATE");
    assert.equal((await entry(cashier, { occurredOn: day(-1) })).json.code, "CASH_DATE");
    assert.equal((await entry(cashier, { kind: "INCOME" })).json.code, "CATEGORY_KIND");
    assert.equal((await entry(cashier, { amount: 0 })).status, 400);
    assert.equal((await entry(cashier, { description: "x" })).status, 400);
  });

  it("alcance por sucursal y por empresa", async () => {
    assert.equal((await entry(cashier, { branchId: world.a2 })).status, 403);
    assert.equal((await api(adminB, "GET", "/finance/entries")).json.total, 0);
    const mine = (await api(cashier, "GET", "/finance/entries")).json.items[0].id;
    assert.equal((await api(adminB, "GET", `/finance/entries/${mine}`)).status, 404);
    assert.equal((await entry(adminB, { branchId: world.a1 })).status, 403);
  });
});

describe("consulta", () => {
  it("filtra y totaliza lo registrado", async () => {
    const all = (await api(admin, "GET", "/finance/entries")).json;
    assert.equal(all.total, 3);
    assert.deepEqual([all.totals.income, all.totals.expense, all.totals.net], ["50", "110", "-60"]);
    const exp = (await api(admin, "GET", "/finance/entries?kind=EXPENSE")).json;
    assert.equal(exp.total, 2);
    const yesterday = (await api(admin, "GET", `/finance/entries?from=${day(-1)}&to=${day(-1)}`)).json;
    assert.deepEqual([yesterday.total, yesterday.items[0].description], [1, "Flete de ayer"]);
    assert.equal((await api(admin, "GET", "/finance/entries?q=restaurante")).json.total, 1);
    assert.equal((await api(admin, "GET", `/finance/entries?categoryId=${TRANSPORT}`)).json.total, 1);
  });
});

describe("reverso", () => {
  let target: string;
  it("el cajero no revierte; quien puede necesita su propio turno para devolver el efectivo", async () => {
    target = (await api(admin, "GET", "/finance/entries?q=restaurante")).json.items[0].id;
    assert.equal((await api(cashier, "POST", `/finance/entries/${target}/reverse`, { reason: "Error de digitación" })).status, 403);
    const r = await api(manager, "POST", `/finance/entries/${target}/reverse`, { reason: "Error de digitación" });
    assert.deepEqual([r.status, r.json.code], [409, "CASH_SESSION_REQUIRED"]);
  });

  it("el reverso es un asiento nuevo en negativo, ligado al original y asentado en el turno de quien revierte", async () => {
    const o = await api(admin, "POST", "/cash/sessions", { registerId: BOX2, denominations: { "100": 1 } });
    adminSession = o.json.id;
    const r = await api(admin, "POST", `/finance/entries/${target}/reverse`, { reason: "Error de digitación" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.amount, r.json.reversalOfId, r.json.cashSession.id, r.json.kind], ["-30", target, adminSession, "EXPENSE"]);
    assert.equal(await expected(adminSession), 130, "el efectivo vuelve a entrar en el turno de quien revirtió");
    assert.equal(await expected(cashSession), 220, "el turno original no se toca");
    const orig = (await api(admin, "GET", `/finance/entries/${target}`)).json;
    assert.equal(orig.reversedById, r.json.id);
    assert.equal(orig.amount, "30", "el original sigue igual");
    assert.deepEqual((await api(admin, "GET", "/finance/entries")).json.totals, { income: "50", expense: "80", net: "-30" });
  });

  it("no se revierte dos veces ni se revierte un reverso", async () => {
    const dup = await api(admin, "POST", `/finance/entries/${target}/reverse`, { reason: "Otra vez" });
    assert.deepEqual([dup.status, dup.json.code], [409, "ALREADY_REVERSED"]);
    const rev = (await api(admin, "GET", "/finance/entries?q=Reverso")).json.items[0].id;
    assert.equal((await api(admin, "POST", `/finance/entries/${rev}/reverse`, { reason: "Reverso del reverso" })).json.code, "NOT_REVERSIBLE");
  });

  it("la base impide editar o borrar un asiento registrado", async () => {
    await assert.rejects(ten((tx) => tx.$executeRaw`UPDATE finance_entry SET description = 'manipulado' WHERE id = ${target}::uuid`), /no se modifica/);
    await assert.rejects(ten((tx) => tx.$executeRaw`DELETE FROM finance_entry WHERE id = ${target}::uuid`), /no se borran|permission denied/);
    await assert.rejects(ten((tx) => tx.$executeRaw`UPDATE finance_entry SET amount = amount WHERE id = ${target}::uuid`), /no se modifica/);
  });
});

describe("aprobación de gastos grandes", () => {
  let pending: string;
  before(async () => {
    const r = await entry(cashier, { kind: "INCOME", categoryId: OTHER_INCOME, amount: 1000, description: "Fondo extra para gastos grandes" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
  });
  it("un gasto que alcanza el límite espera aprobación y no toca la caja", async () => {
    assert.equal((await setFlow(true, 100)).status, 200);
    const before = await expected(cashSession);
    const r = await entry(cashier, { amount: 150, description: "Reparación del congelador" });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.status, r.json.cashSession, r.json.approval?.status], ["PENDING_APPROVAL", null, "PENDING"]);
    pending = r.json.id;
    assert.equal(await expected(cashSession), before);
    assert.equal((await api(admin, "GET", "/finance/entries?status=PENDING_APPROVAL")).json.total, 1);
    assert.equal((await api(admin, "GET", "/finance/entries")).json.totals.expense, "80", "lo pendiente no suma");
  });

  it("no se esquiva registrándolo directo en el turno", async () => {
    const r = await api(cashier, "POST", `/cash/sessions/${cashSession}/movements`, { type: "EXPENSE", amount: 150, note: "Reparación directa" });
    assert.deepEqual([r.status, r.json.code], [409, "APPROVAL_REQUIRED"]);
    assert.equal((await api(cashier, "POST", `/cash/sessions/${cashSession}/movements`, { type: "EXPENSE", amount: 20, note: "Gasto chico directo" })).status, 200);
  });

  it("un gasto bajo el límite se registra de inmediato", async () => {
    const r = await entry(cashier, { amount: 99, description: "Insumos de limpieza" });
    assert.equal(r.json.status, "POSTED", JSON.stringify(r.json));
  });

  it("no se registra hasta que se apruebe; después lo asienta solo quien lo pidió", async () => {
    const early = await api(cashier, "POST", `/finance/entries/${pending}/post`);
    assert.deepEqual([early.status, early.json.code], [409, "NOT_APPROVED"]);
    const reqId = (await api(admin, "GET", `/finance/entries/${pending}`)).json.approval.id;
    assert.equal((await api(manager, "POST", `/approvals/requests/${reqId}/decide`, { decision: "APPROVE", note: "Ok" })).status, 200);
    assert.equal((await api(manager, "POST", `/finance/entries/${pending}/post`)).status, 403);
    const before = await expected(cashSession);
    const r = await api(cashier, "POST", `/finance/entries/${pending}/post`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.status, r.json.cashSession.id], ["POSTED", cashSession]);
    assert.equal(await expected(cashSession), before - 150);
    assert.equal((await api(cashier, "POST", `/finance/entries/${pending}/post`)).json.code, "INVALID_STATE");
  });

  it("si lo rechazan no se registra y se puede cancelar", async () => {
    const r = await entry(cashier, { amount: 200, description: "Compra de un ventilador" });
    const reqId = r.json.approval.id;
    assert.equal((await api(manager, "POST", `/approvals/requests/${reqId}/decide`, { decision: "REJECT", note: "Muy caro" })).status, 200);
    const post = await api(cashier, "POST", `/finance/entries/${r.json.id}/post`);
    assert.equal(post.json.code, "NOT_APPROVED");
    assert.ok(post.json.detail.includes("rechazada"), JSON.stringify(post.json));
    const c = await api(cashier, "POST", `/finance/entries/${r.json.id}/cancel`);
    assert.equal(c.json.status, "CANCELLED");
    assert.equal((await api(cashier, "POST", `/finance/entries/${r.json.id}/cancel`)).json.code, "INVALID_STATE");
    await assert.rejects(ten((tx) => tx.$executeRaw`UPDATE finance_entry SET status = 'POSTED', posted_at = now() WHERE id = ${r.json.id}::uuid`), /no se modifica/);
  });

  it("sin flujo activo, el mismo gasto se registra directo", async () => {
    assert.equal((await setFlow(false)).status, 200);
    assert.equal((await entry(cashier, { amount: 150, description: "Compra sin flujo" })).json.status, "POSTED");
  });
});
