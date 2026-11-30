"use client";

import type { AssetKind, CashSessionSummary, FundSummary, FundUseKind, FundUseList, FundUseView, SupplierSummary } from "@erp/contracts";
import { Loader2, Plus, RefreshCw, Search, Undo2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Field, money } from "@/components/field";
import { Modal } from "@/components/modal";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";

type Can = { capital: boolean; withdraw: boolean; override: boolean; reverse: boolean };
type Branch = { id: string; name: string };
const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const METHODS: Record<string, string> = { CASH: "Efectivo", TRANSFER: "Transferencia", QR: "QR", CARD: "Tarjeta", CHEQUE: "Cheque" };
const ASSETS: Record<AssetKind, string> = { MACHINE: "Máquina", EQUIPMENT: "Equipo", VEHICLE: "Vehículo", FURNITURE: "Mobiliario", OTHER: "Otro" };
const monthName = (p: string) => new Date(`${p}-01T12:00:00Z`).toLocaleDateString("es-BO", { month: "short", year: "numeric", timeZone: "UTC" });
const dmy = (iso: string) => iso.split("-").reverse().join("/");

/** Fondo de utilidades: saldo por mes cerrado, y el registro de compras de capital (activos) y retiros de socios. */
export function FundManager({ branches, sessions, today, can }: { branches: Branch[]; sessions: CashSessionSummary[]; today: string; can: Can }) {
  const [summary, setSummary] = useState<FundSummary | null>(null);
  const [tab, setTab] = useState<FundUseKind>("CAPITAL_PURCHASE");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<FundUseList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [form, setForm] = useState<FundUseKind | null>(null);
  const [reversing, setReversing] = useState<FundUseView | null>(null);

  const loadSummary = useCallback(async () => {
    const r = await bff<FundSummary>("/bff/api/finance/fund", "GET");
    if (!r.ok) return setError(errorText(r));
    setSummary(r.data);
  }, []);
  const loadList = useCallback(async (k = tab, query = q, p = page) => {
    setLoading(true);
    const qs = new URLSearchParams({ kind: k, page: String(p), pageSize: "30" });
    if (query) qs.set("q", query);
    const r = await bff<FundUseList>(`/bff/api/finance/fund/uses?${qs}`, "GET");
    setLoading(false);
    if (!r.ok) return setError(errorText(r));
    setList(r.data);
  }, [tab, q, page]);
  useEffect(() => { void loadSummary(); void loadList(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => { setError(null); void loadSummary(); void loadList(); };
  const switchTab = (k: FundUseKind) => { setTab(k); setPage(1); setList(null); void loadList(k, q, 1); };
  const search = (e: FormEvent) => { e.preventDefault(); setPage(1); void loadList(tab, q, 1); };
  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const t = summary?.totals;

  return (
    <div className="grid gap-5" data-testid="fund">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Utilidad de meses cerrados</p><p className="mt-1 text-2xl font-semibold tabular-nums text-ink" data-testid="fund-profit">Bs {money(t?.profit ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Ya usado</p><p className="mt-1 text-2xl font-semibold tabular-nums text-danger" data-testid="fund-used">Bs {money(t?.allocated ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Disponible</p><p className="mt-1 text-2xl font-semibold tabular-nums text-success" data-testid="fund-available">Bs {money(t?.available ?? 0)}</p></Card>
      </div>
      {summary && Number(summary.unfunded) > 0 && <p className="rounded-lg bg-warning-soft px-4 py-2.5 text-[13px] text-warning" data-testid="fund-unfunded">Se compraron activos por Bs {money(summary.unfunded)} fuera de las utilidades (con permiso de excepción).</p>}

      <Card className="p-0">
        <div className="flex items-center justify-between px-5 py-4"><h2 className="text-[15px] font-semibold text-ink">Utilidad por mes cerrado</h2>
          <button className={`${btnSecondary} h-9 px-3`} onClick={refresh} aria-label="Actualizar" title="Actualizar"><RefreshCw className="size-4" aria-hidden /></button></div>
        {summary && summary.months.length === 0 ? (
          <div className="px-5 pb-6"><EmptyState icon={Plus} title="Aún no hay utilidades cerradas" description="Cierra un mes en Finanzas → Utilidades: su utilidad pasa a este fondo." /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="fund-months">
              <thead><tr className="h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="px-5">Mes</th><th className="px-3 text-right">Utilidad neta</th><th className="px-3 text-right">Aporta al fondo</th><th className="px-3 text-right">Usado</th><th className="px-5 text-right">Disponible</th></tr></thead>
              <tbody className="tabular-nums">
                {summary?.months.map((m) => (
                  <tr key={m.period} className="h-[46px] border-b border-line-strong/40 text-body" data-testid={`fund-month-${m.period}`}>
                    <td className="px-5 font-sans font-medium capitalize text-ink">{monthName(m.period)}</td>
                    <td className={`px-3 text-right ${Number(m.netProfit) < 0 ? "text-danger" : ""}`}>{money(m.netProfit)}</td>
                    <td className="px-3 text-right">{money(m.profit)}</td>
                    <td className="px-3 text-right">{money(m.allocated)}</td>
                    <td className="px-5 text-right font-semibold text-ink" data-testid={`avail-${m.period}`}>{money(m.available)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {notice && <p role="status" className="rounded-lg bg-success-soft px-4 py-2.5 text-[13px] text-success" data-testid="fund-notice">{notice}</p>}
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div role="tablist" className="inline-flex rounded-lg border border-line-strong bg-surface p-0.5">
            {([["CAPITAL_PURCHASE", "Compras de capital"], ["OWNER_WITHDRAWAL", "Retiros de utilidades"]] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={tab === k} data-testid={`tab-${k}`} onClick={() => switchTab(k)} className={`h-8 rounded-md px-3 text-[13px] font-medium ${tab === k ? "bg-brand text-white" : "text-ink-2 hover:bg-surface-muted"}`}>{l}</button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={search} className="flex gap-2"><input aria-label="Buscar" className={`${field} w-56`} placeholder="Descripción, código, proveedor" value={q} onChange={(e) => setQ(e.target.value)} /><button className={`${btnSecondary} h-10 px-3`} aria-label="Buscar"><Search className="size-4" aria-hidden /></button></form>
            {tab === "CAPITAL_PURCHASE" && can.capital && <button className={btnPrimary} onClick={() => { setNotice(null); setForm("CAPITAL_PURCHASE"); }} data-testid="new-capital"><Plus className="size-4" aria-hidden />Nueva compra de capital</button>}
            {tab === "OWNER_WITHDRAWAL" && can.withdraw && <button className={btnPrimary} onClick={() => { setNotice(null); setForm("OWNER_WITHDRAWAL"); }} data-testid="new-withdrawal"><Plus className="size-4" aria-hidden />Nuevo retiro</button>}
          </div>
        </div>
        {list !== null && list.items.length === 0 ? (
          <div className="px-5 pb-6"><EmptyState icon={Plus} title={tab === "CAPITAL_PURCHASE" ? "Aún no hay compras de capital" : "Aún no hay retiros de utilidades"} description="Cuando se registren, aparecerán aquí." /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="use-results">
              <thead><tr className="h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2"><th className="px-5">Fecha</th><th className="px-3">Código</th><th className="px-3">{tab === "CAPITAL_PURCHASE" ? "Activo" : "Beneficiario"}</th><th className="px-3">Sucursal</th><th className="px-3">Medio</th><th className="px-3 text-right">Monto (Bs)</th><th className="px-3">Cargado a</th><th className="px-3">Estado</th><th className="px-5" /></tr></thead>
              <tbody className="tabular-nums">
                {list?.items.map((u) => <UseRow key={u.id} u={u} can={can} onReverse={() => { setNotice(null); setReversing(u); }} />)}
                {list === null && <tr><td colSpan={9} className="px-5 py-10 text-center text-ink-3"><Loader2 className="mx-auto size-5 animate-spin" aria-hidden /></td></tr>}
              </tbody>
            </table>
          </div>
        )}
        {list && pages > 1 && (
          <div className="flex items-center justify-end gap-2 px-5 py-3 text-[13px] text-ink-2">
            <button className={`${btnSecondary} h-8 px-3`} disabled={page <= 1 || loading} onClick={() => { setPage(page - 1); void loadList(tab, q, page - 1); }}>Anterior</button>
            <span>Página {page} de {pages}</span>
            <button className={`${btnSecondary} h-8 px-3`} disabled={page >= pages || loading} onClick={() => { setPage(page + 1); void loadList(tab, q, page + 1); }}>Siguiente</button>
          </div>
        )}
      </Card>

      <Modal open={form !== null} onClose={() => setForm(null)} title={form === "CAPITAL_PURCHASE" ? "Nueva compra de capital" : "Nuevo retiro de utilidades"} size="lg">
        {form && summary && <SpendForm kind={form} summary={summary} branches={branches} sessions={sessions} today={today} canOverride={can.override} onCancel={() => setForm(null)} onDone={(u) => { setForm(null); setNotice(`Registrado: ${u.code}.`); refresh(); }} />}
      </Modal>
      <Modal open={reversing !== null} onClose={() => setReversing(null)} title="Revertir" size="md">
        {reversing && <ReverseForm u={reversing} onCancel={() => setReversing(null)} onDone={(u) => { setReversing(null); setNotice(`Revertido: ${u.code}. Lo asignado volvió a sus meses.`); refresh(); }} />}
      </Modal>
    </div>
  );
}

function UseRow({ u, can, onReverse }: { u: FundUseView; can: Can; onReverse: () => void }) {
  const reversal = u.reversalOfId !== null;
  return (
    <tr className={`h-[52px] border-b border-line-strong/40 text-body hover:bg-surface-muted ${u.reversedById ? "text-ink-3" : ""}`} data-testid={`use-${u.id}`}>
      <td className="px-5" suppressHydrationWarning>{dmy(u.occurredOn)}</td>
      <td className="whitespace-nowrap px-3 font-mono text-[12px] text-ink-2">{u.code}</td>
      <td className="max-w-[260px] px-3 font-sans">
        <span className={`block truncate ${u.reversedById ? "line-through" : ""}`} title={u.title}>{u.title}</span>
        <span className="block truncate text-[12px] text-ink-3">{[u.assetKind && ASSETS[u.assetKind], u.supplier?.name, u.receiptNo && `N° ${u.receiptNo}`].filter(Boolean).join(" · ")}</span>
      </td>
      <td className="px-3 font-sans text-ink-2">{u.branch.name}</td>
      <td className="px-3 font-sans text-ink-2">{METHODS[u.method] ?? u.method}{u.cashSession && <span className="block text-[12px] text-ink-3">{u.cashSession.registerName}</span>}</td>
      <td className={`px-3 text-right font-semibold ${Number(u.amount) < 0 ? "text-success" : "text-danger"}`}>{Number(u.amount) < 0 ? "+" : "−"}{money(Math.abs(Number(u.amount)))}</td>
      <td className="px-3 font-sans text-[12px] text-ink-2">
        {u.allocations.map((a) => <span key={a.period} className="mr-1 inline-block rounded bg-surface-muted px-1.5 py-0.5">{monthName(a.period)} {Number(a.amount) < 0 ? "+" : ""}{money(Math.abs(Number(a.amount)))}</span>)}
        {Number(u.unfundedAmount) > 0 && <span className="inline-block rounded bg-warning-soft px-1.5 py-0.5 text-warning" title={u.overrideReason ?? ""}>Fuera de utilidades {money(u.unfundedAmount)}</span>}
      </td>
      <td className="px-3 font-sans">{reversal ? <StatusBadge>Reverso</StatusBadge> : u.reversedById ? <StatusBadge>Revertido</StatusBadge> : <StatusBadge tone="success">Registrado</StatusBadge>}</td>
      <td className="px-5">{can.reverse && !reversal && !u.reversedById && <button className="grid size-8 place-items-center rounded-md border border-line-strong bg-surface text-ink-2 hover:bg-surface-muted" onClick={onReverse} aria-label={`Revertir ${u.code}`} title="Revertir" data-testid={`reverse-${u.id}`}><Undo2 className="size-4" aria-hidden /></button>}</td>
    </tr>
  );
}

/** Reparte el importe del mes más antiguo al más reciente, igual que el servidor: lo que se muestra es lo que se cargará. */
function previewPlan(summary: FundSummary, amount: number) {
  let left = amount;
  const plan: { period: string; amount: number }[] = [];
  for (const m of summary.months) {
    if (left <= 0) break;
    const take = Math.min(left, Number(m.available));
    if (take > 0) { plan.push({ period: m.period, amount: take }); left -= take; }
  }
  return { plan, missing: Math.round(left * 100) / 100 };
}

function SpendForm({ kind, summary, branches, sessions, today, canOverride, onCancel, onDone }: { kind: FundUseKind; summary: FundSummary; branches: Branch[]; sessions: CashSessionSummary[]; today: string; canOverride: boolean; onCancel: () => void; onDone: (u: FundUseView) => void }) {
  const capital = kind === "CAPITAL_PURCHASE";
  const [v, setV] = useState({ title: "", assetKind: "MACHINE" as AssetKind, branchId: branches[0]?.id ?? "", amount: "", method: "TRANSFER", occurredOn: today, supplierId: "", receiptNo: "", notes: "", overrideReason: "" });
  const [override, setOverride] = useState(false);
  const [suppliers, setSuppliers] = useState<SupplierSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (capital) void bff<SupplierSummary[]>("/bff/api/purchasing/suppliers", "GET").then((r) => r.ok && setSuppliers(r.data.filter((s) => s.status === "ACTIVE"))); }, [capital]);

  const amount = Number(v.amount) || 0;
  const { plan, missing } = previewPlan(summary, amount);
  const open = sessions.filter((s) => s.branchId === v.branchId && s.status === "OPEN");
  const needsSession = v.method === "CASH" && open.length === 0;
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const blocked = amount > 0 && missing > 0 && !(capital && canOverride && override && v.overrideReason.trim().length >= 5);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const body = {
      branchId: v.branchId, title: v.title, amount, method: v.method, ...(v.method !== "CASH" ? { occurredOn: v.occurredOn } : {}),
      ...(v.receiptNo.trim() ? { receiptNo: v.receiptNo } : {}), ...(v.notes.trim() ? { notes: v.notes } : {}),
      ...(capital ? { assetKind: v.assetKind, ...(v.supplierId ? { supplierId: v.supplierId } : {}), ...(override && missing > 0 ? { override: { reason: v.overrideReason } } : {}) } : {}),
    };
    const r = await bff<FundUseView>(capital ? "/bff/api/finance/fund/capital-purchases" : "/bff/api/finance/fund/withdrawals", "POST", body);
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onDone(r.data);
  }

  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="fund-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={capital ? "Qué se compra" : "Beneficiario"}><input className={inputCls} value={v.title} onChange={set("title")} minLength={3} maxLength={120} required aria-label={capital ? "Descripción del activo" : "Beneficiario del retiro"} placeholder={capital ? "Ej.: horno industrial" : "Ej.: socio mayoritario"} /></Field>
        {capital && <Field label="Tipo de activo"><select className={inputCls} value={v.assetKind} onChange={set("assetKind")} aria-label="Tipo de activo">{Object.entries(ASSETS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>}
        <Field label="Sucursal"><select className={inputCls} value={v.branchId} onChange={set("branchId")} aria-label="Sucursal">{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Monto (Bs)"><input className={inputCls} type="number" min="0.01" step="0.01" value={v.amount} onChange={set("amount")} required aria-label="Monto" /></Field>
        <Field label="Forma de pago"><select className={inputCls} value={v.method} onChange={set("method")} aria-label="Forma de pago">{Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {v.method !== "CASH" && <Field label="Fecha" hint="No puede ser futura."><input className={inputCls} type="date" max={today} value={v.occurredOn} onChange={set("occurredOn")} aria-label="Fecha" /></Field>}
        {capital && <Field label="Proveedor (opcional)"><select className={inputCls} value={v.supplierId} onChange={set("supplierId")} aria-label="Proveedor"><option value="">Sin proveedor</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>}
        <Field label="N° de comprobante (opcional)"><input className={inputCls} value={v.receiptNo} onChange={set("receiptNo")} maxLength={60} aria-label="Número de comprobante" /></Field>
      </div>
      <Field label="Notas (opcional)"><input className={inputCls} value={v.notes} onChange={set("notes")} maxLength={300} aria-label="Notas" /></Field>

      <div className="rounded-lg border border-line bg-surface-muted p-3 text-[13px]" data-testid="fund-plan">
        <p className="mb-1 font-semibold text-ink">Se cargará a las utilidades de:</p>
        {amount <= 0 ? <p className="text-ink-3">Indica el monto para ver de qué meses sale.</p> : plan.length === 0 ? <p className="text-ink-3">Ningún mes tiene saldo disponible.</p> : (
          <ul className="grid gap-0.5">{plan.map((p) => <li key={p.period} className="flex justify-between tabular-nums"><span className="capitalize">{monthName(p.period)}</span><span>Bs {money(p.amount)}</span></li>)}</ul>
        )}
        {amount > 0 && missing > 0 && <p className="mt-2 font-medium text-danger" data-testid="fund-missing">Falta cubrir Bs {money(missing)}: el fondo disponible es de Bs {money(summary.totals.available)}.</p>}
      </div>
      {capital && canOverride && amount > 0 && missing > 0 && (
        <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning-soft p-3">
          <label className="flex items-center gap-2 text-[13px] text-warning"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} data-testid="override" /> Cargar el resto fuera de las utilidades (excepción)</label>
          {override && <input className={inputCls} value={v.overrideReason} onChange={set("overrideReason")} minLength={5} maxLength={300} placeholder="Motivo de la excepción (obligatorio)" aria-label="Motivo de la excepción" />}
        </div>
      )}
      {v.method === "CASH" && (needsSession
        ? <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning" data-testid="no-session-warning">No tienes un turno abierto en esta sucursal: el efectivo no se puede registrar. <Link href="/cajas" className="font-semibold underline">Abrir caja</Link></p>
        : <p className="text-[12px] text-ink-3">El efectivo sale hoy de tu turno: <strong className="text-ink-2">{open.map((s) => s.register.name).join(", ")}</strong>.</p>)}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy || blocked || amount <= 0} data-testid="save-use">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}Registrar</button>
      </div>
    </form>
  );
}

function ReverseForm({ u, onCancel, onDone }: { u: FundUseView; onCancel: () => void; onDone: (u: FundUseView) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await bff<FundUseView>(`/bff/api/finance/fund/uses/${u.id}/reverse`, "POST", { reason });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onDone(r.data);
  }
  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="reverse-form">
      <p className="text-[13px] text-body">Se registrará un movimiento contrario por <strong>Bs {money(u.amount)}</strong> ({u.title}). Cada mes recupera lo que había aportado{u.cashSession ? " y el efectivo vuelve a entrar en tu turno de caja abierto" : ""}. El original no se borra.</p>
      <Field label="Motivo"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} required aria-label="Motivo del reverso" /></Field>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy} data-testid="confirm-reverse-use">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}Revertir</button>
      </div>
    </form>
  );
}
