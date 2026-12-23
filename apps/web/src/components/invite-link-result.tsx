"use client";

import { Check, Copy, MessageCircle } from "lucide-react";
import { useState } from "react";
import { btnPrimary, btnSecondary, inputCls } from "@/components/ui";

interface Props {
  url: string;
  name: string;
  /** Usuario de acceso (solo invitaciones sin correo). */
  username: string | null;
  /** Correo al que se intentó enviar (null = usuario sin correo). */
  email: string | null;
  onClose: () => void;
}

/**
 * Enlace de activación de un usuario, como el de «restablecer contraseña»: se muestra cuando la persona no tiene correo o cuando el
 * correo no pudo salir. El administrador se lo entrega (p. ej. por WhatsApp) y es de un solo uso.
 */
export function InviteLinkResult({ url, name, username, email, onClose }: Props) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); } catch { /* se puede seleccionar a mano */ } };
  const text = username
    ? `Hola ${name}, te habilitamos tu acceso al sistema. Abre este enlace para crear tu contraseña (sirve una sola vez y vence en 7 días): ${url}\nTu usuario para entrar será: ${username}`
    : `Hola ${name}, te invitamos al sistema. Abre este enlace para crear tu cuenta (sirve una sola vez y vence en 7 días): ${url}`;
  return (
    <div className="grid gap-4 text-[13px]" data-testid="invite-link-result">
      {username ? (
        <p>Entrega este enlace a <strong>{name}</strong>. Al abrirlo, la persona crea su contraseña y después entra al sistema con el usuario <strong className="font-mono">{username}</strong>.</p>
      ) : (
        <p>No se pudo enviar el correo a <strong>{email}</strong> (o el servidor aún no tiene correo configurado). Comparte este enlace con <strong>{name}</strong> para que cree su cuenta.</p>
      )}
      <div className="flex items-center gap-2">
        <input readOnly aria-label="Enlace de activación" value={url} className={`${inputCls} font-mono text-xs`} onFocus={(e) => e.currentTarget.select()} />
        <button className={btnSecondary} onClick={copy}>{copied ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />}{copied ? "Copiado" : "Copiar"}</button>
      </div>
      <a className={`${btnSecondary} justify-center`} href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
        <MessageCircle className="size-4" aria-hidden />Enviar por WhatsApp
      </a>
      <p className="rounded-lg bg-warning-soft px-3.5 py-2.5 text-warning">
        Este enlace solo se muestra ahora, vence en 7 días y sirve una sola vez. Si se pierde, en la pestaña Invitaciones usa «Nuevo enlace» (el anterior deja de servir). Quien tenga el enlace puede crear la cuenta, así que compártelo solo con la persona.
      </p>
      <div className="flex justify-end"><button className={btnPrimary} onClick={onClose}>Listo</button></div>
    </div>
  );
}
