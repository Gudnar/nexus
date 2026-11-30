import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { getMe } from "@/lib/api";
import { PaymentsLedger } from "./payments-ledger";

export const metadata: Metadata = { title: "Pagos" };

export default async function PaymentsPage() {
  const me = await getMe();
  const perms = new Set(me.permissions);
  if (!perms.has("reports.financial.read")) redirect("/dashboard");
  const today = new Date().toLocaleDateString("sv", { timeZone: "America/La_Paz" });
  return (
    <>
      <PageHeader title="Pagos" description="Un solo registro de lo que entró y salió: cobros a clientes, pagos a proveedores y reintegros por devoluciones, con totales por forma de pago." />
      <PaymentsLedger branches={me.branches.map((b) => ({ id: b.id, name: b.name }))} today={today} canExport={perms.has("reports.export")} />
    </>
  );
}
