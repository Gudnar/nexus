import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe, getMyCashSessions } from "@/lib/api";
import { FundManager } from "./fund-manager";

export const metadata: Metadata = { title: "Fondo de utilidades" };

export default async function FundPage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("finance.fund.read")) redirect("/dashboard");
  const sessions = perms.has("cash.open_session") ? await getMyCashSessions().catch(() => []) : [];
  const today = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
  return (
    <>
      <PageHeader title="Fondo de utilidades" description="Las utilidades de los meses cerrados, y lo que se hizo con ellas: compras de máquinas y equipos, y retiros de los socios. Cada compra se carga a uno o más meses y ninguno gasta más de lo que ganó." />
      <FundManager
        branches={me.branches.map((b) => ({ id: b.id, name: b.name }))} sessions={sessions} today={today}
        can={{ capital: perms.has("finance.capital.create"), withdraw: perms.has("finance.withdrawals.create"), override: perms.has("finance.capital.override"), reverse: perms.has("finance.fund.reverse") }}
      />
    </>
  );
}
