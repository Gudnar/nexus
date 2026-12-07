import assert from "node:assert/strict";
import { after, afterEach, before, describe, it } from "node:test";
import { withTenant } from "@erp/db";
import { DevMailbox } from "../src/mail/mail.service";
import { RateLimiter } from "../src/security/rate-limiter";
import { call, owner, setup, teardown, tokenFor, world } from "./support";

let admin: string, adminB: string, cashier: string;
let W1: string, UND: string, LIST: string;
let P1: string, P2: string, PNOPRICE: string, PNOSTOCK: string;

type M = "GET" | "POST" | "PATCH" | "PUT";
const api = (token: string, method: M, url: string, body?: unknown) => call(method, `/api/v1${url}`, { token, body });
const pub = (method: M, url: string, body?: unknown) => call(method, `/api/v1/public/store${url}`, { body });
const product = async (body: object) => { const r = await api(admin, "POST", "/catalog/products", { baseUnitId: UND, ...body }); assert.equal(r.status, 201, JSON.stringify(r.json)); return r.json.id as string; };
const settings = (over: object = {}) => ({ enabled: true, title: "Tienda de prueba", tagline: "Todo para tu hogar", whatsapp: "59171234567", priceListId: null, warehouseIds: [], showStock: true, onlyInStock: true, pickupAddress: "Calle 1", deliveryNote: "", ...over });
const order = (lines: object[], over: object = {}) => ({ customerName: "Ana Pérez", phone: "71234567", deliveryMethod: "PICKUP", lines, ...over });

before(async () => {
  await setup();
  [admin, adminB, cashier] = await Promise.all([tokenFor("admin.a@test.local"), tokenFor("admin.b@test.local"), tokenFor("cajero@test.local")]);
  UND = (await api(admin, "GET", "/catalog/units")).json.find((u: { code: string }) => u.code === "UND").id;
  W1 = (await api(admin, "POST", "/inventory/warehouses", { branchId: world.a1, code: "W1", name: "Principal" })).json.id;
  LIST = (await api(admin, "POST", "/pricing/lists", { code: "GEN", name: "General", priceMode: "WITHOUT_TAX" })).json.id;
  const cat = (await api(admin, "POST", "/catalog/categories", { code: "FERR", name: "Ferretería" })).json.id;
  P1 = await product({ code: "P1", name: "Tornillo 3x12", categoryId: cat, description: "Caja de tornillos" });
  P2 = await product({ code: "P2", name: "Bisagra" });
  PNOPRICE = await product({ code: "PNP", name: "Sin precio" });
  PNOSTOCK = await product({ code: "PNS", name: "Agotado" });
  for (const [p, tiers] of [[P1, [{ minQuantity: 1, maxQuantity: 10, unitPrice: 10 }, { minQuantity: 10, unitPrice: 8 }]], [P2, [{ minQuantity: 1, unitPrice: 25 }]], [PNOSTOCK, [{ minQuantity: 1, unitPrice: 5 }]]] as const) {
    assert.equal((await api(admin, "PUT", `/pricing/lists/${LIST}/prices/${p}`, { tiers })).status, 200);
  }
  for (const [p, q] of [[P1, 30], [P2, 4], [PNOPRICE, 9]] as const) {
    assert.equal((await api(admin, "POST", "/inventory/adjustments", { warehouseId: W1, reason: "Carga", lines: [{ productId: p, quantity: q, unitCost: 2 }] })).status, 201);
  }
});
after(teardown);
afterEach(() => world.app.get(RateLimiter).reset());

describe("ajustes de la tienda", () => {
  it("apagada por defecto: la tienda pública responde 404", async () => {
    assert.equal((await pub("GET", "/empresa-a")).status, 404);
    assert.equal((await pub("GET", "/empresa-a/products")).status, 404);
    assert.equal((await pub("GET", "/no-existe")).status, 404);
    assert.equal((await pub("GET", "/EMPRESA..A")).status, 404);
  });

  it("solo quien administra los ajustes de la empresa puede cambiarlos", async () => {
    assert.equal((await api(cashier, "PUT", "/storefront/settings", settings())).status, 403);
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ whatsapp: "123" }))).status, 400, "WhatsApp con código de país");
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ priceListId: "00000000-0000-4000-8000-000000000000" }))).status, 404);
    const r = await api(admin, "PUT", "/storefront/settings", settings());
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await api(admin, "GET", "/storefront/settings")).json.title, "Tienda de prueba");
  });
});

describe("apariencia: logo, color y banner", () => {
  // PNG mínimo válido de 1×1 píxel.
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  it("sube un logo, solo imágenes reales, y solo permisos de ajustes", async () => {
    assert.equal((await api(cashier, "POST", "/storefront/assets", { kind: "logo", contentBase64: PNG })).status, 403);
    assert.equal((await api(admin, "POST", "/storefront/assets", { kind: "logo", contentBase64: Buffer.from("<svg onload=alert(1)></svg>").toString("base64") })).status, 400, "no acepta SVG");
    assert.equal((await api(admin, "POST", "/storefront/assets", { kind: "otro", contentBase64: PNG })).status, 400);
    const up = await api(admin, "POST", "/storefront/assets", { kind: "logo", fileName: "logo.png", contentBase64: PNG });
    assert.equal(up.status, 200, JSON.stringify(up.json));
    assert.match(up.json.url, new RegExp("^/media/" + world.tenantA + "/[0-9a-f-]{36}\.png$"));
    const saved = await api(admin, "PUT", "/storefront/settings", settings({ logoUrl: up.json.url, brandColor: "#0b7a5e", bannerTitle: "Todo para tu mueble", bannerBadge: "20% Dscto." }));
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const info = (await pub("GET", "/empresa-a")).json;
    assert.equal(info.logoUrl, up.json.url);
    assert.equal(info.brandColor, "#0b7a5e");
    assert.equal(info.bannerBadge, "20% Dscto.");
    assert.ok(info.branches.length >= 1, "las sucursales son puntos de retiro");
    const img = await call("GET", "/api/v1/public" + up.json.url);
    assert.equal(img.status, 200);
    assert.equal(img.type.startsWith("image/png"), true);
  });

  it("rechaza imágenes de otra empresa y colores inválidos", async () => {
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ logoUrl: "/media/" + world.tenantB + "/01a251ab-9b81-7b25-8676-549daffa974c.png" }))).status, 400);
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ logoUrl: "https://evil.example/x.png" }))).status, 400);
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ brandColor: "rojo" }))).status, 400);
  });
});

describe("catálogo público", () => {
  it("muestra lo que tiene precio y stock, con categorías y sin datos internos", async () => {
    const info = await pub("GET", "/empresa-a");
    assert.equal(info.status, 200, JSON.stringify(info.json));
    assert.equal(info.json.title, "Tienda de prueba");
    assert.equal(info.json.whatsapp, "59171234567");
    assert.deepEqual(info.json.categories.map((c: { name: string; products: number }) => [c.name, c.products]), [["Ferretería", 1]]);

    const cat = await pub("GET", "/empresa-a/products");
    assert.equal(cat.status, 200);
    const codes = cat.json.items.map((p: { code: string }) => p.code);
    assert.deepEqual(codes, ["P1", "P2"], "sin precio y sin stock no se publican");
    const p1 = cat.json.items[0];
    assert.equal(p1.available, "30");
    assert.deepEqual(p1.tiers.map((t: { minQuantity: string; unitPrice: string }) => [t.minQuantity, t.unitPrice]), [["1", "10"], ["10", "8"]]);
    assert.equal(JSON.stringify(cat.json).includes("cost"), false, "no expone costos");
  });

  it("busca por nombre o código, filtra por categoría y pagina", async () => {
    assert.deepEqual((await pub("GET", "/empresa-a/products?q=bisag")).json.items.map((p: { code: string }) => p.code), ["P2"]);
    assert.deepEqual((await pub("GET", "/empresa-a/products?q=p1")).json.items.map((p: { code: string }) => p.code), ["P1"]);
    const info = (await pub("GET", "/empresa-a")).json;
    assert.deepEqual((await pub("GET", `/empresa-a/products?categoryId=${info.categories[0].id}`)).json.items.map((p: { code: string }) => p.code), ["P1"]);
    const first = (await pub("GET", "/empresa-a/products?limit=1")).json;
    assert.equal(first.items.length, 1);
    assert.equal(first.nextCursor, "P1");
    assert.deepEqual((await pub("GET", `/empresa-a/products?limit=1&cursor=${first.nextCursor}`)).json.items.map((p: { code: string }) => p.code), ["P2"]);
    assert.equal((await pub("GET", "/empresa-a/products?limit=500")).status, 400);
  });

  it("onlyInStock=false muestra también lo agotado y showStock=false oculta cantidades", async () => {
    await api(admin, "PUT", "/storefront/settings", settings({ onlyInStock: false, showStock: false }));
    const items = (await pub("GET", "/empresa-a/products")).json.items;
    assert.deepEqual(items.map((p: { code: string }) => p.code), ["P1", "P2", "PNS"]);
    assert.equal(items[0].available, null);
    assert.equal(items.find((p: { code: string }) => p.code === "PNS").inStock, false);
    await api(admin, "PUT", "/storefront/settings", settings());
  });

  it("no mezcla empresas: la otra empresa no tiene tienda", async () => {
    assert.equal((await pub("GET", "/empresa-b")).status, 404);
    assert.equal((await api(adminB, "PUT", "/storefront/settings", settings({ title: "Tienda B" }))).status, 200);
    const b = await pub("GET", "/empresa-b/products");
    assert.equal(b.status, 409, "activada pero sin lista de precios");
    assert.equal(b.json.code, "NO_PRICE_LIST");
    assert.equal((await pub("GET", "/empresa-a/products")).json.items.every((p: { code: string }) => ["P1", "P2"].includes(p.code)), true, "el catálogo de A no cambia");
  });
});

describe("pedidos desde la tienda", () => {
  it("recalcula el precio en el servidor y arma el mensaje de WhatsApp", async () => {
    const r = await pub("POST", "/empresa-a/orders", order([{ productId: P1, quantity: 12 }, { productId: P2, quantity: 2 }], { notes: "Llamar antes" }));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.match(r.json.code, /^WEB-\d{6}$/);
    assert.equal(r.json.total, "146", "12 × 8 (tramo de 10 o más) + 2 × 25");
    const url = new URL(r.json.whatsappUrl);
    assert.equal(url.origin + url.pathname, "https://wa.me/59171234567");
    const text = url.searchParams.get("text")!;
    assert.match(text, /Tornillo 3x12/);
    assert.match(text, /Total: Bs 146\.00/);
    assert.match(text, /Retiro en tienda/);
    const second = await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }]));
    assert.equal(Number(second.json.code.slice(4)), Number(r.json.code.slice(4)) + 1, "correlativo");
  });

  it("valida el pedido: datos, entrega a domicilio, producto sin precio, stock y cantidades", async () => {
    assert.equal((await pub("POST", "/empresa-a/orders", order([]))).status, 400);
    assert.equal((await pub("POST", "/empresa-a/orders", order([{ productId: P1, quantity: 1 }], { phone: "abc" }))).status, 400);
    assert.equal((await pub("POST", "/empresa-a/orders", order([{ productId: P1, quantity: 1 }], { deliveryMethod: "DELIVERY" }))).status, 400, "domicilio exige dirección");
    assert.equal((await pub("POST", "/empresa-a/orders", order([{ productId: P1, quantity: 1 }], { deliveryMethod: "DELIVERY", address: "Av. Siempre Viva 742" }))).status, 201);
    assert.equal((await pub("POST", "/empresa-a/orders", order([{ productId: P1, quantity: 1 }, { productId: P1, quantity: 2 }]))).json.code, "DUPLICATE_PRODUCT");
    const noPrice = await pub("POST", "/empresa-a/orders", order([{ productId: PNOPRICE, quantity: 1 }]));
    assert.equal(noPrice.status, 409);
    assert.equal(noPrice.json.code, "ORDER_INVALID");
    const short = await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 99 }]));
    assert.equal(short.status, 409);
    assert.match(short.json.errors[0], /Bisagra: solo hay 4 disponible/, "un pedido web no reserva stock: queda lo físico");
  });

  it("guarda el punto de retiro y la ubicación compartida", async () => {
    const a = await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }], { pickupPoint: "Sucursal Central" }));
    assert.equal(a.status, 201, JSON.stringify(a.json));
    assert.match(new URL(a.json.whatsappUrl).searchParams.get("text")!, /Retiro en tienda: Sucursal Central/);
    const b = await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }], { deliveryMethod: "DELIVERY", address: "Av. Siempre Viva 742", location: { lat: -19.0196, lng: -65.2619 } }));
    assert.equal(b.status, 201, JSON.stringify(b.json));
    assert.match(new URL(b.json.whatsappUrl).searchParams.get("text")!, /maps\.google\.com\/\?q=-19\.019600,-65\.261900/);
    assert.equal((await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }], { location: { lat: 200, lng: 0 } }))).status, 400);
    const list = (await api(admin, "GET", "/storefront/orders")).json;
    assert.ok(list.some((o: { notes: string | null }) => o.notes?.includes("Retira en: Sucursal Central")));
    assert.ok(list.some((o: { notes: string | null }) => o.notes?.includes("Ubicación: https://maps.google.com/?q=-19.019600,-65.261900")));
  });

  it("frena el abuso por teléfono", async () => {
    let last = 0;
    for (let i = 0; i < 8; i++) last = (await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }], { phone: "78888888" }))).status;
    assert.equal(last, 429);
  });
});

describe("aviso de pedido nuevo", () => {
  it("avisa en la campana a quienes atienden pedidos y no a otra empresa", async () => {
    const feed = async (token: string) => (await api(token, "GET", "/notifications")).json;
    const before = { admin: (await feed(admin)).unread, cashier: (await feed(cashier)).unread, b: (await feed(adminB)).unread };
    const r = await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }], { customerName: "Luis Mamani", phone: "70001111" }));
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const a = await feed(admin);
    assert.equal(a.unread, before.admin + 1);
    const n = a.items.find((x: { type: string }) => x.type === "WEB_ORDER");
    assert.equal(n.title, "Nuevo pedido web " + r.json.code);
    assert.equal(n.body, "Luis Mamani · Bs 25.00 · retiro en tienda");
    assert.equal(n.link, "/ecommerce");
    assert.equal((await feed(cashier)).unread, before.cashier + 1, "el cajero tiene sales.create");
    assert.equal((await feed(adminB)).unread, before.b, "otra empresa no recibe avisos");
  });

  it("un pedido rechazado no genera aviso", async () => {
    const before = (await api(admin, "GET", "/notifications")).json.unread;
    assert.equal((await pub("POST", "/empresa-a/orders", order([{ productId: PNOPRICE, quantity: 1 }]))).status, 409);
    assert.equal((await api(admin, "GET", "/notifications")).json.unread, before);
  });

  it("envía un correo si hay correo de avisos configurado, y no si no", async () => {
    const box = () => world.app.get(DevMailbox);
    box().clear();
    await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 1 }], { phone: "70002222" }));
    assert.equal(box().messages.length, 0, "sin correo configurado no se envía");
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ notifyEmail: "ventas@moya.test" }))).status, 200);
    assert.equal((await api(admin, "PUT", "/storefront/settings", settings({ notifyEmail: "no-es-correo" }))).status, 400);
    const r = await pub("POST", "/empresa-a/orders", order([{ productId: P2, quantity: 2 }], { customerName: "Rosa Quispe", phone: "70003333", deliveryMethod: "DELIVERY", address: "Calle Bolívar 12" }));
    assert.equal(r.status, 201);
    await new Promise((res) => setTimeout(res, 100));
    const m = box().messages[0];
    assert.ok(m, "salió el correo");
    assert.equal(m.to, "ventas@moya.test");
    assert.match(m.subject, new RegExp("Nuevo pedido " + r.json.code));
    assert.ok(m.text.includes("Rosa Quispe (70003333)"));
    assert.match(m.text, /A domicilio: Calle Bolívar 12/);
    assert.ok(m.text.includes("Total: Bs 50.00"));
    assert.ok(m.text.includes("/ecommerce"));
    await api(admin, "PUT", "/storefront/settings", settings());
  });
});

describe("atención de pedidos por el personal", () => {
  it("lista los pedidos, exige permisos y cambia el estado", async () => {
    const list = await api(admin, "GET", "/storefront/orders");
    assert.equal(list.status, 200);
    assert.ok(list.json.length >= 3);
    const o = list.json.find((x: { customerName: string }) => x.customerName === "Ana Pérez");
    assert.equal(o.status, "NEW");
    assert.equal(o.lines.length >= 1, true);
    assert.equal((await api(adminB, "GET", "/storefront/orders")).json.length, 0, "otra empresa no ve estos pedidos");
    assert.equal((await api(cashier, "PATCH", `/storefront/orders/${o.id}`, { status: "CONTACTED" })).status, 200, "el cajero tiene sales.create");
    assert.equal((await api(admin, "GET", "/storefront/orders?status=CONTACTED")).json.length, 1);
    assert.equal((await api(admin, "PATCH", `/storefront/orders/${o.id}`, { status: "NOPE" })).status, 400);
    assert.equal((await api(admin, "PATCH", `/storefront/orders/${o.id}`, { status: "CANCELLED" })).json.status, "CANCELLED");
    assert.equal((await api(admin, "PATCH", `/storefront/orders/${o.id}`, { status: "CONTACTED" })).status, 409, "cerrado no se reabre");
  });

  it("convierte un pedido en una venta en borrador, una sola vez", async () => {
    const o = (await api(admin, "GET", "/storefront/orders?status=NEW")).json[0];
    const r = await api(admin, "POST", `/storefront/orders/${o.id}/sale`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, "CONFIRMED");
    assert.ok(r.json.sale.id);
    const sale = await api(admin, "GET", `/sales/orders/${r.json.sale.id}`);
    assert.equal(sale.json.status, "DRAFT");
    assert.equal((await withTenant(owner, world.tenantA, (tx) => tx.sale.findUnique({ where: { id: r.json.sale.id } })))!.channel, "ECOMMERCE");
    assert.match(sale.json.note, new RegExp(`Pedido web ${o.code}`));
    assert.equal((await api(admin, "POST", `/storefront/orders/${o.id}/sale`)).json.code, "ALREADY_SALE");
    assert.equal(await withTenant(owner, world.tenantA, (tx) => tx.stockMovement.count({ where: { sourceType: "SALE" } })), 0, "un borrador no mueve stock");
  });
});
