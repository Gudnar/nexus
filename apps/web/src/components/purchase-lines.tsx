"use client";

import type { PurchaseLookupItem } from "@erp/contracts";
import { Loader2, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";
import { bff } from "@/lib/client-api";
import { money, num } from "./field";
import { inputCls } from "./ui";

/** Una línea de compra: el producto con sus unidades, la unidad elegida y lo tecleado (cantidad y costo POR ESA UNIDAD). */
export interface PLine { key: number; item: PurchaseLookupItem; unitId: string; quantity: string; unitCost: string; lotCode: string; expiresOn: string }

let seq = 0;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const asInput = (n: number) => String(round6(n));
const unitOf = (l: PLine) => l.item.units.find((u) => u.id === l.unitId) ?? l.item.units[0]!;
export const factorOf = (l: PLine) => Number(unitOf(l).factor);
export const isBaseUnit = (l: PLine) => l.unitId === l.item.baseUnit.id;
export const lineTotal = (l: PLine) => Number(l.quantity || 0) * Number(l.unitCost || 0);

/** Crea una línea. El costo sugerido sale del último pagado (por unidad base) llevado a la unidad elegida. */
export function newLine(item: PurchaseLookupItem, opts: { unitId?: string; quantity?: string; unitCost?: string } = {}): PLine {
  const unitId = opts.unitId ?? item.matchedUnitId ?? item.baseUnit.id;
  const factor = Number(item.units.find((u) => u.id === unitId)?.factor ?? 1);
  return {
    key: ++seq, item, unitId, quantity: opts.quantity ?? "",
    unitCost: opts.unitCost ?? (item.lastCost ? asInput(Number(item.lastCost) * factor) : ""), lotCode: "", expiresOn: "",
  };
}

/** Para órdenes: el API recibe cantidad y costo en la unidad elegida y hace la conversión. */
export const orderPayload = (l: PLine) => ({ productId: l.item.id, quantity: Number(l.quantity), unitCost: Number(l.unitCost), unitId: isBaseUnit(l) ? null : l.unitId });
/** Para recepciones: se envía en unidad base (stock y costos). */
export const basePayload = (l: PLine) => ({ productId: l.item.id, quantity: round6(Number(l.quantity) * factorOf(l)), unitCost: round6(Number(l.unitCost) / factorOf(l)) });

/** Mensaje del primer problema de las líneas, o null si están bien. */
export function linesProblem(lines: PLine[]): string | null {
  if (lines.length === 0) return "Agrega al menos un producto.";
  for (const l of lines) {
    const name = l.item.name;
    if (!(Number(l.quantity) > 0)) return `Indica la cantidad de «${name}».`;
    if (l.unitCost === "" || !(Number(l.unitCost) >= 0)) return `Indica el costo de «${name}».`;
    const base = round6(Number(l.quantity) * factorOf(l));
    if (round6(Number(base.toFixed(l.item.baseUnit.decimals))) !== base) {
      return isBaseUnit(l)
        ? `«${name}» admite hasta ${l.item.baseUnit.decimals} decimales en ${l.item.baseUnit.code}.`
        : `${num(l.quantity)} ${unitOf(l).code} de «${name}» equivalen a ${num(base)} ${l.item.baseUnit.code}, y esa unidad admite hasta ${l.item.baseUnit.decimals} decimales.`;
    }
  }
  return null;
}

interface Props {
  lines: PLine[];
  setLines: Dispatch<SetStateAction<PLine[]>>;
  /** Con proveedor, el último costo sugerido sale primero de lo que ese proveedor vendió. */
  supplierId?: string;
  /** Muestra lote y vencimiento (recepción directa). */
  withLots?: boolean;
  /** Permite varias líneas del mismo producto (varios lotes). En la orden un producto va una sola vez. */
  allowRepeat?: boolean;
  autoFocus?: boolean;
}

/**
 * Carga rápida de productos: un buscador siempre listo (código, nombre o código de barras; sirve un lector) que agrega la línea y salta a
 * «Cantidad». Enter pasa de cantidad a costo y de costo de vuelta al buscador. Cada producto se compra en su unidad base o en una de sus
 * conversiones (caja, docena…): se muestra la equivalencia y el servidor convierte.
 */
export function PurchaseLines({ lines, setLines, supplierId, withLots = false, allowRepeat = false, autoFocus = false }: Props) {
  const searchRef = useRef<HTMLInputElement>(null);
  const cells = useRef(new Map<string, HTMLInputElement>());
  const focusNext = useRef<string | null>(null);
  const reqId = useRef(0);
  const [term, setTerm] = useState("");
  const [found, setFound] = useState<PurchaseLookupItem[]>([]);
  const [foundFor, setFoundFor] = useState("");
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!autoFocus) return;
    const t = setTimeout(() => searchRef.current?.focus(), 80);
    return () => clearTimeout(t);
  }, [autoFocus]);

  // Después de agregar una línea, el foco va a su cantidad.
  useEffect(() => {
    if (!focusNext.current) return;
    const el = cells.current.get(focusNext.current);
    if (el) { el.focus(); el.select(); focusNext.current = null; }
  });

  const fetchItems = useCallback(async (q: string): Promise<PurchaseLookupItem[] | null> => {
    const id = ++reqId.current;
    setSearching(true);
    const qs = new URLSearchParams({ q, limit: "8", ...(supplierId ? { supplierId } : {}) });
    const r = await bff<PurchaseLookupItem[]>(`/bff/api/purchasing/lookup?${qs}`, "GET");
    if (id !== reqId.current) return null; // ya salió una búsqueda más nueva
    setSearching(false);
    const items = r.ok ? r.data : [];
    setFound(items); setFoundFor(q); setActive(0);
    return items;
  }, [supplierId]);

  useEffect(() => {
    const q = term.trim();
    if (!q) { reqId.current++; setFound([]); setFoundFor(""); setSearching(false); return; }
    const t = setTimeout(() => { void fetchItems(q); }, 180);
    return () => clearTimeout(t);
  }, [term, fetchItems]);

  const patch = (key: number, p: Partial<PLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));

  /** Cambiar de unidad conserva el costo por unidad base: 8 por UND pasa a 96 por caja de 12. */
  function changeUnit(key: number, unitId: string) {
    setLines((ls) => ls.map((l) => {
      if (l.key !== key) return l;
      const next = Number(l.item.units.find((u) => u.id === unitId)?.factor ?? 1);
      return { ...l, unitId, unitCost: l.unitCost === "" ? "" : asInput((Number(l.unitCost) / factorOf(l)) * next) };
    }));
  }

  function pick(item: PurchaseLookupItem) {
    const existing = allowRepeat ? undefined : lines.find((l) => l.item.id === item.id);
    if (existing) {
      if (item.matchedUnitId && item.matchedUnitId !== existing.unitId) changeUnit(existing.key, item.matchedUnitId);
      focusNext.current = `${existing.key}:qty`;
    } else {
      const l = newLine(item);
      setLines((ls) => [...ls, l]);
      focusNext.current = `${l.key}:qty`;
    }
    setTerm(""); setFound([]); setFoundFor(""); setOpen(false);
  }

  async function onSearchKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setActive((a) => Math.min(a + 1, Math.max(0, found.length - 1))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const q = term.trim();
      if (!q) return;
      // Un lector de códigos escribe y envía Enter antes de que termine la búsqueda: se consulta en el acto.
      const items = foundFor === q ? found : await fetchItems(q);
      const choice = foundFor === q ? items?.[active] : items?.[0];
      if (choice) pick(choice);
    }
  }

  function onCellKey(e: KeyboardEvent<HTMLInputElement>, l: PLine, field: "qty" | "cost") {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const go = (id: string) => { const el = cells.current.get(id); if (el) { el.focus(); el.select(); return true; } return false; };
    if (field === "qty") { go(`${l.key}:cost`); return; }
    if (withLots && l.item.trackLots && go(`${l.key}:lot`)) return;
    if (withLots && l.item.trackExpiry && go(`${l.key}:exp`)) return;
    searchRef.current?.focus();
  }

  const ref = (id: string) => (el: HTMLInputElement | null) => { if (el) cells.current.set(id, el); else cells.current.delete(id); };
  const total = lines.reduce((s, l) => s + lineTotal(l), 0);
  const q = term.trim();

  return (
    <div className="grid gap-3" data-testid="purchase-lines">
      <div className="relative">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink-2">Agregar producto</span>
          <span className="relative block">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input
              ref={searchRef} className={`${inputCls} pl-9`} value={term} autoComplete="off" role="combobox" aria-expanded={open && !!q} aria-controls="purchase-lookup"
              placeholder="Escribe o escanea: código, nombre o código de barras" aria-label="Agregar producto" data-testid="line-search"
              onChange={(e) => { setTerm(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} onKeyDown={onSearchKey}
            />
            {searching && <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-ink-3" aria-hidden />}
          </span>
        </label>
        {open && q && (
          <ul id="purchase-lookup" role="listbox" className="absolute z-20 mt-1 max-h-72 w-full overflow-auto rounded-lg border border-line bg-surface shadow-popover" data-testid="line-results">
            {foundFor === q && found.length === 0 && <li className="px-3 py-3 text-[13px] text-ink-3">Sin resultados para «{q}». Solo se compran productos activos de tipo bien.</li>}
            {found.map((p, i) => {
              const extra = p.units.filter((u) => !u.isBase);
              return (
                <li key={p.id} role="option" aria-selected={i === active}>
                  <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)} onMouseEnter={() => setActive(i)}
                    className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-[13px] ${i === active ? "bg-brand-soft" : "hover:bg-surface-muted"}`} data-testid={`pick-${p.code}`}>
                    <span><span className="font-medium text-ink">{p.name}</span> <span className="text-ink-3">· {p.code}</span>
                      {extra.length > 0 && <span className="mt-0.5 block text-xs text-ink-3">{p.baseUnit.code}, {extra.map((u) => `${u.code} = ${num(u.factor)} ${p.baseUnit.code}`).join(", ")}</span>}
                    </span>
                    {p.lastCost && <span className="shrink-0 text-xs tabular-nums text-ink-2">último {money(p.lastCost, 2)} / {p.baseUnit.code}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {lines.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong p-4 text-center text-[13px] text-ink-3">Aún no hay productos. Escribe arriba y presiona Enter para agregar el primero.</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[640px] text-left text-[13px]" data-testid="line-table">
            <thead><tr className="h-9 border-b border-line bg-surface-muted text-[11px] font-semibold uppercase tracking-wide text-ink-2">
              <th className="px-3">Producto</th><th className="w-[120px] px-2">Unidad</th><th className="w-[104px] px-2 text-right">Cantidad</th><th className="w-[124px] px-2 text-right">Costo por unidad</th><th className="w-[96px] px-2 text-right">Subtotal</th><th className="w-10" />
            </tr></thead>
            <tbody>
              {lines.map((l, i) => {
                const factor = factorOf(l);
                const base = Number(l.quantity || 0) * factor;
                return (
                  <tr key={l.key} className="border-b border-line-strong/40 align-top last:border-b-0" data-testid={`line-${l.item.code}`}>
                    <td className="px-3 py-2">
                      <span className="font-medium text-ink">{l.item.name}</span>
                      <span className="block text-xs text-ink-3">{l.item.code}{l.item.lastCost ? ` · último costo ${money(Number(l.item.lastCost) * factor, 2)} / ${unitOf(l).code}` : ""}</span>
                      {factor !== 1 && Number(l.quantity) > 0 && (
                        <span className="mt-0.5 block text-xs font-medium text-brand" data-testid={`equiv-${l.item.code}`}>
                          = {num(base, 6)} {l.item.baseUnit.code}{l.unitCost !== "" ? ` · ${num(Number(l.unitCost) / factor, 4)} por ${l.item.baseUnit.code}` : ""}
                        </span>
                      )}
                      {withLots && (l.item.trackLots || l.item.trackExpiry) && (
                        <span className="mt-1.5 flex flex-wrap gap-2">
                          {l.item.trackLots && <input ref={ref(`${l.key}:lot`)} className={`${inputCls} h-8 w-[150px] text-xs`} placeholder="Lote (opcional)" value={l.lotCode} maxLength={40} onChange={(e) => patch(l.key, { lotCode: e.target.value })} aria-label={`Lote, ${l.item.code}`} />}
                          {l.item.trackExpiry && <input ref={ref(`${l.key}:exp`)} type="date" className={`${inputCls} h-8 w-[150px] text-xs`} value={l.expiresOn} required onChange={(e) => patch(l.key, { expiresOn: e.target.value })} aria-label={`Vencimiento, ${l.item.code}`} />}
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-2">
                      {l.item.units.length > 1 ? (
                        <select className={`${inputCls} h-9`} value={l.unitId} onChange={(e) => changeUnit(l.key, e.target.value)} aria-label={`Unidad, ${l.item.code}`}>
                          {l.item.units.map((u) => <option key={u.id} value={u.id}>{u.code}{u.isBase ? "" : ` (${num(u.factor)})`}</option>)}
                        </select>
                      ) : <span className="inline-block px-1 pt-2 text-ink-2">{unitOf(l).code}</span>}
                    </td>
                    <td className="px-2 py-2"><input ref={ref(`${l.key}:qty`)} type="number" inputMode="decimal" step="any" min="0" className={`${inputCls} h-9 text-right tabular-nums`} value={l.quantity} required onChange={(e) => patch(l.key, { quantity: e.target.value })} onKeyDown={(e) => onCellKey(e, l, "qty")} aria-label={`Cantidad, ${l.item.code}`} /></td>
                    <td className="px-2 py-2"><input ref={ref(`${l.key}:cost`)} type="number" inputMode="decimal" step="any" min="0" className={`${inputCls} h-9 text-right tabular-nums`} value={l.unitCost} required onChange={(e) => patch(l.key, { unitCost: e.target.value })} onKeyDown={(e) => onCellKey(e, l, "cost")} aria-label={`Costo, ${l.item.code}`} /></td>
                    <td className="px-2 py-2 pt-3 text-right font-medium tabular-nums text-ink" data-testid={`sub-${l.item.code}`}>{money(lineTotal(l))}</td>
                    <td className="px-1 py-2"><button type="button" className="grid size-9 place-items-center rounded-md text-ink-2 hover:bg-neutral-soft" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label={`Quitar línea ${i + 1}, ${l.item.code}`}><Trash2 className="size-4" aria-hidden /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between text-[13px] text-ink-2">
        <span className="text-xs text-ink-3">Enter agrega el producto · en cantidad, Enter pasa al costo · en costo, Enter vuelve al buscador</span>
        <span>{lines.length} producto(s) · Total <strong className="tabular-nums text-ink" data-testid="lines-total">{money(total)}</strong></span>
      </div>
    </div>
  );
}
