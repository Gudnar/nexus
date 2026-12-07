"use client";

import type { StoreInfo, StoreOrderResult, StoreProduct } from "@erp/contracts";
import { CheckCircle2, Loader2, MapPin, MessageCircle, Minus, Package, Plus, Search, ShoppingCart, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";

interface CartItem { id: string; code: string; name: string; unit: string; decimals: number; tiers: StoreProduct["tiers"]; qty: number; imageUrl: string | null }
interface Props { slug: string; info: StoreInfo; items: StoreProduct[]; nextCursor: string | null; q: string; categoryId: string; hasCursor: boolean }

const money = (n: number) => new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
const qtyText = (n: number) => new Intl.NumberFormat("es-BO", { maximumFractionDigits: 6 }).format(n);
const unitPrice = (tiers: StoreProduct["tiers"], qty: number) => {
  let price = Number(tiers[0]?.unitPrice ?? 0);
  for (const t of tiers) if (qty >= Number(t.minQuantity)) price = Number(t.unitPrice);
  return price;
};
const step = (decimals: number) => (decimals > 0 ? 1 / 10 ** Math.min(decimals, 2) : 1);

export function Storefront({ slug, info, items, nextCursor, q, categoryId, hasCursor }: Props) {
  const router = useRouter();
  const storeKey = `store-cart:${slug}`;
  const [cart, setCart] = useState<CartItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState(q);

  // El carrito vive en el navegador de cada cliente.
  useEffect(() => {
    try { const raw = localStorage.getItem(storeKey); if (raw) setCart(JSON.parse(raw) as CartItem[]); } catch { /* sin almacenamiento */ }
    setLoaded(true);
  }, [storeKey]);
  useEffect(() => {
    if (!loaded) return;
    try { localStorage.setItem(storeKey, JSON.stringify(cart)); } catch { /* sin almacenamiento */ }
  }, [cart, loaded, storeKey]);

  const count = cart.length;
  const total = cart.reduce((t, l) => t + unitPrice(l.tiers, l.qty) * l.qty, 0);
  const add = (p: StoreProduct, qty: number) => {
    setCart((c) => {
      const found = c.find((l) => l.id === p.id);
      if (found) return c.map((l) => (l.id === p.id ? { ...l, qty: Math.round((l.qty + qty) * 1e6) / 1e6 } : l));
      return [...c, { id: p.id, code: p.code, name: p.name, unit: p.unit, decimals: p.decimals, tiers: p.tiers, qty, imageUrl: p.thumbUrl }];
    });
    setOpen(true);
  };

  const go = (params: Record<string, string>) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    router.push(`/tienda/${slug}${qs.size ? `?${qs}` : ""}`);
  };
  const roots = info.categories.filter((c) => !c.parentId);
  const kids = (id: string) => info.categories.filter((c) => c.parentId === id);
  const activeRoot = info.categories.find((c) => c.id === categoryId);
  const shown = activeRoot ? (activeRoot.parentId ? info.categories.filter((c) => c.parentId === activeRoot.parentId) : kids(activeRoot.id)) : [];

  const chip = (active: boolean) =>
    `shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors ${active ? "border-brand bg-brand text-white" : "border-line-strong bg-surface text-body hover:border-brand hover:text-brand"}`;

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="sticky top-0 z-20 border-b border-line bg-surface/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3">
          <Link href={`/tienda/${slug}`} className="min-w-0 shrink-0">
            <span className="block truncate text-lg font-semibold tracking-tight">{info.title}</span>
            {info.tagline && <span className="hidden truncate text-xs text-ink-2 sm:block">{info.tagline}</span>}
          </Link>
          <form className="relative mx-auto hidden w-full max-w-md md:block" onSubmit={(e) => { e.preventDefault(); go({ q: search.trim(), c: categoryId }); }} role="search">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <input className="h-10 w-full rounded-full border border-line-strong bg-canvas pl-9 pr-3 text-[14px] outline-none focus:border-brand" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar productos" aria-label="Buscar productos" />
          </form>
          <button onClick={() => setOpen(true)} className="relative ml-auto inline-flex h-10 items-center gap-2 rounded-full bg-brand px-4 text-[14px] font-semibold text-white hover:bg-brand-hover md:ml-0" aria-label={`Abrir carrito (${count})`}>
            <ShoppingCart className="size-4" aria-hidden /> <span className="hidden sm:inline">Carrito</span>
            {loaded && count > 0 && <span className="grid size-5 place-items-center rounded-full bg-white text-[11px] font-bold text-brand">{count}</span>}
          </button>
        </div>
        <form className="relative px-4 pb-3 md:hidden" onSubmit={(e) => { e.preventDefault(); go({ q: search.trim(), c: categoryId }); }} role="search">
          <Search className="pointer-events-none absolute left-7 top-1/2 size-4 -translate-y-[70%] text-ink-3" aria-hidden />
          <input className="h-10 w-full rounded-full border border-line-strong bg-canvas pl-9 pr-3 text-[14px] outline-none focus:border-brand" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar productos" aria-label="Buscar productos" />
        </form>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6">
        {roots.length > 0 && (
          <nav aria-label="Categorías" className="mb-5">
            <div className="flex gap-2 overflow-x-auto pb-1">
              <button className={chip(!categoryId)} onClick={() => go({ q })}>Todo</button>
              {roots.map((c) => <button key={c.id} className={chip(categoryId === c.id || activeRoot?.parentId === c.id)} onClick={() => go({ q, c: c.id })}>{c.name} <span className="opacity-70">({c.products})</span></button>)}
            </div>
            {shown.length > 0 && (
              <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
                {shown.map((c) => <button key={c.id} className={chip(categoryId === c.id)} onClick={() => go({ q, c: c.id })}>{c.name} <span className="opacity-70">({c.products})</span></button>)}
              </div>
            )}
          </nav>
        )}

        {(q || categoryId) && (
          <p className="mb-4 text-[13px] text-ink-2">
            {items.length === 0 ? "Sin resultados" : "Resultados"}{q ? <> para «<strong className="text-ink">{q}</strong>»</> : null}{" "}
            <button className="font-medium text-brand hover:underline" onClick={() => go({})}>Quitar filtros</button>
          </p>
        )}

        {items.length === 0 ? (
          <div className="grid place-items-center rounded-xl border border-dashed border-line-strong bg-surface py-20 text-center">
            <Package className="mb-3 size-8 text-ink-3" aria-hidden />
            <p className="font-medium">No hay productos para mostrar</p>
            <p className="mt-1 text-[13px] text-ink-2">Prueba con otra búsqueda o categoría.</p>
          </div>
        ) : (
          <ul className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
            {items.map((p) => <ProductCard key={p.id} p={p} showStock={info.showStock} onAdd={add} />)}
          </ul>
        )}

        {(hasCursor || nextCursor) && (
          <div className="mt-8 flex items-center justify-between text-[14px]">
            {hasCursor ? <Link href={`/tienda/${slug}${new URLSearchParams(Object.entries({ q, c: categoryId }).filter(([, v]) => v)).toString() ? `?${new URLSearchParams(Object.entries({ q, c: categoryId }).filter(([, v]) => v))}` : ""}`} className="font-medium text-brand hover:underline">← Volver al inicio</Link> : <span />}
            {nextCursor && <Link href={`/tienda/${slug}?${new URLSearchParams(Object.entries({ q, c: categoryId, cursor: nextCursor }).filter(([, v]) => v))}`} className="font-medium text-brand hover:underline">Ver más →</Link>}
          </div>
        )}
      </main>

      <footer className="mt-10 border-t border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-col gap-1 px-4 py-6 text-[13px] text-ink-2">
          <span className="font-medium text-ink">{info.company}</span>
          {info.pickupAddress && <span className="inline-flex items-center gap-1.5"><MapPin className="size-3.5" aria-hidden />{info.pickupAddress}</span>}
          {info.deliveryNote && <span>{info.deliveryNote}</span>}
          <span>Los precios y la disponibilidad pueden cambiar. Tu pedido se confirma por WhatsApp.</span>
        </div>
      </footer>

      {open && <CartPanel slug={slug} info={info} cart={cart} setCart={setCart} total={total} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ProductCard({ p, showStock, onAdd }: { p: StoreProduct; showStock: boolean; onAdd: (p: StoreProduct, qty: number) => void }) {
  const s = step(p.decimals);
  const [qty, setQty] = useState(s);
  const base = Number(p.tiers[0]?.unitPrice ?? 0);
  const more = p.tiers.slice(1);
  const max = p.available != null ? Number(p.available) : Infinity;
  return (
    <li className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-card">
      <div className="relative aspect-square bg-neutral-soft">
        {p.thumbUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={p.thumbUrl} alt={p.name} loading="lazy" className="size-full object-cover" />
          : <div className="grid size-full place-items-center text-ink-3"><Package className="size-10" aria-hidden /></div>}
        {!p.inStock && <span className="absolute left-2 top-2 rounded-full bg-ink px-2.5 py-1 text-[11px] font-semibold text-white">Agotado</span>}
      </div>
      <div className="flex flex-1 flex-col p-3">
        <h3 className="line-clamp-2 text-[14px] font-medium leading-snug" title={p.name}>{p.name}</h3>
        <span className="mt-0.5 text-[11px] text-ink-3">{p.code}{showStock && p.available != null && p.inStock ? ` · ${qtyText(Number(p.available))} disponibles` : ""}</span>
        <div className="mt-2">
          <span className="text-[17px] font-semibold">Bs {money(base)}</span>
          <span className="ml-1 text-[11px] text-ink-2">/ {p.unit}</span>
          {more.map((t) => <span key={t.minQuantity} className="block text-[11px] text-success">Desde {qtyText(Number(t.minQuantity))}: Bs {money(Number(t.unitPrice))} c/u</span>)}
        </div>
        <div className="mt-auto flex items-center gap-2 pt-3">
          <div className="inline-flex h-9 items-center rounded-lg border border-line-strong">
            <button className="grid size-8 place-items-center text-ink-2 hover:text-ink disabled:opacity-40" onClick={() => setQty((v) => Math.max(s, Math.round((v - s) * 100) / 100))} disabled={!p.inStock || qty <= s} aria-label="Menos"><Minus className="size-3.5" aria-hidden /></button>
            <input className="w-10 bg-transparent text-center text-[13px] outline-none" inputMode="decimal" value={qty} onChange={(e) => { const v = Number(e.target.value.replace(",", ".")); if (Number.isFinite(v) && v > 0) setQty(Math.min(v, max)); }} aria-label="Cantidad" disabled={!p.inStock} />
            <button className="grid size-8 place-items-center text-ink-2 hover:text-ink disabled:opacity-40" onClick={() => setQty((v) => Math.min(max, Math.round((v + s) * 100) / 100))} disabled={!p.inStock || qty >= max} aria-label="Más"><Plus className="size-3.5" aria-hidden /></button>
          </div>
          <button className="h-9 flex-1 rounded-lg bg-brand px-2 text-[13px] font-semibold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:bg-neutral-soft disabled:text-ink-3" disabled={!p.inStock} onClick={() => { onAdd(p, qty); setQty(s); }}>
            Agregar
          </button>
        </div>
      </div>
    </li>
  );
}

function CartPanel({ slug, info, cart, setCart, total, onClose }: { slug: string; info: StoreInfo; cart: CartItem[]; setCart: (f: (c: CartItem[]) => CartItem[]) => void; total: number; onClose: () => void }) {
  const [form, setForm] = useState({ customerName: "", phone: "", deliveryMethod: "PICKUP" as "PICKUP" | "DELIVERY", address: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState<StoreOrderResult | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const lines = useMemo(() => cart.map((l) => ({ ...l, price: unitPrice(l.tiers, l.qty) })), [cart]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErrors([]);
    setBusy(true);
    try {
      const res = await fetch(`/tienda/${slug}/pedido`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, address: form.deliveryMethod === "DELIVERY" ? form.address : undefined, notes: form.notes || undefined, lines: cart.map((l) => ({ productId: l.id, quantity: l.qty })) }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setDone(data as StoreOrderResult);
        setCart(() => []);
        window.open((data as StoreOrderResult).whatsappUrl, "_blank", "noopener");
      } else if (res.status === 409 && Array.isArray(data.errors)) setErrors(data.errors as string[]);
      else if (res.status === 429) setErrors(["Hiciste muchos pedidos seguidos. Intenta de nuevo en un rato."]);
      else if (res.status === 400) setErrors(["Revisa tus datos: nombre, teléfono y, si es a domicilio, la dirección."]);
      else setErrors(["No pudimos enviar tu pedido. Intenta de nuevo."]);
    } catch {
      setErrors(["No hay conexión. Intenta de nuevo."]);
    }
    setBusy(false);
  }

  const field = "h-10 w-full rounded-lg border border-line-strong bg-surface px-3 text-[14px] outline-none focus:border-brand";
  return (
    <div className="fixed inset-0 z-30 flex justify-end bg-ink/40" onClick={onClose} role="dialog" aria-modal="true" aria-label="Carrito">
      <div className="flex h-full w-full max-w-md flex-col bg-surface shadow-popover" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-[16px] font-semibold">Tu pedido</h2>
          <button onClick={onClose} className="grid size-8 place-items-center rounded-md text-ink-2 hover:bg-neutral-soft" aria-label="Cerrar"><X className="size-4" aria-hidden /></button>
        </div>

        {done ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <CheckCircle2 className="size-12 text-success" aria-hidden />
            <p className="text-[17px] font-semibold">¡Pedido {done.code} enviado!</p>
            <p className="text-[14px] text-ink-2">Total estimado: <strong className="text-ink">Bs {money(Number(done.total))}</strong>. Abrimos WhatsApp para que lo confirmes con la tienda.</p>
            <a href={done.whatsappUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex h-11 items-center gap-2 rounded-lg bg-success px-5 text-[14px] font-semibold text-white hover:opacity-90"><MessageCircle className="size-4" aria-hidden />Abrir WhatsApp</a>
            <button onClick={onClose} className="text-[13px] font-medium text-brand hover:underline">Seguir comprando</button>
          </div>
        ) : cart.length === 0 ? (
          <div className="grid flex-1 place-items-center px-6 text-center text-ink-2"><div><ShoppingCart className="mx-auto mb-3 size-9 text-ink-3" aria-hidden /><p className="font-medium text-ink">Tu carrito está vacío</p><p className="mt-1 text-[13px]">Agrega productos para armar tu pedido.</p></div></div>
        ) : (
          <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
            <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto px-5">
              {lines.map((l) => (
                <li key={l.id} className="flex gap-3 py-3">
                  <div className="size-14 shrink-0 overflow-hidden rounded-md bg-neutral-soft">
                    {l.imageUrl
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={l.imageUrl} alt="" className="size-full object-cover" />
                      : <div className="grid size-full place-items-center text-ink-3"><Package className="size-5" aria-hidden /></div>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-[13px] font-medium leading-snug">{l.name}</p>
                    <p className="text-[12px] text-ink-2">Bs {money(l.price)} / {l.unit}</p>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="inline-flex h-8 items-center rounded-md border border-line-strong">
                        <button type="button" className="grid size-7 place-items-center text-ink-2" aria-label="Menos" onClick={() => setCart((c) => c.map((x) => (x.id === l.id ? { ...x, qty: Math.max(step(x.decimals), Math.round((x.qty - step(x.decimals)) * 100) / 100) } : x)))}><Minus className="size-3.5" aria-hidden /></button>
                        <span className="w-9 text-center text-[13px]">{qtyText(l.qty)}</span>
                        <button type="button" className="grid size-7 place-items-center text-ink-2" aria-label="Más" onClick={() => setCart((c) => c.map((x) => (x.id === l.id ? { ...x, qty: Math.round((x.qty + step(x.decimals)) * 100) / 100 } : x)))}><Plus className="size-3.5" aria-hidden /></button>
                      </div>
                      <button type="button" className="ml-auto grid size-8 place-items-center rounded-md text-ink-3 hover:bg-danger-soft hover:text-danger" aria-label={`Quitar ${l.name}`} onClick={() => setCart((c) => c.filter((x) => x.id !== l.id))}><Trash2 className="size-4" aria-hidden /></button>
                    </div>
                  </div>
                  <span className="shrink-0 text-[13px] font-semibold">Bs {money(l.price * l.qty)}</span>
                </li>
              ))}
              <li className="grid gap-3 py-4">
                <label className="block text-[12px] font-medium text-ink-2">Tu nombre<input className={`${field} mt-1`} value={form.customerName} onChange={set("customerName")} required minLength={2} maxLength={80} autoComplete="name" /></label>
                <label className="block text-[12px] font-medium text-ink-2">Teléfono / WhatsApp<input className={`${field} mt-1`} value={form.phone} onChange={set("phone")} required inputMode="tel" maxLength={20} autoComplete="tel" placeholder="Ej.: 71234567" /></label>
                <fieldset className="grid grid-cols-2 gap-2">
                  <legend className="mb-1 text-[12px] font-medium text-ink-2">¿Cómo lo recibes?</legend>
                  {([["PICKUP", "Retiro en tienda"], ["DELIVERY", "A domicilio"]] as const).map(([v, l]) => (
                    <label key={v} className={`flex h-10 cursor-pointer items-center justify-center rounded-lg border text-[13px] font-medium ${form.deliveryMethod === v ? "border-brand bg-brand-soft text-brand" : "border-line-strong text-body"}`}>
                      <input type="radio" className="sr-only" name="deliveryMethod" checked={form.deliveryMethod === v} onChange={() => setForm((f) => ({ ...f, deliveryMethod: v }))} />{l}
                    </label>
                  ))}
                </fieldset>
                {form.deliveryMethod === "DELIVERY"
                  ? <label className="block text-[12px] font-medium text-ink-2">Dirección de entrega<input className={`${field} mt-1`} value={form.address} onChange={set("address")} required minLength={5} maxLength={200} autoComplete="street-address" /></label>
                  : info.pickupAddress && <p className="rounded-lg bg-neutral-soft px-3 py-2 text-[12px] text-ink-2"><MapPin className="mr-1 inline size-3.5" aria-hidden />Retiras en: {info.pickupAddress}</p>}
                <label className="block text-[12px] font-medium text-ink-2">Nota (opcional)<input className={`${field} mt-1`} value={form.notes} onChange={set("notes")} maxLength={300} placeholder="Horario, referencias…" /></label>
              </li>
            </ul>
            <div className="border-t border-line bg-surface px-5 py-4">
              {errors.length > 0 && <ul role="alert" className="mb-3 list-disc rounded-lg bg-danger-soft py-2 pl-7 pr-3 text-[12px] text-danger">{errors.map((m) => <li key={m}>{m}</li>)}</ul>}
              <div className="mb-3 flex items-center justify-between"><span className="text-[13px] text-ink-2">Total estimado</span><span className="text-[19px] font-semibold">Bs {money(total)}</span></div>
              <button className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-success text-[14px] font-semibold text-white hover:opacity-90 disabled:opacity-60" disabled={busy}>
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <MessageCircle className="size-4" aria-hidden />} Enviar pedido por WhatsApp
              </button>
              <p className="mt-2 text-center text-[11px] text-ink-3">El precio final y la disponibilidad se confirman con la tienda.</p>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
