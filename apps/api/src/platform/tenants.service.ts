import { randomBytes } from "node:crypto";
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { CreateTenantRequest, CreateTenantResult, PasswordResetLinkResult, PlatformTenantAdmin, PlatformPlanInput, PlatformPlanPatch, PlatformPlanView, PlatformTenantView, UpdateTenantRequest } from "@erp/contracts";
import { provisionTenant, uuidv7, withTenant, writeAudit } from "@erp/db";
import { PasswordService } from "../auth/password.service";
import { ResetLinkService } from "../account/reset-link.service";
import { AppConfig } from "../config";
import { PLATFORM_DB, type Db } from "../db";
import { MailService } from "../mail/mail.service";
import { newToken } from "../security/crypto";
import { requirePlatformDb } from "./platform.service";

const SETUP_TTL_H = 72;

function slugify(name: string): string {
  const s = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return (s || "empresa").slice(0, 40);
}

/**
 * Empresas clientes desde la consola de plataforma: alta con su administrador, plan y estado (activa, prueba, suspendida).
 * Muestra solo datos de cuenta (estado, plan, cantidad de usuarios y sucursales), nunca datos de negocio de la empresa.
 */
@Injectable()
export class PlatformTenantsService {
  constructor(
    @Inject(PLATFORM_DB) private readonly platformDb: Db | null,
    @Inject(AppConfig) private readonly config: AppConfig,
    @Inject(PasswordService) private readonly passwords: PasswordService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(ResetLinkService) private readonly resetLinks: ResetLinkService,
  ) {}

  async plans(): Promise<PlatformPlanView[]> {
    const rows = await requirePlatformDb(this.platformDb).plan.findMany({ orderBy: { code: "asc" }, include: { _count: { select: { tenants: true } } } });
    return rows.map((p) => ({ code: p.code, name: p.name, limits: (p.limits ?? {}) as Record<string, number>, tenants: p._count.tenants }));
  }

  private limitsOf(maxUsers: number | null | undefined, maxBranches: number | null | undefined): Record<string, number> {
    return { ...(maxUsers ? { maxUsers } : {}), ...(maxBranches ? { maxBranches } : {}) };
  }

  async createPlan(input: PlatformPlanInput): Promise<PlatformPlanView> {
    const db = requirePlatformDb(this.platformDb);
    if (await db.plan.findUnique({ where: { code: input.code }, select: { id: true } })) throw new ConflictException({ code: "PLAN_EXISTS", message: "Ya existe un plan con ese código." });
    const p = await db.plan.create({ data: { id: uuidv7(), code: input.code, name: input.name, limits: this.limitsOf(input.maxUsers, input.maxBranches) } });
    return { code: p.code, name: p.name, limits: p.limits as Record<string, number>, tenants: 0 };
  }

  /** Cambia nombre y topes. Los topes rigen para lo que se cree de ahí en adelante: una empresa que ya los supera conserva lo que tiene. */
  async updatePlan(code: string, input: PlatformPlanPatch, platformUserId: string): Promise<PlatformPlanView> {
    const db = requirePlatformDb(this.platformDb);
    const cur = await db.plan.findUnique({ where: { code }, include: { tenants: { select: { id: true } } } });
    if (!cur) throw new NotFoundException({ code: "NOT_FOUND", message: "Plan no encontrado" });
    const old = (cur.limits ?? {}) as Record<string, number>;
    const next = { ...old };
    for (const [key, v] of [["maxUsers", input.maxUsers], ["maxBranches", input.maxBranches]] as const) {
      if (v === undefined) continue;
      if (v === null) delete next[key]; else next[key] = v;
    }
    await db.plan.update({ where: { id: cur.id }, data: { ...(input.name ? { name: input.name } : {}), limits: next } });
    if (JSON.stringify(old) !== JSON.stringify(next)) {
      for (const t of cur.tenants) await withTenant(db, t.id, (tx) => writeAudit(tx, t.id, { action: "platform.plan_limits_changed", entityType: "plan", entityId: cur.id, before: { code, limits: old }, after: { limits: next, platformUserId } }));
    }
    return (await this.plans()).find((p) => p.code === code)!;
  }

  async deletePlan(code: string): Promise<{ ok: true }> {
    const db = requirePlatformDb(this.platformDb);
    const cur = await db.plan.findUnique({ where: { code }, include: { _count: { select: { tenants: true } } } });
    if (!cur) throw new NotFoundException({ code: "NOT_FOUND", message: "Plan no encontrado" });
    if (cur._count.tenants > 0) throw new ConflictException({ code: "PLAN_IN_USE", message: `No se puede eliminar: ${cur._count.tenants} empresa(s) lo usan. Pásalas a otro plan primero.` });
    await db.plan.delete({ where: { id: cur.id } });
    return { ok: true };
  }

  async list(): Promise<PlatformTenantView[]> {
    const db = requirePlatformDb(this.platformDb);
    const rows = await db.tenant.findMany({ orderBy: { createdAt: "desc" }, include: { plan: { select: { code: true, name: true } } } });
    return Promise.all(rows.map((t) => this.view(db, t)));
  }

  private async view(db: Db, t: { id: string; slug: string; legalName: string; taxId: string | null; status: string; createdAt: Date; plan: { code: string; name: string } | null }): Promise<PlatformTenantView> {
    // Los conteos pasan por RLS: se consultan en el contexto de cada empresa.
    const [users, branches] = await withTenant(db, t.id, (tx) => Promise.all([tx.membership.count({ where: { status: "ACTIVE" } }), tx.branch.count()]));
    return { id: t.id, slug: t.slug, legalName: t.legalName, taxId: t.taxId, status: t.status as PlatformTenantView["status"], plan: t.plan, createdAt: t.createdAt.toISOString(), users, branches };
  }

  async create(input: CreateTenantRequest, platformUserId: string): Promise<CreateTenantResult> {
    const db = requirePlatformDb(this.platformDb);
    const plan = await db.plan.findUnique({ where: { code: input.planCode } });
    if (!plan) throw new BadRequestException({ code: "PLAN_UNKNOWN", message: "El plan elegido no existe." });
    if (input.adminUsername && (await db.user.findUnique({ where: { username: input.adminUsername }, select: { id: true } }))) {
      throw new ConflictException({ code: "USERNAME_TAKEN", message: "Ese usuario ya está en uso." });
    }
    const existing = await db.user.findUnique({ where: { email: input.adminEmail }, select: { id: true } });

    let slug = slugify(input.companyName);
    for (let i = 2; await db.tenant.findUnique({ where: { slug }, select: { id: true } }); i++) slug = `${slugify(input.companyName).slice(0, 34)}-${i}`;

    // Sin contraseña conocida: el administrador la fija con un enlace de un solo uso. Quien ya tiene cuenta entra con la suya.
    const passwordHash = await this.passwords.hash(randomBytes(32).toString("hex"));
    const p = await provisionTenant(db, {
      slug, legalName: input.companyName, taxId: input.taxId || undefined, mainBranch: { code: "CEN", name: "Sucursal Central" },
      admin: { email: input.adminEmail, name: input.adminName, passwordHash, username: existing ? undefined : input.adminUsername, emailVerified: true },
      status: input.status, planCode: plan.code,
    });

    let setupUrl: string | null = null;
    let emailSent = false;
    if (!existing) {
      const { token, hash } = newToken();
      await db.oneTimeToken.create({ data: { id: uuidv7(), userId: p.userId, purpose: "PASSWORD_RESET", tokenHash: hash, expiresAt: new Date(Date.now() + SETUP_TTL_H * 3_600_000) } });
      setupUrl = `${this.config.appPublicUrl}/reset-password?token=${token}`;
      emailSent = await this.mail.sendCompanyCreated(input.adminEmail, input.adminName, input.companyName, setupUrl, SETUP_TTL_H).then(() => true, () => false);
    } else {
      emailSent = await this.mail.sendCompanyAdded(input.adminEmail, input.adminName, input.companyName, `${this.config.appPublicUrl}/login`).then(() => true, () => false);
    }
    await withTenant(db, p.tenantId, (tx) => writeAudit(tx, p.tenantId, { action: "platform.tenant_created", entityType: "tenant", entityId: p.tenantId, after: { plan: plan.code, status: input.status, platformUserId } }));
    const tenant = await db.tenant.findUniqueOrThrow({ where: { id: p.tenantId }, include: { plan: { select: { code: true, name: true } } } });
    return { tenant: await this.view(db, tenant), setupUrl, adminAlreadyExisted: !!existing, emailSent };
  }

  /** Administradores activos de la empresa (rol admin): solo datos de cuenta. */
  async admins(tenantId: string): Promise<PlatformTenantAdmin[]> {
    const db = requirePlatformDb(this.platformDb);
    if (!(await db.tenant.findUnique({ where: { id: tenantId }, select: { id: true } }))) throw new NotFoundException({ code: "NOT_FOUND", message: "Empresa no encontrada" });
    const rows = await withTenant(db, tenantId, (tx) => tx.membership.findMany({
      where: { status: "ACTIVE", roles: { some: { role: { code: "admin" } } } },
      orderBy: { createdAt: "asc" }, select: { user: { select: { id: true, name: true, email: true, username: true } } },
    }));
    return rows.map((r) => ({ userId: r.user.id, name: r.user.name, email: r.user.email, username: r.user.username }));
  }

  /** Enlace de restablecimiento para un administrador de la empresa. La plataforma no fija ni ve contraseñas. */
  async resetAdminPassword(tenantId: string, userId: string, platformUserId: string): Promise<PasswordResetLinkResult> {
    const db = requirePlatformDb(this.platformDb);
    const admin = (await this.admins(tenantId)).find((a) => a.userId === userId);
    if (!admin) throw new NotFoundException({ code: "NOT_FOUND", message: "Esa persona no es administradora activa de la empresa." });
    const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { id: true, name: true, email: true, active: true } });
    if (!user.active) throw new ConflictException({ code: "NOT_ACTIVE", message: "La cuenta está desactivada." });
    const result = await this.resetLinks.issue(db, user);
    await withTenant(db, tenantId, (tx) => writeAudit(tx, tenantId, { action: "platform.admin_password_reset_issued", entityType: "user", entityId: userId, after: { platformUserId, emailSent: result.emailSent, linkShown: result.resetUrl !== null } }));
    return result;
  }

  async update(id: string, input: UpdateTenantRequest, platformUserId: string): Promise<PlatformTenantView> {
    const db = requirePlatformDb(this.platformDb);
    const cur = await db.tenant.findUnique({ where: { id } });
    if (!cur) throw new NotFoundException({ code: "NOT_FOUND", message: "Empresa no encontrada" });
    if (cur.status === "CANCELLED") throw new ConflictException({ code: "TENANT_CANCELLED", message: "La empresa está cancelada." });
    let planId: string | undefined;
    if (input.planCode) {
      const plan = await db.plan.findUnique({ where: { code: input.planCode }, select: { id: true } });
      if (!plan) throw new BadRequestException({ code: "PLAN_UNKNOWN", message: "El plan elegido no existe." });
      planId = plan.id;
    }
    await db.tenant.update({ where: { id }, data: { ...(input.status ? { status: input.status } : {}), ...(planId ? { planId } : {}) } });
    // Al suspender se cierran las sesiones abiertas de esa empresa.
    if (input.status === "SUSPENDED") await db.session.updateMany({ where: { tenantId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await withTenant(db, id, (tx) => writeAudit(tx, id, { action: "platform.tenant_updated", entityType: "tenant", entityId: id, before: { status: cur.status }, after: { status: input.status ?? cur.status, planCode: input.planCode ?? null, platformUserId } }));
    const t = await db.tenant.findUniqueOrThrow({ where: { id }, include: { plan: { select: { code: true, name: true } } } });
    return this.view(db, t);
  }
}
