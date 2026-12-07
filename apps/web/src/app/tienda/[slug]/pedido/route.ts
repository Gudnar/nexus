import { NextResponse } from "next/server";
import { apiPublic, checkSameOriginJson, clientIp, problemResponse } from "@/lib/bff-server";

/** Recibe el pedido del carrito y lo reenvía a la API (con la IP real del cliente para el freno de abuso). */
export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const bad = checkSameOriginJson(req);
  if (bad) return bad;
  const { slug } = await ctx.params;
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ code: "VALIDATION", title: "Pedido no válido" }, { status: 400 });
  const res = await apiPublic(`/api/v1/public/store/${encodeURIComponent(slug)}/orders`, { body, ip: clientIp(req), ua: req.headers.get("user-agent") });
  if (!res || !res.ok) return problemResponse(res);
  return NextResponse.json(await res.json(), { status: 201 });
}
