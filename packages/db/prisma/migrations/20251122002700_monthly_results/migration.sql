-- CreateEnum
CREATE TYPE "MonthStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "month_period" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "status" "MonthStatus" NOT NULL DEFAULT 'OPEN',
    "current_version" INTEGER NOT NULL DEFAULT 0,
    "reopened_count" INTEGER NOT NULL DEFAULT 0,
    "closed_at" TIMESTAMP(3),
    "closed_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "month_period_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "month_closing" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "net_profit" DECIMAL(18,2) NOT NULL,
    "data" JSONB NOT NULL,
    "note" TEXT,
    "closed_by_id" UUID NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "month_closing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "month_period_tenant_id_id_key" ON "month_period"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "month_period_tenant_id_period_key" ON "month_period"("tenant_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "month_closing_tenant_id_id_key" ON "month_closing"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "month_closing_tenant_id_period_version_key" ON "month_closing"("tenant_id", "period", "version");

-- AddForeignKey
ALTER TABLE "month_period" ADD CONSTRAINT "month_period_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "month_closing" ADD CONSTRAINT "month_closing_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "month_closing" ADD CONSTRAINT "month_closing_tenant_id_period_id_fkey" FOREIGN KEY ("tenant_id", "period_id") REFERENCES "month_period"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Integridad ───────────────────────────────────────────────────────
ALTER TABLE month_period ADD CONSTRAINT month_period_format CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE month_period ADD CONSTRAINT month_period_closed_fields CHECK ((status = 'CLOSED') = (closed_at IS NOT NULL) AND (status <> 'CLOSED' OR current_version >= 1));
ALTER TABLE month_closing ADD CONSTRAINT month_closing_version CHECK (version >= 1);
-- La foto lleva el mismo mes que el período al que pertenece.
CREATE FUNCTION month_closing_check_period() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  p text;
BEGIN
  SELECT period INTO p FROM month_period WHERE tenant_id = NEW.tenant_id AND id = NEW.period_id;
  IF p IS DISTINCT FROM NEW.period THEN
    RAISE EXCEPTION 'La foto de cierre no corresponde al mes del período' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER month_closing_period BEFORE INSERT ON month_closing FOR EACH ROW EXECUTE FUNCTION month_closing_check_period();

-- ── RLS, inmutabilidad de tenant_id y grants ─────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['month_period', 'month_closing'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$
      CREATE POLICY tenant_isolation ON %I
        USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
        WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
    $p$, t);
    EXECUTE format($p$
      CREATE TRIGGER %I BEFORE UPDATE ON %I
        FOR EACH ROW EXECUTE FUNCTION forbid_tenant_change()
    $p$, t || '_tenant_immutable', t);
  END LOOP;
END $$;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['erp_app', 'erp_platform'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON month_period TO %I', r);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON month_period FROM %I', r);
      -- La foto de un cierre no se corrige ni se borra: se reabre el mes y se cierra de nuevo (otra versión).
      EXECUTE format('GRANT SELECT, INSERT ON month_closing TO %I', r);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON month_closing FROM %I', r);
    END IF;
  END LOOP;
END $$;
