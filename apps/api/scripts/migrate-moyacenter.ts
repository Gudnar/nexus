/**
 * Migra los datos de MOYACENTER (volcado MySQL de su sistema anterior) a una empresa de NEXUS:
 * categorías, productos, proveedores, clientes, almacenes, lista de precios (con escalas) y stock inicial por lote/costo.
 * No migra: usuarios ni contraseñas, sesiones, ventas/compras históricas ni caja.
 *
 * Uso (simulación, no escribe nada):  pnpm --filter @erp/api migrate:moyacenter <volcado.sql> <slug-empresa>
 * Aplicar de verdad:                  ... --apply
 * Reanudar solo el stock (si falló):   ... --apply --resume-stock
 * Requiere DIRECT_URL / DATABASE_URL (y las variables habituales de la API). Se niega si la empresa ya tiene productos.
 */
import "reflect-metadata";
import { readFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import {
  AdjustmentRequest, CategoryInput, CustomerInput, ProductInput, SupplierInput, WarehouseInput,
} from "@erp/contracts";
import { createDb, withTenant } from "@erp/db";
import { AppModule } from "../src/app.module";
import { MastersService } from "../src/catalog/masters.service";
import { ProductsService } from "../src/catalog/products.service";
import { RequestContext } from "../src/common/request-context";
import { InventoryService } from "../src/inventory/inventory.service";
import { PricingService } from "../src/pricing/pricing.service";
import { PurchasingService } from "../src/purchasing/purchasing.service";
import { CustomersService } from "../src/sales/customers.service";

type Row = Record<string, string | number | null>;

// ───────────── Lector del volcado de phpMyAdmin/MySQL ─────────────
function readTables(file: string, want: string[]): Record<string, Row[]> {
  const src = readFileSync(file, "utf8");
  const out: Record<string, Row[]> = {};
  const re = /^INSERT INTO `([^`]+)` \(([^)]*)\) VALUES\s*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const table = m[1]!;
    if (!want.includes(table)) continue;
    const names = m[2]!.split(",").map((c) => c.trim().replace(/`/g, ""));
    let i = re.lastIndex;
    const rows = (out[table] ??= []);
    for (;;) {
      while (src[i] === "\n" || src[i] === "\r" || src[i] === ",") i++;
      if (src[i] === ";") { i++; break; }
      if (src[i] !== "(") throw new Error(`Formato inesperado en ${table}: ${src.slice(i, i + 40)}`);
      i++;
      const vals: (string | number | null)[] = [];
      for (;;) {
        while (src[i] === " ") i++;
        let v: string | number | null;
        if (src[i] === "'") {
          i++;
          let s = "";
          for (;;) {
            const c = src[i++]!;
            if (c === "\\") { const n = src[i++]!; s += n === "n" ? "\n" : n === "r" ? "\r" : n === "t" ? "\t" : n === "0" ? "\0" : n; }
            else if (c === "'") { if (src[i] === "'") { s += "'"; i++; } else break; }
            else s += c;
          }
          v = s;
        } else {
          let j = i;
          while (src[j] !== "," && src[j] !== ")") j++;
          const t = src.slice(i, j).trim();
          i = j;
          v = t === "NULL" ? null : Number.isNaN(Number(t)) ? t : Number(t);
        }
        vals.push(v);
        if (src[i] === ",") { i++; continue; }
        if (src[i] === ")") { i++; break; }
      }
      rows.push(Object.fromEntries(names.map((n, k) => [n, vals[k] ?? null])));
    }
    re.lastIndex = i;
  }
  return out;
}

const s = (v: unknown) => (v == null ? "" : String(v)).replace(/\s+/g, " ").trim();
const n = (v: unknown) => Number(v ?? 0) || 0;
/** Código válido de NEXUS (mayúsculas, hasta 30 caracteres: letras, números, punto, guion o guion bajo). */
function toCode(raw: string): string {
  return s(raw).toUpperCase().replace(/[^A-Z0-9._-]+/g, "-").replace(/^[^A-Z0-9]+/, "").slice(0, 30);
}
const uniqueCode = (base: string, used: Set<string>) => {
  let c = base, i = 2;
  while (used.has(c)) c = `${base.slice(0, 27)}-${i++}`;
  used.add(c);
  return c;
};

async function main() {
  const [file, slug, ...flags] = process.argv.slice(2);
  if (!file || !slug) throw new Error("Uso: migrate-moyacenter <volcado.sql> <slug-empresa> [--apply]");
  const apply = flags.includes("--apply");
  const resume = flags.includes("--resume-stock");
  const log = (...a: unknown[]) => console.log(...a);
  const warnings: string[] = [];

  const d = readTables(file, ["categoria", "subcategoria", "proveedor", "cliente", "almacen", "producto", "almacenproducto", "lote", "precioescalonado"]);
  const T = (k: string) => d[k] ?? [];

  // ───────────── 1. Categorías (categoría → subcategoría), unificando nombres repetidos ─────────────
  const usedCat = new Set<string>();
  const products = T("producto");
  const apRows = T("almacenproducto");
  const stockProducts = new Set(apRows.filter((a) => n(a.stock_actual) > 0).map((a) => n(a.producto_id)));
  const imported = products.filter((p) => s(p.estado) === "ACTIVO" || stockProducts.has(n(p.id)));
  const usedSub = new Set(imported.map((p) => n(p.subcategoria_id)));

  const subById = new Map(T("subcategoria").map((r) => [n(r.id), r]));
  const catById = new Map(T("categoria").map((r) => [n(r.id), r]));
  const catKeyByName = new Map<string, { code: string; name: string; legacy: number[] }>();
  for (const c of T("categoria")) {
    const name = s(c.nombre);
    const needed = [...usedSub].some((id) => n(subById.get(id)?.categoria_id) === n(c.id));
    if (!name || (s(c.estado) !== "ACTIVO" && !needed)) continue;
    const key = name.toUpperCase();
    const e = catKeyByName.get(key);
    if (e) e.legacy.push(n(c.id));
    else catKeyByName.set(key, { code: uniqueCode(toCode(name) || `CAT${c.id}`, usedCat), name: name.slice(0, 80), legacy: [n(c.id)] });
  }
  const catOfLegacy = new Map<number, string>(); // id legado → código de categoría raíz
  for (const e of catKeyByName.values()) for (const id of e.legacy) catOfLegacy.set(id, e.code);

  const subs: { legacyId: number; parent: string; code: string; name: string; active: boolean }[] = [];
  const subSeen = new Map<string, string>(); // padre|nombre → código
  const subCodeOfLegacy = new Map<number, string>();
  for (const r of T("subcategoria")) {
    const parent = catOfLegacy.get(n(r.categoria_id));
    const name = s(r.nombre);
    if (!parent || !name || (s(r.estado) !== "ACTIVO" && !usedSub.has(n(r.id)))) continue;
    const key = `${parent}|${name.toUpperCase()}`;
    const known = subSeen.get(key);
    if (known) { subCodeOfLegacy.set(n(r.id), known); continue; }
    const code = uniqueCode(toCode(name) || `SUB${r.id}`, usedCat);
    subSeen.set(key, code);
    subCodeOfLegacy.set(n(r.id), code);
    subs.push({ legacyId: n(r.id), parent, code, name: name.slice(0, 80), active: s(r.estado) === "ACTIVO" });
  }
  log(`Categorías: ${catKeyByName.size} principales + ${subs.length} subcategorías`);

  // ───────────── 2. Almacenes ─────────────
  const warehouses = T("almacen").map((a) => ({ legacyId: n(a.id), code: toCode(s(a.nombre)) || `ALM${a.id}`, name: s(a.nombre).slice(0, 80) }));
  log(`Almacenes: ${warehouses.map((w) => `${w.name} (${w.code})`).join(", ")}`);

  // ───────────── 3. Productos ─────────────
  const usedProd = new Set<string>();
  const prodInputs: { legacyId: number; code: string; subId: number; deleted: boolean; input: ProductInput }[] = [];
  let dupCodes = 0;
  for (const p of imported) {
    let code = toCode(s(p.codigo));
    if (!code) { warnings.push(`Producto ${p.id} «${s(p.nombre)}» sin código válido: se genera uno automático.`); code = `MC-${p.id}`; }
    if (usedProd.has(code)) dupCodes++;
    const finalCode = uniqueCode(code, usedProd);
    const desc = s(p.codigoproveedor) ? `Código de proveedor: ${s(p.codigoproveedor)}` : undefined;
    const parsed = ProductInput.safeParse({
      code: finalCode, name: s(p.nombre).slice(0, 160) || finalCode, description: desc, kind: "GOODS",
      baseUnitId: "00000000-0000-4000-8000-000000000000", // se completa al aplicar
      trackLots: false, trackExpiry: false,
    });
    if (!parsed.success) { warnings.push(`Producto ${p.id} (${code}) no válido: ${parsed.error.issues[0]?.message}`); continue; }
    prodInputs.push({ legacyId: n(p.id), code: finalCode, subId: n(p.subcategoria_id), deleted: s(p.estado) !== "ACTIVO", input: parsed.data });
  }
  log(`Productos: ${prodInputs.length} (${prodInputs.filter((p) => p.deleted).length} inactivos con stock); códigos repetidos renombrados: ${dupCodes}`);

  // ───────────── 4. Proveedores y clientes ─────────────
  const usedSup = new Set<string>();
  const suppliers = T("proveedor").filter((r) => s(r.estado) === "ACTIVO" && s(r.nombre).length >= 2).map((r) => {
    const nit = s(r.nit);
    const email = s(r.email);
    return SupplierInput.parse({
      code: uniqueCode(`PROV-${String(r.id).padStart(3, "0")}`, usedSup), name: s(r.nombre).slice(0, 120),
      taxId: nit && nit !== "0" ? nit.slice(0, 30) : undefined, contactName: s(r.contacto).slice(0, 80) || undefined,
      contactRole: s(r.cargo).slice(0, 80) || undefined, email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : undefined,
      phone: s(r.telefono) && s(r.telefono) !== "0" ? s(r.telefono).slice(0, 30) : undefined, address: s(r.direccion).slice(0, 200) || undefined,
    });
  });
  const usedCus = new Set<string>();
  const customers = T("cliente").filter((r) => s(r.estado) === "ACTIVO").flatMap((r) => {
    const name = s(`${s(r.nombre)} ${s(r.paterno)} ${s(r.materno)}`);
    if (name.length < 2) { warnings.push(`Cliente ${r.id} sin nombre: omitido.`); return []; }
    const email = s(r.email);
    const rawCode = toCode(s(r.codigo));
    return [CustomerInput.parse({
      code: rawCode && rawCode !== "0" && !usedCus.has(rawCode) ? (usedCus.add(rawCode), rawCode) : undefined,
      name: name.slice(0, 120), taxId: n(r.nit) > 0 ? String(n(r.nit)) : n(r.ci) > 0 ? String(n(r.ci)) : undefined,
      email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : undefined,
      phone: s(r.telefono) && s(r.telefono) !== "0" ? s(r.telefono).slice(0, 30) : undefined,
    })];
  });
  log(`Proveedores: ${suppliers.length} · Clientes: ${customers.length}`);

  // ───────────── 5. Precios (escalas vigentes del lote más reciente de cada producto) ─────────────
  const pe = T("precioescalonado").filter((x) => n(x.activo) === 1);
  const peByProd = new Map<number, Row[]>();
  for (const x of pe) (peByProd.get(n(x.producto_id)) ?? peByProd.set(n(x.producto_id), []).get(n(x.producto_id))!).push(x);
  const lotsAll = T("lote");
  const apById = new Map(apRows.map((a) => [n(a.id), a]));
  const lastSaleByProd = new Map<number, number>();
  for (const l of [...lotsAll].sort((a, b) => n(a.id) - n(b.id))) {
    const a = apById.get(n(l.almacenproducto_id));
    if (a && n(l.ventacf) > 0) lastSaleByProd.set(n(a.producto_id), n(l.ventacf));
  }
  const prices = new Map<number, { minQuantity: number; unitPrice: number }[]>();
  let flatPrices = 0, noPrice = 0, raisedFirst = 0;
  for (const p of prodInputs) {
    const rows = peByProd.get(p.legacyId) ?? [];
    let tiers: { minQuantity: number; unitPrice: number }[] = [];
    if (rows.length) {
      const lot = Math.max(...rows.map((r) => n(r.lote_id)));
      const byMin = new Map<number, number>();
      for (const r of rows.filter((r) => n(r.lote_id) === lot).sort((a, b) => n(a.cantidad_min) - n(b.cantidad_min))) {
        if (n(r.cantidad_min) > 0 && n(r.precio) >= 0) byMin.set(n(r.cantidad_min), n(r.precio));
      }
      tiers = [...byMin].map(([minQuantity, unitPrice]) => ({ minQuantity, unitPrice }));
    }
    if (!tiers.length && lastSaleByProd.has(p.legacyId)) { tiers = [{ minQuantity: 1, unitPrice: lastSaleByProd.get(p.legacyId)! }]; flatPrices++; }
    if (!tiers.length) { noPrice++; continue; }
    if (tiers[0]!.minQuantity > 1) { tiers[0] = { ...tiers[0]!, minQuantity: 1 }; raisedFirst++; }
    prices.set(p.legacyId, tiers);
  }
  log(`Precios: ${prices.size} productos con precio (${flatPrices} tomados del último precio de venta, ${raisedFirst} con primera escala ajustada a 1); sin precio: ${noPrice}`);

  // ───────────── 6. Stock inicial: una línea por lote legado, con su costo ─────────────
  const prodIds = new Set(prodInputs.map((p) => p.legacyId));
  const stock: { warehouse: number; product: number; quantity: number; unitCost: number }[] = [];
  let zeroCost = 0;
  for (const l of [...lotsAll].sort((a, b) => n(a.id) - n(b.id))) {
    const qty = n(l.cantidad);
    const a = apById.get(n(l.almacenproducto_id));
    if (qty <= 0 || !a || !prodIds.has(n(a.producto_id))) continue;
    const cost = n(l.unitario) > 0 ? n(l.unitario) : n(l.preciounidad) > 0 ? n(l.preciounidad) : 0;
    if (cost === 0) { zeroCost++; warnings.push(`Lote ${l.id} (producto ${a.producto_id}, ${qty} u.) sin costo: se carga con costo 0.`); }
    stock.push({ warehouse: n(a.almacen_id), product: n(a.producto_id), quantity: qty, unitCost: cost });
  }
  const units = stock.reduce((t, x) => t + x.quantity, 0);
  const value = stock.reduce((t, x) => t + x.quantity * x.unitCost, 0);
  log(`Stock inicial: ${stock.length} lotes, ${units} unidades, valor a costo Bs ${value.toFixed(2)} (${zeroCost} lotes sin costo)`);
  const legacyUnits = apRows.reduce((t, a) => t + (prodIds.has(n(a.producto_id)) ? n(a.stock_actual) : 0), 0);
  if (Math.abs(legacyUnits - units) > 0.001) warnings.push(`El stock por almacén del origen (${legacyUnits}) no coincide con la suma de lotes (${units}).`);

  if (warnings.length) {
    log(`\nAvisos (${warnings.length}):`);
    warnings.slice(0, 25).forEach((w) => log(" -", w));
    if (warnings.length > 25) log(` … y ${warnings.length - 25} más`);
  }
  if (!apply) { log("\nSimulación terminada: no se escribió nada. Agrega --apply para migrar."); return; }

  // ───────────── Aplicar ─────────────
  const owner = createDb(process.env.DIRECT_URL);
  const tenant = await owner.tenant.findUnique({ where: { slug }, select: { id: true } });
  if (!tenant) throw new Error(`No existe la empresa «${slug}».`);
  const { products: existingProducts, adminM } = await withTenant(owner, tenant.id, async (tx) => ({
    products: await tx.product.count(),
    adminM: await tx.membership.findFirst({
      where: { status: "ACTIVE", roles: { some: { role: { code: "admin" } } } }, select: { id: true, userId: true },
    }),
  }));
  if (existingProducts > 0 && !resume) throw new Error("La empresa ya tiene productos: la migración solo corre sobre una empresa sin catálogo.");
  if (!adminM) throw new Error("La empresa no tiene un administrador activo.");

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error"] });
  try {
    const ctx = new RequestContext(createDb(process.env.DATABASE_URL), { userId: adminM.userId, tenantId: tenant.id, membershipId: adminM.id, sessionId: "00000000-0000-4000-8000-000000000000" }, {});
    const masters = app.get(MastersService), productsSvc = app.get(ProductsService), inv = app.get(InventoryService);
    const pricing = app.get(PricingService), purchasing = app.get(PurchasingService), customersSvc = app.get(CustomersService);

    const branch = await ctx.run((tx) => tx.branch.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true, code: true } }));
    if (!branch) throw new Error("La empresa no tiene sucursales.");
    const und = (await masters.listUnits(ctx)).find((u) => u.code === "UND");
    if (!und) throw new Error("La empresa no tiene la unidad UND.");

    const prodId = new Map<number, string>();
    const whId = new Map<number, string>();
    const skip = new Map<number, number>();
    if (!resume) {
    const catId = new Map<string, string>();
    for (const e of catKeyByName.values()) catId.set(e.code, (await masters.createCategory(ctx, CategoryInput.parse({ code: e.code, name: e.name }))).id);
    for (const sc of subs) {
      const row = await masters.createCategory(ctx, CategoryInput.parse({ code: sc.code, name: sc.name, parentId: catId.get(sc.parent) }));
      catId.set(sc.code, row.id);
    }
    log(`✔ ${catId.size} categorías`);

    for (const w of warehouses) whId.set(w.legacyId, (await inv.createWarehouse(ctx, WarehouseInput.parse({ branchId: branch.id, code: w.code, name: w.name }))).id);
    log(`✔ ${whId.size} almacenes en la sucursal ${branch.code}`);

    let done = 0;
    for (const p of prodInputs) {
      const cat = subCodeOfLegacy.get(p.subId);
      const created = await productsSvc.create(ctx, { ...p.input, baseUnitId: und.id, categoryId: cat ? catId.get(cat) ?? null : null });
      prodId.set(p.legacyId, created.id);
      if (++done % 200 === 0) log(`  … ${done}/${prodInputs.length} productos`);
    }
    log(`✔ ${prodId.size} productos`);

    for (const sp of suppliers) await purchasing.createSupplier(ctx, sp);
    log(`✔ ${suppliers.length} proveedores`);
    let noTax = 0;
    for (const c of customers) {
      try { await customersSvc.create(ctx, c); }
      catch (e) {
        if ((e as { response?: { code?: string } }).response?.code === "DUPLICATE_CUSTOMER") {
          await customersSvc.create(ctx, { ...c, code: undefined, taxId: undefined }); noTax++;
          warnings.push(`Cliente «${c.name}»: NIT/código repetido, se creó sin NIT.`);
        } else throw e;
      }
    }
    log(`✔ ${customers.length} clientes (${noTax} sin NIT por repetido)`);

    } else {
      // Reanudar: se recuperan los ids ya creados por su código.
      const byCode = await ctx.run(async (tx) => ({
        p: new Map((await tx.product.findMany({ select: { id: true, code: true } })).map((x) => [x.code, x.id])),
        w: new Map((await tx.warehouse.findMany({ select: { id: true, code: true } })).map((x) => [x.code, x.id])),
      }));
      for (const p of prodInputs) { const id = byCode.p.get(p.code); if (!id) throw new Error(`Falta el producto ${p.code}: no se puede reanudar.`); prodId.set(p.legacyId, id); }
      for (const w of warehouses) { const id = byCode.w.get(w.code); if (!id) throw new Error(`Falta el almacén ${w.code}.`); whId.set(w.legacyId, id); }
      // Líneas ya cargadas por almacén (de una corrida interrumpida): se omiten las mismas, comprobando que coincidan las cantidades.
      const loaded = await ctx.run((tx) => tx.stockAdjustmentLine.findMany({ select: { quantity: true, adjustment: { select: { warehouseId: true, code: true } } }, orderBy: [{ adjustment: { code: "asc" } }, { id: "asc" }] }));
      for (const w of warehouses) {
        const mine = loaded.filter((l) => l.adjustment.warehouseId === whId.get(w.legacyId));
        if (!mine.length) continue;
        const expected = stock.filter((x) => x.warehouse === w.legacyId).slice(0, mine.length).reduce((t, x) => t + x.quantity, 0);
        const got = mine.reduce((t, l) => t + l.quantity.toNumber(), 0);
        if (Math.abs(expected - got) > 0.001) throw new Error(`El stock ya cargado en ${w.name} (${got}) no coincide con el esperado (${expected}): no se reanuda.`);
        skip.set(w.legacyId, mine.length);
        log(`  · ${w.name}: ya tenía ${mine.length} líneas cargadas, se omiten`);
      }
      log(`↻ Reanudando: ${prodId.size} productos y ${whId.size} almacenes ya existen`);
    }
    // Lista de precios: idempotente (si ya existe se reutiliza y solo se escriben los precios que faltan). Lotes chicos: una
    // transacción no puede pasar de 15 s y en servidores lentos 200 productos con sus escalas no caben.
    const listRow = await ctx.run((tx) => tx.priceList.findFirst({ where: { code: "GENERAL" }, select: { id: true } }));
    const listId = listRow?.id ?? (await pricing.create(ctx, { code: "GENERAL", name: "Lista general", priceMode: "WITH_TAX", currency: "BOB", scope: "TENANT", scalingMode: "TIER_THRESHOLD", priority: 0, roundingDecimals: 2 } as never)).id;
    const items = [...prices].map(([legacy, tiers]) => ({ productId: prodId.get(legacy)!, tiers }));
    let priced = 0;
    for (let i = 0; i < items.length; i += 25) {
      priced += (await pricing.bulkSetPrices(ctx, listId, { items: items.slice(i, i + 25) })).updated;
      if ((i / 25) % 10 === 9) log(`  … precios ${Math.min(i + 25, items.length)}/${items.length}`);
    }
    log(`✔ Lista «Lista general»: ${items.length} productos con precio (${priced} escritos ahora)`);

    // Los productos dados de baja en el sistema anterior pero con stock se activan solo mientras se carga su saldo.
    const toDeactivate = prodInputs.filter((p) => p.deleted).map((p) => prodId.get(p.legacyId)!);
    for (const id of toDeactivate) await productsSvc.update(ctx, id, { status: "ACTIVE" });

    let adjustments = 0;
    for (const w of warehouses) {
      const lines = stock.filter((x) => x.warehouse === w.legacyId).slice(skip.get(w.legacyId) ?? 0).map((x) => ({ productId: prodId.get(x.product)!, quantity: x.quantity, unitCost: x.unitCost }));
      for (let i = 0; i < lines.length; i += 20) {
        await inv.createAdjustment(ctx, AdjustmentRequest.parse({
          warehouseId: whId.get(w.legacyId), reason: "Saldo inicial migrado", note: `Migración de MOYACENTER (${w.name})`, lines: lines.slice(i, i + 20),
        }));
        adjustments++;
      }
      log(`  · ${w.name}: ${lines.length} lotes cargados`);
    }
    for (const id of toDeactivate) await productsSvc.update(ctx, id, { status: "INACTIVE" });
    log(`✔ Stock inicial en ${adjustments} ajustes (${toDeactivate.length} productos de baja vuelven a inactivos)`);
    if (warnings.length) log(`\nAvisos finales: ${warnings.length}`);
  } finally {
    await app.close();
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
