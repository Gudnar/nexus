"use client";

import type { StorefrontSettings, WebOrderStatus, WebOrderView } from "@erp/contracts";
import { ExternalLink, Loader2, MessageCircle, Store } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { btnPrimary, btnSecondary, Card, EmptyState, inputCls, StatusBadge } from "@/components/ui";
import { bff, errorText, type ApiResult } from "@/lib/client-api";

interface Props {
  slug: string;
  initial: StorefrontSettings;
  orders: WebOrderView[];
  lists: { id: string; name: string; currency: string }[];
  warehouses: { id: string; name: string }[];
  can: { edit: boolean; attend: boolean };
}

const STATUS: Record<WebOrderStatus, [string, "info" | "warning" | "success" | "neutral" | "danger"]> = {
  NEW: ["Nuevo", "info"], CONTACTED: ["Contactado", "warning"], CONFIRMED: ["Confirmado", "success"], DELIVERED: ["Entregado", "neutral"], CANCELLED: ["Cancelado", "danger"],
};
const money = (v: string | number) => new Intl.NumberFormat("es-BO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v));
const when = (iso: string) => new Date(iso).toLocaleString("es-BO", { dateStyle: "short", timeStyle: "short", timeZone: "America/La_Paz" });

function Field({ label, hint, children, className = "" }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-xs font-medium text-ink-2">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-3">{hint}</span>}
    </label>
  );
}

export function EcommerceManager({ slug, initial, orders, lists, warehouses, can }: Props) {
  const [tab, setTab] = useState<"orders" | "settings">(orders.length || initial.enabled ? "orders" : "settings");
  const open = orders.filter((o) => o.status === "NEW" || o.status === "CONTACTED").length;
  return (
    <>
      <div className="mb-4 flex gap-1 border-b border-line" role="tablist">
        {([["orders", `Pedidos${open ? ` (${open})` : ""}`], ["settings", "Configuración"]] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`-mb-px border-b-2 px-4 py-2.5 text-[13px] font-medium ${tab === k ? "border-brand text-brand" : "border-transparent text-ink-2 hover:text-ink"}`}>{l}</button>
        ))}
      </div>
      {tab === "orders" ? <Orders orders={orders} can={can} /> : <Settings slug={slug} initial={initial} lists={lists} warehouses={warehouses} canEdit={can.edit} />}
    </>
  );
}

function Orders({ orders, can }: { orders: WebOrderView[]; can: Props["can"] }) {
  const router = useRouter();
  const [filter, setFilter] = useState<"" | WebOrderStatus>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const rows = orders.filter((o) => !filter || o.status === filter);

  // La lista se actualiza sola cada 30 s mientras la pestaña está visible, y al volver a ella.
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") router.refresh(); };
    const t = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", tick); };
  }, [router]);

  async function run(id: string, call: () => Promise<ApiResult>, ok: string) {
    setBusy(id); setMsg(null);
    const r = await call();
    setBusy(null);
    if (r.ok) { setMsg({ ok: true, text: ok }); router.refresh(); } else setMsg({ ok: false, text: errorText(r) });
  }
  const setStatus = (o: WebOrderView, status: WebOrderStatus) => run(o.id, () => bff(`/bff/api/storefront/orders/${o.id}`, "PATCH", { status }), `Pedido ${o.code}: ${STATUS[status][0].toLowerCase()}.`);
  const toSale = (o: WebOrderView) => {
    if (!window.confirm(`¿Crear una venta en borrador con el pedido ${o.code}? Se vuelve a calcular con los precios actuales y el cobro y el descuento de stock se hacen al confirmarla en Ventas.`)) return;
    void run(o.id, () => bff(`/bff/api/storefront/orders/${o.id}/sale`, "POST"), `Pedido ${o.code}: venta en borrador creada. Ábrela en Ventas para cobrarla.`);
  };
  const wa = (o: WebOrderView) => `https://wa.me/${o.phone.replace(/\D/g, "")}?text=${encodeURIComponent(`Hola ${o.customerName}, te escribimos por tu pedido ${o.code}.`)}`;

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 px-5 pt-5">
        <select aria-label="Estado" className={`${inputCls.replace("w-full ", "")} w-[170px]`} value={filter} onChange={(e) => setFilter(e.target.value as "" | WebOrderStatus)}>
          <option value="">Todos los estados</option>
          {(Object.keys(STATUS) as WebOrderStatus[]).map((s) => <option key={s} value={s}>{STATUS[s][0]}</option>)}
        </select>
        <span className="text-[13px] text-ink-2">{rows.length} pedido{rows.length === 1 ? "" : "s"}</span>
      </div>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mx-5 mt-3 rounded-lg px-3.5 py-2.5 text-[13px] ${msg.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}>{msg.text}</p>}
      {rows.length === 0 ? (
        <div className="px-5 pb-6 pt-3"><EmptyState icon={Store} title="Aún no hay pedidos" description="Cuando un cliente envíe un pedido desde tu tienda, aparecerá aquí." /></div>
      ) : (
        <ul className="mt-3 divide-y divide-line-strong/40">
          {rows.map((o) => (
            <li key={o.id} className="grid gap-3 px-5 py-4 md:grid-cols-[1fr_auto]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-ink">{o.code}</span>
                  <StatusBadge tone={STATUS[o.status][1]}>{STATUS[o.status][0]}</StatusBadge>
                  <StatusBadge tone="neutral">{o.deliveryMethod === "DELIVERY" ? "A domicilio" : "Retiro en tienda"}</StatusBadge>
                  {o.sale && <StatusBadge tone="success">Venta {o.sale.code ?? "en borrador"}</StatusBadge>}
                  <span className="text-[12px] text-ink-3">{when(o.createdAt)}</span>
                </div>
                <p className="mt-1 text-[13px] text-body"><strong>{o.customerName}</strong> · {o.phone}{o.email ? ` · ${o.email}` : ""}</p>
                {o.address && <p className="text-[13px] text-ink-2">Entrega: {o.address}</p>}
                {o.notes && <p className="text-[13px] text-ink-2">Nota: {o.notes}</p>}
                <ul className="mt-2 grid gap-0.5 text-[13px] text-ink-2">
                  {o.lines.map((l) => <li key={l.productId}>{l.quantity} × {l.name} <span className="text-ink-3">({l.code})</span> — Bs {money(l.total)}</li>)}
                </ul>
              </div>
              <div className="flex flex-col items-start gap-2 md:items-end">
                <span className="text-[17px] font-semibold">Bs {money(o.total)}</span>
                <div className="flex flex-wrap gap-2">
                  <a className={`${btnSecondary} h-8 px-3`} href={wa(o)} target="_blank" rel="noopener noreferrer"><MessageCircle className="size-3.5" aria-hidden />WhatsApp</a>
                  {can.attend && o.status === "NEW" && <button className={`${btnSecondary} h-8 px-3`} disabled={busy === o.id} onClick={() => setStatus(o, "CONTACTED")}>Marcar contactado</button>}
                  {can.attend && !o.sale && o.status !== "CANCELLED" && o.status !== "DELIVERED" && (
                    <button className={`${btnPrimary} h-8 px-3`} disabled={busy === o.id} onClick={() => toSale(o)}>{busy === o.id && <Loader2 className="size-3.5 animate-spin" aria-hidden />}Crear venta</button>
                  )}
                  {can.attend && o.status === "CONFIRMED" && <button className={`${btnSecondary} h-8 px-3`} disabled={busy === o.id} onClick={() => setStatus(o, "DELIVERED")}>Marcar entregado</button>}
                  {can.attend && (o.status === "NEW" || o.status === "CONTACTED" || o.status === "CONFIRMED") && (
                    <button className={`${btnSecondary} h-8 px-3 text-danger`} disabled={busy === o.id} onClick={() => { if (window.confirm(`¿Cancelar el pedido ${o.code}?`)) void setStatus(o, "CANCELLED"); }}>Cancelar</button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Settings({ slug, initial, lists, warehouses, canEdit }: { slug: string; initial: StorefrontSettings; lists: Props["lists"]; warehouses: Props["warehouses"]; canEdit: boolean }) {
  const router = useRouter();
  const [v, setV] = useState<StorefrontSettings>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof StorefrontSettings>(k: K, val: StorefrontSettings[K]) => setV((s) => ({ ...s, [k]: val }));
  const url = typeof window !== "undefined" ? `${window.location.origin}/tienda/${slug}` : `/tienda/${slug}`;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await bff<StorefrontSettings>("/bff/api/storefront/settings", "PUT", v);
    setBusy(false);
    if (r.ok) { setMsg({ ok: true, text: v.enabled ? "Guardado. Tu tienda está publicada." : "Guardado. La tienda está apagada: nadie puede verla." }); router.refresh(); }
    else setMsg({ ok: false, text: r.status === 400 ? "Revisa los datos: el WhatsApp va solo con dígitos y código de país (p. ej. 59171234567) y el nombre de la tienda es obligatorio." : errorText(r) });
  }

  return (
    <Card>
      <form onSubmit={save} className="grid gap-5 p-5">
        <label className="flex items-start gap-3">
          <input type="checkbox" className="mt-0.5 size-4 accent-brand" checked={v.enabled} disabled={!canEdit} onChange={(e) => set("enabled", e.target.checked)} />
          <span><span className="block text-[14px] font-medium text-ink">Publicar la tienda</span><span className="text-[13px] text-ink-2">Si está apagada, la dirección pública no muestra nada.</span></span>
        </label>
        {v.enabled && (
          <p className="flex flex-wrap items-center gap-2 rounded-lg bg-brand-soft px-3.5 py-2.5 text-[13px] text-brand">
            Dirección de tu tienda: <a className="inline-flex items-center gap-1 font-semibold underline" href={url} target="_blank" rel="noopener noreferrer">{url}<ExternalLink className="size-3.5" aria-hidden /></a>
          </p>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Nombre de la tienda"><input className={inputCls} value={v.title} onChange={(e) => set("title", e.target.value)} minLength={2} maxLength={80} required disabled={!canEdit} /></Field>
          <Field label="Frase corta (opcional)"><input className={inputCls} value={v.tagline} onChange={(e) => set("tagline", e.target.value)} maxLength={160} placeholder="Ej.: Todo para tu mueble" disabled={!canEdit} /></Field>
          <Field label="WhatsApp que recibe los pedidos" hint="Solo dígitos con código de país. Ej.: 59171234567"><input className={inputCls} value={v.whatsapp === "00000000" ? "" : v.whatsapp} onChange={(e) => set("whatsapp", e.target.value.replace(/\D/g, ""))} inputMode="numeric" required disabled={!canEdit} /></Field>
          <Field label="Lista de precios" hint="Los precios que ve el público. Los productos sin precio en esta lista no se publican.">
            <select className={inputCls} value={v.priceListId ?? ""} onChange={(e) => set("priceListId", e.target.value || null)} disabled={!canEdit}>
              <option value="">La primera lista activa</option>
              {lists.map((l) => <option key={l.id} value={l.id}>{l.name} ({l.currency})</option>)}
            </select>
          </Field>
          <Field label="Dirección para retiro en tienda (opcional)"><input className={inputCls} value={v.pickupAddress} onChange={(e) => set("pickupAddress", e.target.value)} maxLength={200} disabled={!canEdit} /></Field>
          <Field label="Aviso de entregas (opcional)" hint="Ej.: Entregas en Sucre de lunes a sábado."><input className={inputCls} value={v.deliveryNote} onChange={(e) => set("deliveryNote", e.target.value)} maxLength={300} disabled={!canEdit} /></Field>
          <Field label="Correo para avisos de pedidos (opcional)" hint="Recibe un correo por cada pedido nuevo. Además, quienes atienden pedidos ven un aviso en la campana del sistema.">
            <input className={inputCls} type="email" value={v.notifyEmail} onChange={(e) => set("notifyEmail", e.target.value)} maxLength={120} placeholder="ventas@tuempresa.com" disabled={!canEdit} />
          </Field>
        </div>

        <fieldset className="grid gap-4 rounded-lg border border-line p-4">
          <legend className="px-1 text-[13px] font-semibold text-ink">Apariencia</legend>
          <div className="grid gap-4 md:grid-cols-2">
            <ImagePicker label="Logo de la empresa" hint="Se muestra en la cabecera de la tienda. Mejor PNG con fondo transparente." url={v.logoUrl} kind="logo" disabled={!canEdit} onChange={(u) => set("logoUrl", u)} round />
            <Field label="Color principal" hint="Botones, precios y acentos de la tienda.">
              <span className="flex items-center gap-2">
                <input type="color" className="h-10 w-14 cursor-pointer rounded-md border border-line-strong bg-surface p-1" value={v.brandColor} onChange={(e) => set("brandColor", e.target.value)} disabled={!canEdit} aria-label="Color principal" />
                <input className={inputCls} value={v.brandColor} onChange={(e) => set("brandColor", e.target.value)} maxLength={7} pattern="#[0-9a-fA-F]{6}" disabled={!canEdit} aria-label="Código del color" />
              </span>
            </Field>
            <Field label="Título del banner (opcional)" hint="Si lo dejas vacío usa «Bienvenido a …».">
              <input className={inputCls} value={v.bannerTitle} onChange={(e) => set("bannerTitle", e.target.value)} maxLength={60} placeholder="Ej.: Todo para tu mueble" disabled={!canEdit} />
            </Field>
            <Field label="Texto del banner (opcional)">
              <input className={inputCls} value={v.bannerText} onChange={(e) => set("bannerText", e.target.value)} maxLength={120} placeholder="Ej.: Calidad, precio y confianza" disabled={!canEdit} />
            </Field>
            <Field label="Sello del banner (opcional)" hint="Ej.: «20% Dscto.». Vacío = sin sello.">
              <input className={inputCls} value={v.bannerBadge} onChange={(e) => set("bannerBadge", e.target.value)} maxLength={20} disabled={!canEdit} />
            </Field>
            <ImagePicker label="Imagen del banner (opcional)" hint="Una foto o ilustración que acompaña el título." url={v.bannerImageUrl} kind="banner" disabled={!canEdit} onChange={(u) => set("bannerImageUrl", u)} />
          </div>
        </fieldset>

        <fieldset className="grid gap-2">
          <legend className="mb-1 text-xs font-medium text-ink-2">Stock que cuenta para la tienda</legend>
          {warehouses.length === 0 ? <p className="text-[13px] text-ink-2">No hay almacenes activos.</p> : (
            <>
              <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 accent-brand" checked={v.warehouseIds.length === 0} disabled={!canEdit} onChange={(e) => set("warehouseIds", e.target.checked ? [] : [warehouses[0]!.id])} />Todos los almacenes</label>
              {v.warehouseIds.length > 0 && warehouses.map((w) => (
                <label key={w.id} className="ml-6 flex items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 accent-brand" disabled={!canEdit} checked={v.warehouseIds.includes(w.id)} onChange={(e) => set("warehouseIds", e.target.checked ? [...v.warehouseIds, w.id] : v.warehouseIds.filter((x) => x !== w.id))} />{w.name}</label>
              ))}
            </>
          )}
        </fieldset>
        <div className="grid gap-2">
          <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 accent-brand" checked={v.onlyInStock} disabled={!canEdit} onChange={(e) => set("onlyInStock", e.target.checked)} />Mostrar solo productos con stock</label>
          <label className="flex items-center gap-2 text-[13px]"><input type="checkbox" className="size-4 accent-brand" checked={v.showStock} disabled={!canEdit} onChange={(e) => set("showStock", e.target.checked)} />Mostrar la cantidad disponible (y no aceptar pedidos por más de lo que hay)</label>
        </div>

        {msg && <p role={msg.ok ? "status" : "alert"} className={`rounded-lg px-3.5 py-2.5 text-[13px] ${msg.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger"}`}>{msg.text}</p>}
        {canEdit && <div className="flex justify-end"><button className={btnPrimary} disabled={busy}>{busy && <Loader2 className="size-4 animate-spin" aria-hidden />} Guardar</button></div>}
      </form>
    </Card>
  );
}

/** Sube una imagen al servidor (logo o banner de la tienda) y devuelve su ruta pública. */
function ImagePicker({ label, hint, url, kind, disabled, round, onChange }: { label: string; hint: string; url: string | null; kind: "logo" | "banner"; disabled: boolean; round?: boolean; onChange: (u: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function pick(file: File | undefined) {
    if (!file) return;
    setErr(null);
    if (file.size > 5_000_000) return setErr("La imagen supera los 5 MB.");
    setBusy(true);
    const data = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(",")[1] ?? "");
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(file);
    }).catch(() => "");
    if (!data) { setBusy(false); return setErr("No se pudo leer el archivo."); }
    const r = await bff<{ url: string }>("/bff/api/storefront/assets", "POST", { kind, fileName: file.name, contentBase64: data });
    setBusy(false);
    if (r.ok) onChange(r.data.url);
    else setErr(r.data && (r.data as { code?: string }).code === "IMAGE_INVALID" ? "Debe ser una imagen JPG, PNG, WebP o GIF." : errorText(r));
  }

  return (
    <div>
      <span className="mb-1.5 block text-xs font-medium text-ink-2">{label}</span>
      <div className="flex items-center gap-3">
        <span className={`grid size-16 shrink-0 place-items-center overflow-hidden border border-line bg-surface-muted ${round ? "rounded-full" : "rounded-lg"}`}>
          {url
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={url} alt="" className="size-full object-contain" />
            : <Store className="size-6 text-ink-3" aria-hidden />}
        </span>
        <div className="grid gap-1.5">
          <label className={`${btnSecondary} h-9 cursor-pointer px-3 ${disabled || busy ? "pointer-events-none opacity-60" : ""}`}>
            {busy && <Loader2 className="size-3.5 animate-spin" aria-hidden />}{url ? "Cambiar imagen" : "Subir imagen"}
            <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" disabled={disabled || busy} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {url && !disabled && <button type="button" className="text-left text-xs font-medium text-danger hover:underline" onClick={() => onChange(null)}>Quitar</button>}
        </div>
      </div>
      <span className="mt-1 block text-xs text-ink-3">{hint}</span>
      {err && <span role="alert" className="mt-1 block text-xs text-danger">{err}</span>}
    </div>
  );
}
