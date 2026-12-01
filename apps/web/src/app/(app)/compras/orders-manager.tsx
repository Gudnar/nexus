"use client";

import { PrintButton } from "@/components/print-button";
import type { PurchaseLookupItem, PurchaseOrderDetail, PurchaseOrderSummary } from "@erp/contracts";
import { Loader2, Plus, ShoppingBag } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Field, money, num } from "@/components/field";
import { Modal } from "@/components/modal";
import { MissingSetup } from "@/components/missing-setup";
import { linesProblem, newLine, orderPayload, PurchaseLines, type PLine } from "@/components/purchase-lines";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText } from "@/lib/client-api";

const STATUS: Record<string, [string, "success" | "warning" | "danger" | "info" | "neutral"]> = {
  DRAFT: ["Borrador", "neutral"], ISSUED: ["Emitida", "info"], PARTIALLY_RECEIVED: ["Recibida parcial", "warning"], RECEIVED: ["Recibida", "success"], CANCELLED: ["Cancelada", "danger"],
};
interface Opt { id: string; code: string; name: string }
interface Props { orders: PurchaseOrderSummary[]; suppliers: Opt[]; warehouses: Opt[]; status: string; canManage: boolean; canReceive: boolean }

export function OrdersManager({ orders, suppliers, warehouses, status, canManage, canReceive }: Props) {
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const compact = inputCls.replace("w-full ", "");
  const refresh = () => router.refresh();

  return (
    <>
      <Card>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <select aria-label="Estado" className={`${compact} w-[200px]`} value={status} onChange={(e) => router.push(e.target.value ? `/compras?status=${e.target.value}` : "/compras")}>
              <option value="">Todos los estados</option>
              {Object.entries(STATUS).map(([k, [label]]) => <option key={k} value={k}>{label}</option>)}
            </select>
            {status && <Link href="/compras" className="text-[13px] text-brand hover:underline">Limpiar</Link>}
          </div>
          {canManage && <button className={btnPrimary} onClick={() => setCreating(true)} disabled={suppliers.length === 0 || warehouses.length === 0}><Plus className="size-4" aria-hidden /> Nueva orden</button>}
        </div>
        {canManage && <MissingSetup suppliers={suppliers.length} warehouses={warehouses.length} />}
        {orders.length === 0 ? (
          <EmptyState icon={ShoppingBag} title={status ? "Sin resultados" : "Aún no hay órdenes de compra"} description={status ? "Prueba con otro estado." : "Crea la primera con «Nueva orden»."} />
        ) : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead><tr className="h-[42px] border-y border-line text-ink-2"><th className="px-5 font-medium">Orden</th><th className="px-3 font-medium">Proveedor</th><th className="px-3 font-medium">Destino</th><th className="px-3 font-medium">Esperada</th><th className="px-3 text-right font-medium">Total</th><th className="px-3 font-medium">Estado</th><th className="px-5" /></tr></thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="h-[48px] border-b border-line-strong/40 text-body hover:bg-surface-muted">
                    <td className="px-5 font-medium text-ink">{o.code}</td>
                    <td className="px-3">{o.supplier.name}</td><td className="px-3">{o.warehouse.code}</td>
                    <td className="px-3 text-ink-2">{o.expectedOn ?? "—"}</td>
                    <td className="px-3 text-right tabular-nums">{money(o.total)} <span className="text-ink-3">{o.currency}</span></td>
                    <td className="px-3"><StatusBadge tone={STATUS[o.status]![1]}>{STATUS[o.status]![0]}</StatusBadge></td>
                    <td className="px-5 text-right"><button className={`${btnSecondary} h-8 px-3`} onClick={() => setOpenId(o.id)}>Abrir</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={creating} onClose={() => setCreating(false)} title="Nueva orden de compra" size="xl">
        {creating && <OrderForm order={null} suppliers={suppliers} warehouses={warehouses} onDone={(id) => { setCreating(false); refresh(); if (id) setOpenId(id); }} onCancel={() => setCreating(false)} />}
      </Modal>
      <Modal open={openId !== null} onClose={() => setOpenId(null)} title="Orden de compra" size="xl">
        {openId && <OrderDetail key={openId} id={openId} suppliers={suppliers} warehouses={warehouses} canManage={canManage} canReceive={canReceive} onChanged={refresh} onClose={() => setOpenId(null)} />}
      </Modal>
    </>
  );
}

// ───────────── Detalle y acciones ─────────────

function OrderDetail({ id, suppliers, warehouses, canManage, canReceive, onChanged, onClose }: {
  id: string; suppliers: Opt[]; warehouses: Opt[]; canManage: boolean; canReceive: boolean; onChanged: () => void; onClose: () => void;
}) {
  const [order, setOrder] = useState<PurchaseOrderDetail | null>(null);
  const [mode, setMode] = useState<"view" | "edit" | "receive">("view");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const r = await bff<PurchaseOrderDetail>(`/bff/api/purchasing/orders/${id}`, "GET");
    if (r.ok) setOrder(r.data); else setError(errorText(r));
  };
  useEffect(() => { void load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(action: "issue" | "cancel" | "close", confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(action); setError(null);
    const r = await bff<PurchaseOrderDetail>(`/bff/api/purchasing/orders/${id}/${action}`, "POST");
    setBusy(null);
    if (!r.ok) return setError(errorText(r));
    setOrder(r.data); onChanged();
  }

  if (!order) return error ? <p role="alert" className="text-danger">{error}</p> : <p className="text-ink-2">Cargando…</p>;
  const [label, tone] = STATUS[order.status]!;
  const canReceiveNow = canReceive && (order.status === "ISSUED" || order.status === "PARTIALLY_RECEIVED");

  if (mode === "edit") {
    return <OrderForm order={order} suppliers={suppliers} warehouses={warehouses} onDone={() => { setMode("view"); void load(); onChanged(); }} onCancel={() => setMode("view")} />;
  }
  if (mode === "receive") {
    return <ReceiveForm order={order} onDone={() => { setMode("view"); void load(); onChanged(); }} onCancel={() => setMode("view")} />;
  }

  return (
    <div className="grid gap-5" data-testid="order-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold text-ink">{order.code} <StatusBadge tone={tone}>{label}</StatusBadge></h3>
          <p className="mt-1 text-[13px] text-ink-2">{order.supplier.name} → {order.warehouse.name} ({order.warehouse.code}){order.expectedOn ? ` · esperada ${order.expectedOn}` : ""}</p>
          {order.note && <p className="mt-1 text-[13px] text-ink-3">{order.note}</p>}
        </div>
        <p className="text-right text-[13px] text-ink-2">Total<span className="block text-lg font-semibold tabular-nums text-ink">{money(order.total)} {order.currency}</span></p>
      </div>

      <table className="w-full text-left text-[13px]">
        <thead><tr className="h-9 border-y border-line text-ink-2"><th className="font-medium">Producto</th><th className="text-right font-medium">Pedido</th><th className="text-right font-medium">Recibido</th><th className="text-right font-medium">Pendiente</th><th className="text-right font-medium">Costo unit.</th></tr></thead>
        <tbody className="tabular-nums">
          {order.lines.map((l) => (
            <tr key={l.id} className="h-10 border-b border-line-strong/40">
              <td><span className="font-medium text-ink">{l.productName}</span> <span className="text-ink-3">{l.productCode}</span></td>
              <td className="text-right">{l.purchaseUnit ? <>{num(l.purchaseUnit.quantity)} {l.purchaseUnit.code}<span className="block text-xs text-ink-3">= {num(l.quantity)} {l.unit}</span></> : <>{num(l.quantity)} {l.unit}</>}</td><td className="text-right">{num(l.receivedQty)}</td>
              <td className={`text-right ${Number(l.pendingQty) > 0 ? "font-medium text-ink" : "text-ink-3"}`}>{num(l.pendingQty)}</td>
              <td className="text-right">{l.purchaseUnit ? <>{money(l.purchaseUnit.unitCost, 2)} / {l.purchaseUnit.code}<span className="block text-xs text-ink-3">{money(l.unitCost, 4)} / {l.unit}</span></> : money(l.unitCost, 4)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {order.receipts.length > 0 && (
        <div>
          <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-3">Recepciones</h4>
          <ul className="grid gap-1 text-[13px]">{order.receipts.map((r) => <li key={r.id}>{r.code} · {new Date(r.createdAt).toLocaleDateString("es-BO")} {r.status === "VOIDED" && <span className="text-danger">(anulada)</span>}</li>)}</ul>
        </div>
      )}

      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <button className={btnSecondary} onClick={onClose}>Cerrar</button>
        {order.status !== "DRAFT" && <PrintButton docType="PURCHASE_ORDER" id={id} />}
        {canManage && order.status === "DRAFT" && <button className={btnSecondary} onClick={() => setMode("edit")}>Editar</button>}
        {canManage && (order.status === "DRAFT" || order.status === "ISSUED") && <button className={btnSecondary} onClick={() => act("cancel", `¿Cancelar la orden ${order.code}?`)} disabled={busy !== null}>Cancelar orden</button>}
        {canManage && order.status === "PARTIALLY_RECEIVED" && <button className={btnSecondary} onClick={() => act("close", "¿Dar por terminada la orden? Lo pendiente ya no se esperará.")} disabled={busy !== null}>Cerrar orden</button>}
        {canManage && order.status === "DRAFT" && <button className={btnPrimary} onClick={() => act("issue")} disabled={busy !== null}>{busy === "issue" && <Loader2 className="size-4 animate-spin" aria-hidden />} Emitir</button>}
        {canReceiveNow && <button className={btnPrimary} onClick={() => setMode("receive")}>Recibir mercadería</button>}
      </div>
    </div>
  );
}

// ───────────── Recepción contra la orden ─────────────

interface RecvLine { lineId: string; quantity: string; useBase: boolean; lotCode: string; expiresOn: string }
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

function ReceiveForm({ order, onDone, onCancel }: { order: PurchaseOrderDetail; onDone: () => void; onCancel: () => void }) {
  const pendingLines = order.lines.filter((l) => Number(l.pendingQty) > 0);
  // Lo pedido en cajas se recibe en cajas (o en unidades, si llegó suelto): la cantidad se teclea en la unidad elegida.
  const factorOf = (l: PurchaseOrderDetail["lines"][number], useBase: boolean) => (l.purchaseUnit && !useBase ? Number(l.purchaseUnit.factor) : 1);
  const [rows, setRows] = useState<RecvLine[]>(pendingLines.map((l) => ({ lineId: l.id, quantity: String(r6(Number(l.pendingQty) / factorOf(l, false))), useBase: !l.purchaseUnit, lotCode: "", expiresOn: "" })));
  const [supplierRef, setSupplierRef] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (i: number, p: Partial<RecvLine>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  function changeUnit(i: number, useBase: boolean) {
    const l = pendingLines[i]!;
    const cur = rows[i]!;
    const base = Number(cur.quantity || 0) * factorOf(l, cur.useBase);
    set(i, { useBase, quantity: cur.quantity === "" ? "" : String(r6(base / factorOf(l, useBase))) });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const lines = rows.map((r, i) => ({ r, l: pendingLines[i]! })).filter(({ r }) => Number(r.quantity) > 0).map(({ r, l }) => ({
      orderLineId: l.id, quantity: r6(Number(r.quantity) * factorOf(l, r.useBase)),
      ...(r.lotCode.trim() || r.expiresOn ? { lot: { ...(r.lotCode.trim() ? { code: r.lotCode.trim() } : {}), ...(r.expiresOn ? { expiresOn: r.expiresOn } : {}) } } : {}),
    }));
    if (lines.length === 0) return setError("Indica al menos una cantidad recibida.");
    setBusy(true);
    const r = await bff("/bff/api/purchasing/receipts", "POST", { orderId: order.id, ...(supplierRef.trim() ? { supplierRef: supplierRef.trim() } : {}), lines });
    setBusy(false);
    if (r.ok) return onDone();
    setError(errorText(r));
  }

  return (
    <form onSubmit={submit} className="grid gap-5">
      <div>
        <h3 className="text-lg font-semibold text-ink">Recibir · {order.code}</h3>
        <p className="mt-1 text-[13px] text-ink-2">Indica lo que llegó. El costo es el de la orden. Si llegó menos, la orden queda parcialmente recibida.</p>
      </div>
      <Field label="Guía de remisión / factura del proveedor (opcional)"><input className={inputCls} value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} maxLength={60} /></Field>
      <div className="grid gap-3">
        {pendingLines.map((l, i) => {
          const pu = l.purchaseUnit;
          const row = rows[i]!;
          const f = factorOf(l, row.useBase);
          const max = r6(Number(l.pendingQty) / f);
          return (
            <div key={l.id} className="grid gap-3 rounded-lg border border-line p-3 sm:grid-cols-[1fr_150px_130px_150px_150px] sm:items-end">
              <div>
                <span className="font-medium text-ink">{l.productName}</span>
                <span className="block text-xs text-ink-3">{l.productCode} · pendiente {pu ? `${num(r6(Number(l.pendingQty) / Number(pu.factor)))} ${pu.code} (${num(l.pendingQty)} ${l.unit})` : `${num(l.pendingQty)} ${l.unit}`}</span>
                {Number(row.quantity) > 0 && f !== 1 && <span className="mt-0.5 block text-xs font-medium text-brand">= {num(r6(Number(row.quantity) * f), 6)} {l.unit}</span>}
              </div>
              {pu ? <Field label="Unidad"><select className={inputCls} value={row.useBase ? "base" : "unit"} onChange={(e) => changeUnit(i, e.target.value === "base")} aria-label={`Unidad, ${l.productCode}`}><option value="unit">{pu.code}</option><option value="base">{l.unit}</option></select></Field> : <span />}
              <Field label="Recibido"><input type="number" step="any" min="0" max={max} className={inputCls} value={row.quantity} onChange={(e) => set(i, { quantity: e.target.value })} aria-label={`Recibido, ${l.productCode}`} /></Field>
              {l.trackLots ? <Field label="Lote (opcional)"><input className={inputCls} value={row.lotCode} onChange={(e) => set(i, { lotCode: e.target.value })} maxLength={40} aria-label={`Lote, ${l.productCode}`} /></Field> : <span />}
              {l.trackExpiry ? <Field label="Vencimiento"><input type="date" className={inputCls} value={row.expiresOn} onChange={(e) => set(i, { expiresOn: e.target.value })} required={Number(row.quantity) > 0} aria-label={`Vencimiento, ${l.productCode}`} /></Field> : <span />}
            </div>
          );
        })}
      </div>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Volver</button>
        <button className={btnPrimary} disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" aria-hidden />} Registrar recepción</button>
      </div>
    </form>
  );
}

// ───────────── Alta / edición de la orden ─────────────

function OrderForm({ order, suppliers, warehouses, onDone, onCancel }: {
  order: PurchaseOrderDetail | null; suppliers: Opt[]; warehouses: Opt[]; onDone: (id?: string) => void; onCancel: () => void;
}) {
  const [f, setF] = useState({ supplierId: order?.supplier.id ?? suppliers[0]?.id ?? "", warehouseId: order?.warehouse.id ?? warehouses[0]?.id ?? "", expectedOn: order?.expectedOn ?? "", note: order?.note ?? "" });
  const [lines, setLines] = useState<PLine[]>([]);
  const [loading, setLoading] = useState(order !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Al editar, se recuperan las unidades de cada producto y se vuelve a mostrar la orden como se pidió (en cajas, no en unidades).
  useEffect(() => {
    if (!order) return;
    let live = true;
    void bff<PurchaseLookupItem[]>(`/bff/api/purchasing/lookup?ids=${order.lines.map((l) => l.productId).join(",")}`, "GET").then((r) => {
      if (!live) return;
      if (r.ok) {
        setLines(order.lines.flatMap((l) => {
          const item = r.data.find((p) => p.id === l.productId);
          if (!item) return [];
          const pu = l.purchaseUnit;
          return [newLine(item, { unitId: pu?.id ?? item.baseUnit.id, quantity: pu ? pu.quantity : l.quantity, unitCost: pu ? pu.unitCost : l.unitCost })];
        }));
      } else setError(errorText(r));
      setLoading(false);
    });
    return () => { live = false; };
  }, [order]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const problem = linesProblem(lines);
    if (problem) return setError(problem);
    setBusy(true);
    const body = { supplierId: f.supplierId, warehouseId: f.warehouseId, expectedOn: f.expectedOn || null, note: f.note || null, lines: lines.map(orderPayload) };
    const r = order ? await bff(`/bff/api/purchasing/orders/${order.id}`, "PATCH", body) : await bff("/bff/api/purchasing/orders", "POST", body);
    setBusy(false);
    if (r.ok) return onDone(order ? undefined : String(r.data.id));
    if (r.status === 400 && r.data.code === "VALIDATION") setError("Revisa los datos: cantidades mayores que cero y costos sin negativos.");
    else setError(errorText(r));
  }

  return (
    <form onSubmit={submit} className="grid gap-5" data-testid="order-form">
      <div className="grid gap-4 sm:grid-cols-4">
        <Field label="Proveedor"><select className={inputCls} value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })} required>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.code})</option>)}</select></Field>
        <Field label="Almacén de destino"><select className={inputCls} value={f.warehouseId} onChange={(e) => setF({ ...f, warehouseId: e.target.value })} required>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}</select></Field>
        <Field label="Fecha esperada"><input type="date" className={inputCls} value={f.expectedOn} onChange={(e) => setF({ ...f, expectedOn: e.target.value })} /></Field>
        <Field label="Nota"><input className={inputCls} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={500} /></Field>
      </div>
      {loading ? <p className="text-[13px] text-ink-2">Cargando productos…</p> : <PurchaseLines lines={lines} setLines={setLines} supplierId={f.supplierId} autoFocus={order === null} />}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={btnSecondary} onClick={onCancel}>Cancelar</button>
        <button className={btnPrimary} disabled={busy || loading} data-testid="save-order">{busy && <Loader2 className="size-4 animate-spin" aria-hidden />} {order ? "Guardar cambios" : "Crear borrador"}</button>
      </div>
    </form>
  );
}
