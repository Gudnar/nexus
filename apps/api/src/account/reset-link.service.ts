import { Inject, Injectable } from "@nestjs/common";
import { isNoEmail, type PasswordResetLinkResult } from "@erp/contracts";
import { uuidv7, withUserContext } from "@erp/db";
import { AppConfig } from "../config";
import type { Db } from "../db";
import { MailService } from "../mail/mail.service";
import { newToken } from "../security/crypto";

export const RESET_LINK_TTL_H = 24;

/**
 * Enlace de restablecimiento emitido por un administrador (de la empresa o de la plataforma). Nadie fija la contraseña de otra
 * persona: se genera un enlace de un solo uso y ella elige la suya (con su código MFA si lo tiene activo). Como quien emite el
 * enlace podría usarlo, solo se le muestra si la cuenta es exclusiva de su empresa; si la persona está en varias, va únicamente
 * por correo.
 */
@Injectable()
export class ResetLinkService {
  constructor(
    @Inject(AppConfig) private readonly config: AppConfig,
    @Inject(MailService) private readonly mail: MailService,
  ) {}

  async issue(db: Db, user: { id: string; name: string; email: string }): Promise<PasswordResetLinkResult> {
    const memberships = await withUserContext(db, user.id, (tx) => tx.membership.count());
    // Un enlace nuevo anula los anteriores sin usar.
    await db.oneTimeToken.updateMany({ where: { userId: user.id, purpose: "PASSWORD_RESET", usedAt: null }, data: { usedAt: new Date() } });
    const { token, hash } = newToken();
    await db.oneTimeToken.create({
      data: { id: uuidv7(), userId: user.id, purpose: "PASSWORD_RESET", tokenHash: hash, expiresAt: new Date(Date.now() + RESET_LINK_TTL_H * 3_600_000) },
    });
    const url = `${this.config.appPublicUrl}/reset-password?token=${token}`;
    const emailSent = isNoEmail(user.email) ? false : await this.mail.sendPasswordReset(user.email, user.name, url, RESET_LINK_TTL_H * 60).then(() => true, () => false);
    return { resetUrl: memberships <= 1 ? url : null, emailSent, expiresInHours: RESET_LINK_TTL_H, userName: user.name, email: user.email };
  }
}
