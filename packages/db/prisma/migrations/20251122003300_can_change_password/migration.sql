-- Cambio de contraseña propio: habilitable por rol y por usuario (los administradores siempre pueden).
ALTER TABLE "role" ADD COLUMN "can_change_password" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "membership" ADD COLUMN "can_change_password" BOOLEAN;
