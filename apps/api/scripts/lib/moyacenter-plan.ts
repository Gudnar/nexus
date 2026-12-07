import type { Row } from "./mysql-dump";

export const s = (v: unknown) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
export const n = (v: unknown) => Number(v ?? 0) || 0;

/** Código válido de NEXUS (mayúsculas, hasta 30 caracteres: letras, números, punto, guion o guion bajo). */
export function toCode(raw: string): string {
  return s(raw).toUpperCase().replace(/[^A-Z0-9._-]+/g, "-").replace(/^[^A-Z0-9]+/, "").slice(0, 30);
}
export const uniqueCode = (base: string, used: Set<string>) => {
  let c = base, i = 2;
  while (used.has(c)) c = `${base.slice(0, 27)}-${i++}`;
  used.add(c);
  return c;
};

/**
 * Código que tiene cada producto del sistema anterior en NEXUS. Es la MISMA regla que usa migrate-moyacenter.ts (mismo orden y
 * mismo manejo de repetidos), de modo que las ventas se enlazan con los productos ya creados. Primero los migrados con el catálogo
 * (activos o con stock); después, los dados de baja que aparecen en ventas (se crean inactivos).
 */
export function planProductCodes(d: Record<string, Row[]>): { legacyId: number; code: string; migrated: boolean }[] {
  const apRows = d.almacenproducto ?? [];
  const stockProducts = new Set(apRows.filter((a) => n(a.stock_actual) > 0).map((a) => n(a.producto_id)));
  const products = d.producto ?? [];
  const used = new Set<string>();
  const out: { legacyId: number; code: string; migrated: boolean }[] = [];
  const codeOf = (p: Row) => uniqueCode(toCode(s(p.codigo)) || `MC-${p.id}`, used);
  for (const p of products.filter((p) => s(p.estado) === "ACTIVO" || stockProducts.has(n(p.id)))) out.push({ legacyId: n(p.id), code: codeOf(p), migrated: true });
  const soldOnly = new Set((d.venta ?? []).map((v) => n(v.producto_id)));
  for (const p of products) {
    if (out.some((o) => o.legacyId === n(p.id)) || !soldOnly.has(n(p.id))) continue;
    out.push({ legacyId: n(p.id), code: codeOf(p), migrated: false });
  }
  return out;
}
