import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { effectiveCanChangePassword } from "../src/access/password-change";
import { call, PW, setup, teardown, tokenFor } from "./support";

let admin: string;
before(async () => { await setup(); admin = await tokenFor("admin.a@test.local"); });
after(teardown);

type M = "GET" | "POST" | "PATCH";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body });
const CASHIER = "cajero@test.local";
const member = async () => (await api(admin, "GET", "/admin/users")).json.find((u: { email: string }) => u.email === CASHIER);
const setRole = async (canChangePassword: boolean) => {
  const m = await member();
  const r = await api(admin, "PATCH", `/admin/roles/${m.role.id}`, { canChangePassword });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const setUser = async (canChangePassword: boolean | null) => {
  const m = await member();
  const r = await api(admin, "PATCH", `/admin/users/${m.membershipId}`, { canChangePassword });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const login = async () => {
  const l = await call("POST", "/api/v1/auth/login", { body: { identifier: CASHIER, password: PW } });
  assert.equal(l.status, 200, JSON.stringify(l.json));
  return l.json.accessToken as string;
};
// Mismo valor que PW para no alterar la contraseña del usuario de prueba entre casos: se envía otra distinta y se vuelve a la original.
const NEW_PW = "Otra-Clave-Segura-2026!";
const change = (token: string, from: string, to: string) => api(token, "POST", "/me/password", { currentPassword: from, newPassword: to });

describe("regla de cálculo", () => {
  it("administrador siempre; usuario manda; si no, todos los roles", () => {
    assert.equal(effectiveCanChangePassword(false, [{ canChangePassword: false, permissions: ["users.manage"] }]), true);
    assert.equal(effectiveCanChangePassword(true, [{ canChangePassword: false }]), true);
    assert.equal(effectiveCanChangePassword(false, [{ canChangePassword: true }]), false);
    assert.equal(effectiveCanChangePassword(null, [{ canChangePassword: true }, { canChangePassword: false }]), false);
    assert.equal(effectiveCanChangePassword(null, [{ canChangePassword: true }]), true);
  });
});

describe("cambio de contraseña habilitable por rol y usuario", () => {
  it("por defecto está permitido y /me lo informa", async () => {
    const m = await member();
    assert.equal(m.canChangePassword, null);
    assert.equal(m.effectiveCanChangePassword, true);
    const me = await api(await login(), "GET", "/me");
    assert.equal(me.json.canChangePassword, true);
  });

  it("rol deshabilitado: el usuario no puede cambiarla (403) y /me lo refleja", async () => {
    const role = await setRole(false);
    assert.equal(role.canChangePassword, false);
    assert.equal((await member()).effectiveCanChangePassword, false);
    const token = await login();
    assert.equal((await api(token, "GET", "/me")).json.canChangePassword, false);
    const r = await change(token, PW, NEW_PW);
    assert.equal(r.status, 403, JSON.stringify(r.json));
    assert.equal(r.json.code, "PASSWORD_CHANGE_DISABLED");
    // La contraseña no cambió.
    await login();
  });

  it("excepción del usuario (true) prevalece sobre el rol; null vuelve al rol", async () => {
    await setUser(true);
    assert.equal((await member()).effectiveCanChangePassword, true);
    const token = await login();
    assert.equal((await change(token, PW, NEW_PW)).status, 204);
    const token2 = (await call("POST", "/api/v1/auth/login", { body: { identifier: CASHIER, password: NEW_PW } })).json.accessToken as string;
    assert.equal((await change(token2, NEW_PW, PW)).status, 204);
    await setUser(null);
    assert.equal((await member()).effectiveCanChangePassword, false);
  });

  it("rol habilitado pero usuario deshabilitado: no puede", async () => {
    await setRole(true);
    await setUser(false);
    const token = await login();
    assert.equal((await change(token, PW, NEW_PW)).status, 403);
    await setUser(null);
    assert.equal((await member()).effectiveCanChangePassword, true);
  });

  it("los administradores nunca quedan bloqueados", async () => {
    const adminMember = (await api(admin, "GET", "/admin/users")).json.find((u: { email: string }) => u.email === "admin.a@test.local");
    assert.equal(adminMember.effectiveCanChangePassword, true);
  });

  it("quien no administra usuarios no puede cambiar el ajuste (403)", async () => {
    const m = await member();
    const cashier = await login();
    assert.equal((await api(cashier, "PATCH", `/admin/users/${m.membershipId}`, { canChangePassword: true })).status, 403);
    assert.equal((await api(cashier, "PATCH", `/admin/roles/${m.role.id}`, { canChangePassword: true })).status, 403);
  });
});
