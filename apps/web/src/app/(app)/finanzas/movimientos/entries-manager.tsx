"use client";

import type { CashSessionSummary, FinanceCategoryView, FinanceEntryList, FinanceEntryView, FinanceKind } from "@erp/contracts";
import { ArrowDownCircle, ArrowUpCircle, Eraser, Loader2, Plus, RefreshCw, Search, Settings2, Undo2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Field, money } from "@/components/field";
import { Modal } from "@/components/modal";
import { PrintButton } from "@/components/print-button";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";

type Can = { create: boolean; reverse: boolean; categories: boolean };
type Branch = { id: string; name: string };
const label = "grid gap-1 text-[11px] font-semibold uppercase tracking-wide text-ink-2";
const field = `${inputCls} h-10 font-normal normal-case tracking-normal`;
const METHODS: Record<string, string> = { CASH: "Efectivo", TRANSFER: "Transferencia", QR: "QR", CARD: "Tarjeta", CHEQUE: "Cheque" };
const dmy = (iso: string) => iso.split("-").reverse().join("/");
const filtersOf = { from: "", to: "", branchId: "", kind: "", categoryId: "", q: "" };

/** Ingresos y gastos operativos: consulta con filtros y totales, registro (el efectivo entra al turno de caja) y reverso. */
export function EntriesManager({ branches, sessions, today, can, myUserId }: { branches: Branch[]; sessions: CashSessionSummary[]; today: string; can: Can; myUserId: string }) {
  const [f, setF] = useState(filtersOf);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<FinanceEntryList | null>(null);
  const [cats, setCats] = useState<FinanceCategoryView[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState<FinanceKind | null>(null);
  const [reversing, setReversing] = useState<FinanceEntryView | null>(null);
  const [manageCats, setManageCats] = useState(false);

  const run = useCallback(async (q = f, p = page) => {
    setLoading(true); setError(null);
    const qs = new URLSearchParams({ page: String(p), pageSize: "30" });
    for (const [k, v] of Object.entries(q)) if (v) qs.set(k, v);
    const r = await bff<FinanceEntryList>(`/bff/api/finance/entries?${qs}`, "GET");
    setLoading(false);
    if (!r.ok) return setError(errorText(r));
    setData(r.data);
  }, [f, page]);
  const loadCats = useCallback(async () => { const r = await bff<FinanceCategoryView[]>("/bff/api/finance/categories", "GET"); if (r.ok) setCats(r.data); }, []);
  useEffect(() => { void run(); void loadCats(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const search = (e: FormEvent) => { e.preventDefault(); setNotice(null); setPage(1); void run(f, 1); };
  const clear = () => { setF(filtersOf); setNotice(null); setPage(1); void run(filtersOf, 1); };
  const go = (p: number) => { setPage(p); void run(f, p); };
  const refresh = () => void run(f, page);

  async function act(e: FormEvent | null, entry: FinanceEntryView, what: "post" | "cancel") {
    e?.preventDefault(); setError(null); setNotice(null);
    const r = await bff<FinanceEntryView>(`/bff/api/finance/entries/${entry.id}/${what}`, "POST", {});
    if (!r.ok) return setError(errorText(r));
    setNotice(what === "post" ? `Registrado: ${r.data.code}.` : `Cancelado: ${r.data.code}.`);
    refresh();
  }

  const totals = data?.totals;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="grid gap-5" data-testid="entries">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Ingresos</p><p className="mt-1 text-2xl font-semibold tabular-nums text-success" data-testid="total-income">Bs {money(totals?.income ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Gastos</p><p className="mt-1 text-2xl font-semibold tabular-nums text-danger" data-testid="total-expense">Bs {money(totals?.expense ?? 0)}</p></Card>
        <Card><p className="text-[11px] font-semibold uppercase tracking-wide text-ink-2">Neto</p><p className="mt-1 text-2xl font-semibold tabular-nums text-ink" data-testid="total-net">Bs {money(totals?.net ?? 0)}</p></Card>
      </div>

      <Card>
        <form onSubmit={search} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_1fr_1.3fr_auto]" data-testid="entry-filters">
          <label className={label}>Desde<input type="date" aria-label="Desde" className={field} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label className={label}>Hasta<input type="date" aria-label="Hasta" className={field} value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label className={label}>Sucursal
            <select aria-label="Sucursal" className={field} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}><option value="">Todas</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select>
          </label>
          <label className={label}>Tipo
            <select aria-label="Tipo" className={field} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, categoryId: "" })}><option value="">Todos</option><option value="INCOME">Ingresos</option><option value="EXPENSE">Gastos</option></select>
          </label>
          <label className={label}>Categoría
            <select aria-label="Categoría" className={field} value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}><option value="">Todas</option>{cats.filter((c) => !f.kind || c.kind === f.kind).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          </label>
          <label className={label}>Buscar<input aria-label="Buscar" className={field} placeholder="Detalle, comercio, N° de comprobante" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></label>
          <div className="flex items-end gap-2">
            <button className={`${btnPrimary} h-10`}><Search className="size-4" aria-hidden />Buscar</button>
            <button type="button" className={`${btnSecondary} h-10 px-3`} onClick={clear} aria-label="Limpiar filtros" title="Limpiar filtros"><Eraser className="size-4" aria-hidden /></button>
          </div>
        </form>
      </Card>

      {notice && <p role="status" className="rounded-lg bg-success-soft px-4 py-2.5 text-[13px] text-success" data-testid="entry-notice">{notice}</p>}
      {error && <p role="alert" className="rounded-lg bg-danger-soft px-4 py-2.5 text-[13px] text-danger">{error}</p>}

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <h2 className="text-[15px] font-semibold text-ink">Movimientos <span className="ml-1 text-[13px] font-normal text-ink-2" data-testid="entry-count">{data?.total ?? 0} registro(s)</span></h2>
          <div className="flex flex-wrap items-center gap-2">
            {can.categories && <button className={`${btnSecondary} h-9 px-3`} onClick={() => setManageCats(true)} data-testid="manage-categories"><Settings2 className="size-4" aria-hidden />Categorías</button>}
            <button className={`${btnSecondary} h-9 px-3`} onClick={refresh} disabled={loading} aria-label="Actualizar" title="Actualizar"><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} aria-hidden /></button>
            {can.create && <>
              <button className="inline-flex h-9 items-center gap-2 rounded-lg bg-success px-3 text-[13px] font-semibold text-white hover:opacity-90" onClick={() => { setNotice(null); setForm("INCOME"); }} data-testid="new-income"><ArrowDownCircle className="size-4" aria-hidden />Nuevo ingreso</button>
              <button className="inline-flex h-9 items-center gap-2 rounded-lg bg-danger px-3 text-[13px] font-semibold text-white hover:opacity-90" onClick={() => { setNotice(null); setForm("EXPENSE"); }} data-testid="new-expense"><ArrowUpCircle className="size-4" aria-hidden />Nuevo gasto</button>
            </>}
          </div>
        </div>
        {data !== null && data.items.length === 0 ? (
          <div className="px-5 pb-6"><EmptyState icon={Plus} title="Aún no hay movimientos" description={can.create ? "Registra el primer gasto o ingreso con los botones de arriba." : "Cuando se registren, aparecerán aquí."} /></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]" data-testid="entry-results">
              <thead><tr className="h-[42px] border-y border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2">
                <th className="px-5">Fecha</th><th className="px-3">Código</th><th className="px-3">Categoría</th><th className="px-3">Detalle</th><th className="px-3">Sucursal</th><th className="px-3">Medio</th><th className="px-3 text-right">Monto (Bs)</th><th className="px-3">Estado</th><th className="px-5">Acciones</th>
              </tr></thead>
              <tbody className="tabular-nums">
                {data?.items.map((e) => <Row key={e.id} e={e} can={can} myUserId={myUserId} onReverse={() => { setNotice(null); setReversing(e); }} onPost={() => void act(null, e, "post")} onCancel={() => void act(null, e, "cancel")} />)}
                {data === null && <tr><td colSpan={9} className="px-5 py-10 text-center text-ink-3"><Loader2 className="mx-auto size-5 animate-spin" aria-hidden /></td></tr>}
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

      <Modal open={form !== null} onClose={() => setForm(null)} title={form === "INCOME" ? "Nuevo ingreso" : "Nuevo gasto"} size="md">
        {form && <EntryForm kind={form} cats={cats} branches={branches} sessions={sessions} today={today} onCancel={() => setForm(null)}
          onDone={(e) => { setForm(null); setNotice(e.status === "PENDING_APPROVAL" ? `Quedó pendiente de aprobación (${e.approval?.code ?? "solicitud"}). Cuando lo aprueben, regístralo desde esta lista.` : `Registrado: ${e.code}.`); refresh(); }} />}
      </Modal>
      <Modal open={reversing !== null} onClose={() => setReversing(null)} title="Revertir movimiento" size="md">
        {reversing && <ReverseForm entry={reversing} onCancel={() => setReversing(null)} onDone={(e) => { setReversing(null); setNotice(`Revertido: ${e.code}.`); refresh(); }} />}
      </Modal>
      <Modal open={manageCats} onClose={() => { setManageCats(false); void loadCats(); }} title="Categorías de ingresos y gastos" size="md">
        {manageCats && <Categories cats={cats} onChanged={loadCats} />}
      </Modal>
    </div>
  );
}

function Row({ e, can, myUserId, onReverse, onPost, onCancel }: { e: FinanceEntryView; can: Can; myUserId: string; onReverse: () => void; onPost: () => void; onCancel: () => void }) {
  const isReversal = e.reversalOfId !== null;
  const neg = Number(e.amount) < 0;
  const outflow = (e.kind === "EXPENSE") !== neg;
  const approved = e.approval && ["APPROVED", "EXECUTED"].includes(e.approval.status);
  const mine = e.createdById === myUserId;
  return (
    <tr className={`h-[50px] border-b border-line-strong/40 text-body hover:bg-surface-muted ${e.reversedById ? "text-ink-3" : ""}`} data-testid={`entry-${e.id}`}>
      <td className="px-5" suppressHydrationWarning>{dmy(e.occurredOn)}</td>
      <td className="whitespace-nowrap px-3 font-mono text-[12px] text-ink-2">{e.code}</td>
      <td className="px-3 font-sans"><span className="flex items-center gap-1.5">{e.kind === "INCOME" ? <ArrowDownCircle className="size-4 text-success" aria-label="Ingreso" /> : <ArrowUpCircle className="size-4 text-danger" aria-label="Gasto" />}{e.category.name}</span></td>
      <td className="max-w-[280px] px-3 font-sans">
        <span className={`block truncate ${e.reversedById ? "line-through" : ""}`} title={e.description}>{e.description}</span>
        {(e.counterparty || e.receiptNo) && <span className="block truncate text-[12px] text-ink-3">{[e.counterparty, e.receiptNo && `N° ${e.receiptNo}`].filter(Boolean).join(" · ")}</span>}
      </td>
      <td className="px-3 font-sans text-ink-2">{e.branch.name}</td>
      <td className="px-3 font-sans text-ink-2">{METHODS[e.method] ?? e.method}{e.cashSession && <span className="block text-[12px] text-ink-3">{e.cashSession.registerName}</span>}</td>
      <td className={`px-3 text-right font-semibold ${outflow ? "text-danger" : "text-success"}`}>{outflow ? "−" : "+"}{money(Math.abs(Number(e.amount)))}</td>
      <td className="px-3 font-sans">
        {e.status === "PENDING_APPROVAL" ? <StatusBadge tone={e.approval?.status === "REJECTED" ? "danger" : approved ? "info" : "warning"}>{e.approval?.status === "REJECTED" ? "Rechazado" : approved ? "Aprobado: falta registrar" : "Esperando aprobación"}</StatusBadge>
          : e.status === "CANCELLED" ? <StatusBadge>Cancelado</StatusBadge>
          : isReversal ? <StatusBadge tone="neutral">Reverso</StatusBadge>
          : e.reversedById ? <StatusBadge tone="neutral">Revertido</StatusBadge>
          : <StatusBadge tone="success">Registrado</StatusBadge>}
      </td>
      <td className="px-5">
        <span className="flex items-center gap-1.5">
          {e.status === "POSTED" && <PrintButton docType="FINANCE_VOUCHER" id={e.id} iconOnly label={`Imprimir comprobante ${e.code}`} />}
          {can.reverse && e.status === "POSTED" && !isReversal && !e.reversedById && <button className="grid size-8 place-items-center rounded-md border border-line-strong bg-surface text-ink-2 hover:bg-surface-muted" onClick={onReverse} aria-label="Revertir" title="Revertir" data-testid={`reverse-${e.id}`}><Undo2 className="size-4" aria-hidden /></button>}
          {e.status === "PENDING_APPROVAL" && mine && approved && <button className={`${btnPrimary} h-8 px-3`} onClick={onPost} data-testid={`post-${e.id}`}>Registrar</button>}
          {e.status === "PENDING_APPROVAL" && mine && <button className={`${btnSecondary} h-8 px-3`} onClick={onCancel} data-testid={`cancel-${e.id}`}>Cancelar</button>}
        </span>
      </td>
    </tr>
  );
}

function EntryForm({ kind, cats, branches, sessions, today, onCancel, onDone }: { kind: FinanceKind; cats: FinanceCategoryView[]; branches: Branch[]; sessions: CashSessionSummary[]; today: string; onCancel: () => void; onDone: (e: FinanceEntryView) => void }) {
  const options = cats.filter((c) => c.kind === kind && c.status === "ACTIVE");
  const [v, setV] = useState({ branchId: branches[0]?.id ?? "", categoryId: options[0]?.id ?? "", amount: "", method: "CASH", occurredOn: today, counterparty: "", receiptNo: "", description: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = sessions.filter((s) => s.branchId === v.branchId && s.status === "OPEN");
  const needsSession = v.method === "CASH" && open.length === 0;
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await bff<FinanceEntryView>("/bff/api/finance/entries", "POST", {
      branchId: v.branchId, kind, categoryId: v.categoryId, amount: Number(v.amount), method: v.method, description: v.description,
      ...(v.method !== "CASH" ? { occurredOn: v.occurredOn } : {}), ...(v.counterparty.trim() ? { counterparty: v.counterparty } : {}), ...(v.receiptNo.trim() ? { receiptNo: v.receiptNo } : {}),
    });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onDone(r.data);
  }

  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="entry-form">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Sucursal"><select className={inputCls} value={v.branchId} onChange={set("branchId")} aria-label="Sucursal del movimiento">{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></Field>
        <Field label="Categoría"><select className={inputCls} value={v.categoryId} onChange={set("categoryId")} aria-label="Categoría del movimiento" required>{options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Monto (Bs)"><input className={inputCls} inputMode="decimal" type="number" min="0.01" step="0.01" value={v.amount} onChange={set("amount")} aria-label="Monto" required /></Field>
        <Field label="Forma de pago"><select className={inputCls} value={v.method} onChange={set("method")} aria-label="Forma de pago del movimiento">{Object.entries(METHODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        {v.method !== "CASH" && <Field label="Fecha" hint="No puede ser futura."><input className={inputCls} type="date" max={today} value={v.occurredOn} onChange={set("occurredOn")} aria-label="Fecha del movimiento" /></Field>}
        <Field label={kind === "EXPENSE" ? "Pagado a (opcional)" : "Recibido de (opcional)"}><input className={inputCls} value={v.counterparty} onChange={set("counterparty")} maxLength={120} placeholder="Comercio o persona" aria-label="Contraparte" /></Field>
        <Field label="N° de comprobante (opcional)"><input className={inputCls} value={v.receiptNo} onChange={set("receiptNo")} maxLength={60} aria-label="Número de comprobante" /></Field>
      </div>
      <Field label="Detalle"><input className={inputCls} value={v.description} onChange={set("description")} minLength={3} maxLength={300} placeholder={kind === "EXPENSE" ? "Ej.: almuerzo del personal" : "Ej.: venta de cartón reciclado"} aria-label="Detalle del movimiento" required /></Field>
      {v.method === "CASH" && (needsSession
        ? <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px] text-warning" data-testid="no-session-warning">No tienes un turno abierto en esta sucursal: el efectivo no se puede registrar. <Link href="/cajas" className="font-semibold underline">Abrir caja</Link></p>
        : <p className="text-[12px] text-ink-3">El efectivo se asienta hoy en tu turno: <strong className="text-ink-2">{open.map((s) => s.register.name).join(", ")}</strong>.</p>)}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy || !v.categoryId} data-testid="save-entry">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}Registrar</button>
      </div>
    </form>
  );
}

function ReverseForm({ entry, onCancel, onDone }: { entry: FinanceEntryView; onCancel: () => void; onDone: (e: FinanceEntryView) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(null);
    const r = await bff<FinanceEntryView>(`/bff/api/finance/entries/${entry.id}/reverse`, "POST", { reason });
    setBusy(false);
    if (!r.ok) return setError(errorText(r));
    onDone(r.data);
  }
  return (
    <form onSubmit={submit} className="grid gap-4" data-testid="reverse-form">
      <p className="text-[13px] text-body">Se registrará un movimiento contrario por <strong>Bs {money(entry.amount)}</strong> ({entry.category.name}: {entry.description}). El original no se borra. Si fue en efectivo, el dinero {entry.kind === "EXPENSE" ? "vuelve a entrar en" : "sale de"} <strong>tu turno de caja abierto</strong>.</p>
      <Field label="Motivo"><input className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={300} aria-label="Motivo del reverso" required /></Field>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy} data-testid="confirm-reverse">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />}Revertir</button>
      </div>
    </form>
  );
}

function Categories({ cats, onChanged }: { cats: FinanceCategoryView[]; onChanged: () => Promise<void> }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<FinanceKind>("EXPENSE");
  const [error, setError] = useState<string | null>(null);
  async function add(e: FormEvent) {
    e.preventDefault(); setError(null);
    const r = await bff("/bff/api/finance/categories", "POST", { kind, name });
    if (!r.ok) return setError(errorText(r));
    setName(""); await onChanged();
  }
  async function toggle(c: FinanceCategoryView) {
    setError(null);
    const r = await bff(`/bff/api/finance/categories/${c.id}`, "PATCH", { status: c.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" });
    if (!r.ok) return setError(errorText(r));
    await onChanged();
  }
  return (
    <div className="grid gap-4" data-testid="categories">
      <form onSubmit={add} className="grid grid-cols-[auto_1fr_auto] gap-2">
        <select className={`${inputCls} w-auto`} value={kind} onChange={(e) => setKind(e.target.value as FinanceKind)} aria-label="Tipo de categoría"><option value="EXPENSE">Gasto</option><option value="INCOME">Ingreso</option></select>
        <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Nueva categoría" minLength={2} maxLength={60} aria-label="Nombre de la categoría" required />
        <button className={btnPrimary} data-testid="add-category"><Plus className="size-4" aria-hidden />Agregar</button>
      </form>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <ul className="grid max-h-[50vh] gap-1 overflow-y-auto">
        {cats.map((c) => (
          <li key={c.id} className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-[13px]" data-testid={`cat-${c.code}`}>
            <span className={c.status === "INACTIVE" ? "text-ink-3 line-through" : "text-ink"}>{c.name} <span className="ml-1 text-[11px] uppercase text-ink-3">{c.kind === "INCOME" ? "ingreso" : "gasto"}</span></span>
            <button type="button" className={`${btnSecondary} h-8 px-3`} onClick={() => void toggle(c)}>{c.status === "ACTIVE" ? "Desactivar" : "Activar"}</button>
          </li>
        ))}
      </ul>
    </div>
  );
}
