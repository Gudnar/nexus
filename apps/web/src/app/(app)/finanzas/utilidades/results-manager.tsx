"use client";

import type { MonthResultView, ResultFigures } from "@erp/contracts";
import { Eye, Loader2, Lock, LockOpen, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Field, money } from "@/components/field";
import { Modal } from "@/components/modal";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";

type Can = { close: boolean; reopen: boolean };
const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const monthName = (p: string) => new Date(`${p}-01T12:00:00Z`).toLocaleDateString("es-BO", { month: "long", year: "numeric", timeZone: "UTC" });
const addMonths = (p: string, n: number) => { const [y, m] = p.split("-").map(Number) as [number, number]; const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };
const tone = (v: string) => (Number(v) < 0 ? "text-danger" : "text-ink");
const pct = (num: string, den: string) => (Number(den) > 0 ? `${((Number(num) / Number(den)) * 100).toFixed(1).replace(".", ",")} %` : "—");

/** Utilidades mensuales: la lista de meses con sus cifras, el detalle por sucursal y el cierre o la reapertura de un mes. */
export function ResultsManager({ now, can }: { now: string; can: Can }) {
  const [range, setRange] = useState({ from: addMonths(now, -11), to: now });
  const [items, setItems] = useState<MonthResultView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const run = useCallback(async (r = range) => {
    setLoading(true); setError(null);
    const res = await bff<MonthResultView[]>(`/bff/api/finance/results?from=${r.from}&to=${r.to}`, "GET");
    setLoading(false);
    if (!res.ok) return setError(errorText(res));
    setItems(res.data);
  }, [range]);
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const search = (e: FormEvent) => { e.preventDefault(); setNotice(null); void run(); };
  const sum = (pick: (f: ResultFigures) => string) => (items ?? []).reduce((s, m) => s + Number(pick(m.company)), 0);
  const current = open ? items?.find((m) => m.period === open) ?? null : null;

  return (
    <div className="grid gap-5" data-testid="results">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Ingresos netos</p><p className="mt-1 text-2xl font-semibold tabular-nums text-ink" data-testid="sum-revenue">Bs {money(sum((f) => f.revenue))}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Gastos operativos</p><p className="mt-1 text-2xl font-semibold tabular-nums text-danger" data-testid="sum-expenses">Bs {money(sum((f) => f.expenses.total))}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Utilidad neta del periodo</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${sum((f) => f.net) < 0 ? "text-danger" : "text-success"}`} data-testid="sum-net">Bs {money(sum((f) => f.net))}</p></Card>
      </div>

      <Card>
        <form onSubmit={search} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto]">
          <label className={label}>Desde<input type="month" aria-label="Desde el mes" className={field} value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} required /></label>
          <label className={label}>Hasta<input type="month" aria-label="Hasta el mes" className={field} value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} required /></label>
          <div className="flex items-end gap-2">
            <button className={`${btnPrimary} h-10`}>Ver</button>
            <button type="button" className={`${btnSecondary} h-10 px-3`} onClick={() => void run()} disabled={loading} aria-label="Actualizar" title="Actualizar"><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden /></button>
          </div>
        </form>
      </Card>

      {notice && <p role="status" className="rounded-lg bg-success-soft px-4 py-2.5 text-[13px] text-success" data-testid="results-notice">{notice}</p>}
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      <Card className="p-0">
        {items === null ? <div className="grid place-items-center py-10 text-ink-3"><Loader2 className="size-5 animate-spin" aria-hidden /></div>
          : items.length === 0 ? <div className="px-5 py-6"><EmptyState icon={Lock} title="Sin sucursales a la vista" description="No tienes acceso a ninguna sucursal." /></div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="results-table">
              <thead><tr className="h-[42px] border-b border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                <th className="px-5">Mes</th><th className="px-3 text-right">Ingresos netos</th><th className="px-3 text-right">Costo vendido</th><th className="px-3 text-right">Utilidad bruta</th><th className="px-3 text-right">Otros ingresos</th><th className="px-3 text-right">Gastos</th><th className="px-3 text-right">Utilidad neta</th><th className="px-3">Estado</th><th className="px-5" />
              </tr></thead>
              <tbody className="tabular-nums">
                {[...items].reverse().map((m) => (
                  <tr key={m.period} className="h-[50px] border-b border-line-strong/40 text-body hover:bg-surface-muted" data-testid={`month-${m.period}`}>
                    <td className="px-5 font-sans font-medium capitalize text-ink">{monthName(m.period)}</td>
                    <td className="px-3 text-right">{money(m.company.revenue)}</td>
                    <td className="px-3 text-right">{money(m.company.cogs)}</td>
                    <td className="px-3 text-right">{money(m.company.gross)}</td>
                    <td className="px-3 text-right">{money(m.company.otherIncome.total)}</td>
                    <td className="px-3 text-right">{money(m.company.expenses.total)}</td>
                    <td className={`px-3 text-right font-semibold ${tone(m.company.net)}`} data-testid={`net-${m.period}`}>{money(m.company.net)}</td>
                    <td className="px-3 font-sans">
                      {m.status === "CLOSED" ? <StatusBadge tone="success">Cerrado{m.version > 1 ? ` · v${m.version}` : ""}</StatusBadge> : m.ended ? <StatusBadge tone="warning">Por cerrar</StatusBadge> : <StatusBadge tone="info">En curso</StatusBadge>}
                    </td>
                    <td className="px-5"><button className="grid size-8 place-items-center rounded-md bg-brand text-white hover:bg-brand-hover" onClick={() => { setNotice(null); setOpen(m.period); }} aria-label={`Ver ${monthName(m.period)}`} title="Ver detalle" data-testid={`open-${m.period}`}><Eye className="size-4" aria-hidden /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-[12px] text-ink-3">Utilidad de gestión, no fiscal. No incluye compras de mercadería (ya están en el costo de lo vendido), pagos a proveedores, retiros ni compras de equipos.</p>

      <Modal open={open !== null} onClose={() => setOpen(null)} title={open ? `Utilidad de ${monthName(open)}` : "Utilidad"} size="lg">
        {current && <MonthDetail m={current} can={can} onChanged={(msg) => { setNotice(msg); void run(); }} onClose={() => setOpen(null)} />}
      </Modal>
    </div>
  );
}

function MonthDetail({ m, can, onChanged, onClose }: { m: MonthResultView; can: Can; onChanged: (msg: string) => void; onClose: () => void }) {
  const cols = [{ key: "all", name: "Empresa", f: m.company }, ...(m.branches.length > 1 ? m.branches.map((b) => ({ key: b.branch.id, name: b.branch.name, f: b.figures })) : [])];
  const [mode, setMode] = useState<"close" | "reopen" | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cats = (pick: (f: ResultFigures) => { name: string; amount: string }[]) => {
    const names = [...new Set(cols.flatMap((c) => pick(c.f).map((x) => x.name)))];
    return names.map((n) => ({ name: n, values: cols.map((c) => pick(c.f).find((x) => x.name === n)?.amount ?? "0") }));
  };
  const rows: { name: string; values: string[]; kind?: "sub" | "total" | "grand"; sign?: string }[] = [
    { name: "Ventas netas (sin impuestos)", values: cols.map((c) => c.f.salesNet) },
    { name: "Anulaciones de ventas de meses anteriores", values: cols.map((c) => c.f.voids), sign: "−" },
    { name: "Devoluciones", values: cols.map((c) => c.f.returns), sign: "−" },
    { name: "Ingresos netos", values: cols.map((c) => c.f.revenue), kind: "total" },
    { name: "Costo de lo vendido", values: cols.map((c) => c.f.cogs), sign: "−" },
    { name: "Utilidad bruta", values: cols.map((c) => c.f.gross), kind: "total" },
    { name: "Otros ingresos", values: cols.map((c) => c.f.otherIncome.total), sign: "+" },
    ...cats((f) => f.otherIncome.byCategory).map((c) => ({ name: c.name, values: c.values, kind: "sub" as const })),
    { name: "Gastos operativos", values: cols.map((c) => c.f.expenses.total), sign: "−" },
    ...cats((f) => f.expenses.byCategory).map((c) => ({ name: c.name, values: c.values, kind: "sub" as const })),
    { name: "Utilidad neta", values: cols.map((c) => c.f.net), kind: "grand" },
  ];

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = mode === "close"
      ? await bff(`/bff/api/finance/results/${m.period}/close`, "POST", text.trim() ? { note: text } : {})
      : await bff(`/bff/api/finance/results/${m.period}/reopen`, "POST", { reason: text });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onChanged(mode === "close" ? `Mes cerrado: sus cifras quedaron congeladas.` : `Mes reabierto. Cuando termines de corregirlo, ciérralo de nuevo.`);
    onClose();
  }

  return (
    <div className="grid gap-4" data-testid="month-detail">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-ink-2">
          {m.source === "SNAPSHOT" ? <>Cifras congeladas el {new Date(m.closedAt!).toLocaleDateString("es-BO")}{m.closedBy ? ` por ${m.closedBy}` : ""}{m.version > 1 ? ` (versión ${m.version})` : ""}.</> : m.ended ? "El mes terminó: revisa las cifras y ciérralo." : "Mes en curso: las cifras se calculan al momento."}
          {" "}Margen bruto: <strong className="text-ink">{pct(m.company.gross, m.company.revenue)}</strong>
        </p>
        <div className="flex gap-2">
          {m.status === "OPEN" && m.ended && can.close && <button className={btnPrimary} onClick={() => { setMode("close"); setText(""); }} data-testid="close-month"><Lock className="size-4" aria-hidden />Cerrar mes</button>}
          {m.status === "CLOSED" && can.reopen && <button className={btnSecondary} onClick={() => { setMode("reopen"); setText(""); }} data-testid="reopen-month"><LockOpen className="size-4" aria-hidden />Reabrir mes</button>}
        </div>
      </div>
      {mode && (
        <form onSubmit={submit} className="grid gap-3 rounded-lg border border-line bg-surface-muted p-4" data-testid="month-form">
          <Field label={mode === "close" ? "Nota (opcional)" : "Motivo de la reapertura"} hint={mode === "close" ? "Después de cerrar no se registran movimientos con fecha en ese mes." : "Queda registrado con tu nombre. Al volver a cerrar nace una versión nueva."}>
            <input className={inputCls} value={text} onChange={(e) => setText(e.target.value)} maxLength={300} required={mode === "reopen"} minLength={mode === "reopen" ? 3 : undefined} aria-label={mode === "close" ? "Nota del cierre" : "Motivo de la reapertura"} />
          </Field>
          {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={btnSecondary} onClick={() => setMode(null)}>Cancelar</button>
            <button className={btnPrimary} disabled={busy} data-testid="confirm-month">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}{mode === "close" ? "Confirmar cierre" : "Confirmar reapertura"}</button>
          </div>
        </form>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]" aria-label="Detalle del mes">
          <thead><tr className="border-y border-line text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="py-2 text-left">Concepto (Bs)</th>{cols.map((c) => <th key={c.key} className="px-2 py-2 text-right">{c.name}</th>)}</tr></thead>
          <tbody className="tabular-nums">
            {rows.map((r, i) => (
              <tr key={`${r.name}-${i}`} className={`border-b border-line-strong/30 ${r.kind === "grand" ? "bg-surface-muted font-semibold text-ink" : r.kind === "total" ? "font-semibold text-ink" : "text-body"}`}>
                <td className={`py-2 pr-3 ${r.kind === "sub" ? "pl-6 text-[12px] text-ink-2" : ""}`}>{r.sign ? <span className="mr-1 text-ink-3">{r.sign}</span> : null}{r.name}</td>
                {r.values.map((v, j) => <td key={j} className={`px-2 py-2 text-right ${r.kind === "grand" ? tone(v) : ""}`} data-testid={r.kind === "grand" && j === 0 ? "detail-net" : undefined}>{money(v)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
