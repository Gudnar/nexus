import { withTenant } from "@erp/db";
import type { Db } from "../db";

/**
 * Minutos de inactividad que rigen para una membresía: el del propio usuario si lo tiene; si no, el más corto de sus roles
 * (el más estricto manda); si ninguno define uno, null = sin límite.
 */
export function effectiveIdle(own: number | null | undefined, roles: (number | null | undefined)[]): number | null {
  if (own != null) return own;
  const set = roles.filter((v): v is number => v != null);
  return set.length ? Math.min(...set) : null;
}

export async function idleMinutesFor(db: Db, tenantId: string, membershipId: string): Promise<number | null> {
  const m = await withTenant(db, tenantId, (tx) =>
    tx.membership.findUnique({
      where: { id: membershipId },
      select: { idleTimeoutMinutes: true, roles: { select: { role: { select: { idleTimeoutMinutes: true } } } } },
    }),
  );
  return m ? effectiveIdle(m.idleTimeoutMinutes, m.roles.map((r) => r.role.idleTimeoutMinutes)) : null;
}

/** ¿Pasó más tiempo sin actividad que el permitido? */
export const isIdleExpired = (last: Date, minutes: number | null, now = Date.now()) =>
  minutes != null && now - last.getTime() > minutes * 60_000;

/** La actividad se registra como mucho una vez por minuto para no escribir en cada petición. */
export const ACTIVITY_GRANULARITY_MS = 60_000;
