import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import { DevMailbox, MailService } from "../src/mail/mail.service";
import { RateLimiter } from "../src/security/rate-limiter";
import { call, loginAs, setup, teardown, tokenFor, world } from "./support";

let admin: string, cashier: string;
let roles: Record<string, string>;
const PW = "Clave-Sin-Correo-2026";

type M = "GET" | "POST" | "PATCH" | "DELETE";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body });
const mailbox = () => world.app.get(DevMailbox).messages;
const tokenOf = (url: string) => new URL(url).searchParams.get("token") ?? "";
const invite = (over: object = {}) =>
  api(admin, "POST", "/admin/invitations", { mode: "LINK", name: "Rosa Quispe", username: "rosa.quispe", roleId: roles["seller"], branches: [{ branchId: world.a1 }], ...over });
const info = (token: string) => call("POST", "/api/v1/public/invitations/info", { body: { token } });
const accept = (token: string, body: object) => call("POST", "/api/v1/public/invitations/accept", { body: { token, ...body } });

before(async () => {
  await setup();
  [admin, cashier] = await Promise.all([tokenFor("admin.a@test.local"), tokenFor("cajero@test.local")]);
  roles = Object.fromEntries((await api(admin, "GET", "/admin/roles")).json.map((r: { code: string; id: string }) => [r.code, r.id]));
});
after(teardown);
beforeEach(() => { world.app.get(RateLimiter).reset(); world.app.get(DevMailbox).clear(); });

describe("usuarios sin correo", () => {
  it("valida lo necesario, no pide correo y no envía nada", async () => {
    assert.equal((await invite({ name: undefined })).status, 400, "falta el nombre");
    assert.equal((await invite({ username: undefined })).status, 400, "falta el usuario");
    assert.equal((await invite({ username: "A B" })).status, 400, "usuario con formato inválido");
    assert.equal((await invite({ branches: [] })).status, 400, "falta la sucursal");
    assert.equal((await api(admin, "POST", "/admin/invitations", { mode: "EMAIL", roleId: roles["seller"], branches: [{ branchId: world.a1 }] })).status, 400, "por correo exige el correo");
    assert.equal((await api(cashier, "POST", "/admin/invitations", { mode: "LINK", name: "Ana Rojas", username: "ana.rojas", roleId: roles["seller"], branches: [{ branchId: world.a1 }] })).status, 403, "solo quien administra usuarios");
    assert.equal((await invite({ username: "admin_a" })).json.code, "USERNAME_TAKEN", "no puede repetir un usuario existente");

    const r = await invite();
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.noEmail, true);
    assert.equal(r.json.name, "Rosa Quispe");
    assert.equal(r.json.username, "rosa.quispe");
    assert.equal(r.json.email, "rosa.quispe@sin-correo.invalid");
    assert.match(r.json.inviteUrl, /\/aceptar-invitacion\?token=/);
    assert.equal(mailbox().length, 0, "no se envía ningún correo");

    const listed = (await api(admin, "GET", "/admin/invitations")).json.find((i: { id: string }) => i.id === r.json.id);
    assert.equal(listed.noEmail, true);
    assert.equal(listed.username, "rosa.quispe");
    assert.equal(listed.inviteUrl, null, "el enlace no se puede recuperar después");
  });

  it("la persona solo elige su contraseña y entra con su usuario", async () => {
    const created = await invite({ name: "Luis Mamani", username: "luis.mamani" });
    const token = tokenOf(created.json.inviteUrl);
    const i = await info(token);
    assert.equal(i.status, 200);
    assert.equal(i.json.noEmail, true);
    assert.equal(i.json.name, "Luis Mamani");
    assert.equal(i.json.username, "luis.mamani");
    assert.equal(i.json.accountExists, false);

    assert.equal((await accept(token, { password: "123" })).json.code, "WEAK_PASSWORD");
    // Lo que mande el navegador como nombre o usuario se ignora: manda lo que definió el administrador.
    const ok = await accept(token, { password: PW, name: "Otro Nombre", username: "otro.usuario" });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal((await accept(token, { password: PW })).status, 400, "un solo uso");

    const t = await loginAs("luis.mamani", PW);
    const me = await call("GET", "/api/v1/me", { token: t });
    assert.equal(me.json.user.name, "Luis Mamani");
    assert.equal(me.json.user.username, "luis.mamani");
    assert.deepEqual(me.json.branches.map((b: { code: string }) => b.code), ["A1"]);
    assert.ok(me.json.permissions.includes("sales.create") && !me.json.permissions.includes("users.manage"));
    assert.equal((await call("POST", "/api/v1/auth/login", { body: { identifier: "otro.usuario", password: PW } })).status, 401);

    const member = (await api(admin, "GET", "/admin/users")).json.find((u: { username: string }) => u.username === "luis.mamani");
    assert.equal(member.email, "luis.mamani@sin-correo.invalid");
    assert.equal(member.status, "ACTIVE");
  });

  it("reenviar genera un enlace nuevo, anula el anterior y no manda correo", async () => {
    const created = await invite({ name: "Eva Choque", username: "eva.choque" });
    const old = tokenOf(created.json.inviteUrl);
    const r = await api(admin, "POST", `/admin/invitations/${created.json.id}/resend`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const fresh = tokenOf(r.json.inviteUrl);
    assert.notEqual(fresh, old);
    assert.equal((await info(old)).status, 400);
    assert.equal((await info(fresh)).status, 200);
    assert.equal(mailbox().length, 0);
    // Invitar de nuevo al mismo usuario anula la pendiente.
    const again = await invite({ name: "Eva Choque", username: "eva.choque" });
    assert.equal(again.status, 201);
    assert.equal((await info(fresh)).status, 400);
  });

  describe("por correo: el enlace se entrega en pantalla solo si el correo no salió", () => {
    const inviteMail = (email: string) => api(admin, "POST", "/admin/invitations", { email, roleId: roles["seller"], branches: [{ branchId: world.a1 }] });
    const mailSvc = () => world.app.get(MailService);
    const restore: (() => void)[] = [];
    afterEach(() => { while (restore.length) restore.pop()!(); });
    /** Simula un servidor con SMTP real (o roto) sin tocar la red. */
    const asRealMail = (fails: boolean) => {
      const svc = mailSvc();
      const origReal = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(svc), "isReal")!;
      const origSend = svc.sendInvitation;
      Object.defineProperty(svc, "isReal", { get: () => true, configurable: true });
      svc.sendInvitation = (async (...a: Parameters<typeof origSend>) => { if (fails) throw new Error("SMTP caído"); return origSend.apply(svc, a); }) as typeof origSend;
      restore.push(() => { delete (svc as unknown as Record<string, unknown>)["isReal"]; Object.defineProperty(Object.getPrototypeOf(svc), "isReal", origReal); svc.sendInvitation = origSend; });
    };

    it("con correo real que sale bien: no se muestra el enlace (solo llega al correo)", async () => {
      asRealMail(false);
      const r = await inviteMail("con.correo@test.local");
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.json.noEmail, false);
      assert.equal(r.json.emailSent, true);
      assert.equal(r.json.inviteUrl, null);
      assert.equal(mailbox().filter((m) => m.to === "con.correo@test.local").length, 1);
      const re = await api(admin, "POST", `/admin/invitations/${r.json.id}/resend`);
      assert.equal(re.status, 200);
      assert.deepEqual(re.json, { inviteUrl: null, emailSent: true });
    });

    it("si el correo falla, se muestra el enlace y sirve para aceptar", async () => {
      asRealMail(true);
      const r = await inviteMail("falla.correo@test.local");
      assert.equal(r.status, 201, JSON.stringify(r.json));
      assert.equal(r.json.emailSent, false);
      assert.match(r.json.inviteUrl, /\/aceptar-invitacion\?token=/);
      assert.equal(mailbox().length, 0);
      const token = tokenOf(r.json.inviteUrl);
      assert.equal((await info(token)).json.email, "falla.correo@test.local");
      const re = await api(admin, "POST", `/admin/invitations/${r.json.id}/resend`);
      assert.equal(re.json.emailSent, false);
      assert.ok(re.json.inviteUrl && tokenOf(re.json.inviteUrl) !== token, "el reenvío genera otro enlace");
      assert.equal((await info(token)).status, 400, "el anterior deja de servir");
      assert.equal((await accept(tokenOf(re.json.inviteUrl), { name: "Falla Correo", username: "falla.correo", password: PW })).status, 200);
    });

    it("servidor sin correo real configurado (buzón de desarrollo): también se muestra el enlace", async () => {
      const r = await inviteMail("sin.smtp@test.local");
      assert.equal(r.json.emailSent, false);
      assert.ok(r.json.inviteUrl);
    });
  });

  it("restablecer la contraseña de un usuario sin correo entrega el enlace en pantalla", async () => {
    const created = await invite({ name: "Pedro Cruz", username: "pedro.cruz" });
    await accept(tokenOf(created.json.inviteUrl), { password: PW });
    const member = (await api(admin, "GET", "/admin/users")).json.find((u: { username: string }) => u.username === "pedro.cruz");
    world.app.get(DevMailbox).clear();

    const r = await api(admin, "POST", `/admin/users/${member.membershipId}/password-reset`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(r.json.resetUrl, "se muestra el enlace");
    assert.equal(r.json.emailSent, false);
    assert.equal(mailbox().length, 0, "no se escribe a la dirección marcador");

    const nueva = "Otra-Clave-Nueva-987";
    assert.equal((await call("POST", "/api/v1/auth/password/reset", { body: { token: tokenOf(r.json.resetUrl), password: nueva } })).status, 204);
    assert.ok(await loginAs("pedro.cruz", nueva));
    assert.equal(mailbox().length, 0, "ni siquiera el aviso de contraseña cambiada va a la dirección marcador");
  });
});
