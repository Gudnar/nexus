import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe } from "@/lib/api";
import { ResultsManager } from "./results-manager";

export const metadata: Metadata = { title: "Utilidades mensuales" };

export default async function ResultsPage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("finance.results.read")) redirect("/dashboard");
  const now = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" }).slice(0, 7);
  return (
    <>
      <PageHeader title="Utilidades mensuales" description="Cuánto ganó el negocio cada mes: ingresos netos menos el costo de lo vendido y los gastos operativos. Al cerrar un mes sus cifras quedan congeladas." />
      <ResultsManager now={now} can={{ close: perms.has("finance.results.close"), reopen: perms.has("finance.results.reopen") }} />
    </>
  );
}
