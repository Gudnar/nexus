export const AT_COOKIE = "erp_at";
export const RT_COOKIE = "erp_rt";
export const BRANCH_COOKIE = "erp_branch";
/** Sesión del administrador global (consola de plataforma): cookie y audiencia separadas. */
export const PT_COOKIE = "erp_pt";

export const API_URL = process.env.API_URL ?? "http://127.0.0.1:4300";

const REFRESH_DAYS = Number(process.env.REFRESH_COOKIE_DAYS ?? 30);

export const isProd = process.env.NODE_ENV === "production";

/** Opciones de las cookies de sesión: HttpOnly, SameSite=Lax y Secure en producción. */
export function sessionCookie(kind: "access" | "refresh", opts: { expiresIn?: number; remember?: boolean }) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProd,
    path: "/",
    ...(kind === "access"
      ? { maxAge: opts.expiresIn }
      : opts.remember === false
        ? {} // cookie de sesión: se borra al cerrar el navegador
        : { maxAge: REFRESH_DAYS * 86400 }),
  };
}

/** Segundos hasta que expira un JWT (sin verificar la firma: la verifica la API). */
export function secondsToExpiry(jwt: string): number {
  try {
    const payload = JSON.parse(atob(jwt.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    return Number(payload.exp) - Math.floor(Date.now() / 1000);
  } catch {
    return -1;
  }
}

/**
 * URL absoluta pública de una ruta de la web. Detrás de un proxy inverso `req.url` trae el host interno (localhost:4310), así que las
 * redirecciones se arman con el host y el protocolo que vio el navegador (x-forwarded-*); si el host llega como loopback y hay
 * APP_PUBLIC_URL configurada, se usa esa.
 */
export function publicUrl(req: { url: string; headers: Headers }, path: string): URL {
  const first = (v: string | null) => v?.split(",")[0]?.trim() || null;
  const own = new URL(req.url);
  const host = first(req.headers.get("x-forwarded-host")) ?? first(req.headers.get("host")) ?? own.host;
  const proto = first(req.headers.get("x-forwarded-proto")) ?? own.protocol.replace(":", "");
  const isLoopback = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/.test(host);
  const configured = process.env.APP_PUBLIC_URL;
  if (isLoopback && !req.headers.get("x-forwarded-host") && configured) {
    try { return new URL(path, configured); } catch { /* cae al host recibido */ }
  }
  return new URL(path, `${proto}://${host}`);
}
