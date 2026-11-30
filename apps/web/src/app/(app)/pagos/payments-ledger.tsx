"use client";

import type { PaymentLedgerList, PaymentLedgerRow } from "@erp/contracts";
import { Download, Eraser, Loader2, RefreshCw, Search, Wallet } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { money } from "@/components/field";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";
import { downloadCsv } from "@/lib/csv";

const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const METHODS: Record<string, string> = { CASH: "Efectivo", TRANSFER: "Transferencia", QR: "QR", CARD: "Tarjeta", CHEQUE: "Cheque" };
const KINDS: Record<string, { label: string; tone: "success" | "warning" | "danger" }> = {
  SALE_PAYMENT: { label: "Cobro de venta", tone: "success" }, SUPPLIER_PAYMENT: { label: "Pago a proveedor", tone: "danger" }, REFUND: { label: "Reintegro", tone: "warning" },
};
const day = (iso: string) => new Date(iso).toLocaleDateString("es-BO", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/La_Paz" });
const hour = (iso: string) => new Date(iso).toLocaleTimeString("es-BO", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/La_Paz" });
const blank = { from: "", to: "", branchId: "", method: "", kind: "", q: "" };

/** Registro unificado de cobros, pagos y reintegros. Solo lectura. */
export function PaymentsLedger({ branches, today, canExport }: { branches: { id: string; name: string }[]; today: string; canExport: boolean }) {
  const [f, setF] = useState({ ...blank, from: `${today.slice(0, 8)}01`, to: today });
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PaymentLedgerList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qs = (q: typeof f, p: number, size = 30) => {
    const u = new URLSearchParams({ page: String(p), pageSize: String(size) });
    for (const [k, v] of Object.entries(q)) if (v) u.set(k, v);
    return u.toString();
  };
  const run = useCallback(async (q = f, p = page) => {
    setLoading(true); setError(null);
    const r = await bff<PaymentLedgerList>(`/bff/api/finance/payments?${qs(q, p)}`, "GET");
    setLoading(false);
    if (!r.ok) return setError(errorText(r));
    setData(r.data);
  }, [f, page]);
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const search = (e: FormEvent) => { e.preventDefault(); setPage(1); void run(f, 1); };
  const clear = () => { const c = { ...blank, from: `${today.slice(0, 8)}01`, to: today }; setF(c); setPage(1); void run(c, 1); };
  const go = (p: number) => { setPage(p); void run(f, p); };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  async function exportCsv() {
    const rows: (string | number)[][] = [["Fecha", "Hora", "Tipo", "Documento", "Contraparte", "Sucursal", "Forma de pago", "Caja", "Referencia", "Entrada", "Salida"]];
    for (let p = 1; p <= 50; p++) {
      const r = await bff<PaymentLedgerList>(`/bff/api/finance/payments?${qs(f, p, 100)}`, "GET");
      if (!r.ok) return setError(errorText(r));
      for (const x of r.data.items) rows.push([day(x.at), hour(x.at), KINDS[x.kind]!.label, x.document ?? "", x.party ?? "", x.branch?.name ?? "", METHODS[x.method] ?? x.method, x.register ?? "", x.reference ?? "", x.direction === "IN" ? x.amount : "", x.direction === "OUT" ? x.amount : ""]);
      if (p * 100 >= r.data.total) break;
    }
    downloadCsv(`pagos_${f.from || "inicio"}_${f.to || "hoy"}`, rows);
  }

  const t = data?.totals;
  return (
    <div className="grid gap-5" data-testid="payments">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Entradas (cobros)</p><p className="mt-1 text-2xl font-semibold tabular-nums text-success" data-testid="pay-in">Bs {money(t?.in ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Salidas (pagos y reintegros)</p><p className="mt-1 text-2xl font-semibold tabular-nums text-danger" data-testid="pay-out">Bs {money(t?.out ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Neto</p><p className="mt-1 text-2xl font-semibold tabular-nums text-ink" data-testid="pay-net">Bs {money(t?.net ?? 0)}</p></Card>
      </div>

      <Card>
        <form onSubmit={search} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_1.3fr_auto]" data-testid="pay-filters">
          <label className={label}>Desde<input type="date" aria-label="Desde" className={field} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className={label}>Hasta<input type="date" aria-label="Hasta" className={field} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label className={label}>Sucursal
            <select aria-label="Sucursal" className={field} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}><option value="">Todas</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          </label>
          <label className={label}>Tipo
            <select aria-label="Tipo" className={field} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="">Todos</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          </label>
          <label className={label}>Forma de pago
            <select aria-label="Forma de pago" className={field} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}><option value="">Todas</option>{Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          </label>
          <label className={label}>Buscar<input aria-label="Buscar" className={field} placeholder="Documento, cliente, proveedor" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
          <div className="flex items-end gap-2">
            <button className={`${btnPrimary} h-10`}><Search className="size-4" aria-hidden />Buscar</button>
            <button type="button" className={`${btnSecondary} h-10 px-3`} onClick={clear} aria-label="Limpiar filtros" title="Limpiar filtros"><Eraser className="size-4" aria-hidden /></button>
          </div>
        </form>
      </Card>

      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      {t && t.byMethod.length > 0 && (
        <Card className="p-0">
          <p className="px-5 pt-4 text-[13px] font-semibold text-ink">Por forma de pago</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="pay-methods">
              <thead><tr className="h-[38px] text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="px-5">Forma de pago</th><th className="px-3 text-right">Entradas</th><th className="px-3 text-right">Salidas</th><th className="px-5 text-right">Neto</th></tr></thead>
              <tbody className="tabular-nums">
                {t.byMethod.map((m) => (
                  <tr key={m.method} className="h-[40px] border-t border-line-strong/40" data-testid={`method-${m.method}`}>
                    <td className="px-5 font-sans">{METHODS[m.method] ?? m.method}</td><td className="px-3 text-right text-success">{money(m.in)}</td><td className="px-3 text-right text-danger">{money(m.out)}</td><td className="px-5 text-right font-semibold">{money(Number(m.in) - Number(m.out))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-ink">Movimientos <span className="ml-1 text-[13px] font-normal text-ink-2" data-testid="pay-count">{data?.total ?? 0} registro(s)</span></h2>
          <div className="flex gap-2">
            {canExport && <button className={`${btnSecondary} h-9 px-3`} onClick={() => void exportCsv()} data-testid="export-payments"><Download className="size-4" aria-hidden />Exportar CSV</button>}
            <button className={`${btnSecondary} h-9 px-3`} onClick={() => void run()} disabled={loading} aria-label="Actualizar" title="Actualizar"><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden /></button>
          </div>
        </div>
        {data !== null && data.items.length === 0 ? (
          <div className="px-5 pb-6"><EmptyState icon={Wallet} title="Sin pagos en ese periodo" description="Prueba con otro rango de fechas o quita algún filtro." /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="pay-results">
              <thead><tr className="h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                <th className="px-5">Fecha</th><th className="px-3">Tipo</th><th className="px-3">Documento</th><th className="px-3">Contraparte</th><th className="px-3">Sucursal</th><th className="px-3">Forma de pago</th><th className="px-3 text-right">Monto (Bs)</th>
              </tr></thead>
              <tbody className="tabular-nums">
                {data?.items.map((x) => <Row key={`${x.kind}-${x.id}`} x={x} />)}
                {data === null && <tr><td colSpan={7} className="px-5 py-10 text-center text-ink-3"><Loader2 className="mx-auto size-5 animate-spin" aria-hidden /></td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {data && pages > 1 && (
          <div className="flex items-center justify-end gap-2 px-5 py-3 text-[13px] text-ink-2">
            <button className={`${btnSecondary} h-8 px-3`} disabled={page <= 1} onClick={() => go(page - 1)}>Anterior</button>
            <span>Página {page} de {pages}</span>
            <button className={`${btnSecondary} h-8 px-3`} disabled={page >= pages} onClick={() => go(page + 1)}>Siguiente</button>
          </div>
        )}
      </Card>
    </div>
  );
}

function Row({ x }: { x: PaymentLedgerRow }) {
  const k = KINDS[x.kind]!;
  return (
    <tr className="h-[50px] border-b border-line-strong/40 text-body hover:bg-surface-muted" data-testid={`pay-${x.id}`}>
      <td className="px-5" suppressHydrationWarning>{day(x.at)} <span className="text-ink-3">{hour(x.at)}</span></td>
      <td className="px-3 font-sans"><StatusBadge tone={k.tone}>{k.label}</StatusBadge></td>
      <td className="whitespace-nowrap px-3 font-mono text-[12px] text-ink-2">{x.document ?? "—"}</td>
      <td className="px-3 font-sans uppercase text-ink">{x.party ?? "—"}{x.reference && <span className="block text-[11px] normal-case text-ink-3">Ref. {x.reference}</span>}</td>
      <td className="px-3 font-sans text-ink-2">{x.branch?.name ?? "—"}</td>
      <td className="px-3 font-sans text-ink-2">{METHODS[x.method] ?? x.method}{x.register && <span className="block text-[12px] text-ink-3">{x.register}</span>}</td>
      <td className={`px-3 text-right font-semibold ${x.direction === "IN" ? "text-success" : "text-danger"}`}>{x.direction === "IN" ? "+" : "−"}{money(x.amount)}</td>
    </tr>
  );
}
