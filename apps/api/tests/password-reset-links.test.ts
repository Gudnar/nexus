import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { DevMailbox } from "../src/mail/mail.service";
import { withTenant } from "@erp/db";
import { call, login, owner, PLATFORM_EMAIL, PLATFORM_PW, PW, setup, teardown, tokenFor, world } from "./support";

let sup: string, adminA: string, cajero: string;
const mailbox = () => world.app.get(DevMailbox).messages;
const asTenant = (token: string, method: "GET" | "POST", url: string) => call(method, `/api/v1${url}`, { token, body: method === "POST" ? {} : undefined });
const plat = (token: string | undefined, method: "GET" | "POST", url: string) => call(method, `/api/v1/platform${url}`, { token, body: method === "POST" ? {} : undefined });
const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

const membershipOf = async (email: string) => {
  const list = (await asTenant(adminA, "GET", "/admin/users")).json as { membershipId: string; email: string }[];
  return list.find((m) => m.email === email)!.membershipId;
};

before(async () => {
  await setup();
  const r = await call("POST", "/api/v1/platform/auth/login", { body: { email: PLATFORM_EMAIL, password: PLATFORM_PW } });
  sup = r.json.accessToken;
  adminA = await tokenFor("admin.a@test.local");
  cajero = await tokenFor("cajero@test.local");
});
beforeEach(() => world.app.get(DevMailbox).clear());
after(teardown);

describe("restablecer contraseña desde la empresa (administrador)", () => {
  it("emite un enlace de un solo uso; la persona elige su contraseña y la anterior deja de servir", async () => {
    const id = await membershipOf("cajero@test.local");
    const r = await asTenant(adminA, "POST", `/admin/users/${id}/password-reset`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.resetUrl, "cuenta exclusiva de la empresa: se muestra el enlace");
    assert.equal(r.json.emailSent, true);
    assert.equal(r.json.expiresInHours, 24);
    assert.equal(mailbox().filter((m) => m.to === "cajero@test.local").length, 1);

    // Mientras no lo use, su contraseña actual sigue funcionando.
    assert.equal((await login("cajero@test.local")).status, 200);

    const nueva = "Otra-Clave-Nueva-987";
    const ok = await call("POST", "/api/v1/auth/password/reset", { body: { token: tokenOf(r.json.resetUrl), password: nueva } });
    assert.equal(ok.status, 204, JSON.stringify(ok.json));
    assert.equal((await login("cajero@test.local")).status, 401, "la contraseña anterior ya no sirve");
    assert.equal((await call("POST", "/api/v1/auth/login", { body: { identifier: "cajero@test.local", password: nueva } })).status, 200);
    // Un solo uso.
    assert.equal((await call("POST", "/api/v1/auth/password/reset", { body: { token: tokenOf(r.json.resetUrl), password: "Y-otra-mas-Segura-55" } })).status, 400);
    // Se restaura para el resto de las pruebas.
    await owner.user.update({ where: { email: "cajero@test.local" }, data: { passwordHash: (await owner.user.findUniqueOrThrow({ where: { email: "admin.a@test.local" } })).passwordHash } });
    cajero = await tokenFor("cajero@test.local");
  });

  it("un enlace nuevo anula el anterior", async () => {
    const id = await membershipOf("cajero@test.local");
    const a = await asTenant(adminA, "POST", `/admin/users/${id}/password-reset`);
    const b = await asTenant(adminA, "POST", `/admin/users/${id}/password-reset`);
    const bad = await call("POST", "/api/v1/auth/password/reset", { body: { token: tokenOf(a.json.resetUrl), password: "Clave-Nueva-Valida-77" } });
    assert.equal(bad.status, 400);
    assert.ok(b.json.resetUrl);
  });

  it("si la persona está en varias empresas el enlace NO se muestra: solo va a su correo", async () => {
    const id = await membershipOf("multi@test.local");
    const r = await asTenant(adminA, "POST", `/admin/users/${id}/password-reset`);
    assert.equal(r.status, 200);
    assert.equal(r.json.resetUrl, null);
    assert.equal(r.json.emailSent, true);
    const mail = mailbox().find((m) => m.to === "multi@test.local");
    assert.ok(mail && /reset-password\?token=/.test(`${mail.text} ${mail.html}`), "el enlace llegó al correo");
  });

  it("no puede restablecerse a sí mismo, ni a nadie sin permiso, ni a personas de otra empresa", async () => {
    const self = await membershipOf("admin.a@test.local");
    assert.equal((await asTenant(adminA, "POST", `/admin/users/${self}/password-reset`)).status, 403);
    const target = await membershipOf("multi@test.local");
    assert.equal((await asTenant(cajero, "POST", `/admin/users/${target}/password-reset`)).status, 403, "el cajero no administra usuarios");
    const bTok = await tokenFor("admin.b@test.local");
    assert.equal((await asTenant(bTok, "POST", `/admin/users/${target}/password-reset`)).status, 404, "otra empresa no ve esa membresía");
    assert.equal((await call("POST", `/api/v1/admin/users/${target}/password-reset`, { body: {} })).status, 401);
  });

  it("no se emite para usuarios suspendidos y deja constancia en la auditoría", async () => {
    const id = await membershipOf("cajero@test.local");
    await asTenant(adminA, "POST", `/admin/users/${id}/password-reset`);
    const audit = await withTenant(owner, world.tenantA, (tx) => tx.auditLog.findMany({ where: { action: "user.password_reset_issued" } }));
    assert.ok(audit.length >= 1);
    assert.equal(JSON.stringify(audit[0]).includes("token"), false, "la auditoría no guarda el enlace");

    await call("PATCH", `/api/v1/admin/users/${id}`, { token: adminA, body: { status: "SUSPENDED" } });
    const r = await asTenant(adminA, "POST", `/admin/users/${id}/password-reset`);
    assert.equal(r.status, 409);
    await call("PATCH", `/api/v1/admin/users/${id}`, { token: adminA, body: { status: "ACTIVE" } });
  });
});

describe("restablecer contraseña desde la consola de plataforma", () => {
  it("exige sesión de plataforma", async () => {
    for (const t of [undefined, adminA]) {
      assert.equal((await plat(t, "GET", `/tenants/${world.tenantA}/admins`)).status, 401);
      assert.equal((await plat(t, "POST", `/tenants/${world.tenantA}/admins/${world.tenantA}/password-reset`)).status, 401);
    }
  });

  it("lista solo a los administradores activos de la empresa, con datos de cuenta", async () => {
    const r = await plat(sup, "GET", `/tenants/${world.tenantA}/admins`);
    assert.equal(r.status, 200);
    assert.deepEqual((r.json as { email: string }[]).map((a) => a.email), ["admin.a@test.local"]);
    assert.deepEqual(Object.keys(r.json[0]).sort(), ["email", "name", "userId", "username"]);
    assert.equal((await plat(sup, "GET", `/tenants/${world.tenantA.replace(/.$/, "0")}/admins`)).status, 404);
  });

  it("emite el enlace para un administrador; la plataforma nunca define la contraseña", async () => {
    const admins = (await plat(sup, "GET", `/tenants/${world.tenantA}/admins`)).json as { userId: string }[];
    const r = await plat(sup, "POST", `/tenants/${world.tenantA}/admins/${admins[0]!.userId}/password-reset`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.resetUrl);
    const nueva = "Clave-De-Plataforma-Nueva-31";
    assert.equal((await call("POST", "/api/v1/auth/password/reset", { body: { token: tokenOf(r.json.resetUrl), password: nueva } })).status, 204);
    assert.equal((await call("POST", "/api/v1/auth/login", { body: { identifier: "admin.a@test.local", password: nueva } })).status, 200);
    const audit = await withTenant(owner, world.tenantA, (tx) => tx.auditLog.findMany({ where: { action: "platform.admin_password_reset_issued" } }));
    assert.equal(audit.length, 1);
    // Se restaura la clave de prueba.
    await owner.user.update({ where: { email: "admin.a@test.local" }, data: { passwordHash: (await owner.user.findUniqueOrThrow({ where: { email: "admin.b@test.local" } })).passwordHash } });
    assert.ok(PW);
  });

  it("no emite para quien no es administrador de esa empresa", async () => {
    const cajeroUser = await owner.user.findUniqueOrThrow({ where: { email: "cajero@test.local" } });
    assert.equal((await plat(sup, "POST", `/tenants/${world.tenantA}/admins/${cajeroUser.id}/password-reset`)).status, 404);
    const adminB = await owner.user.findUniqueOrThrow({ where: { email: "admin.b@test.local" } });
    assert.equal((await plat(sup, "POST", `/tenants/${world.tenantA}/admins/${adminB.id}/password-reset`)).status, 404, "administrador de otra empresa");
  });
});
