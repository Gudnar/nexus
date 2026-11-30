import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe } from "@/lib/api";
import { ClosingsManager } from "./closings-manager";

export const metadata: Metadata = { title: "Cierres y arqueos" };

export default async function ClosingsPage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("cash.read")) redirect("/dashboard");
  const today = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
  return (
    <>
      <PageHeader title="Cierres y arqueos" description="El historial de turnos de caja: lo esperado, lo contado y la diferencia de cada cierre, las diferencias que esperan decisión y el registro de arqueos. El cierre se imprime en ticket o en hoja." />
      <ClosingsManager branches={me.branches.map((b) => ({ id: b.id, name: b.name }))} today={today} can={{ approve: perms.has("cash.approve_difference"), export: perms.has("reports.export") }} />
    </>
  );
}
