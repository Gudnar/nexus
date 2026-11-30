import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { checkSameOriginJson, problemResponse } from "@/lib/bff-server";
import { API_URL, PT_COOKIE } from "@/lib/session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Emite el enlace de un solo uso para que un administrador de la empresa fije su contraseña. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string; userId: string }> }) {
  const bad = checkSameOriginJson(req, false);
  if (bad) return bad;
  const { id, userId } = await ctx.params;
  if (!UUID.test(id) || !UUID.test(userId)) return NextResponse.json({ code: "NOT_FOUND" }, { status: 404 });
  const token = (await cookies()).get(PT_COOKIE)?.value;
  if (!token) return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
  const res = await fetch(`${API_URL}/api/v1/platform/tenants/${id}/admins/${userId}/password-reset`, {
    method: "POST", headers: { authorization: `Bearer ${token}` }, cache: "no-store",
  }).catch(() => null);
  return res?.ok ? NextResponse.json(await res.json()) : problemResponse(res);
}
