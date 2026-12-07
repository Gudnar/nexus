import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { StoreInfo, StoreProduct } from "@erp/contracts";
import { API_URL } from "@/lib/session";
import { Storefront } from "./storefront";

export const dynamic = "force-dynamic";

async function load<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_URL}/api/v1/public/store/${path}`, { cache: "no-store" }).catch(() => null);
  return res?.ok ? ((await res.json()) as T) : null;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const info = await load<StoreInfo>(encodeURIComponent(slug));
  return info ? { title: { absolute: info.title }, description: info.tagline || `Catálogo de ${info.company}`, ...(info.logoUrl ? { icons: { icon: info.logoUrl } } : {}) } : { title: { absolute: "Tienda" } };
}

export default async function StorePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; c?: string; cursor?: string }> }) {
  const { slug } = await params;
  const { q, c, cursor } = await searchParams;
  const s = encodeURIComponent(slug);
  const info = await load<StoreInfo>(s);
  if (!info) notFound();
  const qs = new URLSearchParams({ limit: "24" });
  if (q?.trim()) qs.set("q", q.trim().slice(0, 80));
  if (c && /^[0-9a-f-]{36}$/i.test(c)) qs.set("categoryId", c);
  if (cursor) qs.set("cursor", cursor.slice(0, 60));
  const page = (await load<{ items: StoreProduct[]; nextCursor: string | null }>(`${s}/products?${qs}`)) ?? { items: [], nextCursor: null };
  return <Storefront slug={slug} info={info} items={page.items} nextCursor={page.nextCursor} q={q?.trim() ?? ""} categoryId={c ?? ""} hasCursor={!!cursor} />;
}
