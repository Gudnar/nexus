import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { call, setup, teardown, tokenFor, world } from "./support";

let admin: string, adminB: string, cashier: string, manager: string;
let BOX1: string, BOX2: string, W1: string, W2: string, P: string, CUST: string;
let S1: string, S2: string;
const TODAY = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
const MONTH = TODAY.slice(0, 7);

type M = "GET" | "POST";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body: body ?? (method === "POST" ? {} : undefined) });
const get = async (token: string, url: string) => (await api(token, "GET", url)).json;
const sale = async (token: string, warehouseId: string, qty: number, payments: object[]) => {
  const d = await api(admin, "POST", "/sales/orders", { warehouseId, customerId: CUST, lines: [{ productId: P, quantity: qty }] });
  assert.equal(d.status, 201, JSON.stringify(d.json));
  const c = await api(token, "POST", `/sales/orders/${d.json.id}/confirm`, { payments });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  return c.json as { id: string; lines: { id: string }[] };
};

before(async () => {
  await setup();
  [admin, adminB, cashier, manager] = await Promise.all([tokenFor("admin.a@test.local"), tokenFor("admin.b@test.local"), tokenFor("cajero@test.local"), tokenFor("multi@test.local", "empresa-a")]);
  const UND = (await api(admin, "GET", "/catalog/units")).json.find((u: { code: string }) => u.code === "UND").id;
  W1 = (await api(admin, "POST", "/inventory/warehouses", { branchId: world.a1, code: "W1", name: "Principal" })).json.id;
  W2 = (await api(admin, "POST", "/inventory/warehouses", { branchId: world.a2, code: "W2", name: "Norte" })).json.id;
  const L1 = (await api(admin, "POST", "/pricing/lists", { code: "GEN", name: "General", priceMode: "WITHOUT_TAX" })).json.id;
  P = (await api(admin, "POST", "/catalog/products", { code: "P1", name: "Producto uno", baseUnitId: UND })).json.id;
  await call("PUT", `/api/v1/pricing/lists/${L1}/prices/${P}`, { token: admin, body: { tiers: [{ minQuantity: 1, unitPrice: 10 }] } });
  for (const w of [W1, W2]) await api(admin, "POST", "/inventory/adjustments", { warehouseId: w, reason: "Carga", lines: [{ productId: P, quantity: 500, unitCost: 5 }] });
  CUST = (await api(admin, "POST", "/sales/customers", { name: "Ana Quispe", taxId: "1" })).json.id;
  BOX1 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA1", name: "Caja 1" })).json.id;
  BOX2 = (await api(admin, "POST", "/cash/registers", { branchId: world.a1, code: "CAJA2", name: "Caja 2" })).json.id;

  // Turno 1 (cajero): fondo 200, vende 30 en efectivo, registra un gasto y un ingreso, hace un arqueo parcial y cierra sin diferencia.
  S1 = (await api(cashier, "POST", "/cash/sessions", { registerId: BOX1, denominations: { "100": 2 } })).json.id;
  await sale(cashier, W1, 3, [{ method: "CASH", amount: 30 }]);
  const cats = (await api(admin, "GET", "/finance/categories")).json as { id: string; code: string }[];
  const cat = (c: string) => cats.find((x) => x.code === c)!.id;
  assert.equal((await api(cashier, "POST", "/finance/entries", { branchId: world.a1, kind: "EXPENSE", categoryId: cat("FOOD"), amount: 25, method: "CASH", description: "Almuerzo" })).status, 201);
  assert.equal((await api(cashier, "POST", "/finance/entries", { branchId: world.a1, kind: "INCOME", categoryId: cat("OTHER_INCOME"), amount: 40, method: "CASH", description: "Cartón" })).status, 201);
  assert.equal((await api(cashier, "POST", `/cash/sessions/${S1}/count`, { denominations: { "100": 2, "20": 2, "5": 1 }, note: "Arqueo de media jornada" })).status, 200);
  const c1 = await api(cashier, "POST", `/cash/sessions/${S1}/close`, { denominations: { "100": 2, "20": 2, "5": 1 } });
  assert.equal(c1.status, 200, JSON.stringify(c1.json));

  // Turno 2 (administrador): fondo 100, cuenta 90 → falta 10, queda esperando decisión.
  S2 = (await api(admin, "POST", "/cash/sessions", { registerId: BOX2, denominations: { "100": 1 } })).json.id;
  const c2 = await api(admin, "POST", `/cash/sessions/${S2}/close`, { denominations: { "50": 1, "20": 2 }, justification: "Faltó un vuelto" });
  assert.equal(c2.status, 200, JSON.stringify(c2.json));

  // Ventas de la sucursal norte (sin cajas): por transferencia, y una devolución con reintegro.
  const s3 = await sale(admin, W2, 2, [{ method: "TRANSFER", amount: 20 }]);
  const ret = await api(admin, "POST", `/sales/orders/${s3.id}/returns`, { reason: "Defecto", lines: [{ saleLineId: s3.lines[0]!.id, quantity: 1 }], refund: { method: "TRANSFER" } });
  assert.equal(ret.status, 201, JSON.stringify(ret.json));
});
after(teardown);

describe("cierres y arqueos", () => {
  it("lista los turnos cerrados o en espera de decisión, con esperado, contado y diferencia", async () => {
    const r = await get(admin, "/cash/closings");
    assert.equal(r.total, 2);
    const a = r.items.find((x: { sessionId: string }) => x.sessionId === S1), b = r.items.find((x: { sessionId: string }) => x.sessionId === S2);
    assert.deepEqual([a.status, a.expectedCash, a.countedCash, a.difference, a.differenceStatus, a.versions], ["CLOSED", "245", "245", "0", "NONE", 1]);
    assert.deepEqual([b.status, b.expectedCash, b.countedCash, b.difference, b.differenceStatus, b.justification], ["CLOSING", "100", "90", "-10", "PENDING", "Faltó un vuelto"]);
    assert.deepEqual(r.totals, { sessions: 2, withDifference: 1, surplus: "0", shortage: "10", pending: 1 });
    assert.equal(a.register.name, "Caja 1");
    assert.equal(a.closedBy, "Cajero");
  });

  it("filtra por diferencia, estado y caja, y la decisión actualiza el historial", async () => {
    assert.equal((await get(admin, "/cash/closings?onlyDifferences=true")).total, 1);
    assert.equal((await get(admin, "/cash/closings?status=CLOSED")).total, 1);
    assert.equal((await get(admin, `/cash/closings?registerId=${BOX2}`)).total, 1);
    assert.equal((await get(admin, `/cash/closings?from=${TODAY}&to=${TODAY}`)).total, 2);
    assert.equal((await get(admin, "/cash/closings?from=2020-01-01&to=2020-01-02")).total, 0);
    const dec = await api(manager, "POST", `/cash/sessions/${S2}/decision`, { approve: true, note: "Aprobado por gerencia" });
    assert.equal(dec.status, 200, JSON.stringify(dec.json));
    const r = await get(admin, "/cash/closings");
    const b = r.items.find((x: { sessionId: string }) => x.sessionId === S2);
    assert.deepEqual([b.status, b.differenceStatus, b.decisionNote], ["CLOSED", "APPROVED", "Aprobado por gerencia"]);
    assert.equal(r.totals.pending, 0);
  });

  it("respeta el permiso y el alcance", async () => {
    assert.equal((await get(adminB, "/cash/closings")).total, 0);
    assert.equal((await get(cashier, "/cash/closings")).total, 2);
    assert.equal((await get(cashier, `/cash/closings?branchId=${world.a2}`)).total, 0);
    assert.equal((await api(admin, "GET", "/cash/closings?from=27-11-2026")).status, 400);
  });

  it("el registro de arqueos trae los parciales y los de cierre", async () => {
    const r = await get(admin, "/cash/counts");
    assert.equal(r.total, 3, "un parcial y dos de cierre");
    const partial = r.items.filter((x: { isClosing: boolean }) => !x.isClosing);
    assert.deepEqual([partial.length, partial[0].note, partial[0].countedCash, partial[0].counter], [1, "Arqueo de media jornada", "245", "Cajero"]);
    assert.equal((await get(admin, `/cash/counts?registerId=${BOX2}`)).total, 1);
    assert.equal((await get(admin, "/cash/counts?pageSize=1")).items.length, 1);
    assert.equal((await get(adminB, "/cash/counts")).total, 0);
  });

  it("el cierre se imprime con arqueo, medios, billetes y firmas", async () => {
    const r = await api(cashier, "GET", `/documents/render/CASH_CLOSING/${S1}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    for (const t of ["Cierre de caja", "Fondo inicial", "Efectivo esperado", "Efectivo contado", "DIFERENCIA", "Billetes y monedas contados", "Bs 100 x 2", "Cajero", "Supervisor"]) assert.ok(r.json.html.includes(t), t);
    const faltante = await api(admin, "GET", `/documents/render/CASH_CLOSING/${S2}`);
    assert.ok(faltante.json.html.includes("FALTANTE") && faltante.json.html.includes("Faltó un vuelto"));
    assert.equal((await api(adminB, "GET", `/documents/render/CASH_CLOSING/${S1}`)).status, 404);
  });
});

describe("pagos: cobros, pagos y reintegros", () => {
  it("junta los cobros a clientes y los reintegros con totales por medio", async () => {
    const r = await get(admin, "/finance/payments");
    assert.equal(r.total, 3, "dos cobros y un reintegro");
    assert.deepEqual([r.totals.in, r.totals.out, r.totals.net], ["50", "10", "40"]);
    assert.deepEqual(r.totals.byMethod, [{ method: "CASH", in: "30", out: "0" }, { method: "TRANSFER", in: "20", out: "10" }]);
    const refund = r.items.find((x: { kind: string }) => x.kind === "REFUND");
    assert.deepEqual([refund.direction, refund.amount, refund.party, !!refund.document], ["OUT", "10", "Ana Quispe", true]);
    const cash = r.items.find((x: { method: string }) => x.method === "CASH");
    assert.deepEqual([cash.kind, cash.register, cash.branch.id], ["SALE_PAYMENT", "Caja 1", world.a1]);
  });

  it("filtra por tipo, medio, sucursal, fecha y texto", async () => {
    assert.equal((await get(admin, "/finance/payments?kind=REFUND")).total, 1);
    assert.equal((await get(admin, "/finance/payments?kind=SUPPLIER_PAYMENT")).total, 0);
    assert.equal((await get(admin, "/finance/payments?method=CASH")).total, 1);
    assert.equal((await get(admin, `/finance/payments?branchId=${world.a2}`)).total, 2);
    assert.equal((await get(admin, `/finance/payments?from=${TODAY}&to=${TODAY}`)).total, 3);
    assert.equal((await get(admin, "/finance/payments?from=2020-01-01&to=2020-01-02")).total, 0);
    assert.equal((await get(admin, "/finance/payments?q=quispe")).total, 3);
    assert.equal((await get(admin, "/finance/payments?q=zzz")).total, 0);
    assert.equal((await get(admin, "/finance/payments?pageSize=2&page=2")).items.length, 1);
  });

  it("exige permiso de reportes y respeta el alcance", async () => {
    assert.equal((await api(cashier, "GET", "/finance/payments")).status, 403);
    assert.equal((await get(adminB, "/finance/payments")).total, 0);
    assert.equal((await get(manager, "/finance/payments")).total, 3);
  });
});

describe("reporte de ventas", () => {
  it("por día: ventas, costo y utilidad bruta, con devoluciones aparte", async () => {
    const r = await get(admin, `/reports/sales?from=${TODAY}&to=${TODAY}&groupBy=day`);
    assert.equal(r.rows.length, 1);
    assert.deepEqual([r.rows[0].key, r.rows[0].count, r.rows[0].net, r.rows[0].cost, r.rows[0].gross], [TODAY, 2, "50", "25", "25"]);
    assert.deepEqual(r.totals, { count: 2, net: "50", tax: "0", total: "50", discount: "0", cost: "25", gross: "25", returnsNet: "10", returnsCost: "5" });
  });

  it("por mes, sucursal, vendedor, producto y forma de pago", async () => {
    assert.equal((await get(admin, `/reports/sales?groupBy=month`)).rows[0].key, MONTH);
    const br = await get(admin, `/reports/sales?groupBy=branch`);
    assert.deepEqual(br.rows.map((x: { key: string; net: string }) => [x.key, x.net]), [[world.a1, "30"], [world.a2, "20"]]);
    const sel = await get(admin, `/reports/sales?groupBy=seller`);
    assert.ok(sel.rows.length >= 1 && sel.rows.every((x: { label: string }) => x.label.length > 0));
    assert.equal(sel.rows.reduce((t: number, x: { net: string }) => t + Number(x.net), 0), 50, "los vendedores suman lo vendido");
    const prod = await get(admin, `/reports/sales?groupBy=product`);
    assert.deepEqual([prod.rows[0].label, prod.rows[0].qty, prod.rows[0].net, prod.rows[0].count], ["P1 · Producto uno", "5", "50", 2]);
    const meth = await get(admin, `/reports/sales?groupBy=method`);
    assert.deepEqual(meth.rows.map((x: { key: string; total: string }) => [x.key, x.total]), [["CASH", "30"], ["TRANSFER", "20"]]);
  });

  it("valida el rango, respeta el alcance y exige el permiso", async () => {
    assert.equal((await api(admin, "GET", "/reports/sales?from=2026-12-01&to=2026-11-01")).status, 400);
    assert.equal((await api(admin, "GET", "/reports/sales?from=2020-01-01&to=2026-11-01")).status, 400);
    assert.equal((await api(admin, "GET", "/reports/sales?groupBy=otro")).status, 400);
    assert.equal((await get(adminB, `/reports/sales?groupBy=day`)).totals.net, "0");
    assert.equal((await get(admin, `/reports/sales?branchId=${world.a2}`)).totals.net, "20");
    assert.equal((await api(cashier, "GET", "/reports/sales")).status, 403);
  });
});

describe("reporte de flujo de caja", () => {
  it("agrupa por día y concepto, sin el fondo inicial ni los traspasos", async () => {
    const r = await get(admin, `/reports/cashflow?from=${TODAY}&to=${TODAY}`);
    assert.equal(r.rows.length, 1);
    const d = r.rows[0];
    assert.deepEqual([d.period, d.sales, d.income, d.expenses, d.inflow, d.outflow, d.net], [TODAY, "30", "40", "-25", "70", "25", "45"]);
    assert.deepEqual([r.totals.net, r.totals.inflow], ["45", "70"]);
  });

  it("filtra por medio y sucursal, y agrupa por mes", async () => {
    assert.equal((await get(admin, `/reports/cashflow?method=TRANSFER`)).totals.net, "0");
    assert.equal((await get(admin, `/reports/cashflow?method=CASH`)).totals.net, "45");
    assert.equal((await get(admin, `/reports/cashflow?groupBy=month`)).rows[0].period, MONTH);
    assert.equal((await get(admin, `/reports/cashflow?branchId=${world.a2}`)).totals.net, "0");
    assert.equal((await get(adminB, `/reports/cashflow`)).rows.length, 0);
    assert.equal((await api(cashier, "GET", "/reports/cashflow")).status, 403);
  });
});

describe("ventas por cliente y ranking de clientes", () => {
  let CARLA: string, BRUNO: string;
  const sellTo = async (customerId: string | null, qty: number) => {
    const d = await api(admin, "POST", "/sales/orders", { warehouseId: W1, ...(customerId ? { customerId } : {}), lines: [{ productId: P, quantity: qty }] });
    assert.equal(d.status, 201, JSON.stringify(d.json));
    const c = await api(admin, "POST", `/sales/orders/${d.json.id}/confirm`, { payments: [{ method: "TRANSFER", amount: qty * 10 }] });
    assert.equal(c.status, 200, JSON.stringify(c.json));
  };

  before(async () => {
    CARLA = (await api(admin, "POST", "/sales/customers", { name: "Carla Rojas", taxId: "2" })).json.id;
    BRUNO = (await api(admin, "POST", "/sales/customers", { name: "Bruno Mamani", taxId: "3" })).json.id;
    await sellTo(CARLA, 10);                                    // una compra grande: 100
    for (let i = 0; i < 3; i++) await sellTo(BRUNO, 1);         // tres compras chicas: 30
    await sellTo(null, 1);                                      // mostrador, sin cliente: 10
  });

  it("ventas por cliente: una fila por cliente y «Sin cliente» para el mostrador", async () => {
    const r = await get(admin, `/reports/sales?groupBy=customer`);
    const by = (name: string) => r.rows.find((x: { label: string }) => x.label.includes(name));
    assert.equal(by("Carla Rojas").net, "100");
    assert.equal(by("Carla Rojas").count, 1);
    assert.equal(by("Bruno Mamani").net, "30");
    assert.equal(by("Bruno Mamani").count, 3);
    assert.equal(by("Ana Quispe").net, "50");
    assert.deepEqual([by("Sin cliente").key, by("Sin cliente").net], ["-", "10"]);
    assert.equal(r.rows[0].label.includes("Carla Rojas"), true, "ordenado de mayor a menor venta");
    const total = r.rows.reduce((s: number, x: { net: string }) => s + Number(x.net), 0);
    assert.equal(String(total), r.totals.net, "las filas suman el total del reporte");
  });

  it("ranking por monto: compras netas (ventas menos devoluciones), ticket promedio y participación", async () => {
    const r = await get(admin, `/reports/top-customers`);
    assert.deepEqual(r.rows.map((x: { name: string }) => x.name), ["Carla Rojas", "Ana Quispe", "Bruno Mamani"]);
    assert.deepEqual(r.rows.map((x: { rank: number }) => x.rank), [1, 2, 3]);
    const [carla, ana, bruno] = r.rows;
    assert.deepEqual([carla.count, carla.net, carla.purchases, carla.avgTicket, carla.gross, carla.share], [1, "100", "100", "100", "50", "52.6"]);
    assert.deepEqual([ana.count, ana.net, ana.returns, ana.purchases, ana.avgTicket, ana.gross], [2, "50", "10", "40", "25", "25"], "la devolución resta de lo que compró");
    assert.deepEqual([bruno.count, bruno.purchases, bruno.avgTicket], [3, "30", "10"]);
    assert.equal(carla.lastPurchase, TODAY);
    assert.deepEqual(
      [r.totals.customers, r.totals.count, r.totals.net, r.totals.returns, r.totals.purchases, r.totals.anonymousCount, r.totals.anonymousNet, r.totals.periodNet],
      [3, 6, "180", "10", "170", 1, "10", "190"],
    );
    assert.equal(r.totals.periodNet, (await get(admin, `/reports/sales`)).totals.net, "coincide con el reporte de ventas");
  });

  it("ranking por cantidad de compras", async () => {
    const r = await get(admin, `/reports/top-customers?rankBy=count`);
    assert.deepEqual(r.rows.map((x: { name: string; count: number }) => [x.name, x.count]), [["Bruno Mamani", 3], ["Ana Quispe", 2], ["Carla Rojas", 1]]);
  });

  it("el límite recorta el ranking pero los totales cuentan a todos", async () => {
    const r = await get(admin, `/reports/top-customers?limit=1`);
    assert.equal(r.rows.length, 1);
    assert.equal(r.rows[0].name, "Carla Rojas");
    assert.equal(r.totals.customers, 3);
    assert.equal(r.totals.topPurchases, "100");
  });

  it("filtra por sucursal y por fechas", async () => {
    const norte = await get(admin, `/reports/top-customers?branchId=${world.a2}`);
    assert.deepEqual(norte.rows.map((x: { name: string; purchases: string; count: number }) => [x.name, x.purchases, x.count]), [["Ana Quispe", "10", 1]]);
    const vacio = await get(admin, `/reports/top-customers?from=2020-01-01&to=2020-01-31`);
    assert.deepEqual([vacio.rows.length, vacio.totals.customers, vacio.totals.periodNet], [0, 0, "0"]);
  });

  it("valida los parámetros, respeta el alcance y exige el permiso", async () => {
    assert.equal((await api(admin, "GET", "/reports/top-customers?limit=0")).status, 400);
    assert.equal((await api(admin, "GET", "/reports/top-customers?limit=101")).status, 400);
    assert.equal((await api(admin, "GET", "/reports/top-customers?rankBy=otro")).status, 400);
    assert.equal((await api(admin, "GET", "/reports/top-customers?from=2026-02-01&to=2026-01-01")).status, 400);
    assert.equal((await api(cashier, "GET", "/reports/top-customers")).status, 403);
    assert.equal((await get(adminB, `/reports/top-customers`)).rows.length, 0, "otra empresa no ve estos clientes");
  });
});
