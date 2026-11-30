import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe, getMyCashSessions } from "@/lib/api";
import { EntriesManager } from "./entries-manager";

export const metadata: Metadata = { title: "Ingresos y gastos" };

export default async function FinanceEntriesPage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("finance.entries.read")) redirect("/dashboard");
  const sessions = perms.has("cash.open_session") ? await getMyCashSessions().catch(() => []) : [];
  const today = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
  return (
    <>
      <PageHeader title="Ingresos y gastos" description="Lo que entra o sale del negocio y no es una venta ni una compra de mercadería: comida, transporte, compras menores, servicios. El efectivo se asienta en tu turno de caja." />
      <EntriesManager
        branches={me.branches.map((b) => ({ id: b.id, name: b.name }))} sessions={sessions} today={today}
        can={{ create: perms.has("finance.entries.create"), reverse: perms.has("finance.entries.reverse"), categories: perms.has("finance.categories.manage") }}
        myUserId={me.user.id}
      />
    </>
  );
}
