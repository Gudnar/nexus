/**
 * Migra el HISTORIAL de ventas de MOYACENTER (volcado MySQL) a una empresa de NEXUS que ya tiene el catálogo migrado
 * (migrate-moyacenter.ts). Las ventas entran como registros históricos: NO mueven stock (el saldo inicial ya es el stock actual),
 * no entran a ninguna sesión de caja y no tienen lotes de origen (no se pueden devolver desde el sistema).
 *
 * Qué entra: facturas ACTIVAS (CONFIRMED) y ANULADAS (CANCELLED) con total mayor a cero, sus líneas, el costo de cada línea
 * (del detalle de lotes del sistema anterior) y sus cobros. Omite cotizaciones, borradores y facturas en cero.
 *
 * Simulación (no escribe):  pnpm --filter @erp/api migrate:moyacenter-ventas <volcado.sql> <slug>
 * Aplicar:                  ... --apply        (todo o nada: una sola transacción; se niega si la empresa ya tiene ventas)
 */
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ProductInput } from "@erp/contracts";
import { createDb, uuidv7, withTenant, writeAudit } from "@erp/db";
import { AppModule } from "../src/app.module";
import { ProductsService } from "../src/catalog/products.service";
import { RequestContext } from "../src/common/request-context";
import { readTables, type Row } from "./lib/mysql-dump";
import { n, planProductCodes, s } from "./lib/moyacenter-plan";

const round = (v: number, d = 2) => Math.round((v + Number.EPSILON) * 10 ** d) / 10 ** d;
const TZ = "-04:00"; // hora de Bolivia
const at = (date: unknown, time: unknown) => new Date(`${s(date).slice(0, 10)}T${s(time).slice(0, 8) || "12:00:00"}${TZ}`);
const METHOD: Record<string, "CASH" | "QR" | "TRANSFER" | "CARD"> = { EFECTIVO: "CASH", QR: "QR", TRANSFERENCIA: "TRANSFER", DEPOSITO: "TRANSFER", TARJETA: "CARD" };

interface SaleOut {
  id: string; legacyId: number; code: string; cancelled: boolean; customerLegacy: number; createdAt: Date; billingName: string | null; billingTaxId: string | null;
  total: number; discount: number; paid: number; note: string;
  lines: { id: string; productLegacy: number; qty: number; list: number; pct: number; total: number; cost: number | null }[];
  payments: { id: string; method: "CASH" | "QR" | "TRANSFER" | "CARD"; amount: number; reference: string | null; receivedAt: Date }[];
}

async function main() {
  const [file, slug, ...flags] = process.argv.slice(2);
  if (!file || !slug) throw new Error("Uso: migrate-moyacenter-ventas <volcado.sql> <slug-empresa> [--apply]");
  const apply = flags.includes("--apply");
  const log = (...a: unknown[]) => console.log(...a);
  const warnings: string[] = [];

  const d = readTables(file, ["producto", "almacenproducto", "cliente", "factura", "venta", "venta_pago", "venta_lote_detalle", "usuario"]);
  const T = (k: string) => d[k] ?? [];
  const plan = planProductCodes(d as Record<string, Row[]>);
  const codeOf = new Map(plan.map((p) => [p.legacyId, p.code]));
  const vendor = new Map(T("usuario").map((u) => [n(u.id), s(u.nombre) || s(u.usuario) || `usuario ${u.id}`]));

  // ───────────── Datos del origen agrupados ─────────────
  const lines = new Map<number, Row[]>();
  for (const v of T("venta")) (lines.get(n(v.factura_id)) ?? lines.set(n(v.factura_id), []).get(n(v.factura_id))!).push(v);
  const pays = new Map<number, Row[]>();
  for (const p of T("venta_pago")) if (s(p.estado) === "ACTIVO") (pays.get(n(p.factura_id)) ?? pays.set(n(p.factura_id), []).get(n(p.factura_id))!).push(p);
  const lots = new Map<number, Row[]>();
  for (const l of T("venta_lote_detalle")) (lots.get(n(l.venta_id)) ?? lots.set(n(l.venta_id), []).get(n(l.venta_id))!).push(l);

  // Costo de referencia por producto (último costo conocido hasta esa fecha) para las líneas sin detalle de lote.
  const costed = T("venta").filter((v) => lots.has(n(v.id))).sort((a, b) => s(a.fecha).localeCompare(s(b.fecha)) || n(a.id) - n(b.id));
  const costByProduct = new Map<number, { date: string; unit: number }[]>();
  for (const v of costed) {
    const ls = lots.get(n(v.id))!;
    const q = ls.reduce((t, l) => t + n(l.cantidad_descontada), 0);
    const c = ls.reduce((t, l) => t + n(l.cantidad_descontada) * n(l.costo_unitario), 0);
    if (q > 0 && c > 0) (costByProduct.get(n(v.producto_id)) ?? costByProduct.set(n(v.producto_id), []).get(n(v.producto_id))!).push({ date: s(v.fecha), unit: c / q });
  }
  const refCost = (product: number, date: string): number | null => {
    const h = costByProduct.get(product);
    if (!h?.length) return null;
    let best = h[0]!;
    for (const x of h) if (x.date <= date) best = x; else break;
    return best.unit;
  };

  // ───────────── Armar las ventas ─────────────
  const sales: SaleOut[] = [];
  const skipped = { cotizacion: 0, borrador: 0, enCero: 0, sinLineas: 0 };
  let costFromRef = 0, costMissing = 0, linesTotal = 0, noMethodPaid = 0, cappedPayments = 0, droppedPayments = 0;
  for (const f of T("factura").sort((a, b) => n(a.id) - n(b.id))) {
    const state = s(f.estado);
    if (state === "COTIZACION" || s(f.tipo_venta) === "COTIZACION") { skipped.cotizacion++; continue; }
    if (state !== "ACTIVO" && state !== "ANULADO") { skipped.borrador++; continue; }
    if (!(n(f.total) > 0)) { skipped.enCero++; continue; }
    const cancelled = state === "ANULADO";
    const ls = (lines.get(n(f.id)) ?? []).filter((l) => cancelled || s(l.estado) !== "ANULADO");
    const gross = ls.reduce((t, l) => t + n(l.total), 0);
    if (!ls.length || gross <= 0) { skipped.sinLineas++; continue; }
    const date = s(f.fecha).slice(0, 10);

    // Total de la factura repartido proporcionalmente entre sus líneas (el descuento de la factura queda en cada línea).
    const T_ = round(n(f.total));
    let acc = 0;
    const outLines = ls.map((l, i) => {
      const tot = i === ls.length - 1 ? round(T_ - acc) : round((n(l.total) * T_) / gross);
      acc = round(acc + tot);
      const qty = n(l.cantidad);
      const list = round(n(l.precio_unitario_original) > 0 ? n(l.precio_unitario_original) : n(l.precio), 6);
      const base = qty * list;
      const pct = base > 0 ? Math.min(100, Math.max(0, round((1 - tot / base) * 100))) : 0;
      let cost: number | null = null;
      const det = lots.get(n(l.id));
      if (det?.length) cost = round(det.reduce((t, x) => t + n(x.cantidad_descontada) * n(x.costo_unitario), 0), 4);
      else { const r = refCost(n(l.producto_id), date); if (r != null) { cost = round(r * qty, 4); costFromRef++; } else costMissing++; }
      linesTotal++;
      return { id: uuidv7(), productLegacy: n(l.producto_id), qty, list, pct, total: Math.max(0, tot), cost };
    });

    // Cobros: los pagos activos en orden, sin pasar del total (el exceso era vuelto o un pago duplicado del sistema anterior).
    const outPays: SaleOut["payments"] = [];
    let paid = 0;
    if (!cancelled) {
      for (const p of (pays.get(n(f.id)) ?? []).sort((a, b) => n(a.id) - n(b.id))) {
        const room = round(T_ - paid);
        const amt = Math.min(n(p.monto), room);
        if (amt <= 0) { droppedPayments++; continue; }
        if (amt < n(p.monto) - 0.005) cappedPayments++;
        paid = round(paid + amt);
        outPays.push({
          id: uuidv7(), method: METHOD[s(p.metodo_pago)] ?? "CASH", amount: amt,
          reference: [s(p.banco), s(p.nro_comprobante)].filter(Boolean).join(" · ") || null, receivedAt: at(p.fecha_pago, s(p.fecha_registro).slice(11, 19) || f.horacobro),
        });
      }
      if (!outPays.length && (n(f.acuenta) >= T_ - 0.005 || n(f.monto) >= T_ - 0.005)) {
        outPays.push({ id: uuidv7(), method: "CASH", amount: T_, reference: "Medio de pago no registrado en el sistema anterior", receivedAt: at(f.fecha, f.horacobro || f.hora) });
        paid = T_; noMethodPaid++;
      }
    }
    const discount = round(outLines.reduce((t, l) => t + Math.max(0, l.qty * l.list - l.total), 0));
    const seller = vendor.get(n(f.usuario_vendedor_id));
    sales.push({
      id: uuidv7(), legacyId: n(f.id), code: `MC-${String(f.id).padStart(6, "0")}`, cancelled, customerLegacy: n(f.cliente_id), createdAt: at(f.fecha, f.hora),
      billingName: s(f.razonsocial) || null, billingTaxId: s(f.ci) && s(f.ci) !== "0" ? s(f.ci) : null, total: T_, discount, paid,
      note: ["Importada de MOYACENTER", f.nrofactura != null ? `N.º ${f.nrofactura}` : null, seller ? `Vendedor: ${seller}` : null, s(f.observacion) || null].filter(Boolean).join(" · "),
      lines: outLines, payments: outPays,
    });
  }

  const active = sales.filter((x) => !x.cancelled);
  const sum = (a: SaleOut[], f: (x: SaleOut) => number) => round(a.reduce((t, x) => t + f(x), 0));
  log(`Ventas a migrar: ${sales.length} (${active.length} confirmadas por Bs ${sum(active, (x) => x.total)}, ${sales.length - active.length} anuladas por Bs ${sum(sales.filter((x) => x.cancelled), (x) => x.total)})`);
  log(`Líneas: ${linesTotal} · cobros: ${sales.reduce((t, x) => t + x.payments.length, 0)} por Bs ${sum(sales, (x) => x.paid)} · descuentos Bs ${sum(active, (x) => x.discount)}`);
  log(`Omitidas: ${skipped.cotizacion} cotizaciones, ${skipped.borrador} borradores, ${skipped.enCero} en cero, ${skipped.sinLineas} sin líneas`);
  log(`Cobros: ${cappedPayments} recortados al total (vuelto), ${droppedPayments} descartados por exceso (duplicados), ${noMethodPaid} pagados sin medio registrado (se cargan como efectivo)`);
  log(`Costo: ${linesTotal - costFromRef - costMissing} del detalle de lotes, ${costFromRef} estimados por el último costo del producto, ${costMissing} sin costo`);
  const unpaid = active.filter((x) => x.paid < x.total - 0.005);
  log(`Confirmadas sin cobro completo: ${unpaid.length} por Bs ${sum(unpaid, (x) => x.total - x.paid)}`);

  // ───────────── Enlazar con NEXUS (lectura) ─────────────
  const owner = createDb(process.env.DIRECT_URL);
  const tenant = await owner.tenant.findUnique({ where: { slug }, select: { id: true } });
  if (!tenant) throw new Error(`No existe la empresa «${slug}».`);
  const base = await withTenant(owner, tenant.id, async (tx) => ({
    products: new Map((await tx.product.findMany({ select: { id: true, code: true } })).map((p) => [p.code, p.id])),
    customers: await tx.customer.findMany({ select: { id: true, name: true, taxId: true }, orderBy: { createdAt: "asc" } }),
    list: await tx.priceList.findFirst({ where: { code: "GENERAL" }, select: { id: true, priceMode: true, scalingMode: true } }),
    branch: await tx.branch.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true, code: true } }),
    warehouse: await tx.warehouse.findFirst({ where: { code: "TIENDA-1" }, select: { id: true, branchId: true } }),
    sales: await tx.sale.count(),
    admin: await tx.membership.findFirst({ where: { status: "ACTIVE", roles: { some: { role: { code: "admin" } } } }, select: { id: true, userId: true } }),
  }));
  if (!base.list || !base.branch || !base.warehouse || !base.admin) throw new Error("Falta la lista GENERAL, la sucursal, el almacén TIENDA-1 o un administrador: migra primero el catálogo.");
  if (base.sales > 0 && apply) throw new Error("La empresa ya tiene ventas: esta migración solo corre sobre una empresa sin ventas.");

  // Clientes: se reconocen por nombre y NIT/CI (con los mismos criterios con que se crearon).
  const custKey = (name: string, tax: string) => `${name.toLowerCase()}|${tax}`;
  const byKey = new Map<string, string[]>();
  for (const c of base.customers) (byKey.get(custKey(c.name, c.taxId ?? "")) ?? byKey.set(custKey(c.name, c.taxId ?? ""), []).get(custKey(c.name, c.taxId ?? ""))!).push(c.id);
  const customerId = new Map<number, string>();
  for (const c of T("cliente").filter((c) => s(c.estado) === "ACTIVO")) {
    const name = s(`${s(c.nombre)} ${s(c.paterno)} ${s(c.materno)}`).slice(0, 120);
    const tax = n(c.nit) > 0 ? String(n(c.nit)) : n(c.ci) > 0 ? String(n(c.ci)) : "";
    const ids = byKey.get(custKey(name, tax)) ?? byKey.get(custKey(name, ""));
    if (ids?.length) customerId.set(n(c.id), ids.length > 1 ? ids.shift()! : ids[0]!);
  }
  const noCustomer = new Set(sales.filter((x) => !customerId.has(x.customerLegacy)).map((x) => x.customerLegacy));
  log(`Clientes enlazados: ${customerId.size}; ventas de clientes no migrados (quedan sin cliente, con su nombre en facturación): ${sales.filter((x) => !customerId.has(x.customerLegacy)).length} de ${noCustomer.size} clientes`);

  // Productos: los ya migrados por su código; los dados de baja que se vendieron se crean inactivos.
  const needed = [...new Set(sales.flatMap((x) => x.lines.map((l) => l.productLegacy)))];
  const missing = needed.filter((id) => !base.products.has(codeOf.get(id) ?? "?"));
  const unmapped = missing.filter((id) => !codeOf.has(id));
  if (unmapped.length) throw new Error(`Productos vendidos sin código planificado: ${unmapped.join(", ")}`);
  log(`Productos vendidos: ${needed.length}; ya existen ${needed.length - missing.length}; se crearán inactivos ${missing.length}`);

  if (warnings.length) { log(`\nAvisos (${warnings.length}):`); warnings.slice(0, 20).forEach((w) => log(" -", w)); }
  if (!apply) { log("\nSimulación terminada: no se escribió nada. Agrega --apply para migrar."); return; }

  // ───────────── Aplicar ─────────────
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error"] });
  try {
    const db = createDb(process.env.DATABASE_URL);
    const ctx = new RequestContext(db, { userId: base.admin.userId, tenantId: tenant.id, membershipId: base.admin.id, sessionId: "00000000-0000-4000-8000-000000000000" }, {});
    if (missing.length) {
      const und = await ctx.run((tx) => tx.unitOfMeasure.findFirst({ where: { code: "UND" }, select: { id: true } }));
      const products = app.get(ProductsService);
      const legacy = new Map(T("producto").map((p) => [n(p.id), p]));
      for (const id of missing) {
        const p = legacy.get(id)!;
        const created = await products.create(ctx, ProductInput.parse({
          code: codeOf.get(id), name: s(p.nombre).slice(0, 160) || codeOf.get(id), kind: "GOODS", baseUnitId: und!.id, trackLots: false, trackExpiry: false,
          description: s(p.codigoproveedor) ? `Código de proveedor: ${s(p.codigoproveedor)}` : undefined,
        }));
        await products.update(ctx, created.id, { status: "INACTIVE" });
        base.products.set(created.code, created.id);
      }
      log(`✔ ${missing.length} productos dados de baja creados como inactivos`);
    }

    const pid = (legacy: number) => base.products.get(codeOf.get(legacy)!)!;
    await withTenant(db, tenant.id, async (tx) => {
      const chunk = <T,>(a: T[], size = 400) => Array.from({ length: Math.ceil(a.length / size) }, (_, i) => a.slice(i * size, (i + 1) * size));
      for (const part of chunk(sales)) {
        await tx.sale.createMany({
          data: part.map((x) => ({
            id: x.id, tenantId: tenant.id, branchId: base.warehouse!.branchId, warehouseId: base.warehouse!.id, code: x.code,
            status: x.cancelled ? ("CANCELLED" as const) : ("CONFIRMED" as const),
            paymentStatus: x.paid >= x.total - 0.005 && !x.cancelled ? ("PAID" as const) : x.paid > 0 ? ("PARTIAL" as const) : ("UNPAID" as const),
            customerId: customerId.get(x.customerLegacy) ?? null, channel: "POS" as const, withTax: false, billingName: x.billingName, billingTaxId: x.billingTaxId,
            currency: "BOB", netTotal: x.total, taxTotal: 0, discountTotal: x.discount, total: x.total, paidTotal: x.paid,
            note: x.note, confirmedAt: x.createdAt, createdAt: x.createdAt, updatedAt: x.createdAt,
            ...(x.cancelled ? { cancelledAt: x.createdAt, cancelReason: "Anulada en el sistema anterior (MOYACENTER)" } : {}),
          })),
        });
      }
      for (const part of chunk(sales.flatMap((x) => x.lines.map((l) => ({ x, l }))))) {
        await tx.saleLine.createMany({
          data: part.map(({ x, l }) => ({
            id: l.id, tenantId: tenant.id, saleId: x.id, productId: pid(l.productLegacy), quantity: l.qty, priceListId: base.list!.id, priceMode: base.list!.priceMode,
            scalingMode: base.list!.scalingMode, listUnitPrice: l.list, discountPct: l.pct, netAmount: l.total, taxAmount: 0, totalAmount: l.total,
            taxes: [], breakdown: { source: "IMPORT_MOYACENTER" }, costTotal: l.cost,
          })),
        });
      }
      for (const part of chunk(sales.flatMap((x) => x.payments.map((p) => ({ x, p }))))) {
        await tx.payment.createMany({
          data: part.map(({ x, p }) => ({
            id: p.id, tenantId: tenant.id, branchId: base.warehouse!.branchId, saleId: x.id, method: p.method, amount: p.amount, reference: p.reference, receivedAt: p.receivedAt,
          })),
        });
      }
      await writeAudit(tx, tenant.id, {
        action: "sales.imported", entityType: "sale", entityId: sales[0]!.id, actorUserId: base.admin!.userId,
        after: { source: "MOYACENTER", sales: sales.length, confirmed: active.length, total: sum(active, (x) => x.total) },
      });
    }, { timeout: 900_000 });
    log(`✔ ${sales.length} ventas importadas`);
  } finally {
    await app.close();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
