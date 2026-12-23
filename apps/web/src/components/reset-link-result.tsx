"use client";

import { isNoEmail, type PasswordResetLinkResult } from "@erp/contracts";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { btnPrimary, btnSecondary, inputCls } from "@/components/ui";

/** Resultado de emitir un enlace de restablecimiento: el enlace se muestra una sola vez, solo si la cuenta es exclusiva de la empresa. */
export function ResetLinkResult({ r, onClose }: { r: PasswordResetLinkResult; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(r.resetUrl ?? ""); setCopied(true); } catch { /* se puede seleccionar a mano */ } };
  return (
    <div className="grid gap-4 text-[13px]" data-testid="reset-link-result">
      {r.resetUrl ? (
        <>
          <p>Envía este enlace a <strong>{r.userName}</strong> {isNoEmail(r.email) ? "(usuario sin correo)" : `(${r.email})`} para que cree una contraseña nueva. {isNoEmail(r.email) ? "Compártelo tú (por ejemplo por WhatsApp)." : r.emailSent ? "También se lo enviamos por correo." : "No se pudo enviar el correo: compártelo tú."} Vence en {r.expiresInHours} horas, sirve una sola vez y no volverá a mostrarse.</p>
          <div className="flex items-center gap-2">
            <input readOnly aria-label="Enlace de restablecimiento" value={r.resetUrl} className={`${inputCls} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
            <button className={btnSecondary} onClick={copy}>{copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}{copied ? "Copiado" : "Copiar"}</button>
          </div>
        </>
      ) : (
        <p>
          {r.emailSent
            ? <>Enviamos el enlace a <strong>{r.email}</strong>. </>
            : <>No se pudo enviar el correo a <strong>{r.email}</strong>. Inténtalo más tarde. </>}
          Esa persona también tiene acceso a otras empresas, así que por seguridad el enlace no se muestra aquí: solo llega a su correo. Vence en {r.expiresInHours} horas y sirve una sola vez.
        </p>
      )}
      <div className="flex justify-end"><button className={btnPrimary} onClick={onClose}>Listo</button></div>
    </div>
  );
}
