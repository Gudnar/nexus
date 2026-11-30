-- CreateEnum
CREATE TYPE "FinanceKind" AS ENUM ('INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "FinanceEntryStatus" AS ENUM ('POSTED', 'PENDING_APPROVAL', 'CANCELLED');

-- CreateTable
CREATE TABLE "finance_category" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "FinanceKind" NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "status" "CatalogStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "finance_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finance_entry" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "FinanceKind" NOT NULL,
    "category_id" UUID NOT NULL,
    "occurred_on" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "counterparty" TEXT,
    "receipt_no" TEXT,
    "description" TEXT NOT NULL,
    "status" "FinanceEntryStatus" NOT NULL DEFAULT 'POSTED',
    "cash_session_id" UUID,
    "cash_movement_id" UUID,
    "approval_request_id" UUID,
    "reversal_of_id" UUID,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_at" TIMESTAMP(3),

    CONSTRAINT "finance_entry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "finance_category_tenant_id_id_key" ON "finance_category"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_category_tenant_id_code_key" ON "finance_category"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "finance_entry_tenant_id_branch_id_occurred_on_idx" ON "finance_entry"("tenant_id", "branch_id", "occurred_on");

-- CreateIndex
CREATE INDEX "finance_entry_tenant_id_category_id_idx" ON "finance_entry"("tenant_id", "category_id");

-- CreateIndex
CREATE INDEX "finance_entry_tenant_id_reversal_of_id_idx" ON "finance_entry"("tenant_id", "reversal_of_id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_entry_tenant_id_id_key" ON "finance_entry"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "finance_entry_tenant_id_code_key" ON "finance_entry"("tenant_id", "code");

-- AddForeignKey
ALTER TABLE "finance_category" ADD CONSTRAINT "finance_category_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_entry" ADD CONSTRAINT "finance_entry_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_entry" ADD CONSTRAINT "finance_entry_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branch"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_entry" ADD CONSTRAINT "finance_entry_tenant_id_category_id_fkey" FOREIGN KEY ("tenant_id", "category_id") REFERENCES "finance_category"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_entry" ADD CONSTRAINT "finance_entry_tenant_id_cash_session_id_fkey" FOREIGN KEY ("tenant_id", "cash_session_id") REFERENCES "cash_session"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "finance_entry" ADD CONSTRAINT "finance_entry_tenant_id_reversal_of_id_fkey" FOREIGN KEY ("tenant_id", "reversal_of_id") REFERENCES "finance_entry"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Integridad ───────────────────────────────────────────────────────
ALTER TABLE finance_category ADD CONSTRAINT finance_category_code_format CHECK (code ~ '^[A-Z0-9_]{1,40}$');
-- Un asiento lleva importe positivo; su reverso, el mismo importe en negativo y ligado al original.
ALTER TABLE finance_entry ADD CONSTRAINT finance_entry_amount_sign CHECK ((reversal_of_id IS NULL AND amount > 0) OR (reversal_of_id IS NOT NULL AND amount < 0));
-- Solo un asiento registrado puede tener movimiento de caja, y un reverso solo existe registrado.
ALTER TABLE finance_entry ADD CONSTRAINT finance_entry_state CHECK (
  (status = 'POSTED' AND posted_at IS NOT NULL)
  OR (status <> 'POSTED' AND posted_at IS NULL AND cash_movement_id IS NULL AND reversal_of_id IS NULL)
);
-- Un asiento se revierte una sola vez.
CREATE UNIQUE INDEX finance_entry_one_reversal ON finance_entry (tenant_id, reversal_of_id) WHERE reversal_of_id IS NOT NULL;
-- Un reverso hereda tipo y categoría del original; no se revierte un reverso.
CREATE FUNCTION finance_entry_guard() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE
  o finance_entry%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Los ingresos y gastos no se borran: se revierten' USING ERRCODE = 'check_violation';
  ELSIF TG_OP = 'UPDATE' THEN
    -- Solo un asiento pendiente de aprobación puede cambiar (a registrado o cancelado); uno registrado es definitivo.
    IF OLD.status <> 'PENDING_APPROVAL' THEN
      RAISE EXCEPTION 'Un ingreso o gasto % no se modifica', OLD.status USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.amount IS DISTINCT FROM OLD.amount OR NEW.branch_id IS DISTINCT FROM OLD.branch_id
       OR NEW.category_id IS DISTINCT FROM OLD.category_id OR NEW.created_by_id IS DISTINCT FROM OLD.created_by_id OR NEW.code IS DISTINCT FROM OLD.code THEN
      RAISE EXCEPTION 'Solo cambian el estado y los datos de asiento' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.reversal_of_id IS NOT NULL THEN
    SELECT * INTO o FROM finance_entry WHERE tenant_id = NEW.tenant_id AND id = NEW.reversal_of_id;
    IF o.id IS NULL OR o.status <> 'POSTED' OR o.reversal_of_id IS NOT NULL OR o.kind <> NEW.kind OR o.category_id <> NEW.category_id OR o.amount <> -NEW.amount THEN
      RAISE EXCEPTION 'Reverso inválido: debe anular por completo un asiento registrado' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER finance_entry_guard_ins BEFORE INSERT ON finance_entry FOR EACH ROW EXECUTE FUNCTION finance_entry_guard();
CREATE TRIGGER finance_entry_guard_upd BEFORE UPDATE OR DELETE ON finance_entry FOR EACH ROW EXECUTE FUNCTION finance_entry_guard();

-- ── RLS, inmutabilidad de tenant_id y grants ─────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['finance_category', 'finance_entry'] LOOP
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
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON finance_category TO %I', r);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON finance_category FROM %I', r);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON finance_entry TO %I', r);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON finance_entry FROM %I', r);
    END IF;
  END LOOP;
END $$;
