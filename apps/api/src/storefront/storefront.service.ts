import { HttpException, HttpStatus, Inject, Injectable } from "@nestjs/common";
import {
  StorefrontSettings, type StoreAssetUpload, type StoreCatalogQuery, type StoreInfo, type StoreOrderInput, type StoreOrderResult, type StoreProduct, type WebOrderStatus, type WebOrderView,
} from "@erp/contracts";
import { Prisma, nextSequenceNumber, uuidv7, withTenant, writeAudit, type Tx } from "@erp/db";
import { badRequest, conflict, notFound } from "../admin/actor";
import { MAX_UPLOAD_BYTES, saveFile, sniffImage } from "../media/media.store";
import type { RequestContext } from "../common/request-context";
import { DB, type Db } from "../db";
import { thumbOf } from "../integrations/cloudinary.client";
import { NoTierError, priceQuantity } from "../pricing/tiers";
import { NotificationsService } from "../approvals/notifications.service";
import { AppConfig } from "../config";
import { MailService } from "../mail/mail.service";
import { SalesService } from "../sales/sales.service";
import { RateLimiter } from "../security/rate-limiter";

const KEY = "storefront";
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);
const DEFAULTS: StorefrontSettings = {
  enabled: false, title: "Tienda", tagline: "", whatsapp: "00000000", priceListId: null, warehouseIds: [], showStock: false, onlyInStock: true, pickupAddress: "", deliveryNote: "",
  logoUrl: null, brandColor: "#2563eb", bannerTitle: "", bannerText: "", bannerBadge: "", bannerImageUrl: null, notifyEmail: "",
};

interface Resolved { tenantId: string; company: string; settings: StorefrontSettings }

/** Tienda pública de cada empresa: catálogo, categorías y pedidos (público), y ajustes y atención de pedidos (personal). */
@Injectable()
export class StorefrontService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
    @Inject(SalesService) private readonly sales: SalesService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AppConfig) private readonly config: AppConfig,
  ) {}

  // ───────────── Ajustes (personal) ─────────────

  async getSettings(ctx: RequestContext): Promise<StorefrontSettings> {
    return ctx.run((tx) => this.readSettings(tx));
  }

  async setSettings(ctx: RequestContext, input: StorefrontSettings): Promise<StorefrontSettings> {
    for (const u of [input.logoUrl, input.bannerImageUrl]) {
      if (u && !u.startsWith(`/media/${ctx.auth.tenantId}/`)) throw badRequest("IMAGE_INVALID", "La imagen no pertenece a tu empresa.");
    }
    return ctx.run(async (tx) => {
      if (input.priceListId && !(await tx.priceList.findFirst({ where: { id: input.priceListId, status: "ACTIVE" }, select: { id: true } }))) throw notFound("Lista de precios");
      if (input.warehouseIds.length) {
        const n = await tx.warehouse.count({ where: { id: { in: input.warehouseIds } } });
        if (n !== new Set(input.warehouseIds).size) throw notFound("Almacén");
      }
      await tx.tenantSetting.upsert({
        where: { tenantId_key: { tenantId: ctx.auth.tenantId, key: KEY } },
        create: { tenantId: ctx.auth.tenantId, key: KEY, value: input as unknown as Prisma.InputJsonValue }, update: { value: input as unknown as Prisma.InputJsonValue },
      });
      await writeAudit(tx, ctx.auth.tenantId, { action: "storefront.settings_changed", entityType: "tenant_setting", entityId: KEY, actorUserId: ctx.auth.userId, after: { enabled: input.enabled, title: input.title } });
      return input;
    });
  }

  /** Guarda el logo o la imagen del banner en el servidor y devuelve su ruta pública. */
  async uploadAsset(ctx: RequestContext, input: StoreAssetUpload): Promise<{ url: string }> {
    const data = Buffer.from(input.contentBase64, "base64");
    if (data.length === 0) throw badRequest("IMAGE_INVALID", "El archivo está vacío.");
    if (data.length > MAX_UPLOAD_BYTES) throw badRequest("IMAGE_TOO_BIG", "La imagen supera los 5 MB.");
    const kind = sniffImage(data);
    if (!kind) throw badRequest("IMAGE_INVALID", "El archivo no es una imagen JPG, PNG, WebP o GIF.");
    const file = `${uuidv7()}.${kind.ext}`;
    await saveFile(ctx.auth.tenantId, file, data);
    await ctx.run((tx) => writeAudit(tx, ctx.auth.tenantId, { action: "storefront.asset_uploaded", entityType: "tenant_setting", entityId: KEY, actorUserId: ctx.auth.userId, after: { kind: input.kind, bytes: data.length } }));
    return { url: `/media/${ctx.auth.tenantId}/${file}` };
  }

  private async readSettings(tx: Tx): Promise<StorefrontSettings> {
    const s = await tx.tenantSetting.findFirst({ where: { key: KEY } });
    const parsed = StorefrontSettings.safeParse(s?.value);
    return parsed.success ? parsed.data : DEFAULTS;
  }

  // ───────────── Público ─────────────

  private async resolve(slug: string): Promise<Resolved> {
    const t = await this.db.tenant.findUnique({ where: { slug }, select: { id: true, legalName: true, status: true } });
    if (!t || !["ACTIVE", "TRIAL"].includes(t.status)) throw notFound("Tienda");
    const settings = await withTenant(this.db, t.id, (tx) => this.readSettings(tx));
    if (!settings.enabled) throw notFound("Tienda");
    return { tenantId: t.id, company: t.legalName, settings };
  }

  /** Lista de precios de la tienda y almacenes que cuentan para el stock. */
  private async scope(tx: Tx, s: StorefrontSettings) {
    const list = await tx.priceList.findFirst({
      where: s.priceListId ? { id: s.priceListId } : { status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, currency: true, scalingMode: true },
    });
    if (!list) throw conflict("NO_PRICE_LIST", "La tienda no tiene una lista de precios.");
    const warehouses = s.warehouseIds.length ? s.warehouseIds : (await tx.warehouse.findMany({ where: { status: "ACTIVE", kind: "STORAGE" }, select: { id: true } })).map((w) => w.id);
    return { list, warehouses };
  }

  private visible(listId: string, warehouses: string[], onlyInStock: boolean): Prisma.ProductWhereInput {
    return {
      status: "ACTIVE",
      prices: { some: { priceListId: listId, status: "ACTIVE" } },
      ...(onlyInStock ? { OR: [{ kind: "SERVICE" }, { balances: { some: { warehouseId: { in: warehouses }, physicalQty: { gt: 0 } } } }] } : {}),
    };
  }

  async info(slug: string): Promise<StoreInfo> {
    const r = await this.resolve(slug);
    return withTenant(this.db, r.tenantId, async (tx) => {
      const { list, warehouses } = await this.scope(tx, r.settings);
      const where = this.visible(list.id, warehouses, r.settings.onlyInStock);
      const cats = await tx.category.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, parentId: true }, orderBy: { name: "asc" } });
      const counts = await tx.product.groupBy({ by: ["categoryId"], where, _count: { _all: true } });
      const own = new Map(counts.map((c) => [c.categoryId, c._count._all]));
      const total = new Map<string, number>();
      for (const c of cats) total.set(c.id, own.get(c.id) ?? 0);
      for (const c of cats) if (c.parentId) total.set(c.parentId, (total.get(c.parentId) ?? 0) + (own.get(c.id) ?? 0));
      return {
        title: r.settings.title, tagline: r.settings.tagline, whatsapp: r.settings.whatsapp, currency: list.currency, pickupAddress: r.settings.pickupAddress,
        deliveryNote: r.settings.deliveryNote, showStock: r.settings.showStock, company: r.company,
        logoUrl: r.settings.logoUrl, brandColor: r.settings.brandColor, bannerTitle: r.settings.bannerTitle, bannerText: r.settings.bannerText,
        bannerBadge: r.settings.bannerBadge, bannerImageUrl: r.settings.bannerImageUrl,
        branches: await tx.branch.findMany({ where: { status: "ACTIVE" }, orderBy: [{ isMain: "desc" }, { name: "asc" }], select: { id: true, name: true, address: true } }),
        categories: cats.map((c) => ({ id: c.id, name: c.name, parentId: c.parentId, products: total.get(c.id) ?? 0 })).filter((c) => c.products > 0),
      };
    });
  }

  async catalog(slug: string, q: StoreCatalogQuery): Promise<{ items: StoreProduct[]; nextCursor: string | null }> {
    const r = await this.resolve(slug);
    return withTenant(this.db, r.tenantId, async (tx) => {
      const { list, warehouses } = await this.scope(tx, r.settings);
      let categoryIds: string[] | undefined;
      if (q.categoryId) {
        const kids = await tx.category.findMany({ where: { parentId: q.categoryId, status: "ACTIVE" }, select: { id: true } });
        categoryIds = [q.categoryId, ...kids.map((k) => k.id)];
      }
      const rows = await tx.product.findMany({
        where: {
          ...this.visible(list.id, warehouses, r.settings.onlyInStock),
          ...(categoryIds ? { categoryId: { in: categoryIds } } : {}),
          ...(q.q ? { AND: [{ OR: [{ name: { contains: q.q, mode: "insensitive" } }, { code: { contains: q.q, mode: "insensitive" } }] }] } : {}),
          ...(q.cursor ? { code: { gt: q.cursor } } : {}),
        },
        orderBy: { code: "asc" }, take: q.limit + 1,
        select: {
          id: true, code: true, name: true, description: true, kind: true, category: { select: { id: true, name: true } }, baseUnit: { select: { code: true, decimals: true } },
          images: { where: { isPrimary: true }, select: { url: true }, take: 1 },
          prices: { where: { priceListId: list.id, status: "ACTIVE" }, select: { tiers: { orderBy: { minQuantity: "asc" }, select: { minQuantity: true, unitPrice: true } } }, take: 1 },
        },
      });
      const page = rows.slice(0, q.limit);
      const stock = await tx.stockBalance.groupBy({ by: ["productId"], where: { productId: { in: page.map((p) => p.id) }, warehouseId: { in: warehouses } }, _sum: { physicalQty: true, reservedQty: true } });
      const avail = new Map(stock.map((s) => [s.productId, D(s._sum.physicalQty ?? 0).sub(D(s._sum.reservedQty ?? 0))]));
      const items = page.map((p): StoreProduct => {
        const a = avail.get(p.id) ?? D(0);
        const inStock = p.kind === "SERVICE" || a.gt(0);
        const url = p.images[0]?.url ?? null;
        return {
          id: p.id, code: p.code, name: p.name, description: p.description, category: p.category, unit: p.baseUnit.code, decimals: p.baseUnit.decimals,
          imageUrl: url, thumbUrl: url ? thumbOf(url) : null,
          tiers: (p.prices[0]?.tiers ?? []).map((t) => ({ minQuantity: t.minQuantity.toString(), unitPrice: t.unitPrice.toString() })),
          available: r.settings.showStock && p.kind !== "SERVICE" ? Prisma.Decimal.max(a, 0).toString() : null, inStock,
        };
      });
      return { items, nextCursor: rows.length > q.limit ? page[page.length - 1]!.code : null };
    });
  }

  async placeOrder(slug: string, input: StoreOrderInput, ip: string | null): Promise<StoreOrderResult> {
    const r = await this.resolve(slug);
    const pending: { code: string; customer: string; phone: string; total: string; delivery: string; lines: string[] }[] = [];
    const result = await this.createOrder(r, input, ip, pending);
    // Correo opcional: se envía fuera de la transacción y un fallo del correo nunca tumba el pedido.
    const order = pending[0];
    if (order && r.settings.notifyEmail) {
      const url = `${this.config.appPublicUrl.replace(/\/$/, "")}/ecommerce`;
      void this.mail.sendWebOrder(r.settings.notifyEmail, r.settings.title, order.code, [
        `Cliente: ${order.customer} (${order.phone})`, order.delivery, ...order.lines, `Total: Bs ${order.total}`,
      ], url).catch(() => undefined);
    }
    return result;
  }

  private async createOrder(r: Resolved, input: StoreOrderInput, ip: string | null, pending: { code: string; customer: string; phone: string; total: string; delivery: string; lines: string[] }[]): Promise<StoreOrderResult> {
    // Freno básico contra abuso: por dirección IP y por teléfono.
    this.limiter.consume(`store-order:ip:${ip ?? "?"}`, 10, 3_600_000);
    this.limiter.consume(`store-order:tel:${r.tenantId}:${input.phone.replace(/\D/g, "")}`, 6, 3_600_000);

    return withTenant(this.db, r.tenantId, async (tx) => {
      const { list, warehouses } = await this.scope(tx, r.settings);
      const ids = [...new Set(input.lines.map((l) => l.productId))];
      if (ids.length !== input.lines.length) throw badRequest("DUPLICATE_PRODUCT", "Un producto aparece dos veces en el pedido.");
      const products = await tx.product.findMany({
        where: { id: { in: ids }, ...this.visible(list.id, warehouses, false) },
        select: {
          id: true, code: true, name: true, kind: true, baseUnit: { select: { decimals: true } },
          prices: { where: { priceListId: list.id, status: "ACTIVE" }, select: { tiers: { select: { minQuantity: true, maxQuantity: true, unitPrice: true } } }, take: 1 },
        },
      });
      const byId = new Map(products.map((p) => [p.id, p]));
      const stock = await tx.stockBalance.groupBy({ by: ["productId"], where: { productId: { in: ids }, warehouseId: { in: warehouses } }, _sum: { physicalQty: true, reservedQty: true } });
      const avail = new Map(stock.map((s) => [s.productId, D(s._sum.physicalQty ?? 0).sub(D(s._sum.reservedQty ?? 0))]));

      const problems: string[] = [];
      let total = D(0);
      const lines = input.lines.flatMap((l) => {
        const p = byId.get(l.productId);
        if (!p) { problems.push("Un producto ya no está disponible."); return []; }
        const qty = D(l.quantity);
        if (qty.decimalPlaces() > p.baseUnit.decimals) { problems.push(`${p.name}: la cantidad debe ser ${p.baseUnit.decimals === 0 ? "entera" : `con hasta ${p.baseUnit.decimals} decimales`}.`); return []; }
        if (p.kind !== "SERVICE" && (r.settings.onlyInStock || r.settings.showStock) && qty.gt(avail.get(p.id) ?? 0)) {
          problems.push(`${p.name}: solo hay ${Prisma.Decimal.max(avail.get(p.id) ?? 0, 0).toString()} disponible.`); return [];
        }
        let amount: Prisma.Decimal;
        try { amount = priceQuantity(p.prices[0]!.tiers, qty, list.scalingMode).total; }
        catch (e) { problems.push(e instanceof NoTierError ? `${p.name}: ${e.message}` : `${p.name}: sin precio.`); return []; }
        const line = amount.toDecimalPlaces(2);
        total = total.add(line);
        return [{ productId: p.id, code: p.code, name: p.name, quantity: qty.toString(), unitPrice: line.div(qty).toDecimalPlaces(4).toString(), total: line.toString() }];
      });
      if (problems.length) throw new HttpException({ code: "ORDER_INVALID", message: "Revisa tu pedido.", errors: problems }, HttpStatus.CONFLICT);

      if (!(await tx.sequence.findFirst({ where: { documentType: "WEB_ORDER", branchId: null }, select: { id: true } }))) {
        await tx.sequence.create({ data: { id: uuidv7(), tenantId: r.tenantId, branchId: null, documentType: "WEB_ORDER", prefix: "WEB-", padding: 6 } });
      }
      const code = (await nextSequenceNumber(tx, "WEB_ORDER")).formatted;
      const maps = input.location ? `https://maps.google.com/?q=${input.location.lat.toFixed(6)},${input.location.lng.toFixed(6)}` : null;
      const extras = [input.deliveryMethod === "PICKUP" && input.pickupPoint ? `Retira en: ${input.pickupPoint}` : null, maps ? `Ubicación: ${maps}` : null, input.notes || null].filter((x): x is string => !!x);
      await tx.webOrder.create({
        data: {
          id: uuidv7(), tenantId: r.tenantId, code, customerName: input.customerName, phone: input.phone, email: input.email || null, deliveryMethod: input.deliveryMethod,
          address: input.deliveryMethod === "DELIVERY" ? input.address ?? null : null, notes: extras.join(" · ") || null, lines: lines as unknown as Prisma.InputJsonValue, total,
        },
      });
      const money = (v: Prisma.Decimal.Value) => D(v).toFixed(2);
      // Aviso dentro del sistema a quienes pueden atender pedidos (permiso de crear ventas).
      const staff = await tx.membership.findMany({
        where: { status: "ACTIVE", roles: { some: { role: { permissions: { some: { permission: { code: "sales.create" } } } } } } }, select: { userId: true },
      });
      await this.notifications.notify(tx, r.tenantId, staff.map((m) => m.userId), {
        type: "WEB_ORDER", title: `Nuevo pedido web ${code}`, severity: "WARN", link: "/ecommerce", refType: "web_order",
        body: `${input.customerName} · Bs ${money(total)} · ${input.deliveryMethod === "DELIVERY" ? "a domicilio" : "retiro en tienda"}`,
      });
      pending.push({ code, customer: input.customerName, phone: input.phone, total: money(total), delivery: input.deliveryMethod === "DELIVERY" ? `A domicilio: ${input.address}` : `Retiro en tienda${input.pickupPoint ? `: ${input.pickupPoint}` : ""}`, lines: lines.map((l) => `${l.quantity} × ${l.name}`) });
      const text = [
        `Hola, quiero hacer este pedido (${code}):`,
        ...lines.map((l) => `• ${l.quantity} × ${l.name} — Bs ${money(l.total)}`),
        `Total: Bs ${money(total)}`,
        input.deliveryMethod === "DELIVERY" ? `Entrega a domicilio: ${input.address}${maps ? `\nUbicación: ${maps}` : ""}` : `Retiro en tienda${input.pickupPoint ? `: ${input.pickupPoint}` : ""}`,
        `A nombre de: ${input.customerName} (${input.phone})`,
        ...(input.notes ? [`Nota: ${input.notes}`] : []),
      ].join("\n");
      return { code, total: total.toString(), whatsappUrl: `https://wa.me/${r.settings.whatsapp}?text=${encodeURIComponent(text)}` };
    });
  }

  // ───────────── Pedidos (personal) ─────────────

  private view(o: Prisma.WebOrderGetPayload<{ include: { sale: { select: { id: true; code: true } } } }>): WebOrderView {
    return {
      id: o.id, code: o.code, status: o.status, customerName: o.customerName, phone: o.phone, email: o.email, deliveryMethod: o.deliveryMethod as "PICKUP" | "DELIVERY",
      address: o.address, notes: o.notes, total: o.total.toString(), createdAt: o.createdAt.toISOString(),
      lines: o.lines as unknown as WebOrderView["lines"], sale: o.sale ? { id: o.sale.id, code: o.sale.code } : null,
    };
  }

  listOrders(ctx: RequestContext, status?: WebOrderStatus): Promise<WebOrderView[]> {
    return ctx.run(async (tx) =>
      (await tx.webOrder.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 300, include: { sale: { select: { id: true, code: true } } } })).map((o) => this.view(o)),
    );
  }

  setStatus(ctx: RequestContext, id: string, status: WebOrderStatus): Promise<WebOrderView> {
    return ctx.run(async (tx) => {
      const o = await tx.webOrder.findUnique({ where: { id } });
      if (!o) throw notFound("Pedido");
      if (o.status === "CANCELLED" || o.status === "DELIVERED") throw conflict("ORDER_CLOSED", "El pedido ya está cerrado.");
      const row = await tx.webOrder.update({ where: { id }, data: { status, handledById: ctx.auth.userId }, include: { sale: { select: { id: true, code: true } } } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "storefront.order_status", entityType: "web_order", entityId: id, actorUserId: ctx.auth.userId, before: { status: o.status }, after: { status } });
      return this.view(row);
    });
  }

  /** Crea una venta en borrador con el pedido (se reprecia con la lista de la tienda) y marca el pedido como confirmado. */
  async toSale(ctx: RequestContext, id: string): Promise<WebOrderView> {
    const prep = await ctx.run(async (tx) => {
      const o = await tx.webOrder.findUnique({ where: { id } });
      if (!o) throw notFound("Pedido");
      if (o.saleId) throw conflict("ALREADY_SALE", "El pedido ya tiene una venta.");
      if (o.status === "CANCELLED") throw conflict("ORDER_CLOSED", "El pedido está cancelado.");
      const s = await this.readSettings(tx);
      const warehouse = s.warehouseIds[0] ?? (await tx.warehouse.findFirst({ where: { status: "ACTIVE", kind: "STORAGE" }, orderBy: { createdAt: "asc" }, select: { id: true } }))?.id;
      if (!warehouse) throw conflict("NO_WAREHOUSE", "No hay un almacén para la venta.");
      return { o, warehouse, priceListId: s.priceListId };
    });
    const sale = await this.sales.create(ctx, {
      warehouseId: prep.warehouse, priceListId: prep.priceListId, channel: "ECOMMERCE", withTax: false, billingName: prep.o.customerName,
      note: `Pedido web ${prep.o.code} · Tel. ${prep.o.phone}${prep.o.deliveryMethod === "DELIVERY" ? ` · Entrega: ${prep.o.address}` : " · Retiro en tienda"}${prep.o.notes ? ` · ${prep.o.notes}` : ""}`.slice(0, 500),
      lines: (prep.o.lines as unknown as WebOrderView["lines"]).map((l) => ({ productId: l.productId, quantity: Number(l.quantity), discountPct: 0 })),
    });
    return ctx.run(async (tx) => {
      const row = await tx.webOrder.update({ where: { id }, data: { saleId: sale.id, status: "CONFIRMED", handledById: ctx.auth.userId }, include: { sale: { select: { id: true, code: true } } } });
      await writeAudit(tx, ctx.auth.tenantId, { action: "storefront.order_to_sale", entityType: "web_order", entityId: id, actorUserId: ctx.auth.userId, after: { saleId: sale.id } });
      return this.view(row);
    });
  }
}
