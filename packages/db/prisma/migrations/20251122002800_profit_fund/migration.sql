-- CreateEnum
CREATE TYPE "FundUseKind" AS ENUM ('CAPITAL_PURCHASE', 'OWNER_WITHDRAWAL');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('MACHINE', 'EQUIPMENT', 'VEHICLE', 'FURNITURE', 'OTHER');

-- CreateTable
CREATE TABLE "fund_use" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "FundUseKind" NOT NULL,
    "title" TEXT NOT NULL,
    "asset_kind" "AssetKind",
    "supplier_id" UUID,
    "amount" DECIMAL(18,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "occurred_on" DATE NOT NULL,
    "receipt_no" TEXT,
    "notes" TEXT,
    "unfunded_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "override_reason" TEXT,
    "cash_session_id" UUID,
    "cash_movement_id" UUID,
    "reversal_of_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fund_use_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fund_allocation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "use_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fund_allocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fund_use_tenant_id_kind_occurred_on_idx" ON "fund_use"("tenant_id", "kind", "occurred_on");

-- CreateIndex
CREATE INDEX "fund_use_tenant_id_reversal_of_id_idx" ON "fund_use"("tenant_id", "reversal_of_id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_use_tenant_id_id_key" ON "fund_use"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_use_tenant_id_code_key" ON "fund_use"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "fund_allocation_tenant_id_period_idx" ON "fund_allocation"("tenant_id", "period");

-- CreateIndex
CREATE INDEX "fund_allocation_tenant_id_use_id_idx" ON "fund_allocation"("tenant_id", "use_id");

-- CreateIndex
CREATE UNIQUE INDEX "fund_allocation_tenant_id_id_key" ON "fund_allocation"("tenant_id", "id");

-- AddForeignKey
ALTER TABLE "fund_use" ADD CONSTRAINT "fund_use_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_use" ADD CONSTRAINT "fund_use_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branch"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_use" ADD CONSTRAINT "fund_use_tenant_id_supplier_id_fkey" FOREIGN KEY ("tenant_id", "supplier_id") REFERENCES "supplier"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_use" ADD CONSTRAINT "fund_use_tenant_id_cash_session_id_fkey" FOREIGN KEY ("tenant_id", "cash_session_id") REFERENCES "cash_session"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_use" ADD CONSTRAINT "fund_use_tenant_id_reversal_of_id_fkey" FOREIGN KEY ("tenant_id", "reversal_of_id") REFERENCES "fund_use"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocation" ADD CONSTRAINT "fund_allocation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fund_allocation" ADD CONSTRAINT "fund_allocation_tenant_id_use_id_fkey" FOREIGN KEY ("tenant_id", "use_id") REFERENCES "fund_use"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── Integridad ───────────────────────────────────────────────────────
-- Un uso lleva importe positivo; su reverso, el mismo importe en negativo y ligado al original.
ALTER TABLE fund_use ADD CONSTRAINT fund_use_amount_sign CHECK ((reversal_of_id IS NULL AND amount > 0) OR (reversal_of_id IS NOT NULL AND amount < 0));
ALTER TABLE fund_use ADD CONSTRAINT fund_use_asset CHECK ((kind = 'CAPITAL_PURCHASE') = (asset_kind IS NOT NULL));
-- Lo que no salió de utilidades solo existe en una compra de capital, con motivo, y nunca en un reverso.
ALTER TABLE fund_use ADD CONSTRAINT fund_use_unfunded CHECK (
  unfunded_amount >= 0 AND unfunded_amount <= abs(amount)
  AND (unfunded_amount = 0 OR (override_reason IS NOT NULL AND kind = 'CAPITAL_PURCHASE' AND reversal_of_id IS NULL))
);
ALTER TABLE fund_allocation ADD CONSTRAINT fund_allocation_period CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE fund_allocation ADD CONSTRAINT fund_allocation_amount CHECK (amount <> 0);
-- Un uso se revierte una sola vez.
CREATE UNIQUE INDEX fund_use_one_reversal ON fund_use (tenant_id, reversal_of_id) WHERE reversal_of_id IS NOT NULL;

CREATE FUNCTION fund_use_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  o fund_use%ROWTYPE;
BEGIN
  IF NEW.reversal_of_id IS NOT NULL THEN
    SELECT * INTO o FROM fund_use WHERE tenant_id = NEW.tenant_id AND id = NEW.reversal_of_id;
    IF o.id IS NULL OR o.reversal_of_id IS NOT NULL OR o.kind <> NEW.kind OR o.amount <> -NEW.amount THEN
      RAISE EXCEPTION 'Reverso inválido: debe anular por completo un uso registrado' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER fund_use_guard_ins BEFORE INSERT ON fund_use FOR EACH ROW EXECUTE FUNCTION fund_use_guard();

-- Un mes nunca asigna más que su utilidad cerrada, ni libera más de lo asignado. Bloquea la fila del mes: dos usos simultáneos se turnan.
CREATE FUNCTION fund_allocation_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  p month_period%ROWTYPE;
  np numeric;
  used numeric;
BEGIN
  SELECT * INTO p FROM month_period WHERE tenant_id = NEW.tenant_id AND period = NEW.period FOR UPDATE;
  IF p.id IS NULL OR (NEW.amount > 0 AND p.status <> 'CLOSED') THEN
    RAISE EXCEPTION 'El mes % no está cerrado', NEW.period USING ERRCODE = 'check_violation';
  END IF;
  SELECT net_profit INTO np FROM month_closing WHERE tenant_id = NEW.tenant_id AND period = NEW.period AND version = p.current_version;
  SELECT COALESCE(SUM(amount), 0) INTO used FROM fund_allocation WHERE tenant_id = NEW.tenant_id AND period = NEW.period;
  IF used + NEW.amount < 0 THEN
    RAISE EXCEPTION 'No se puede liberar más de lo asignado al mes %', NEW.period USING ERRCODE = 'check_violation';
  END IF;
  IF used + NEW.amount > GREATEST(COALESCE(np, 0), 0) THEN
    RAISE EXCEPTION 'La asignación supera la utilidad del mes %', NEW.period USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER fund_allocation_guard_ins BEFORE INSERT ON fund_allocation FOR EACH ROW EXECUTE FUNCTION fund_allocation_guard();

-- Un mes con utilidades asignadas no se reabre: sus cifras sostienen lo ya gastado.
CREATE FUNCTION month_period_keep_funded() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF OLD.status = 'CLOSED' AND NEW.status = 'OPEN'
     AND (SELECT COALESCE(SUM(amount), 0) FROM fund_allocation WHERE tenant_id = OLD.tenant_id AND period = OLD.period) > 0 THEN
    RAISE EXCEPTION 'El mes % tiene utilidades asignadas: revierte esos usos antes de reabrirlo', OLD.period USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER month_period_funded BEFORE UPDATE ON month_period FOR EACH ROW EXECUTE FUNCTION month_period_keep_funded();

-- ── RLS, inmutabilidad de tenant_id y grants ─────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['fund_use', 'fund_allocation'] LOOP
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
      -- Los usos del fondo y sus asignaciones no se corrigen ni se borran: se revierten.
      EXECUTE format('GRANT SELECT, INSERT ON fund_use, fund_allocation TO %I', r);
      EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON fund_use, fund_allocation FROM %I', r);
    END IF;
  END LOOP;
END $$;
