import { PlatformPlanPatch } from "@erp/contracts";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { checkSameOriginJson, problemResponse } from "@/lib/bff-server";
import { API_URL, PT_COOKIE } from "@/lib/session";

const CODE = /^[a-z0-9][a-z0-9_-]{1,29}$/;

async function forward(req: Request, ctx: { params: Promise<{ code: string }> }, method: "PATCH" | "DELETE") {
  const bad = checkSameOriginJson(req, method === "PATCH");
  if (bad) return bad;
  const { code } = await ctx.params;
  if (!CODE.test(code)) return NextResponse.json({ code: "NOT_FOUND" }, { status: 404 });
  const token = (await cookies()).get(PT_COOKIE)?.value;
  if (!token) return NextResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
  let body: string | undefined;
  if (method === "PATCH") {
    const parsed = PlatformPlanPatch.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ code: "VALIDATION", detail: parsed.error.issues[0]?.message ?? "Datos inválidos" }, { status: 400 });
    body = JSON.stringify(parsed.data);
  }
  const res = await fetch(`${API_URL}/api/v1/platform/plans/${code}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body, cache: "no-store",
  }).catch(() => null);
  return res?.ok ? NextResponse.json(await res.json()) : problemResponse(res);
}

/** Cambia el nombre o los topes de un plan. */
export const PATCH = (req: Request, ctx: { params: Promise<{ code: string }> }) => forward(req, ctx, "PATCH");
/** Elimina un plan que ninguna empresa usa. */
export const DELETE = (req: Request, ctx: { params: Promise<{ code: string }> }) => forward(req, ctx, "DELETE");
