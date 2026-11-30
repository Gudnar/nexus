"use client";

import type { DailyCashBranch, DailyCashReport } from "@erp/contracts";
import { Loader2, RefreshCw, Wallet } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { money } from "@/components/field";
import { PrintButton } from "@/components/print-button";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";

const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const METHODS: Record<string, string> = { CASH: "Efectivo", TRANSFER: "Transferencia", QR: "QR", CARD: "Tarjeta", CHEQUE: "Cheque" };
const STATUS: Record<string, { label: string; tone: "success" | "warning" | "neutral" }> = { OPEN: { label: "Abierto", tone: "success" }, CLOSING: { label: "En cierre", tone: "warning" }, CLOSED: { label: "Cerrado", tone: "neutral" } };
const dmy = (iso: string) => iso.split("-").reverse().join("/");
const hour = (iso: string) => new Date(iso).toLocaleTimeString("es-BO", { hour: "2-digit", minute: "2-digit", hour12: false });

/** Caja diaria: el resumen del día de cada sucursal, armado desde el libro de movimientos de caja. */
export function DailyCash({ branches, today }: { branches: { id: string; name: string }[]; today: string }) {
  const [date, setDate] = useState(today);
  const [branchId, setBranchId] = useState("");
  const [data, setData] = useState<DailyCashReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(async (d = date, b = branchId) => {
    setLoading(true); setError(null);
    const qs = new URLSearchParams({ date: d });
    if (b) qs.set("branchId", b);
    const r = await bff<DailyCashReport>(`/bff/api/cash/daily?${qs}`, "GET");
    setLoading(false);
    if (!r.ok) return setError(errorText(r));
    setData(r.data);
  }, [date, branchId]);
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = (e: FormEvent) => { e.preventDefault(); void run(); };

  return (
    <div className="grid gap-5" data-testid="daily-cash">
      <Card>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-[1fr_1.4fr_auto]">
          <label className={label}>Día<input type="date" aria-label="Día" className={field} value={date} max={today} onChange={(e) => setDate(e.target.value)} required /></label>
          <label className={label}>Sucursal
            <select aria-label="Sucursal" className={field} value={branchId} onChange={(e) => setBranchId(e.target.value)}><option value="">Todas con movimientos</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          </label>
          <div className="flex items-end gap-2">
            <button className={`${btnPrimary} h-10`} data-testid="daily-search">Ver</button>
            <button type="button" className={`${btnSecondary} h-10 px-3`} onClick={() => void run()} disabled={loading} aria-label="Actualizar" title="Actualizar"><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden /></button>
          </div>
        </form>
      </Card>

      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}
      {data === null && !error && <div className="grid place-items-center py-10 text-ink-3"><Loader2 className="size-5 animate-spin" aria-hidden /></div>}
      {data && data.branches.length === 0 && <Card><EmptyState icon={Wallet} title="Sin movimientos de caja" description={`No hubo movimientos de caja el ${dmy(data.date)}${branchId ? " en esa sucursal" : ""}.`} /></Card>}
      {data?.branches.map((b) => <BranchDay key={b.branch.id} b={b} date={data.date} />)}
    </div>
  );
}

function Row({ name, value, sub = false, strong = false, testid }: { name: string; value: string; sub?: boolean; strong?: boolean; testid?: string }) {
  return (
    <tr className={`border-b border-line-strong/30 ${strong ? "bg-surface-muted font-semibold text-ink" : "text-body"}`}>
      <td className={`py-2 pr-3 ${sub ? "pl-6 text-[12px] text-ink-2" : "pl-0"}`}>{name}</td>
      <td className={`py-2 text-right tabular-nums ${strong ? "text-[15px]" : ""}`} data-testid={testid}>{value}</td>
    </tr>
  );
}

function BranchDay({ b, date }: { b: DailyCashBranch; date: string }) {
  const neg = (v: string) => `−${money(v)}`;
  const code = b.branch.code;
  return (
    <Card className="p-0" >
      <div data-testid={`daily-branch-${code}`}>
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-ink">{b.branch.name} <span className="ml-1 text-[13px] font-normal text-ink-2">· {dmy(date)}</span></h2>
            <ul className="mt-2 flex flex-wrap gap-2">
              {b.sessions.length === 0 && <li className="text-[13px] text-ink-3">Sin turnos con movimientos.</li>}
              {b.sessions.map((s) => (
                <li key={s.id} className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[12px] text-ink-2">
                  <span className="font-medium text-ink">{s.registerName}</span> {s.code} · {s.responsible} · {hour(s.openedAt)}{s.closedAt ? `–${hour(s.closedAt)}` : ""}
                  <StatusBadge tone={STATUS[s.status]!.tone}>{STATUS[s.status]!.label}</StatusBadge>
                </li>
              ))}
            </ul>
          </div>
          <PrintButton docType="CASH_DAILY" id={b.branch.id} params={{ date }} label="Imprimir caja diaria" />
        </div>
        <div className="grid gap-6 px-5 pb-5 lg:grid-cols-[1.3fr_1fr]">
          <table className="w-full text-[13px]" aria-label={`Efectivo de ${b.branch.name}`}>
            <thead><tr className="border-y border-line text-left text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="py-2">Efectivo (Bs)</th><th className="py-2 text-right">Importe</th></tr></thead>
            <tbody>
              <Row name="Fondo inicial" value={money(b.opening)} />
              <Row name="Cobros de ventas" value={money(b.cashSales)} />
              <Row name="Otros ingresos" value={money(b.otherIncome.total)} />
              {b.otherIncome.byCategory.map((c) => <Row key={`i-${c.name}`} name={c.name} value={money(c.amount)} sub />)}
              <Row name="Gastos" value={neg(b.expenses.total)} />
              {b.expenses.byCategory.map((c) => <Row key={`e-${c.name}`} name={c.name} value={money(c.amount)} sub />)}
              <Row name="Retiros" value={neg(b.withdrawals)} />
              {Number(b.capitalPurchases) !== 0 && <Row name="Compras de capital" value={neg(b.capitalPurchases)} />}
              <Row name="Pagos a proveedores" value={neg(b.supplierPayments)} />
              <Row name="Reintegros" value={neg(b.refunds)} />
              {Number(b.transfersNet) !== 0 && <Row name="Traspasos entre cajas" value={money(b.transfersNet)} />}
              {Number(b.adjustments) !== 0 && <Row name="Ajustes por reverso" value={money(b.adjustments)} />}
              <Row name="Efectivo del día" value={money(b.cashTotal)} strong testid={`daily-total-${code}`} />
            </tbody>
          </table>
          <div>
            <p className="mb-2 border-b border-line py-2 text-[11px] font-semibold uppercase tracking-wide text-ink-2">Otros medios de pago</p>
            {b.otherMethods.length === 0 ? <p className="text-[13px] text-ink-3">Sin cobros ni pagos por otros medios.</p> : (
              <table className="w-full text-[13px]"><tbody>
                {b.otherMethods.map((m) => (
                  <tr key={m.method} className="border-b border-line-strong/30"><td className="py-2">{METHODS[m.method] ?? m.method}</td><td className="py-2 text-right tabular-nums text-success">+{money(m.income)}</td><td className="py-2 text-right tabular-nums text-danger">−{money(m.outflow)}</td></tr>
                ))}
              </tbody></table>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
