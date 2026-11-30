"use client";

import type { CashClosingList, CashClosingRow, CashCountList, CashRegisterSummary, CashSessionDetail } from "@erp/contracts";
import { CheckCircle2, Download, Eraser, Eye, Loader2, RefreshCw, Search, Wallet, XCircle } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Field, money } from "@/components/field";
import { Modal } from "@/components/modal";
import { PrintButton } from "@/components/print-button";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";
import { downloadCsv } from "@/lib/csv";

type Tab = "closings" | "counts";
const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const METHODS: Record<string, string> = { CASH: "Efectivo", TRANSFER: "Transferencia", QR: "QR", CARD: "Tarjeta", CHEQUE: "Cheque" };
const dt = (iso: string) => new Date(iso).toLocaleString("es-BO", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/La_Paz" });
const blank = { from: "", to: "", branchId: "", registerId: "", status: "", onlyDifferences: false };
const diffTone = (d: string | null) => (d === null || Number(d) === 0 ? "text-ink-2" : Number(d) > 0 ? "text-info" : "text-danger");
const diffText = (d: string | null) => (d === null ? "—" : Number(d) === 0 ? "0,00" : `${Number(d) > 0 ? "+" : "−"}${money(Math.abs(Number(d)))}`);

/** Historial de cierres y arqueos de caja, con decisión de diferencias y cierre imprimible. */
export function ClosingsManager({ branches, today, can }: { branches: { id: string; name: string }[]; today: string; can: { approve: boolean; export: boolean } }) {
  const [tab, setTab] = useState<Tab>("closings");
  const [f, setF] = useState({ ...blank, from: `${today.slice(0, 8)}01`, to: today });
  const [page, setPage] = useState(1);
  const [closings, setClosings] = useState<CashClosingList | null>(null);
  const [counts, setCounts] = useState<CashCountList | null>(null);
  const [registers, setRegisters] = useState<CashRegisterSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<{ row: CashClosingRow; approve: boolean } | null>(null);

  const qs = (q: typeof f, p: number, t: Tab, size = 30) => {
    const u = new URLSearchParams({ page: String(p), pageSize: String(size) });
    for (const [k, v] of Object.entries(q)) { if (k === "onlyDifferences") { if (v && t === "closings") u.set(k, "true"); } else if (k === "status" && t === "counts") continue; else if (v) u.set(k, String(v)); }
    return u.toString();
  };
  const run = useCallback(async (q = f, p = page, t = tab) => {
    setLoading(true); setError(null);
    if (t === "closings") {
      const r = await bff<CashClosingList>(`/bff/api/cash/closings?${qs(q, p, t)}`, "GET");
      if (!r.ok) setError(errorText(r)); else setClosings(r.data);
    } else {
      const r = await bff<CashCountList>(`/bff/api/cash/counts?${qs(q, p, t)}`, "GET");
      if (!r.ok) setError(errorText(r)); else setCounts(r.data);
    }
    setLoading(false);
  }, [f, page, tab]);
  useEffect(() => { void run(); void bff<CashRegisterSummary[]>("/bff/api/cash/registers", "GET").then((r) => r.ok && setRegisters(r.data)); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const search = (e: FormEvent) => { e.preventDefault(); setNotice(null); setPage(1); void run(f, 1, tab); };
  const clear = () => { const c = { ...blank, from: `${today.slice(0, 8)}01`, to: today }; setF(c); setNotice(null); setPage(1); void run(c, 1, tab); };
  const switchTab = (t: Tab) => { setTab(t); setPage(1); void run(f, 1, t); };
  const go = (p: number) => { setPage(p); void run(f, p, tab); };
  const data = tab === "closings" ? closings : counts;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const t = closings?.totals;
  const regOptions = registers.filter((r) => !f.branchId || r.branch.id === f.branchId);

  async function exportCsv() {
    if (tab === "closings") {
      const rows: (string | number)[][] = [["Apertura", "Turno", "Sucursal", "Caja", "Responsable", "Estado", "Esperado", "Contado", "Diferencia", "Decisión", "Justificación", "Cerrado por"]];
      for (let p = 1; p <= 50; p++) {
        const r = await bff<CashClosingList>(`/bff/api/cash/closings?${qs(f, p, "closings", 100)}`, "GET");
        if (!r.ok) return setError(errorText(r));
        for (const x of r.data.items) rows.push([dt(x.openedAt), x.code, x.branch.name, x.register.name, x.responsible, x.status === "CLOSED" ? "Cerrado" : "En cierre", x.expectedCash ?? "", x.countedCash ?? "", x.difference ?? "", x.differenceStatus, x.justification ?? "", x.closedBy ?? ""]);
        if (p * 100 >= r.data.total) break;
      }
      downloadCsv(`cierres_${f.from}_${f.to}`, rows);
    } else {
      const rows: (string | number)[][] = [["Fecha", "Turno", "Sucursal", "Caja", "Contó", "Tipo", "Esperado", "Contado", "Diferencia", "Nota"]];
      for (let p = 1; p <= 50; p++) {
        const r = await bff<CashCountList>(`/bff/api/cash/counts?${qs(f, p, "counts", 100)}`, "GET");
        if (!r.ok) return setError(errorText(r));
        for (const x of r.data.items) rows.push([dt(x.at), x.sessionCode, x.branch.name, x.registerName, x.counter, x.isClosing ? "Cierre" : "Parcial", x.expectedCash, x.countedCash, x.difference, x.note ?? ""]);
        if (p * 100 >= r.data.total) break;
      }
      downloadCsv(`arqueos_${f.from}_${f.to}`, rows);
    }
  }

  return (
    <div className="grid gap-5" data-testid="closings">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Turnos</p><p className="mt-1 text-2xl font-semibold tabular-nums text-ink" data-testid="k-sessions">{t?.sessions ?? 0}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Con diferencia</p><p className="mt-1 text-2xl font-semibold tabular-nums text-ink" data-testid="k-diff">{t?.withDifference ?? 0}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Sobrantes</p><p className="mt-1 text-2xl font-semibold tabular-nums text-info" data-testid="k-surplus">Bs {money(t?.surplus ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Faltantes</p><p className="mt-1 text-2xl font-semibold tabular-nums text-danger" data-testid="k-shortage">Bs {money(t?.shortage ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Esperan decisión</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${(t?.pending ?? 0) > 0 ? "text-warning" : "text-ink"}`} data-testid="k-pending">{t?.pending ?? 0}</p></Card>
      </div>

      <Card>
        <form onSubmit={search} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_auto]" data-testid="closing-filters">
          <label className={label}>Desde<input type="date" aria-label="Desde" className={field} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className={label}>Hasta<input type="date" aria-label="Hasta" className={field} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label className={label}>Sucursal
            <select aria-label="Sucursal" className={field} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value, registerId: "" })}><option value="">Todas</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          </label>
          <label className={label}>Caja
            <select aria-label="Caja" className={field} value={f.registerId} onChange={(e) => setF({ ...f, registerId: e.target.value })}><option value="">Todas</option>{regOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
          </label>
          {tab === "closings" ? (
            <label className={label}>Estado
              <select aria-label="Estado" className={field} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}><option value="">Cerrados y en cierre</option><option value="CLOSED">Cerrados</option><option value="CLOSING">En cierre</option></select>
            </label>
          ) : <span />}
          <div className="flex items-end gap-2">
            <button className={`${btnPrimary} h-10`}><Search className="size-4" aria-hidden />Buscar</button>
            <button type="button" className={`${btnSecondary} h-10 px-3`} onClick={clear} aria-label="Limpiar filtros" title="Limpiar filtros"><Eraser className="size-4" aria-hidden /></button>
          </div>
          {tab === "closings" && <label className="flex items-center gap-2 text-[13px] text-ink-2 sm:col-span-2"><input type="checkbox" checked={f.onlyDifferences} onChange={(e) => setF({ ...f, onlyDifferences: e.target.checked })} data-testid="only-diff" /> Solo turnos con diferencia</label>}
        </form>
      </Card>

      {notice && <p role="status" className="rounded-lg bg-success-soft px-4 py-2.5 text-[13px] text-success" data-testid="closing-notice">{notice}</p>}
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div role="tablist" className="inline-flex rounded-lg border border-line-strong bg-surface p-0.5">
            {([["closings", "Cierres"], ["counts", "Arqueos"]] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} data-testid={`tab-${k}`} onClick={() => switchTab(k)} className={`h-8 rounded-md px-3 text-[13px] font-medium ${tab === k ? "bg-brand text-white" : "text-ink-2 hover:bg-surface-muted"}`}>{l}</button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[13px] text-ink-2" data-testid="closing-count">{data?.total ?? 0} registro(s)</span>
            {can.export && <button className={`${btnSecondary} h-9 px-3`} onClick={() => void exportCsv()} data-testid="export-closings"><Download className="size-4" aria-hidden />Exportar CSV</button>}
            <button className={`${btnSecondary} h-9 px-3`} onClick={() => void run()} disabled={loading} aria-label="Actualizar" title="Actualizar"><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden /></button>
          </div>
        </div>

        {tab === "closings" ? (
          closings !== null && closings.items.length === 0 ? <div className="px-5 pb-6"><EmptyState icon={Wallet} title="Sin cierres en ese periodo" description="Cuando se cierre un turno de caja aparecerá aquí." /></div> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]" data-testid="closing-results">
                <thead><tr className="h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                  <th className="px-5">Apertura</th><th className="px-3">Turno</th><th className="px-3">Caja</th><th className="px-3">Responsable</th><th className="px-3 text-right">Esperado</th><th className="px-3 text-right">Contado</th><th className="px-3 text-right">Diferencia</th><th className="px-3">Estado</th><th className="px-5" />
                </tr></thead>
                <tbody className="tabular-nums">
                  {closings?.items.map((x) => (
                    <tr key={x.sessionId} className="h-[54px] border-b border-line-strong/40 text-body hover:bg-surface-muted" data-testid={`closing-${x.code}`}>
                      <td className="px-5" suppressHydrationWarning>{dt(x.openedAt)}</td>
                      <td className="whitespace-nowrap px-3 font-mono text-[12px] text-ink-2">{x.code}</td>
                      <td className="px-3 font-sans">{x.register.name}<span className="block text-[12px] text-ink-3">{x.branch.name}</span></td>
                      <td className="px-3 font-sans uppercase text-ink-2">{x.responsible}</td>
                      <td className="px-3 text-right">{x.expectedCash === null ? "—" : money(x.expectedCash)}</td>
                      <td className="px-3 text-right">{x.countedCash === null ? "—" : money(x.countedCash)}</td>
                      <td className={`px-3 text-right font-semibold ${diffTone(x.difference)}`} data-testid={`diff-${x.code}`}>{diffText(x.difference)}</td>
                      <td className="px-3 font-sans">
                        {x.status === "CLOSING" ? <StatusBadge tone="warning">{x.differenceStatus === "PENDING" ? "Pendiente de decisión" : "En cierre"}</StatusBadge>
                          : x.differenceStatus === "APPROVED" ? <StatusBadge tone="info">Diferencia aprobada</StatusBadge>
                          : x.differenceStatus === "REJECTED" ? <StatusBadge tone="danger">Diferencia rechazada</StatusBadge>
                          : <StatusBadge tone="success">Cerrado</StatusBadge>}
                        {x.reopenedCount > 0 && <span className="ml-1 text-[11px] text-ink-3">reabierto {x.reopenedCount}×</span>}
                      </td>
                      <td className="px-5">
                        <span className="flex items-center gap-1.5">
                          <button className="grid size-8 place-items-center rounded-md bg-brand text-white hover:bg-brand-hover" onClick={() => { setNotice(null); setDetail(x.sessionId); }} aria-label={`Ver ${x.code}`} title="Ver detalle" data-testid={`view-${x.code}`}><Eye className="size-4" aria-hidden /></button>
                          <PrintButton docType="CASH_CLOSING" id={x.sessionId} iconOnly label={`Imprimir cierre ${x.code}`} />
                          {can.approve && x.differenceStatus === "PENDING" && <>
                            <button className="grid size-8 place-items-center rounded-md bg-success text-white hover:opacity-90" onClick={() => setDeciding({ row: x, approve: true })} aria-label={`Aprobar ${x.code}`} title="Aprobar la diferencia" data-testid={`approve-${x.code}`}><CheckCircle2 className="size-4" aria-hidden /></button>
                            <button className="grid size-8 place-items-center rounded-md bg-danger text-white hover:opacity-90" onClick={() => setDeciding({ row: x, approve: false })} aria-label={`Rechazar ${x.code}`} title="Rechazar la diferencia" data-testid={`reject-${x.code}`}><XCircle className="size-4" aria-hidden /></button>
                          </>}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {closings === null && <tr><td colSpan={9} className="px-5 py-10 text-center text-ink-3"><Loader2 className="mx-auto size-5 animate-spin" aria-hidden /></td></tr>}
                </tbody>
              </table>
            </div>
          )
        ) : (
          counts !== null && counts.items.length === 0 ? <div className="px-5 pb-6"><EmptyState icon={Wallet} title="Sin arqueos en ese periodo" description="Los arqueos parciales y los de cierre aparecen aquí." /></div> : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-[13px]" data-testid="count-results">
                <thead><tr className="h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="px-5">Fecha</th><th className="px-3">Turno</th><th className="px-3">Caja</th><th className="px-3">Contó</th><th className="px-3">Tipo</th><th className="px-3 text-right">Esperado</th><th className="px-3 text-right">Contado</th><th className="px-3 text-right">Diferencia</th><th className="px-5">Nota</th></tr></thead>
                <tbody className="tabular-nums">
                  {counts?.items.map((x) => (
                    <tr key={x.id} className="h-[50px] border-b border-line-strong/40 text-body hover:bg-surface-muted">
                      <td className="px-5" suppressHydrationWarning>{dt(x.at)}</td>
                      <td className="whitespace-nowrap px-3 font-mono text-[12px] text-ink-2">{x.sessionCode}</td>
                      <td className="px-3 font-sans">{x.registerName}<span className="block text-[12px] text-ink-3">{x.branch.name}</span></td>
                      <td className="px-3 font-sans uppercase text-ink-2">{x.counter}</td>
                      <td className="px-3 font-sans"><StatusBadge tone={x.isClosing ? "info" : "neutral"}>{x.isClosing ? "Cierre" : "Parcial"}</StatusBadge></td>
                      <td className="px-3 text-right">{money(x.expectedCash)}</td><td className="px-3 text-right">{money(x.countedCash)}</td>
                      <td className={`px-3 text-right font-semibold ${diffTone(x.difference)}`}>{diffText(x.difference)}</td>
                      <td className="max-w-[220px] truncate px-5 font-sans text-ink-2" title={x.note ?? ""}>{x.note ?? "—"}</td>
                    </tr>
                  ))}
                  {counts === null && <tr><td colSpan={9} className="px-5 py-10 text-center text-ink-3"><Loader2 className="mx-auto size-5 animate-spin" aria-hidden /></td></tr>}
                </tbody>
              </table>
            </div>
          )
        )}
        {data && pages > 1 && (
          <div className="flex items-center justify-end gap-2 px-5 py-3 text-[13px] text-ink-2">
            <button className={`${btnSecondary} h-8 px-3`} disabled={page <= 1} onClick={() => go(page - 1)}>Anterior</button>
            <span>Página {page} de {pages}</span>
            <button className={`${btnSecondary} h-8 px-3`} disabled={page >= pages} onClick={() => go(page + 1)}>Siguiente</button>
          </div>
        )}
      </Card>

      <Modal open={detail !== null} onClose={() => setDetail(null)} title="Detalle del turno" size="lg">{detail && <SessionDetail key={detail} id={detail} />}</Modal>
      <Modal open={deciding !== null} onClose={() => setDeciding(null)} title={deciding?.approve ? "Aprobar la diferencia" : "Rechazar la diferencia"} size="md">
        {deciding && <DecisionForm row={deciding.row} approve={deciding.approve} onCancel={() => setDeciding(null)} onDone={(msg) => { setDeciding(null); setNotice(msg); void run(); }} />}
      </Modal>
    </div>
  );
}

function SessionDetail({ id }: { id: string }) {
  const [s, setS] = useState<CashSessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { void bff<CashSessionDetail>(`/bff/api/cash/sessions/${id}`, "GET").then((r) => (r.ok ? setS(r.data) : setError(errorText(r)))); }, [id]);
  if (error) return <p role="alert" className="text-[13px] text-danger">{error}</p>;
  if (!s) return <div className="grid place-items-center py-8 text-ink-3"><Loader2 className="size-5 animate-spin" aria-hidden /></div>;
  const lastCount = s.counts.find((c) => c.isClosing);
  return (
    <div className="grid gap-4" data-testid="session-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="text-[13px] text-ink-2"><p><strong className="text-ink">{s.code}</strong> · {s.register.name}</p><p>Responsable: {s.responsible.name} · Apertura {dt(s.openedAt)}{s.closedAt ? ` · Cierre ${dt(s.closedAt)}` : ""}</p></div>
        <PrintButton docType="CASH_CLOSING" id={s.id} label="Imprimir cierre" />
      </div>
      <div className="grid gap-3 sm:grid-cols-4">
        {[["Fondo inicial", s.openingCash], ["Esperado", lastCount?.expectedCash ?? s.expectedCash], ["Contado", lastCount?.countedCash ?? "—"], ["Diferencia", lastCount?.difference ?? "—"]].map(([k, v]) => (
          <div key={k} className="rounded-lg border border-line p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">{k}</p><p className="mt-1 text-[15px] font-semibold tabular-nums text-ink">{v === "—" ? "—" : money(v as string)}</p></div>
        ))}
      </div>
      <div>
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">Por forma de pago</p>
        <table className="w-full text-[13px] tabular-nums"><tbody>
          {s.totals.map((t) => <tr key={t.method} className="border-b border-line-strong/30"><td className="py-1.5 font-sans">{METHODS[t.method] ?? t.method}</td><td className="py-1.5 text-right text-success">+{money(t.income)}</td><td className="py-1.5 text-right text-danger">−{money(t.outflow)}</td><td className="py-1.5 text-right font-semibold">{money(t.net)}</td></tr>)}
        </tbody></table>
      </div>
      {s.differences.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">Diferencias</p>
          {s.differences.map((d) => <p key={d.id} className="text-[13px] text-body">{diffText(d.amount)} · {d.justification} · <StatusBadge tone={d.status === "APPROVED" ? "info" : d.status === "REJECTED" ? "danger" : "warning"}>{d.status === "APPROVED" ? "Aprobada" : d.status === "REJECTED" ? "Rechazada" : "Pendiente"}</StatusBadge>{d.decisionNote ? ` · ${d.decisionNote}` : ""}</p>)}
        </div>
      )}
      <div>
        <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2">Últimos movimientos</p>
        <div className="max-h-56 overflow-y-auto">
          <table className="w-full text-[12px] tabular-nums"><tbody>
            {s.movements.slice(0, 15).map((m) => <tr key={m.id} className="border-b border-line-strong/30"><td className="py-1 font-sans">{m.type}</td><td className="py-1 font-sans text-ink-2">{METHODS[m.method] ?? m.method}</td><td className={`py-1 text-right ${Number(m.amount) < 0 ? "text-danger" : "text-success"}`}>{money(m.amount)}</td><td className="max-w-[220px] truncate py-1 pl-3 font-sans text-ink-2" title={m.note ?? ""}>{m.note ?? ""}</td></tr>)}
          </tbody></table>
        </div>
      </div>
    </div>
  );
}

function DecisionForm({ row, approve, onCancel, onDone }: { row: CashClosingRow; approve: boolean; onCancel: () => void; onDone: (msg: string) => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await bff(`/bff/api/cash/sessions/${row.sessionId}/decision`, "POST", { approve, note });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onDone(approve ? `Diferencia de ${row.code} aprobada: el turno quedó cerrado.` : `Diferencia de ${row.code} rechazada: el turno vuelve a quien lo cerró para corregirlo.`);
  }
  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="decision-form">
      <p className="text-[13px] text-body">Turno <strong>{row.code}</strong> ({row.register.name}): esperado Bs {money(row.expectedCash ?? 0)}, contado Bs {money(row.countedCash ?? 0)}, diferencia <strong className={diffTone(row.difference)}>{diffText(row.difference)}</strong>.{row.justification ? <> Justificación: «{row.justification}».</> : null}</p>
      <Field label="Nota de la decisión" hint="Queda registrada con tu nombre. No decides lo que tú mismo cerraste."><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} required minLength={3} maxLength={300} aria-label="Nota de la decisión" /></Field>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={approve ? btnPrimary : "inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-danger px-4 text-[13px] font-semibold text-white hover:opacity-90 disabled:opacity-60"} disabled={busy} data-testid="confirm-decision">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}{approve ? "Aprobar" : "Rechazar"}</button>
      </div>
    </form>
  );
}
