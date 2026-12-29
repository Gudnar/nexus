import { withTenant } from "@erp/db";
import type { Db } from "../db";

/** Quien puede administrar usuarios es "administrador": su cambio de contraseña nunca se bloquea. */
const ADMIN_PERMISSION = "users.manage";

export interface RoleFlags {
  canChangePassword: boolean;
  permissions?: string[];
}

/**
 * ¿Puede esta persona cambiar su propia contraseña? Administradores: siempre. Si no, la decisión propia del usuario
 * (true/false) manda; si no tiene, solo puede si todos sus roles lo permiten (el más estricto manda).
 */
export function effectiveCanChangePassword(own: boolean | null | undefined, roles: RoleFlags[]): boolean {
  if (roles.some((r) => r.permissions?.includes(ADMIN_PERMISSION))) return true;
  if (own != null) return own;
  return roles.every((r) => r.canChangePassword);
}

export async function canChangePasswordFor(db: Db, tenantId: string, membershipId: string): Promise<boolean> {
  const m = await withTenant(db, tenantId, (tx) =>
    tx.membership.findUnique({
      where: { id: membershipId },
      select: {
        canChangePassword: true,
        roles: { select: { role: { select: { canChangePassword: true, permissions: { select: { permission: { select: { code: true } } } } } } } },
      },
    }),
  );
  if (!m) return false;
  return effectiveCanChangePassword(
    m.canChangePassword,
    m.roles.map((r) => ({ canChangePassword: r.role.canChangePassword, permissions: r.role.permissions.map((p) => p.permission.code) })),
  );
}
