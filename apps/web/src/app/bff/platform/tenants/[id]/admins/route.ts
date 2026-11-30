import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { problemResponse } from "@/lib/bff-server";
import { API_URL, PT_COOKIE } from "@/lib/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Administradores de una empresa (solo datos de cuenta), para elegir a quién enviar el enlace de restablecimiento. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ code: "NOT_FOUND" }, { status: 404 });
  const token = (await cookies()).get(PT_COOKIE)?.value;
  if (!token) return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
  const res = await fetch(`${API_URL}/api/v1/platform/tenants/${id}/admins`, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" }).catch(() => null);
  return res?.ok ? NextResponse.json(await res.json()) : problemResponse(res);
}
