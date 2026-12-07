"use client";

import type { StoreInfo, StoreOrderResult, StoreProduct } from "@erp/contracts";
import {
  ArrowLeft, ArrowRight, Boxes, CheckCircle2, ClipboardList, Cog, DoorOpen, Hammer, Heart, House, Layers, LayoutGrid, Lightbulb, Loader2, LocateFixed, Lock, MapPin, Menu,
  MessageCircle, Minus, Package, Paintbrush, Plus, Ruler, Search, ShoppingCart, SlidersHorizontal, Store, Tag, Trash2, Truck, Wrench, X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";

type Tiers = StoreProduct["tiers"];
interface CartItem { id: string; code: string; name: string; unit: string; decimals: number; tiers: Tiers; qty: number; imageUrl: string | null; inStock: boolean }
interface PastOrder { code: string; total: string; at: string; lines: number }
type View = "home" | "cart" | "checkout" | "done" | "orders" | "info";
interface Props { slug: string; info: StoreInfo; items: StoreProduct[]; nextCursor: string | null; q: string; categoryId: string; hasCursor: boolean }

const money = (n: number) => new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
/** Precio por unidad: 2 decimales, y hasta 3 cuando hace falta (p. ej. Bs 0,125). */
const unitMoney = (n: number) => new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(n);
const qtyText = (n: number) => new Intl.NumberFormat("es-BO", { maximumFractionDigits: 6 }).format(n);
const base = (t: Tiers) => Number(t[0]?.unitPrice ?? 0);
const unitPrice = (tiers: Tiers, qty: number) => {
  let price = base(tiers);
  for (const t of tiers) if (qty >= Number(t.minQuantity)) price = Number(t.unitPrice);
  return price;
};
const step = (decimals: number) => (decimals > 0 ? 1 / 10 ** Math.min(decimals, 2) : 1);
const read = <T,>(key: string, fallback: T): T => { try { const raw = localStorage.getItem(key); return raw ? (JSON.parse(raw) as T) : fallback; } catch { return fallback; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sin almacenamiento */ } };

/** Ícono sugerido por el nombre de la categoría (para el círculo de categorías). */
function categoryIcon(name: string) {
  const n = name.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
  if (/TORNILL|TARUGO|CLAVO|TUERCA|PERNO/.test(n)) return Wrench;
  if (/TAPACANTO|CANTO|TAPATORN|METRO|CINTA/.test(n)) return Ruler;
  if (/RIEL|CORREDERA|BISAGRA|SISTEMA|GIRATORIO|MECANISMO/.test(n)) return Cog;
  if (/PINTUR|SILICON|COLA|ADHESIV|PEGAMENT|BARNIZ|MASILLA/.test(n)) return Paintbrush;
  if (/LED|LUZ|LAMP|ILUMIN|ELECTR/.test(n)) return Lightbulb;
  if (/PUERTA|MANIJA|TIRADOR|JALADOR|CERRAD|CHAPA/.test(n)) return DoorOpen;
  if (/TUBO|SOPORTE|REPISA|ESTANTE|PERFIL/.test(n)) return Layers;
  if (/HERRAMIENT|DISCO|SIERRA|TALADR|BROCA/.test(n)) return Hammer;
  return Boxes;
}

const soft = "bg-[color-mix(in_srgb,var(--sf)_10%,white)]";
const primary = "bg-[var(--sf)] text-white hover:brightness-95";

export function Storefront({ slug, info, items, nextCursor, q, categoryId, hasCursor }: Props) {
  const router = useRouter();
  const kCart = `store-cart:${slug}`, kFav = `store-fav:${slug}`, kOrders = `store-orders:${slug}`;
  const [view, setView] = useState<View>("home");
  const [sheet, setSheet] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [favs, setFavs] = useState<StoreProduct[]>([]);
  const [past, setPast] = useState<PastOrder[]>([]);
  const [done, setDone] = useState<StoreOrderResult | null>(null);
  const [search, setSearch] = useState(q);

  useEffect(() => {
    setCart(read<CartItem[]>(kCart, []));
    setFavs(read<StoreProduct[]>(kFav, []));
    setPast(read<PastOrder[]>(kOrders, []));
    setLoaded(true);
  }, [kCart, kFav, kOrders]);
  useEffect(() => { if (loaded) write(kCart, cart); }, [cart, loaded, kCart]);
  useEffect(() => { if (loaded) write(kFav, favs); }, [favs, loaded, kFav]);
  useEffect(() => { if (loaded) write(kOrders, past); }, [past, loaded, kOrders]);
  useEffect(() => { window.scrollTo({ top: 0 }); }, [view]);

  const count = cart.length;
  const totals = useMemo(() => {
    const list = cart.reduce((t, l) => t + base(l.tiers) * l.qty, 0);
    const total = cart.reduce((t, l) => t + unitPrice(l.tiers, l.qty) * l.qty, 0);
    return { list, total, discount: Math.max(0, list - total) };
  }, [cart]);

  const add = (p: StoreProduct, qty: number) =>
    setCart((c) => {
      const found = c.find((l) => l.id === p.id);
      if (found) return c.map((l) => (l.id === p.id ? { ...l, qty: Math.round((l.qty + qty) * 1e6) / 1e6 } : l));
      return [...c, { id: p.id, code: p.code, name: p.name, unit: p.unit, decimals: p.decimals, tiers: p.tiers, qty, imageUrl: p.thumbUrl, inStock: p.inStock }];
    });
  const toggleFav = (p: StoreProduct) => setFavs((f) => (f.some((x) => x.id === p.id) ? f.filter((x) => x.id !== p.id) : [...f, p]));
  const isFav = (id: string) => favs.some((x) => x.id === id);

  const go = (params: Record<string, string>) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v));
    setView("home");
    setSheet(false);
    router.push(`/tienda/${slug}${qs.size ? `?${qs}` : ""}`);
  };
  const roots = info.categories.filter((c) => !c.parentId);
  const kids = (id: string) => info.categories.filter((c) => c.parentId === id);
  const activeCat = info.categories.find((c) => c.id === categoryId);
  const activeRootId = activeCat?.parentId ?? activeCat?.id ?? "";
  const subcats = activeRootId ? kids(activeRootId) : [];
  const showHero = view === "home" && !q && !categoryId && !hasCursor;

  const style = { "--sf": info.brandColor } as CSSProperties;
  const nav: { id: View | "cats"; label: string; icon: ReactNode }[] = [
    { id: "home", label: "Inicio", icon: <House className="size-[22px]" aria-hidden /> },
    { id: "cats", label: "Categorías", icon: <LayoutGrid className="size-[22px]" aria-hidden /> },
    { id: "cart", label: "Carrito", icon: <ShoppingCart className="size-[22px]" aria-hidden /> },
    { id: "orders", label: "Mis pedidos", icon: <ClipboardList className="size-[22px]" aria-hidden /> },
    { id: "info", label: "Tienda", icon: <Store className="size-[22px]" aria-hidden /> },
  ];
  const navActive = (id: string) => (id === "cats" ? false : view === id || (id === "cart" && (view === "checkout" || view === "done")));

  return (
    <div style={style} className="min-h-screen bg-gradient-to-b from-[color-mix(in_srgb,var(--sf)_9%,white)] via-white to-white pb-28 text-ink md:pb-10">
      {/* Cabecera */}
      <header className="sticky top-0 z-30 border-b border-white/60 bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl items-center gap-3 px-4 py-3">
          <button className="grid size-10 place-items-center rounded-full text-ink md:hidden" onClick={() => setSheet(true)} aria-label="Categorías"><Menu className="size-6" aria-hidden /></button>
          <button className="flex min-w-0 items-center gap-2.5 text-left" onClick={() => go({})} aria-label="Ir al inicio">
            <Logo info={info} size={44} />
            <span className="min-w-0">
              <span className="block truncate text-[18px] font-extrabold leading-tight tracking-tight">{info.title}</span>
              {info.tagline && <span className="block truncate text-[12px] text-ink-2">{info.tagline}</span>}
            </span>
          </button>
          <nav className="ml-6 hidden items-center gap-1 md:flex" aria-label="Principal">
            {nav.filter((n) => n.id !== "cart").map((n) => (
              <button key={n.id} onClick={() => (n.id === "cats" ? setSheet(true) : n.id === "home" ? go({}) : setView(n.id as View))} className={`rounded-full px-3.5 py-2 text-[13px] font-medium ${navActive(n.id) ? `${soft} text-[var(--sf)]` : "text-ink-2 hover:text-ink"}`}>{n.label}</button>
            ))}
          </nav>
          <button onClick={() => setView("cart")} className={`relative ml-auto grid size-11 place-items-center rounded-full ${soft} text-[var(--sf)]`} aria-label={`Carrito (${count})`}>
            <ShoppingCart className="size-[22px]" aria-hidden />
            {loaded && count > 0 && <span className="absolute -right-0.5 -top-0.5 grid min-w-5 place-items-center rounded-full bg-danger px-1 text-[11px] font-bold leading-5 text-white">{count}</span>}
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 pt-4">
        {view === "home" && (
          <>
            <form className="flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); go({ q: search.trim(), c: categoryId }); }} role="search">
              <span className="relative block flex-1">
                <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
                <input className="h-12 w-full rounded-full border border-line bg-white pl-11 pr-4 text-[15px] shadow-card outline-none focus:border-[var(--sf)]" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Buscar productos…" aria-label="Buscar productos" />
              </span>
              <button type="button" onClick={() => setSheet(true)} className="grid size-12 shrink-0 place-items-center rounded-full border border-line bg-white text-ink shadow-card" aria-label="Filtrar por categoría"><SlidersHorizontal className="size-5" aria-hidden /></button>
            </form>

            {showHero && <Hero info={info} />}

            {roots.length > 0 && (
              <nav aria-label="Categorías" className="mt-5">
                <ul className="flex gap-3 overflow-x-auto pb-2">
                  <CatBubble label="Todo" icon={LayoutGrid} active={!categoryId} onClick={() => go({ q })} />
                  {roots.map((c) => <CatBubble key={c.id} label={c.name} icon={categoryIcon(c.name)} active={activeRootId === c.id} onClick={() => go({ q, c: c.id })} />)}
                </ul>
                {subcats.length > 0 && (
                  <div className="mt-1 flex gap-2 overflow-x-auto pb-1">
                    {subcats.map((c) => (
                      <button key={c.id} onClick={() => go({ q, c: c.id })} className={`shrink-0 rounded-full border px-3.5 py-1.5 text-[13px] font-medium ${categoryId === c.id ? "border-[var(--sf)] bg-[var(--sf)] text-white" : "border-line-strong bg-white text-body"}`}>{c.name} <span className="opacity-60">({c.products})</span></button>
                    ))}
                  </div>
                )}
              </nav>
            )}

            <div id="productos" className="mb-3 mt-5 flex items-center justify-between scroll-mt-24">
              <h2 className="flex items-center gap-2 text-[19px] font-extrabold tracking-tight"><span className="h-6 w-1.5 rounded-full bg-[var(--sf)]" aria-hidden />{q || categoryId ? "Resultados" : "Productos destacados"}</h2>
              {(q || categoryId) && <button className="text-[14px] font-semibold text-[var(--sf)]" onClick={() => go({})}>Ver todos <ArrowRight className="inline size-4" aria-hidden /></button>}
            </div>

            {items.length === 0 ? (
              <div className="grid place-items-center rounded-3xl border border-dashed border-line-strong bg-white py-20 text-center">
                <Package className="mb-3 size-9 text-ink-3" aria-hidden />
                <p className="font-semibold">No hay productos para mostrar</p>
                <p className="mt-1 text-[13px] text-ink-2">Prueba con otra búsqueda o categoría.</p>
              </div>
            ) : (
              <ul className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 lg:grid-cols-4">
                {items.map((p) => <ProductCard key={p.id} p={p} showStock={info.showStock} fav={isFav(p.id)} onFav={() => toggleFav(p)} onAdd={add} />)}
              </ul>
            )}

            {(hasCursor || nextCursor) && (
              <div className="mt-8 flex items-center justify-between text-[14px] font-semibold text-[var(--sf)]">
                {hasCursor ? <Link href={`/tienda/${slug}${new URLSearchParams(Object.entries({ q, c: categoryId }).filter(([, v]) => v)).toString() ? `?${new URLSearchParams(Object.entries({ q, c: categoryId }).filter(([, v]) => v))}` : ""}`}><ArrowLeft className="mr-1 inline size-4" aria-hidden />Volver al inicio</Link> : <span />}
                {nextCursor && <Link href={`/tienda/${slug}?${new URLSearchParams(Object.entries({ q, c: categoryId, cursor: nextCursor }).filter(([, v]) => v))}`}>Ver más <ArrowRight className="inline size-4" aria-hidden /></Link>}
              </div>
            )}
          </>
        )}

        {view === "cart" && <CartScreen cart={cart} setCart={setCart} totals={totals} onBack={() => setView("home")} onNext={() => setView("checkout")} />}
        {view === "checkout" && (
          <CheckoutScreen
            slug={slug} info={info} cart={cart} totals={totals} onBack={() => setView("cart")}
            onDone={(r) => { setDone(r); setPast((p) => [{ code: r.code, total: r.total, at: new Date().toISOString(), lines: cart.length }, ...p].slice(0, 30)); setCart([]); setView("done"); }}
          />
        )}
        {view === "done" && done && <DoneScreen info={info} done={done} onHome={() => go({})} onOrders={() => setView("orders")} />}
        {view === "orders" && <OrdersScreen info={info} past={past} onBack={() => go({})} />}
        {view === "info" && <InfoScreen info={info} favs={favs} onAdd={(p) => add(p, step(p.decimals))} onFav={toggleFav} onBack={() => go({})} />}
      </main>

      {/* Carrito flotante en el inicio */}
      {view === "home" && loaded && count > 0 && (
        <button onClick={() => setView("cart")} className={`fixed bottom-24 right-4 z-20 grid size-14 place-items-center rounded-full shadow-popover md:bottom-8 md:right-8 ${primary}`} aria-label={`Abrir carrito (${count})`}>
          <ShoppingCart className="size-6" aria-hidden />
          <span className="absolute -right-1 -top-1 grid min-w-5 place-items-center rounded-full bg-danger px-1 text-[11px] font-bold leading-5 text-white">{count}</span>
        </button>
      )}

      {/* Barra inferior (móvil) */}
      <nav className="fixed inset-x-3 bottom-3 z-30 mx-auto flex max-w-md items-stretch justify-between rounded-[28px] border border-line bg-white/95 px-2 py-1.5 shadow-popover backdrop-blur md:hidden" aria-label="Navegación">
        {nav.map((n) => {
          const on = navActive(n.id);
          return (
            <button key={n.id} onClick={() => (n.id === "cats" ? setSheet(true) : n.id === "home" ? go({}) : setView(n.id as View))} className={`relative flex flex-1 flex-col items-center gap-0.5 rounded-2xl px-1 py-1.5 text-[11px] font-medium ${on ? "text-[var(--sf)]" : "text-ink-2"}`} aria-current={on ? "page" : undefined}>
              <span className="relative">{n.icon}{n.id === "cart" && loaded && count > 0 && <span className="absolute -right-2 -top-1.5 grid min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-bold leading-4 text-white">{count}</span>}</span>
              {n.label}
              {on && <span className="absolute inset-x-4 -bottom-0.5 h-0.5 rounded-full bg-[var(--sf)]" aria-hidden />}
            </button>
          );
        })}
      </nav>

      {sheet && <CategorySheet info={info} activeId={categoryId} q={q} onPick={(id) => go({ q, c: id })} onClose={() => setSheet(false)} />}
    </div>
  );
}

function Logo({ info, size }: { info: StoreInfo; size: number }) {
  return info.logoUrl
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={info.logoUrl} alt={`Logo de ${info.title}`} style={{ height: size, maxWidth: size * 2.2 }} className="w-auto shrink-0 object-contain" />
    : <span style={{ width: size, height: size }} className="grid shrink-0 place-items-center rounded-full bg-[var(--sf)] text-[18px] font-extrabold text-white" aria-hidden>{info.title.trim().charAt(0).toUpperCase()}</span>;
}

function Hero({ info }: { info: StoreInfo }) {
  const title = info.bannerTitle || `Bienvenido a ${info.title}`;
  const text = info.bannerText || info.tagline;
  return (
    <section className="relative mt-4 overflow-hidden rounded-3xl p-5 sm:p-8" style={{ background: "linear-gradient(120deg, color-mix(in srgb, var(--sf) 16%, white), color-mix(in srgb, var(--sf) 5%, white))" }}>
      <div className="relative z-10 max-w-[62%] sm:max-w-[55%]">
        <h1 className="text-[26px] font-extrabold leading-[1.1] tracking-tight sm:text-[38px]">{title}</h1>
        {text && <p className="mt-2 text-[14px] text-body sm:text-[16px]">{text}</p>}
        <a href="#productos" className={`mt-4 inline-flex h-11 items-center gap-2 rounded-full px-5 text-[14px] font-semibold shadow-card ${primary}`}>Comprar ahora <ArrowRight className="size-4" aria-hidden /></a>
      </div>
      <div className="absolute inset-y-0 right-0 flex w-[42%] items-center justify-center p-3 sm:w-[40%]">
        {info.bannerImageUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={info.bannerImageUrl} alt="" className="max-h-full max-w-full object-contain drop-shadow-xl" />
          : info.logoUrl
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={info.logoUrl} alt="" className="max-h-[70%] max-w-[80%] object-contain opacity-90" />
            : <Store className="size-24 text-[var(--sf)] opacity-25" aria-hidden />}
      </div>
      {info.bannerBadge && <span className="absolute right-3 top-3 z-10 grid size-[74px] rotate-6 place-items-center rounded-full bg-[var(--sf)] p-2 text-center text-[13px] font-extrabold leading-tight text-white shadow-popover">{info.bannerBadge}</span>}
    </section>
  );
}

function CatBubble({ label, icon: Icon, active, onClick }: { label: string; icon: typeof Boxes; active: boolean; onClick: () => void }) {
  return (
    <li className="w-[78px] shrink-0">
      <button onClick={onClick} className="flex w-full flex-col items-center gap-1.5" aria-pressed={active}>
        <span className={`grid size-[62px] place-items-center rounded-[22px] border ${active ? "border-transparent bg-[var(--sf)] text-white shadow-card" : `border-line ${soft} text-[var(--sf)]`}`}><Icon className="size-7" aria-hidden /></span>
        <span className={`line-clamp-2 text-center text-[12px] font-medium leading-tight ${active ? "text-ink" : "text-body"}`}>{label}</span>
        {active && <span className="h-0.5 w-8 rounded-full bg-[var(--sf)]" aria-hidden />}
      </button>
    </li>
  );
}

function ProductCard({ p, showStock, fav, onFav, onAdd }: { p: StoreProduct; showStock: boolean; fav: boolean; onFav: () => void; onAdd: (p: StoreProduct, qty: number) => void }) {
  const s = step(p.decimals);
  const [qty, setQty] = useState(s);
  const [added, setAdded] = useState(false);
  const top = p.tiers[p.tiers.length - 1];
  const max = p.available != null ? Number(p.available) : Infinity;
  return (
    <li className="flex flex-col overflow-hidden rounded-3xl border border-line bg-white shadow-card">
      <div className="relative aspect-square bg-gradient-to-b from-white to-neutral-soft">
        {p.thumbUrl
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={p.thumbUrl} alt={p.name} loading="lazy" className="size-full object-contain p-3" />
          : <div className="grid size-full place-items-center text-ink-3"><Package className="size-12" aria-hidden /></div>}
        <span className={`absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${p.inStock ? "bg-success-soft text-success" : "bg-ink text-white"}`}>
          {p.inStock ? <CheckCircle2 className="size-3.5" aria-hidden /> : null}{p.inStock ? "En stock" : "Agotado"}
        </span>
        <button onClick={onFav} className="absolute right-2 top-2 grid size-9 place-items-center rounded-full bg-white/80 text-ink-2 backdrop-blur" aria-label={fav ? "Quitar de favoritos" : "Guardar en favoritos"} aria-pressed={fav}>
          <Heart className={`size-[18px] ${fav ? "fill-danger text-danger" : ""}`} aria-hidden />
        </button>
      </div>
      <div className="flex flex-1 flex-col p-3">
        <h3 className="line-clamp-2 min-h-[2.5rem] text-[15px] font-semibold leading-snug" title={p.name}>{p.name}</h3>
        <span className="text-[11px] text-ink-3">{p.code}{showStock && p.available != null && p.inStock ? ` · ${qtyText(Number(p.available))} disp.` : ""}</span>
        <div className="mt-1.5">
          <span className="text-[22px] font-extrabold tracking-tight">Bs {unitMoney(base(p.tiers))}</span>
          <span className="ml-1 text-[12px] text-ink-2">/ {p.unit}</span>
        </div>
        {p.tiers.length > 1 && top && (
          <span className={`mt-1 inline-flex w-fit items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-semibold ${soft} text-[var(--sf)]`}>
            <Tag className="size-3" aria-hidden />Desde {qtyText(Number(top.minQuantity))}: Bs {unitMoney(Number(top.unitPrice))} c/u
          </span>
        )}
        <div className="mt-auto flex items-center gap-2 pt-3">
          <div className="inline-flex h-10 items-center rounded-full border border-line-strong bg-white">
            <button className="grid size-9 place-items-center text-ink-2 disabled:opacity-40" onClick={() => setQty((v) => Math.max(s, Math.round((v - s) * 100) / 100))} disabled={!p.inStock || qty <= s} aria-label="Menos"><Minus className="size-4" aria-hidden /></button>
            <input className="w-9 bg-transparent text-center text-[14px] font-semibold outline-none" inputMode="decimal" value={qty} onChange={(e) => { const v = Number(e.target.value.replace(",", ".")); if (Number.isFinite(v) && v > 0) setQty(Math.min(v, max)); }} aria-label="Cantidad" disabled={!p.inStock} />
            <button className="grid size-9 place-items-center text-ink-2 disabled:opacity-40" onClick={() => setQty((v) => Math.min(max, Math.round((v + s) * 100) / 100))} disabled={!p.inStock || qty >= max} aria-label="Más"><Plus className="size-4" aria-hidden /></button>
          </div>
          <button className={`inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-2 text-[13px] font-semibold disabled:cursor-not-allowed disabled:bg-neutral-soft disabled:text-ink-3 ${primary}`} disabled={!p.inStock}
            onClick={() => { onAdd(p, qty); setQty(s); setAdded(true); setTimeout(() => setAdded(false), 1200); }}>
            {added ? <><CheckCircle2 className="size-4" aria-hidden />Agregado</> : <><ShoppingCart className="size-4" aria-hidden />Agregar</>}
          </button>
        </div>
      </div>
    </li>
  );
}

function ScreenHead({ icon, title, text, onBack }: { icon: ReactNode; title: string; text: string; onBack: () => void }) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <button onClick={onBack} className="grid size-10 shrink-0 place-items-center rounded-full border border-line bg-white" aria-label="Volver"><ArrowLeft className="size-5" aria-hidden /></button>
      <span className={`grid size-12 shrink-0 place-items-center rounded-2xl ${soft} text-[var(--sf)]`}>{icon}</span>
      <div className="min-w-0"><h1 className="text-[22px] font-extrabold leading-tight tracking-tight">{title}</h1><p className="text-[13px] text-ink-2">{text}</p></div>
    </div>
  );
}

function Steps({ current }: { current: 1 | 2 | 3 }) {
  const steps = ["Carrito", "Entrega", "Listo"];
  return (
    <ol className="mb-5 flex items-center" aria-label="Pasos">
      {steps.map((l, i) => {
        const n = i + 1, on = n <= current;
        return (
          <li key={l} className="flex flex-1 items-center last:flex-none">
            <span className="flex flex-col items-center gap-1">
              <span className={`grid size-9 place-items-center rounded-full text-[13px] font-bold ${on ? "bg-[var(--sf)] text-white" : "bg-neutral-soft text-ink-3"}`}>{n < current ? <CheckCircle2 className="size-5" aria-hidden /> : n}</span>
              <span className={`text-[12px] font-medium ${on ? "text-[var(--sf)]" : "text-ink-3"}`}>{l}</span>
            </span>
            {i < steps.length - 1 && <span className={`mx-2 mb-5 h-0.5 flex-1 rounded-full ${n < current ? "bg-[var(--sf)]" : "bg-line-strong"}`} aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

function Summary({ totals, shipping }: { totals: { list: number; total: number; discount: number }; shipping: string }) {
  return (
    <section className="overflow-hidden rounded-3xl border border-line bg-white shadow-card">
      <dl className="grid gap-2.5 p-4 text-[14px]">
        <div className="flex justify-between"><dt className="text-body">Subtotal</dt><dd className="font-semibold">Bs {money(totals.list)}</dd></div>
        <div className="flex justify-between"><dt className="text-body">Descuento por cantidad</dt><dd className="font-semibold text-success">- Bs {money(totals.discount)}</dd></div>
        <div className="flex justify-between"><dt className="text-body">Envío</dt><dd className="font-semibold">{shipping}</dd></div>
      </dl>
      <div className={`flex items-center justify-between px-4 py-3.5 ${soft}`}>
        <span className="text-[16px] font-bold">Total a pagar</span>
        <span className="text-[24px] font-extrabold text-[var(--sf)]">Bs {money(totals.total)}</span>
      </div>
    </section>
  );
}

function CartScreen({ cart, setCart, totals, onBack, onNext }: { cart: CartItem[]; setCart: (f: (c: CartItem[]) => CartItem[]) => void; totals: { list: number; total: number; discount: number }; onBack: () => void; onNext: () => void }) {
  const change = (id: string, delta: number) => setCart((c) => c.map((x) => (x.id === id ? { ...x, qty: Math.max(step(x.decimals), Math.round((x.qty + delta * step(x.decimals)) * 100) / 100) } : x)));
  return (
    <div className="mx-auto max-w-2xl">
      <ScreenHead icon={<ShoppingCart className="size-6" aria-hidden />} title="Mi carrito" text="Revisa tus productos antes de finalizar" onBack={onBack} />
      {cart.length === 0 ? (
        <div className="grid place-items-center rounded-3xl border border-dashed border-line-strong bg-white py-20 text-center">
          <ShoppingCart className="mb-3 size-10 text-ink-3" aria-hidden />
          <p className="font-semibold">Tu carrito está vacío</p>
          <button onClick={onBack} className={`mt-4 inline-flex h-11 items-center rounded-full px-6 text-[14px] font-semibold ${primary}`}>Ver productos</button>
        </div>
      ) : (
        <>
          <Steps current={1} />
          <ul className="grid gap-3">
            {cart.map((l) => {
              const price = unitPrice(l.tiers, l.qty);
              return (
                <li key={l.id} className="flex gap-3 rounded-3xl border border-line bg-white p-3 shadow-card">
                  <div className="size-24 shrink-0 overflow-hidden rounded-2xl bg-neutral-soft">
                    {l.imageUrl
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={l.imageUrl} alt="" className="size-full object-contain p-1" />
                      : <div className="grid size-full place-items-center text-ink-3"><Package className="size-8" aria-hidden /></div>}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <div className="flex items-start justify-between gap-2">
                      <p className="line-clamp-2 text-[15px] font-semibold leading-snug">{l.name}</p>
                      <button className="grid size-8 shrink-0 place-items-center rounded-full text-ink-3 hover:bg-danger-soft hover:text-danger" aria-label={`Quitar ${l.name}`} onClick={() => setCart((c) => c.filter((x) => x.id !== l.id))}><Trash2 className="size-[18px]" aria-hidden /></button>
                    </div>
                    <span className="inline-flex items-center gap-1 text-[12px] font-medium text-success"><CheckCircle2 className="size-3.5" aria-hidden />En stock</span>
                    <span className="text-[13px] text-ink-2">Bs {unitMoney(price)} / {l.unit}</span>
                    <div className="mt-auto flex items-end justify-between pt-2">
                      <div className="inline-flex h-10 items-center rounded-full border border-line-strong bg-white">
                        <button className="grid size-9 place-items-center text-ink-2" aria-label="Menos" onClick={() => change(l.id, -1)}><Minus className="size-4" aria-hidden /></button>
                        <span className="w-10 text-center text-[14px] font-semibold">{qtyText(l.qty)}</span>
                        <button className="grid size-9 place-items-center text-ink-2" aria-label="Más" onClick={() => change(l.id, 1)}><Plus className="size-4" aria-hidden /></button>
                      </div>
                      <span className="text-right"><span className="block text-[11px] text-ink-2">Subtotal</span><span className="text-[18px] font-extrabold text-[var(--sf)]">Bs {money(price * l.qty)}</span></span>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="mt-4"><Summary totals={totals} shipping="A coordinar" /></div>
          <button onClick={onNext} className={`mt-4 inline-flex h-14 w-full items-center justify-center gap-2 rounded-full text-[16px] font-semibold shadow-popover ${primary}`}>Continuar <ArrowRight className="size-5" aria-hidden /></button>
          <p className="mt-3 flex items-center justify-center gap-1.5 text-[12px] text-ink-3"><Lock className="size-3.5" aria-hidden />Tu pedido se confirma por WhatsApp; no se cobra nada ahora.</p>
        </>
      )}
    </div>
  );
}

function CheckoutScreen({ slug, info, cart, totals, onBack, onDone }: { slug: string; info: StoreInfo; cart: CartItem[]; totals: { list: number; total: number; discount: number }; onBack: () => void; onDone: (r: StoreOrderResult) => void }) {
  const [f, setF] = useState({ customerName: "", phone: "", email: "", deliveryMethod: "PICKUP" as "PICKUP" | "DELIVERY", pickupPoint: info.branches[0]?.name ?? "", address: "", notes: "" });
  const [loc, setLoc] = useState<{ lat: number; lng: number } | null>(null);
  const [locBusy, setLocBusy] = useState(false);
  const [locErr, setLocErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const field = "h-12 w-full rounded-2xl border border-line-strong bg-white px-4 text-[15px] outline-none focus:border-[var(--sf)]";

  function locate() {
    setLocErr(null);
    if (!navigator.geolocation) return setLocErr("Tu navegador no permite obtener la ubicación.");
    setLocBusy(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setLoc({ lat: p.coords.latitude, lng: p.coords.longitude }); setLocBusy(false); },
      () => { setLocErr("No pudimos obtener tu ubicación. Escribe tu dirección."); setLocBusy(false); },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErrors([]);
    setBusy(true);
    try {
      const delivery = f.deliveryMethod === "DELIVERY";
      const res = await fetch(`/tienda/${slug}/pedido`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: f.customerName, phone: f.phone, email: f.email || undefined, deliveryMethod: f.deliveryMethod, notes: f.notes || undefined,
          address: delivery ? f.address : undefined, pickupPoint: !delivery && f.pickupPoint ? f.pickupPoint : undefined, location: delivery && loc ? loc : undefined,
          lines: cart.map((l) => ({ productId: l.id, quantity: l.qty })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const r = data as StoreOrderResult;
        window.open(r.whatsappUrl, "_blank", "noopener");
        onDone(r);
        return;
      }
      if (res.status === 409 && Array.isArray(data.errors)) setErrors(data.errors as string[]);
      else if (res.status === 429) setErrors(["Hiciste muchos pedidos seguidos. Intenta de nuevo en un rato."]);
      else if (res.status === 400) setErrors(["Revisa tus datos: nombre, teléfono y, si es a domicilio, la dirección."]);
      else setErrors(["No pudimos enviar tu pedido. Intenta de nuevo."]);
    } catch {
      setErrors(["No hay conexión. Intenta de nuevo."]);
    }
    setBusy(false);
  }

  if (cart.length === 0) return <div className="mx-auto max-w-2xl"><ScreenHead icon={<Truck className="size-6" aria-hidden />} title="Confirmar pedido" text="Tu carrito está vacío" onBack={onBack} /></div>;
  const card = "rounded-3xl border border-line bg-white p-4 shadow-card";
  const option = (on: boolean) => `rounded-3xl border bg-white p-4 shadow-card ${on ? "border-[var(--sf)] ring-2 ring-[color-mix(in_srgb,var(--sf)_25%,transparent)]" : "border-line"}`;
  return (
    <form onSubmit={submit} className="mx-auto max-w-2xl">
      <ScreenHead icon={<CheckCircle2 className="size-6" aria-hidden />} title="Confirmar tu pedido" text="Revisa los datos y elige cómo lo recibes" onBack={onBack} />
      <Steps current={2} />

      <section className={card}>
        <h2 className="mb-3 text-[16px] font-bold">Datos del cliente</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-[12px] font-medium text-ink-2 sm:col-span-2">Tu nombre<input className={`${field} mt-1`} value={f.customerName} onChange={set("customerName")} required minLength={2} maxLength={80} autoComplete="name" /></label>
          <label className="block text-[12px] font-medium text-ink-2">Teléfono / WhatsApp<input className={`${field} mt-1`} value={f.phone} onChange={set("phone")} required inputMode="tel" maxLength={20} autoComplete="tel" placeholder="Ej.: 71234567" /></label>
          <label className="block text-[12px] font-medium text-ink-2">Correo (opcional)<input className={`${field} mt-1`} type="email" value={f.email} onChange={set("email")} maxLength={120} autoComplete="email" /></label>
        </div>
      </section>

      <h2 className="mb-2 mt-5 flex items-center gap-2 text-[16px] font-bold"><Truck className="size-5 text-[var(--sf)]" aria-hidden />Opciones de entrega</h2>
      <div className="grid gap-3">
        <label className={option(f.deliveryMethod === "PICKUP")}>
          <span className="flex items-start gap-3">
            <input type="radio" name="dm" className="mt-1 size-5 accent-[var(--sf)]" checked={f.deliveryMethod === "PICKUP"} onChange={() => setF((x) => ({ ...x, deliveryMethod: "PICKUP" }))} />
            <Store className="mt-0.5 size-8 shrink-0 text-[var(--sf)]" aria-hidden />
            <span className="flex-1"><span className="flex items-center justify-between"><span className="text-[15px] font-bold">Recojo en sucursal</span><span className="rounded-full bg-success-soft px-2.5 py-0.5 text-[12px] font-semibold text-success">Gratis</span></span><span className="block text-[13px] text-ink-2">Retira tu pedido en nuestra tienda</span></span>
          </span>
          {f.deliveryMethod === "PICKUP" && (
            <span className="mt-3 block">
              {info.branches.length > 1 ? (
                <select className={field} value={f.pickupPoint} onChange={set("pickupPoint")} aria-label="Sucursal de retiro">
                  {info.branches.map((b) => <option key={b.id} value={b.name}>{b.name}{b.address ? ` — ${b.address}` : ""}</option>)}
                </select>
              ) : (info.branches[0]?.address || info.pickupAddress) && <span className={`flex items-center gap-2 rounded-2xl px-3.5 py-3 text-[13px] text-body ${soft}`}><MapPin className="size-4 shrink-0 text-[var(--sf)]" aria-hidden />{info.pickupAddress || info.branches[0]?.address}</span>}
            </span>
          )}
        </label>

        <label className={option(f.deliveryMethod === "DELIVERY")}>
          <span className="flex items-start gap-3">
            <input type="radio" name="dm" className="mt-1 size-5 accent-[var(--sf)]" checked={f.deliveryMethod === "DELIVERY"} onChange={() => setF((x) => ({ ...x, deliveryMethod: "DELIVERY" }))} />
            <MapPin className="mt-0.5 size-8 shrink-0 text-[var(--sf)]" aria-hidden />
            <span className="flex-1"><span className="flex items-center justify-between"><span className="text-[15px] font-bold">Enviar a mi domicilio</span><span className="rounded-full bg-warning-soft px-2.5 py-0.5 text-[12px] font-semibold text-warning">A coordinar</span></span><span className="block text-[13px] text-ink-2">{info.deliveryNote || "Usa tu ubicación actual o escribe tu dirección"}</span></span>
          </span>
          {f.deliveryMethod === "DELIVERY" && (
            <span className="mt-3 grid gap-2.5">
              <input className={field} value={f.address} onChange={set("address")} required minLength={5} maxLength={200} placeholder="Dirección de entrega" aria-label="Dirección de entrega" autoComplete="street-address" />
              <button type="button" onClick={locate} disabled={locBusy} className={`inline-flex h-11 items-center justify-center gap-2 rounded-2xl text-[14px] font-semibold text-[var(--sf)] ${soft}`}>
                {locBusy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <LocateFixed className="size-4" aria-hidden />}{loc ? "Ubicación obtenida ✓ (actualizar)" : "Usar mi ubicación actual"}
              </button>
              {loc && <a className="text-[12px] font-medium text-[var(--sf)] underline" href={`https://maps.google.com/?q=${loc.lat},${loc.lng}`} target="_blank" rel="noopener noreferrer">Ver en el mapa</a>}
              {locErr && <span role="alert" className="text-[12px] text-danger">{locErr}</span>}
            </span>
          )}
        </label>
      </div>

      <label className={`${card} mt-3 block text-[12px] font-medium text-ink-2`}>Nota para la tienda (opcional)<input className={`${field} mt-1`} value={f.notes} onChange={set("notes")} maxLength={300} placeholder="Horario, referencias…" /></label>

      <h2 className="mb-2 mt-5 text-[16px] font-bold">Resumen del pedido</h2>
      <section className={card}>
        <ul className="divide-y divide-line">
          {cart.map((l) => (
            <li key={l.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
              <span className="size-12 shrink-0 overflow-hidden rounded-xl bg-neutral-soft">
                {l.imageUrl
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={l.imageUrl} alt="" className="size-full object-contain" />
                  : <span className="grid size-full place-items-center text-ink-3"><Package className="size-5" aria-hidden /></span>}
              </span>
              <span className="min-w-0 flex-1"><span className="line-clamp-1 block text-[14px] font-medium">{l.name}</span><span className="text-[12px] text-ink-2">x{qtyText(l.qty)}</span></span>
              <span className="text-[14px] font-bold">Bs {money(unitPrice(l.tiers, l.qty) * l.qty)}</span>
            </li>
          ))}
        </ul>
      </section>
      <div className="mt-3"><Summary totals={totals} shipping={f.deliveryMethod === "PICKUP" ? "Bs 0,00" : "A coordinar"} /></div>

      {errors.length > 0 && <ul role="alert" className="mt-3 list-disc rounded-2xl bg-danger-soft py-3 pl-8 pr-4 text-[13px] text-danger">{errors.map((m) => <li key={m}>{m}</li>)}</ul>}
      <button className={`mt-4 inline-flex h-14 w-full items-center justify-center gap-2.5 rounded-full text-[16px] font-semibold shadow-popover disabled:opacity-60 ${primary}`} disabled={busy}>
        {busy ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <MessageCircle className="size-5" aria-hidden />}Confirmar pedido por WhatsApp <ArrowRight className="size-5" aria-hidden />
      </button>
      <p className="mt-3 flex items-center justify-center gap-1.5 text-[12px] text-ink-3"><Lock className="size-3.5" aria-hidden />Compra segura: el pago y la entrega se acuerdan con la tienda.</p>
    </form>
  );
}

function DoneScreen({ info, done, onHome, onOrders }: { info: StoreInfo; done: StoreOrderResult; onHome: () => void; onOrders: () => void }) {
  return (
    <div className="mx-auto max-w-md pt-4">
      <Steps current={3} />
      <div className="flex flex-col items-center gap-3 rounded-3xl border border-line bg-white px-6 py-10 text-center shadow-card">
        <span className={`grid size-20 place-items-center rounded-full ${soft}`}><CheckCircle2 className="size-12 text-[var(--sf)]" aria-hidden /></span>
        <h1 className="text-[24px] font-extrabold tracking-tight">¡Pedido {done.code} enviado!</h1>
        <p className="text-[14px] text-body">Total estimado: <strong>Bs {money(Number(done.total))}</strong>. Abrimos WhatsApp para que lo confirmes con {info.title}. Si no se abrió, usa el botón.</p>
        <a href={done.whatsappUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex h-12 items-center gap-2 rounded-full bg-success px-6 text-[15px] font-semibold text-white hover:opacity-90"><MessageCircle className="size-5" aria-hidden />Abrir WhatsApp</a>
        <button onClick={onOrders} className="text-[14px] font-semibold text-[var(--sf)]">Ver mis pedidos</button>
        <button onClick={onHome} className="text-[13px] text-ink-2 hover:underline">Seguir comprando</button>
      </div>
    </div>
  );
}

function OrdersScreen({ info, past, onBack }: { info: StoreInfo; past: PastOrder[]; onBack: () => void }) {
  return (
    <div className="mx-auto max-w-2xl">
      <ScreenHead icon={<ClipboardList className="size-6" aria-hidden />} title="Mis pedidos" text="Los pedidos que hiciste desde este dispositivo" onBack={onBack} />
      {past.length === 0 ? (
        <div className="grid place-items-center rounded-3xl border border-dashed border-line-strong bg-white py-20 text-center"><ClipboardList className="mb-3 size-10 text-ink-3" aria-hidden /><p className="font-semibold">Aún no hiciste pedidos</p></div>
      ) : (
        <ul className="grid gap-3">
          {past.map((o) => (
            <li key={o.code} className="flex items-center gap-3 rounded-3xl border border-line bg-white p-4 shadow-card">
              <span className={`grid size-12 shrink-0 place-items-center rounded-2xl ${soft} text-[var(--sf)]`}><ClipboardList className="size-6" aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-bold">{o.code}</span>
                <span className="text-[12px] text-ink-2">{new Date(o.at).toLocaleDateString("es-BO", { day: "2-digit", month: "short", year: "numeric" })} · {o.lines} producto{o.lines === 1 ? "" : "s"}</span>
              </span>
              <span className="text-right"><span className="block text-[16px] font-extrabold">Bs {money(Number(o.total))}</span>
                <a className="text-[12px] font-semibold text-[var(--sf)]" href={`https://wa.me/${info.whatsapp}?text=${encodeURIComponent(`Hola, consulto por mi pedido ${o.code}.`)}`} target="_blank" rel="noopener noreferrer">Consultar</a>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function InfoScreen({ info, favs, onAdd, onFav, onBack }: { info: StoreInfo; favs: StoreProduct[]; onAdd: (p: StoreProduct) => void; onFav: (p: StoreProduct) => void; onBack: () => void }) {
  return (
    <div className="mx-auto max-w-2xl">
      <ScreenHead icon={<Store className="size-6" aria-hidden />} title={info.title} text={info.company} onBack={onBack} />
      <section className="grid gap-3 rounded-3xl border border-line bg-white p-5 shadow-card">
        <div className="flex items-center gap-3"><Logo info={info} size={56} /><div><p className="text-[16px] font-bold">{info.title}</p>{info.tagline && <p className="text-[13px] text-ink-2">{info.tagline}</p>}</div></div>
        {info.branches.length > 0
          ? info.branches.map((b) => <p key={b.id} className="flex items-start gap-2 text-[14px] text-body"><MapPin className="mt-0.5 size-4 shrink-0 text-[var(--sf)]" aria-hidden /><span><strong>{b.name}</strong>{b.address ? ` — ${b.address}` : ""}</span></p>)
          : info.pickupAddress && <p className="flex items-start gap-2 text-[14px] text-body"><MapPin className="mt-0.5 size-4 shrink-0 text-[var(--sf)]" aria-hidden />{info.pickupAddress}</p>}
        {info.deliveryNote && <p className="flex items-start gap-2 text-[14px] text-body"><Truck className="mt-0.5 size-4 shrink-0 text-[var(--sf)]" aria-hidden />{info.deliveryNote}</p>}
        <a href={`https://wa.me/${info.whatsapp}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-success text-[15px] font-semibold text-white hover:opacity-90"><MessageCircle className="size-5" aria-hidden />Escribir por WhatsApp</a>
      </section>

      <h2 className="mb-2 mt-6 flex items-center gap-2 text-[18px] font-extrabold"><Heart className="size-5 text-danger" aria-hidden />Mis favoritos</h2>
      {favs.length === 0 ? <p className="rounded-3xl border border-dashed border-line-strong bg-white p-6 text-center text-[13px] text-ink-2">Toca el corazón de un producto para guardarlo aquí.</p> : (
        <ul className="grid gap-3">
          {favs.map((p) => (
            <li key={p.id} className="flex items-center gap-3 rounded-3xl border border-line bg-white p-3 shadow-card">
              <span className="size-16 shrink-0 overflow-hidden rounded-2xl bg-neutral-soft">
                {p.thumbUrl
                  // eslint-disable-next-line @next/next/no-img-element
                  ? <img src={p.thumbUrl} alt="" className="size-full object-contain p-1" />
                  : <span className="grid size-full place-items-center text-ink-3"><Package className="size-6" aria-hidden /></span>}
              </span>
              <span className="min-w-0 flex-1"><span className="line-clamp-2 block text-[14px] font-semibold leading-snug">{p.name}</span><span className="text-[14px] font-extrabold text-[var(--sf)]">Bs {unitMoney(base(p.tiers))}</span></span>
              <button className={`grid size-10 place-items-center rounded-full disabled:opacity-40 ${primary}`} disabled={!p.inStock} onClick={() => onAdd(p)} aria-label={`Agregar ${p.name}`}><Plus className="size-5" aria-hidden /></button>
              <button className="grid size-10 place-items-center rounded-full text-ink-3 hover:bg-danger-soft hover:text-danger" onClick={() => onFav(p)} aria-label="Quitar de favoritos"><X className="size-5" aria-hidden /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CategorySheet({ info, activeId, q, onPick, onClose }: { info: StoreInfo; activeId: string; q: string; onPick: (id: string) => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const roots = info.categories.filter((c) => !c.parentId);
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink/40 md:items-center" onClick={onClose} role="dialog" aria-modal="true" aria-label="Categorías">
      <div className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-t-[32px] bg-white shadow-popover md:rounded-3xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 className="text-[18px] font-extrabold">Categorías</h2>
          <button onClick={onClose} className="grid size-9 place-items-center rounded-full bg-neutral-soft" aria-label="Cerrar"><X className="size-[18px]" aria-hidden /></button>
        </div>
        <div className="overflow-y-auto px-3 py-2">
          <button onClick={() => onPick("")} className={`flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-[15px] font-semibold ${!activeId ? `${soft} text-[var(--sf)]` : ""}`}><LayoutGrid className="size-5" aria-hidden />Todo{q ? <span className="text-[12px] font-normal text-ink-2"> (con «{q}»)</span> : null}</button>
          {roots.map((r) => {
            const Icon = categoryIcon(r.name);
            return (
              <div key={r.id}>
                <button onClick={() => onPick(r.id)} className={`flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left text-[15px] font-semibold ${activeId === r.id ? `${soft} text-[var(--sf)]` : ""}`}><Icon className="size-5 text-[var(--sf)]" aria-hidden /><span className="flex-1">{r.name}</span><span className="text-[12px] font-normal text-ink-3">{r.products}</span></button>
                {info.categories.filter((c) => c.parentId === r.id).map((c) => (
                  <button key={c.id} onClick={() => onPick(c.id)} className={`flex w-full items-center gap-3 rounded-xl py-2 pl-11 pr-3 text-left text-[14px] ${activeId === c.id ? `${soft} font-semibold text-[var(--sf)]` : "text-body"}`}><span className="flex-1">{c.name}</span><span className="text-[12px] text-ink-3">{c.products}</span></button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
