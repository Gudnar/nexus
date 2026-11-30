import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe } from "@/lib/api";
import { DailyCash } from "./daily-cash";

export const metadata: Metadata = { title: "Caja diaria" };

export default async function DailyCashPage() {
  const me = await getMe();
  if (!new Set(me.permissions).has("cash.read")) redirect("/dashboard");
  const today = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
  return (
    <>
      <PageHeader title="Caja diaria" description="Lo que pasó en las cajas de cada sucursal en un día: fondo, cobros, otros ingresos y gastos por categoría, retiros y efectivo del día. Se imprime en ticket o en hoja." />
      <DailyCash branches={me.branches.map((b) => ({ id: b.id, name: b.name }))} today={today} />
    </>
  );
}
