import type { ApprovalConfig } from "@erp/contracts";
import type { Tx } from "@erp/db";

/** ¿Hay un flujo de aprobación activo para ese evento cuyo importe mínimo alcance el monto? (misma regla que ApprovalsService.requires, dentro de la transacción). */
export async function approvalRequired(tx: Tx, eventType: string, amount: number): Promise<boolean> {
  const w = await tx.approvalWorkflow.findFirst({ where: { eventType, enabled: true }, include: { versions: { orderBy: { version: "desc" }, take: 1 } } });
  if (!w?.versions[0]) return false;
  const cfg = w.versions[0].config as unknown as ApprovalConfig;
  return cfg.minAmount === undefined || amount >= cfg.minAmount;
}
