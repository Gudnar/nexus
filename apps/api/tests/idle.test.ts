import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { effectiveIdle, isIdleExpired } from "../src/access/idle";
import { call, owner, PW, setup, teardown, tokenFor, world } from "./support";

let admin: string;
before(async () => { await setup(); admin = await tokenFor("admin.a@test.local"); });
after(teardown);

type M = "GET" | "POST" | "PATCH" | "DELETE";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body });
const CASHIER = "cajero@test.local";
const member = async () => (await api(admin, "GET", "/admin/users")).json.find((u: { email: string }) => u.email === CASHIER);
const setRole = async (minutes: number | null) => {
  const m = await member();
  const r = await api(admin, "PATCH", `/admin/roles/${m.role.id}`, { idleTimeoutMinutes: minutes });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const setUser = async (minutes: number | null) => {
  const m = await member();
  const r = await api(admin, "PATCH", `/admin/users/${m.membershipId}`, { idleTimeoutMinutes: minutes });
  assert.equal(r.status, 200, JSON.stringify(r.json));
};
/** Inicia sesión y devuelve sus tokens junto con el id de sesión. */
async function session() {
  const l = await call("POST", "/api/v1/auth/login", { body: { identifier: CASHIER, password: PW } });
  assert.equal(l.status, 200, JSON.stringify(l.json));
  return { access: l.json.accessToken as string, refresh: l.json.refreshToken as string, id: (l.json.refreshToken as string).split(".")[0]! };
}
const ago = async (id: string, minutes: number) =>
  owner.session.update({ where: { id }, data: { lastActivityAt: new Date(Date.now() - minutes * 60_000) } });
const ping = (token: string) => api(token, "GET", "/catalog/products");

describe("regla de cálculo", () => {
  it("el usuario manda; si no, el rol más corto; si no, sin límite", () => {
    assert.equal(effectiveIdle(30, [5, 10]), 30);
    assert.equal(effectiveIdle(null, [60, 10, null]), 10);
    assert.equal(effectiveIdle(null, [null]), null);
    assert.equal(effectiveIdle(undefined, []), null);
    assert.equal(isIdleExpired(new Date(Date.now() - 6 * 60_000), 5), true);
    assert.equal(isIdleExpired(new Date(Date.now() - 4 * 60_000), 5), false);
    assert.equal(isIdleExpired(new Date(Date.now() - 999 * 60_000), null), false);
  });
});

describe("tiempo de inactividad por rol y por usuario", () => {
  it("valida el rango y lo muestra en el rol y en el usuario", async () => {
    const m = await member();
    for (const bad of [0, 1441, 1.5, -3, "10"]) {
      assert.equal((await api(admin, "PATCH", `/admin/roles/${m.role.id}`, { idleTimeoutMinutes: bad })).status, 400, String(bad));
      assert.equal((await api(admin, "PATCH", `/admin/users/${m.membershipId}`, { idleTimeoutMinutes: bad })).status, 400, String(bad));
    }
    assert.equal((await setRole(15)).idleTimeoutMinutes, 15);
    const roles = (await api(admin, "GET", "/admin/roles")).json;
    assert.equal(roles.find((r: { id: string }) => r.id === m.role.id).idleTimeoutMinutes, 15);
    const u = await member();
    assert.equal(u.idleTimeoutMinutes, null);
    assert.equal(u.effectiveIdleMinutes, 15);
    await setUser(40);
    const u2 = await member();
    assert.equal(u2.idleTimeoutMinutes, 40);
    assert.equal(u2.effectiveIdleMinutes, 40);
    await setUser(null); await setRole(null);
    assert.equal((await member()).effectiveIdleMinutes, null);
  });

  it("sin configurar no se cierra nunca por inactividad", async () => {
    await setRole(null);
    const s = await session();
    await ago(s.id, 60 * 24 * 5);
    assert.equal((await ping(s.access)).status, 200);
  });

  it("con el tiempo del rol vencido responde 401 y revoca la sesión", async () => {
    await setRole(5);
    const s = await session();
    assert.equal((await ping(s.access)).status, 200);
    await ago(s.id, 10);
    assert.equal((await ping(s.access)).status, 401);
    assert.ok((await owner.session.findUnique({ where: { id: s.id } }))!.revokedAt, "queda revocada");
    assert.equal((await ping(s.access)).status, 401);
    await setRole(null);
  });

  it("la actividad dentro del plazo mantiene la sesión y se anota", async () => {
    await setRole(5);
    const s = await session();
    await ago(s.id, 3);
    assert.equal((await ping(s.access)).status, 200);
    const row = await owner.session.findUnique({ where: { id: s.id } });
    assert.ok(Date.now() - row!.lastActivityAt.getTime() < 30_000, "se renovó la última actividad");
    await setRole(null);
  });

  it("el valor del usuario tiene prioridad sobre el del rol", async () => {
    await setRole(5);
    await setUser(30);
    const s = await session();
    await ago(s.id, 10);
    assert.equal((await ping(s.access)).status, 200, "10 min < 30 del usuario aunque el rol diga 5");
    await ago(s.id, 40);
    assert.equal((await ping(s.access)).status, 401);
    await setUser(null); await setRole(null);
  });

  it("al renovar el token también se aplica, y renovar cuenta como actividad", async () => {
    await setRole(5);
    const idle = await session();
    await ago(idle.id, 10);
    assert.equal((await call("POST", "/api/v1/auth/refresh", { body: { refreshToken: idle.refresh } })).status, 401);
    const live = await session();
    await ago(live.id, 2);
    const r = await call("POST", "/api/v1/auth/refresh", { body: { refreshToken: live.refresh } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(Date.now() - (await owner.session.findUnique({ where: { id: live.id } }))!.lastActivityAt.getTime() < 30_000);
    await setRole(null);
  });

  it("solo quien administra usuarios o roles puede cambiarlo", async () => {
    const cashier = await tokenFor(CASHIER);
    const m = await member();
    assert.equal((await api(cashier, "PATCH", `/admin/users/${m.membershipId}`, { idleTimeoutMinutes: 999 })).status, 403);
    assert.equal((await api(cashier, "PATCH", `/admin/roles/${m.role.id}`, { idleTimeoutMinutes: 999 })).status, 403);
  });
});
