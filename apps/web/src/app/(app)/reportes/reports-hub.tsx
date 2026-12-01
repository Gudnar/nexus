"use client";

import type { CashflowReport, MonthResultView, PayablesReport, ReceivablesReport, SalesReport, TopCustomersReport } from "@erp/contracts";
import { Download, Loader2, Search } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { money } from "@/components/field";
import { btnPrimary, btnSecondary, Card, inputCls } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";
import { downloadCsv } from "@/lib/csv";

type Tab = "sales" | "customers" | "cashflow" | "aging" | "results";
type Can = { export: boolean; results: boolean; receivables: boolean; payables: boolean };
type Branch = { id: string; name: string };
const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const dmy = (d: string) => d.split("-").reverse().join("/");
const monthShort = (p: string) => new Date(`${p}-01T12:00:00Z`).toLocaleDateString("es-BO", { month: "short", year: "numeric", timeZone: "UTC" });
const addMonths = (p: string, n: number) => { const [y, m] = p.split("-").map(Number) as [number, number]; const t = y * 12 + (m - 1) + n; return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`; };
const pct = (num: number, den: number) => (den > 0 ? `${((num / den) * 100).toFixed(1).replace(".", ",")} %` : "—");
const tone = (v: string | number) => (Number(v) < 0 ? "text-danger" : "text-ink");

const TABS: { id: Tab; label: string }[] = [{ id: "sales", label: "Ventas" }, { id: "customers", label: "Ranking de clientes" }, { id: "cashflow", label: "Flujo de caja" }, { id: "aging", label: "Cuentas por cobrar y pagar" }, { id: "results", label: "Gastos y utilidades" }];

/** Centro de reportes financieros. Cada pestaña consulta su reporte y se puede exportar a CSV (con permiso). */
export function ReportsHub({ branches, today, can }: { branches: Branch[]; today: string; can: Can }) {
  const [tab, setTab] = useState<Tab>("sales");
  return (
    <div className="grid gap-5" data-testid="reports">
      <div role="tablist" className="inline-flex w-fit flex-wrap rounded-lg border border-line-strong bg-surface p-0.5">
        {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} data-testid={`rtab-${t.id}`} onClick={() => setTab(t.id)} className={`h-9 rounded-md px-3.5 text-[13px] font-medium ${tab === t.id ? "bg-brand text-white" : "text-ink-2 hover:bg-surface-muted"}`}>{t.label}</button>)}
      </div>
      {tab === "sales" && <SalesTab branches={branches} today={today} canExport={can.export} />}
      {tab === "customers" && <CustomersTab branches={branches} today={today} canExport={can.export} />}
      {tab === "cashflow" && <CashflowTab branches={branches} today={today} canExport={can.export} />}
      {tab === "aging" && <AgingTab can={can} />}
      {tab === "results" && <ResultsTab today={today} can={can} />}
    </div>
  );
}

function Kpi({ title, value, tone: t = "text-ink", testid }: { title: string; value: string; tone?: string; testid?: string }) {
  return <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">{title}</p><p className={`mt-1 text-2xl font-semibold tabular-nums ${t}`} data-testid={testid}>{value}</p></Card>;
}
function Th({ children, right = false }: { children?: ReactNode; right?: boolean }) { return <th className={`px-3 ${right ? "text-right" : ""}`}>{children}</th>; }
const headRow = "h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2";

function RangeForm({ f, setF, branches, onSubmit, extra, wide = false }: { f: { from: string; to: string; branchId: string }; setF: (v: { from: string; to: string; branchId: string }) => void; branches: Branch[]; onSubmit: (e: FormEvent) => void; extra?: ReactNode; wide?: boolean }) {
  return (
    <Card>
      <form onSubmit={onSubmit} className={`grid gap-4 sm:grid-cols-2 ${wide ? "lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_auto]" : "lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"}`}>
        <label className={label}>Desde<input type="date" aria-label="Desde" className={field} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} required /></label>
        <label className={label}>Hasta<input type="date" aria-label="Hasta" className={field} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} required /></label>
        <label className={label}>Sucursal
          <select aria-label="Sucursal" className={field} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}><option value="">Todas</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
        </label>
        {extra}
        <div className="flex items-end"><button className={`${btnPrimary} h-10`}><Search className="size-4" aria-hidden />Ver</button></div>
      </form>
    </Card>
  );
}
const Spinner = () => <div className="grid place-items-center py-10 text-ink-3"><Loader2 className="size-5 animate-spin" aria-hidden /></div>;
const ErrorBox = ({ msg }: { msg: string | null }) => (msg ? <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{msg}</p> : null);
const ExportBtn = ({ onClick, testid }: { onClick: () => void; testid: string }) => <button className={`${btnSecondary} h-9 px-3`} onClick={onClick} data-testid={testid}><Download className="size-4" aria-hidden />Exportar CSV</button>;

// ───────────── Ventas ─────────────

const GROUPS: [string, string][] = [["day", "Por día"], ["month", "Por mes"], ["branch", "Por sucursal"], ["seller", "Por vendedor"], ["customer", "Por cliente"], ["product", "Por producto"], ["method", "Por forma de pago"]];
const METHODS: Record<string, string> = { CASH: "Efectivo", TRANSFER: "Transferencia", QR: "QR", CARD: "Tarjeta", CHEQUE: "Cheque" };

function SalesTab({ branches, today, canExport }: { branches: Branch[]; today: string; canExport: boolean }) {
  const [f, setF] = useState({ from: `${today.slice(0, 8)}01`, to: today, branchId: "" });
  const [groupBy, setGroupBy] = useState("day");
  const [r, setR] = useState<SalesReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (q = f, g = groupBy) => {
    setError(null);
    const u = new URLSearchParams({ from: q.from, to: q.to, groupBy: g });
    if (q.branchId) u.set("branchId", q.branchId);
    const res = await bff<SalesReport>(`/bff/api/reports/sales?${u}`, "GET");
    if (!res.ok) return setError(errorText(res));
    setR(res.data);
  }, [f, groupBy]);
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const name = (x: { key: string; label: string }) => (groupBy === "day" ? dmy(x.key) : groupBy === "month" ? monthShort(x.key) : groupBy === "method" ? METHODS[x.key] ?? x.key : x.label);
  const max = Math.max(1, ...(r?.rows ?? []).map((x) => Number(x.net)));
  const t = r?.totals;
  const margin = t ? pct(Number(t.gross), Number(t.net)) : "—";
  const isMethod = groupBy === "method";
  const exportCsv = () => r && downloadCsv(`ventas_${r.from}_${r.to}_${groupBy}`, [
    ["Grupo", "Ventas", "Cantidad", "Ventas netas", "Impuestos", "Total", "Descuentos", "Costo", "Utilidad bruta"],
    ...r.rows.map((x) => [name(x), x.count, x.qty ?? "", x.net, x.tax, x.total, x.discount, x.cost, x.gross]),
    ["TOTAL", r.totals.count, "", r.totals.net, r.totals.tax, r.totals.total, r.totals.discount, r.totals.cost, r.totals.gross],
  ]);

  return (
    <div className="grid gap-5" data-testid="sales-report">
      <RangeForm f={f} setF={setF} branches={branches} onSubmit={(e) => { e.preventDefault(); void run(); }}
        extra={<label className={label}>Agrupar
          <select aria-label="Agrupar" className={field} value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>{GROUPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>} />
      <ErrorBox msg={error} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi title="Ventas netas" value={`Bs ${money(t?.net ?? 0)}`} testid="s-net" />
        <Kpi title="Costo de lo vendido" value={`Bs ${money(t?.cost ?? 0)}`} testid="s-cost" />
        <Kpi title="Utilidad bruta" value={`Bs ${money(t?.gross ?? 0)}`} tone="text-success" testid="s-gross" />
        <Kpi title="Margen bruto" value={margin} testid="s-margin" />
        <Kpi title="Devoluciones (neto)" value={`Bs ${money(t?.returnsNet ?? 0)}`} tone="text-danger" testid="s-returns" />
      </div>
      <Card className="p-0">
        <div className="flex items-center justify-between px-5 py-4"><h2 className="text-[15px] font-semibold text-ink">{GROUPS.find(([k]) => k === groupBy)![1]} <span className="ml-1 text-[13px] font-normal text-ink-2">{t?.count ?? 0} venta(s)</span></h2>{canExport && r && <ExportBtn onClick={exportCsv} testid="export-sales" />}</div>
        {r === null ? <Spinner /> : r.rows.length === 0 ? <p className="px-5 pb-6 text-[13px] text-ink-3">No hubo ventas en ese periodo.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="sales-table">
              <thead><tr className={headRow}><th className="px-5">{isMethod ? "Forma de pago" : "Grupo"}</th><Th right>Ventas</Th>{groupBy === "product" && <Th right>Cantidad</Th>}{!isMethod && <><Th right>Ventas netas</Th><Th right>Impuestos</Th></>}<Th right>Total</Th>{!isMethod && <><Th right>Costo</Th><Th right>Utilidad bruta</Th><Th right>Margen</Th></>}</tr></thead>
              <tbody className="tabular-nums">
                {r.rows.map((x) => (
                  <tr key={x.key} className="h-[46px] border-b border-line-strong/40 text-body" data-testid={`srow-${x.key}`}>
                    <td className="px-5 font-sans text-ink">{name(x)}{!isMethod && (groupBy === "day" || groupBy === "month") && <span className="mt-1 block h-1.5 rounded-full bg-brand/70" style={{ width: `${Math.max(2, (Number(x.net) / max) * 100)}%`, maxWidth: 180 }} aria-hidden />}</td>
                    <td className="px-3 text-right">{x.count}</td>
                    {groupBy === "product" && <td className="px-3 text-right">{money(x.qty ?? 0, 2)}</td>}
                    {!isMethod && <><td className="px-3 text-right font-semibold text-ink">{money(x.net)}</td><td className="px-3 text-right">{money(x.tax)}</td></>}
                    <td className="px-3 text-right">{money(x.total)}</td>
                    {!isMethod && <><td className="px-3 text-right">{money(x.cost)}</td><td className={`px-3 text-right font-semibold ${tone(x.gross)}`}>{money(x.gross)}</td><td className="px-3 text-right text-ink-2">{pct(Number(x.gross), Number(x.net))}</td></>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-[12px] text-ink-3">Ventas confirmadas sin impuestos. La utilidad bruta es ventas netas menos el costo de lo vendido; las devoluciones se muestran aparte.</p>
    </div>
  );
}

// ───────────── Ranking de clientes ─────────────

const LIMITS = [10, 20, 50, 100];

function CustomersTab({ branches, today, canExport }: { branches: Branch[]; today: string; canExport: boolean }) {
  const [f, setF] = useState({ from: `${today.slice(0, 8)}01`, to: today, branchId: "" });
  const [rankBy, setRankBy] = useState("amount");
  const [limit, setLimit] = useState(20);
  const [r, setR] = useState<TopCustomersReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (q = f, by = rankBy, n = limit) => {
    setError(null);
    const u = new URLSearchParams({ from: q.from, to: q.to, rankBy: by, limit: String(n) });
    if (q.branchId) u.set("branchId", q.branchId);
    const res = await bff<TopCustomersReport>(`/bff/api/reports/top-customers?${u}`, "GET");
    if (!res.ok) return setError(errorText(res));
    setR(res.data);
  }, [f, rankBy, limit]);
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const t = r?.totals;
  const topShare = t ? pct(Number(t.topPurchases), Number(t.periodNet)) : "—";
  const maxShare = Math.max(1, ...(r?.rows ?? []).map((x) => Number(x.share)));
  const exportCsv = () => r && downloadCsv(`ranking_clientes_${r.from}_${r.to}`, [
    ["Puesto", "Código", "Cliente", "NIT/CI", "Compras", "Ventas netas", "Devoluciones", "Compras netas", "Ticket promedio", "Participación %", "Utilidad bruta", "Última compra"],
    ...r.rows.map((x) => [x.rank, x.code, x.name, x.taxId ?? "", x.count, x.net, x.returns, x.purchases, x.avgTicket, x.share, x.gross, x.lastPurchase]),
  ]);

  return (
    <div className="grid gap-5" data-testid="customers-report">
      <RangeForm wide f={f} setF={setF} branches={branches} onSubmit={(e) => { e.preventDefault(); void run(); }}
        extra={<>
          <label className={label}>Ordenar por
            <select aria-label="Ordenar por" className={field} value={rankBy} onChange={(e) => setRankBy(e.target.value)}><option value="amount">Monto comprado</option><option value="count">Cantidad de compras</option></select>
          </label>
          <label className={label}>Mostrar
            <select aria-label="Mostrar" className={field} value={limit} onChange={(e) => setLimit(Number(e.target.value))}>{LIMITS.map((n) => <option key={n} value={n}>Los {n} primeros</option>)}</select>
          </label>
        </>} />
      <ErrorBox msg={error} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi title="Clientes que compraron" value={String(t?.customers ?? 0)} testid="c-customers" />
        <Kpi title="Compras netas de clientes" value={`Bs ${money(t?.purchases ?? 0)}`} tone="text-success" testid="c-purchases" />
        <Kpi title="Ventas sin cliente" value={`Bs ${money(t?.anonymousNet ?? 0)}`} testid="c-anonymous" />
        <Kpi title="Peso del ranking" value={topShare} testid="c-topshare" />
      </div>
      <Card className="p-0">
        <div className="flex items-center justify-between px-5 py-4">
          <h2 className="text-[15px] font-semibold text-ink">Clientes que más compran <span className="ml-1 text-[13px] font-normal text-ink-2">{r ? `${dmy(r.from)} al ${dmy(r.to)}` : ""}</span></h2>
          {canExport && r && <ExportBtn onClick={exportCsv} testid="export-customers" />}
        </div>
        {r === null ? <Spinner /> : r.rows.length === 0 ? <p className="px-5 pb-6 text-[13px] text-ink-3">Ningún cliente compró en ese periodo.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="customers-table">
              <thead><tr className={headRow}><th className="w-14 px-5">Puesto</th><th className="px-3">Cliente</th><Th right>Compras</Th><Th right>Ventas netas</Th><Th right>Devoluciones</Th><Th right>Compras netas</Th><Th right>Ticket promedio</Th><th className="px-3">Participación</th><th className="px-3">Última compra</th></tr></thead>
              <tbody className="tabular-nums">
                {r.rows.map((x) => (
                  <tr key={x.customerId} className="h-[52px] border-b border-line-strong/40 text-body" data-testid={`crow-${x.customerId}`}>
                    <td className="px-5 font-semibold text-ink-2">{x.rank}</td>
                    <td className="px-3 font-sans"><span className="font-medium text-ink">{x.name}</span><span className="block text-xs text-ink-3">{x.code}{x.taxId ? ` · NIT/CI ${x.taxId}` : ""}</span></td>
                    <td className="px-3 text-right">{x.count}</td>
                    <td className="px-3 text-right">{money(x.net)}</td>
                    <td className={`px-3 text-right ${Number(x.returns) > 0 ? "text-danger" : ""}`}>{Number(x.returns) > 0 ? `-${money(x.returns)}` : money(0)}</td>
                    <td className="px-3 text-right font-semibold text-ink">{money(x.purchases)}</td>
                    <td className="px-3 text-right">{money(x.avgTicket)}</td>
                    <td className="px-3"><span className="text-[12px] text-ink-2">{x.share.replace(".", ",")} %</span><span className="mt-1 block h-1.5 rounded-full bg-brand/70" style={{ width: `${Math.max(2, (Number(x.share) / maxShare) * 100)}%`, maxWidth: 140 }} aria-hidden /></td>
                    <td className="px-3 text-ink-2">{dmy(x.lastPurchase)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-[12px] text-ink-3">Compras netas = ventas confirmadas sin impuestos menos las devoluciones del periodo. La participación es sobre las ventas netas de todo el periodo, incluidas las ventas sin cliente (mostrador), que no entran al ranking.</p>
    </div>
  );
}

// ───────────── Flujo de caja ─────────────

function CashflowTab({ branches, today, canExport }: { branches: Branch[]; today: string; canExport: boolean }) {
  const [f, setF] = useState({ from: `${today.slice(0, 8)}01`, to: today, branchId: "" });
  const [groupBy, setGroupBy] = useState("day");
  const [method, setMethod] = useState("");
  const [r, setR] = useState<CashflowReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (q = f, g = groupBy, m = method) => {
    setError(null);
    const u = new URLSearchParams({ from: q.from, to: q.to, groupBy: g });
    if (q.branchId) u.set("branchId", q.branchId);
    if (m) u.set("method", m);
    const res = await bff<CashflowReport>(`/bff/api/reports/cashflow?${u}`, "GET");
    if (!res.ok) return setError(errorText(res));
    setR(res.data);
  }, [f, groupBy, method]);
  useEffect(() => { void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cols: [keyof CashflowReport["totals"], string][] = [["sales", "Cobros de ventas"], ["income", "Otros ingresos"], ["expenses", "Gastos"], ["capital", "Compras de capital"], ["withdrawals", "Retiros"], ["suppliers", "Pagos a proveedores"], ["refunds", "Reintegros"], ["reversals", "Reversos"]];
  const pname = (p: string) => (groupBy === "day" ? dmy(p) : monthShort(p));
  const t = r?.totals;
  const exportCsv = () => r && downloadCsv(`flujo_de_caja_${r.from}_${r.to}`, [
    ["Período", ...cols.map(([, l]) => l), "Entradas", "Salidas", "Neto"],
    ...r.rows.map((x) => [pname(x.period), ...cols.map(([k]) => x[k]), x.inflow, x.outflow, x.net]),
    ["TOTAL", ...cols.map(([k]) => r.totals[k]), r.totals.inflow, r.totals.outflow, r.totals.net],
  ]);
  return (
    <div className="grid gap-5" data-testid="cashflow-report">
      <RangeForm f={f} setF={setF} branches={branches} onSubmit={(e) => { e.preventDefault(); void run(); }}
        extra={<>
          <label className={label}>Agrupar<select aria-label="Agrupar" className={field} value={groupBy} onChange={(e) => setGroupBy(e.target.value)}><option value="day">Por día</option><option value="month">Por mes</option></select></label>
          <label className={label}>Forma de pago<select aria-label="Forma de pago" className={field} value={method} onChange={(e) => setMethod(e.target.value)}><option value="">Todas</option>{Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        </>} />
      <ErrorBox msg={error} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Kpi title="Entradas" value={`Bs ${money(t?.inflow ?? 0)}`} tone="text-success" testid="f-in" />
        <Kpi title="Salidas" value={`Bs ${money(t?.outflow ?? 0)}`} tone="text-danger" testid="f-out" />
        <Kpi title="Flujo neto" value={`Bs ${money(t?.net ?? 0)}`} tone={tone(t?.net ?? 0)} testid="f-net" />
      </div>
      <Card className="p-0">
        <div className="flex items-center justify-between px-5 py-4"><h2 className="text-[15px] font-semibold text-ink">Movimiento de las cajas</h2>{canExport && r && <ExportBtn onClick={exportCsv} testid="export-cashflow" />}</div>
        {r === null ? <Spinner /> : r.rows.length === 0 ? <p className="px-5 pb-6 text-[13px] text-ink-3">No hubo movimientos de caja en ese periodo.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="cashflow-table">
              <thead><tr className={headRow}><th className="px-5">Período</th>{cols.map(([k, l]) => <Th key={k} right>{l}</Th>)}<Th right>Entradas</Th><Th right>Salidas</Th><Th right>Neto</Th></tr></thead>
              <tbody className="tabular-nums">
                {r.rows.map((x) => (
                  <tr key={x.period} className="h-[46px] border-b border-line-strong/40 text-body" data-testid={`frow-${x.period}`}>
                    <td className="px-5 font-sans text-ink">{pname(x.period)}</td>
                    {cols.map(([k]) => <td key={k} className={`px-3 text-right ${Number(x[k]) < 0 ? "text-danger" : ""}`}>{Number(x[k]) === 0 ? "—" : money(x[k])}</td>)}
                    <td className="px-3 text-right text-success">{money(x.inflow)}</td><td className="px-3 text-right text-danger">{money(x.outflow)}</td><td className={`px-3 text-right font-semibold ${tone(x.net)}`}>{money(x.net)}</td>
                  </tr>
                ))}
                <tr className="h-[48px] bg-surface-muted font-semibold text-ink" data-testid="frow-total">
                  <td className="px-5 font-sans">Total</td>{cols.map(([k]) => <td key={k} className="px-3 text-right">{money(r.totals[k])}</td>)}
                  <td className="px-3 text-right text-success">{money(r.totals.inflow)}</td><td className="px-3 text-right text-danger">{money(r.totals.outflow)}</td><td className={`px-3 text-right ${tone(r.totals.net)}`}>{money(r.totals.net)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-[12px] text-ink-3">Entradas y salidas registradas en las cajas. No incluye el fondo inicial de cada turno ni los traspasos entre cajas, que no son flujo del negocio.</p>
    </div>
  );
}

// ───────────── Cuentas por cobrar y por pagar ─────────────

const BUCKETS: [keyof ReceivablesReport["totals"], string][] = [["current", "Por vencer"], ["d1_30", "1-30 días"], ["d31_60", "31-60 días"], ["d61_90", "61-90 días"], ["d90plus", "Más de 90"]];

function AgingTab({ can }: { can: Can }) {
  const [rec, setRec] = useState<ReceivablesReport | null | "denied">(null);
  const [pay, setPay] = useState<PayablesReport | null | "denied">(null);
  useEffect(() => {
    if (!can.receivables) setRec("denied"); else void bff<ReceivablesReport>("/bff/api/finance/receivables", "GET").then((r) => setRec(r.ok ? r.data : "denied"));
    if (!can.payables) setPay("denied"); else void bff<PayablesReport>("/bff/api/finance/payables", "GET").then((r) => setPay(r.ok ? r.data : "denied"));
  }, [can.receivables, can.payables]);

  const block = (title: string, id: string, r: ReceivablesReport | PayablesReport | null | "denied", rows: { name: string; outstanding: string; overdue: string; documents: number; oldestDue: string | null }[]) => (
    <Card className="p-0" key={id}>
      <div className="flex items-center justify-between px-5 py-4">
        <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
        {can.export && r && r !== "denied" && <ExportBtn testid={`export-${id}`} onClick={() => downloadCsv(`${id}_${r.asOf}`, [["Nombre", "Saldo", "Vencido", "Documentos", "Vence desde"], ...rows.map((x) => [x.name, x.outstanding, x.overdue, x.documents, x.oldestDue ?? ""])])} />}
      </div>
      {r === null ? <Spinner /> : r === "denied" ? <p className="px-5 pb-6 text-[13px] text-ink-3">No tienes permiso para ver este reporte.</p> : (
        <div className="px-5 pb-5" data-testid={`aging-${id}`}>
          <div className="mb-4 grid gap-2 sm:grid-cols-5">
            {BUCKETS.map(([k, l]) => <div key={k} className="rounded-lg border border-line p-3"><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">{l}</p><p className={`mt-1 text-[15px] font-semibold tabular-nums ${k === "current" ? "text-ink" : "text-danger"}`}>{money(r.totals[k])}</p></div>)}
          </div>
          <p className="mb-2 text-[13px] text-ink-2">Saldo total <strong className="text-ink" data-testid={`out-${id}`}>Bs {money(r.totals.outstanding)}</strong> · vencido <strong className="text-danger">Bs {money(r.totals.overdue)}</strong> · al {dmy(r.asOf)}</p>
          {rows.length === 0 ? <p className="text-[13px] text-ink-3">Sin saldos pendientes.</p> : (
            <table className="w-full text-[13px] tabular-nums"><thead><tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="py-2">Nombre</th><th className="py-2 text-right">Saldo</th><th className="py-2 text-right">Vencido</th><th className="py-2 text-right">Docs.</th></tr></thead>
              <tbody>{[...rows].sort((a, b) => Number(b.outstanding) - Number(a.outstanding)).slice(0, 10).map((x) => <tr key={x.name} className="border-t border-line-strong/40"><td className="py-2 font-sans uppercase text-ink">{x.name}</td><td className="py-2 text-right font-semibold">{money(x.outstanding)}</td><td className={`py-2 text-right ${Number(x.overdue) > 0 ? "text-danger" : ""}`}>{money(x.overdue)}</td><td className="py-2 text-right">{x.documents}</td></tr>)}</tbody></table>
          )}
          {rows.length > 10 && <p className="mt-2 text-[12px] text-ink-3">Se muestran los 10 mayores de {rows.length}. El CSV trae todos.</p>}
        </div>
      )}
    </Card>
  );
  return (
    <div className="grid gap-5" data-testid="aging-report">
      {block("Cuentas por cobrar (clientes)", "cobrar", rec, rec && rec !== "denied" ? rec.customers.map((c) => ({ name: c.name, outstanding: c.outstanding, overdue: c.overdue, documents: c.documents, oldestDue: c.oldestDue })) : [])}
      {block("Cuentas por pagar (proveedores)", "pagar", pay, pay && pay !== "denied" ? pay.suppliers.map((s) => ({ name: s.name, outstanding: s.outstanding, overdue: s.overdue, documents: s.documents, oldestDue: s.oldestDue })) : [])}
    </div>
  );
}

// ───────────── Gastos y utilidades ─────────────

function ResultsTab({ today, can }: { today: string; can: Can }) {
  const now = today.slice(0, 7);
  const [range, setRange] = useState({ from: addMonths(now, -5), to: now });
  const [items, setItems] = useState<MonthResultView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (q = range) => {
    setError(null);
    const res = await bff<MonthResultView[]>(`/bff/api/finance/results?from=${q.from}&to=${q.to}`, "GET");
    if (!res.ok) return setError(errorText(res));
    setItems(res.data);
  }, [range]);
  useEffect(() => { if (can.results) void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!can.results) return <Card><p className="text-[13px] text-ink-3">No tienes permiso para ver las utilidades mensuales.</p></Card>;

  const months = items ?? [];
  const cats = [...new Set(months.flatMap((m) => m.company.expenses.byCategory.map((c) => c.name)))];
  const amount = (m: MonthResultView, name: string) => m.company.expenses.byCategory.find((c) => c.name === name)?.amount ?? "0";
  const maxNet = Math.max(1, ...months.map((m) => Math.abs(Number(m.company.net))));
  const sum = (pick: (m: MonthResultView) => string) => months.reduce((s, m) => s + Number(pick(m)), 0);
  const exportCsv = () => downloadCsv(`gastos_y_utilidades_${range.from}_${range.to}`, [
    ["Mes", "Estado", "Ingresos netos", "Costo de lo vendido", "Utilidad bruta", "Otros ingresos", "Gastos operativos", "Utilidad neta", ...cats.map((c) => `Gasto: ${c}`)],
    ...months.map((m) => [monthShort(m.period), m.status === "CLOSED" ? "Cerrado" : "Abierto", m.company.revenue, m.company.cogs, m.company.gross, m.company.otherIncome.total, m.company.expenses.total, m.company.net, ...cats.map((c) => amount(m, c))]),
  ]);
  return (
    <div className="grid gap-5" data-testid="results-report">
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); void run(); }} className="grid gap-4 sm:grid-cols-[1fr_1fr_auto]">
          <label className={label}>Desde<input type="month" aria-label="Desde el mes" className={field} value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} required /></label>
          <label className={label}>Hasta<input type="month" aria-label="Hasta el mes" className={field} value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} required /></label>
          <div className="flex items-end"><button className={`${btnPrimary} h-10`}><Search className="size-4" aria-hidden />Ver</button></div>
        </form>
      </Card>
      <ErrorBox msg={error} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Kpi title="Ingresos netos" value={`Bs ${money(sum((m) => m.company.revenue))}`} testid="r-revenue" />
        <Kpi title="Gastos operativos" value={`Bs ${money(sum((m) => m.company.expenses.total))}`} tone="text-danger" testid="r-expenses" />
        <Kpi title="Utilidad neta" value={`Bs ${money(sum((m) => m.company.net))}`} tone={tone(sum((m) => m.company.net))} testid="r-net" />
      </div>
      <Card className="p-0">
        <div className="flex items-center justify-between px-5 py-4"><h2 className="text-[15px] font-semibold text-ink">Mes a mes</h2>{can.export && items && <ExportBtn onClick={exportCsv} testid="export-results" />}</div>
        {items === null ? <Spinner /> : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="results-report-table">
              <thead><tr className={headRow}><th className="px-5">Mes</th><Th right>Ingresos netos</Th><Th right>Utilidad bruta</Th><Th right>Otros ingresos</Th><Th right>Gastos</Th><Th right>Utilidad neta</Th><th className="px-3">Estado</th></tr></thead>
              <tbody className="tabular-nums">
                {[...months].reverse().map((m) => (
                  <tr key={m.period} className="h-[48px] border-b border-line-strong/40 text-body" data-testid={`rrow-${m.period}`}>
                    <td className="px-5 font-sans capitalize text-ink">{monthShort(m.period)}<span className={`mt-1 block h-1.5 rounded-full ${Number(m.company.net) < 0 ? "bg-danger/70" : "bg-success/70"}`} style={{ width: `${Math.max(2, (Math.abs(Number(m.company.net)) / maxNet) * 100)}%`, maxWidth: 160 }} aria-hidden /></td>
                    <td className="px-3 text-right">{money(m.company.revenue)}</td><td className="px-3 text-right">{money(m.company.gross)}</td><td className="px-3 text-right">{money(m.company.otherIncome.total)}</td><td className="px-3 text-right">{money(m.company.expenses.total)}</td>
                    <td className={`px-3 text-right font-semibold ${tone(m.company.net)}`}>{money(m.company.net)}</td>
                    <td className="px-3 font-sans text-[12px] text-ink-2">{m.status === "CLOSED" ? "Cerrado" : m.ended ? "Por cerrar" : "En curso"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {cats.length > 0 && (
        <Card className="p-0">
          <p className="px-5 pt-4 text-[15px] font-semibold text-ink">Gastos por categoría</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="expense-table">
              <thead><tr className={headRow}><th className="px-5">Categoría</th>{months.map((m) => <Th key={m.period} right>{monthShort(m.period)}</Th>)}<Th right>Total</Th></tr></thead>
              <tbody className="tabular-nums">
                {cats.map((c) => (
                  <tr key={c} className="h-[42px] border-b border-line-strong/40 text-body"><td className="px-5 font-sans text-ink">{c}</td>{months.map((m) => <td key={m.period} className="px-3 text-right">{Number(amount(m, c)) === 0 ? "—" : money(amount(m, c))}</td>)}<td className="px-3 text-right font-semibold">{money(months.reduce((s, m) => s + Number(amount(m, c)), 0))}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
