import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe } from "@/lib/api";
import { ReportsHub } from "./reports-hub";

export const metadata: Metadata = { title: "Reportes" };

export default async function ReportsPage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("reports.financial.read")) redirect("/dashboard");
  const today = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
  return (
    <>
      <PageHeader title="Reportes" description="Ventas con su utilidad bruta (también por cliente), ranking de clientes que más compran, flujo de caja, cuentas por cobrar y por pagar, y gastos y utilidades mes a mes. Se calculan con lo que ya está registrado, en la hora de tu empresa." />
      <ReportsHub
        branches={me.branches.map((b) => ({ id: b.id, name: b.name }))} today={today}
        can={{ export: perms.has("reports.export"), results: perms.has("finance.results.read"), receivables: perms.has("sales.read"), payables: perms.has("purchases.read") }}
      />
    </>
  );
}
