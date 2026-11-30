import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { withTenant } from "@erp/db";
import { call, owner, PLATFORM_EMAIL, PLATFORM_PW, setup, teardown, tokenFor, world } from "./support";

let sup: string, adminA: string;
type M = "GET" | "POST" | "PATCH" | "DELETE";
const api = (token: string | undefined, method: M, url: string, body?: unknown) => call(method as never, `/api/v1/platform${url}`, { token, body: body ?? (method === "GET" || method === "DELETE" ? undefined : {}) });
const asTenant = (token: string, method: M, url: string, body?: unknown) => call(method as never, `/api/v1${url}`, { token, body });

before(async () => {
  await setup();
  // Los planes no son datos de una empresa: sobreviven entre corridas, así que se parte sin los de esta prueba.
  await owner.plan.deleteMany({ where: { code: { in: ["pro", "libre", "chico"] } } });
  const r = await call("POST", "/api/v1/platform/auth/login", { body: { email: PLATFORM_EMAIL, password: PLATFORM_PW } });
  sup = r.json.accessToken;
  adminA = await tokenFor("admin.a@test.local");
});
after(teardown);

describe("planes desde la consola de plataforma", () => {
  it("exige sesión de plataforma", async () => {
    for (const t of [undefined, adminA]) {
      assert.equal((await api(t, "POST", "/plans", { code: "x1", name: "X" })).status, 401);
      assert.equal((await api(t, "PATCH", "/plans/base", { name: "X" })).status, 401);
      assert.equal((await api(t, "DELETE", "/plans/base")).status, 401);
    }
  });

  it("crea un plan con topes; sin tope es ilimitado", async () => {
    const a = await api(sup, "POST", "/plans", { code: "Pro", name: "Plan Pro", maxUsers: 15, maxBranches: 5 });
    assert.equal(a.status, 201, JSON.stringify(a.json));
    assert.deepEqual([a.json.code, a.json.limits, a.json.tenants], ["pro", { maxUsers: 15, maxBranches: 5 }, 0]);
    const b = await api(sup, "POST", "/plans", { code: "libre", name: "Sin límites" });
    assert.deepEqual(b.json.limits, {});
    const list = (await api(sup, "GET", "/plans")).json;
    assert.ok(["base", "libre", "pro"].every((c) => list.some((p: { code: string }) => p.code === c)));
  });

  it("valida código, nombre y topes; el código es único", async () => {
    assert.equal((await api(sup, "POST", "/plans", { code: "pro", name: "Repetido" })).json.code, "PLAN_EXISTS");
    assert.equal((await api(sup, "POST", "/plans", { code: "Plan con espacios", name: "X" })).status, 400);
    assert.equal((await api(sup, "POST", "/plans", { code: "ok1", name: "X" })).status, 400, "nombre muy corto");
    assert.equal((await api(sup, "POST", "/plans", { code: "ok2", name: "Plan ok", maxUsers: 0 })).status, 400);
    assert.equal((await api(sup, "POST", "/plans", { code: "ok3", name: "Plan ok", maxUsers: 2.5 })).status, 400);
  });

  it("edita nombre y topes; null quita el tope", async () => {
    const a = await api(sup, "PATCH", "/plans/pro", { name: "Plan Profesional", maxUsers: 20 });
    assert.deepEqual([a.json.name, a.json.limits], ["Plan Profesional", { maxUsers: 20, maxBranches: 5 }]);
    const b = await api(sup, "PATCH", "/plans/pro", { maxBranches: null });
    assert.deepEqual(b.json.limits, { maxUsers: 20 });
    assert.equal((await api(sup, "PATCH", "/plans/pro", {})).status, 400);
    assert.equal((await api(sup, "PATCH", "/plans/no-existe", { name: "Fantasma" })).status, 404);
  });

  it("el tope del plan rige de verdad: una empresa con el plan no crea más sucursales de las permitidas", async () => {
    await api(sup, "POST", "/plans", { code: "chico", name: "Plan chico", maxBranches: 3 });
    const tenants = (await api(sup, "GET", "/tenants")).json as { id: string; slug: string }[];
    const a = tenants.find((t) => t.slug === "empresa-a")!;
    assert.equal((await api(sup, "PATCH", `/tenants/${a.id}`, { planCode: "chico" })).status, 200);
    const r = await asTenant(adminA, "POST", "/admin/branches", { code: "A4", name: "Cuarta" });
    assert.deepEqual([r.status, r.json.code], [409, "PLAN_LIMIT"]);
    // subir el tope en el plan lo habilita
    assert.deepEqual((await api(sup, "PATCH", "/plans/chico", { maxBranches: 4 })).json.limits, { maxBranches: 4 });
    assert.equal((await asTenant(adminA, "POST", "/admin/branches", { code: "A4", name: "Cuarta" })).status, 201);
    // y el cambio de topes queda en la auditoría de la empresa
    const logs = await withTenant(owner, world.tenantA, (tx) => tx.auditLog.findMany({ where: { action: "platform.plan_limits_changed" } }));
    assert.equal(logs.length, 1);
  });

  it("un plan en uso no se elimina; uno libre sí", async () => {
    const used = await api(sup, "DELETE", "/plans/chico");
    assert.deepEqual([used.status, used.json.code], [409, "PLAN_IN_USE"]);
    assert.equal((await api(sup, "GET", "/plans")).json.find((p: { code: string }) => p.code === "chico").tenants, 1);
    assert.equal((await api(sup, "DELETE", "/plans/libre")).status, 200);
    assert.ok(!(await api(sup, "GET", "/plans")).json.some((p: { code: string }) => p.code === "libre"));
    assert.equal((await api(sup, "DELETE", "/plans/libre")).status, 404);
  });
});
