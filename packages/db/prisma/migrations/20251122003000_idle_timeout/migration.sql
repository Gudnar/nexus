-- Tiempo de inactividad (minutos) tras el cual se cierra la sesión. Nulo = sin límite / hereda.
-- Prioridad: el del usuario (membership), si no el más corto de sus roles, si no sin límite.
ALTER TABLE "role" ADD COLUMN "idle_timeout_minutes" INTEGER;
ALTER TABLE "membership" ADD COLUMN "idle_timeout_minutes" INTEGER;
ALTER TABLE "role" ADD CONSTRAINT "role_idle_timeout_chk" CHECK ("idle_timeout_minutes" IS NULL OR "idle_timeout_minutes" BETWEEN 1 AND 1440);
ALTER TABLE "membership" ADD CONSTRAINT "membership_idle_timeout_chk" CHECK ("idle_timeout_minutes" IS NULL OR "idle_timeout_minutes" BETWEEN 1 AND 1440);

-- Última actividad de la sesión (la actualiza cada petición autenticada, como máximo una vez por minuto).
ALTER TABLE "session" ADD COLUMN "last_activity_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
