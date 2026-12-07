-- Pedidos que llegan desde la tienda pública de una empresa. No son ventas: el personal los atiende y, si procede, los convierte en una
-- venta en borrador (sale_id). Las líneas guardan una foto de lo que vio el cliente (código, nombre, cantidad y precio).
CREATE TYPE "WebOrderStatus" AS ENUM ('NEW', 'CONTACTED', 'CONFIRMED', 'DELIVERED', 'CANCELLED');

CREATE TABLE "web_order" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" "WebOrderStatus" NOT NULL DEFAULT 'NEW',
    "customer_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "delivery_method" TEXT NOT NULL,
    "address" TEXT,
    "notes" TEXT,
    "lines" JSONB NOT NULL,
    "total" DECIMAL(18,2) NOT NULL,
    "sale_id" UUID,
    "handled_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "web_order_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "web_order_tenant_id_id_key" ON "web_order"("tenant_id", "id");
CREATE UNIQUE INDEX "web_order_tenant_id_code_key" ON "web_order"("tenant_id", "code");
CREATE INDEX "web_order_tenant_id_status_created_at_idx" ON "web_order"("tenant_id", "status", "created_at");

ALTER TABLE "web_order" ADD CONSTRAINT "web_order_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "web_order" ADD CONSTRAINT "web_order_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sale"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "web_order" ADD CONSTRAINT "web_order_values" CHECK (total >= 0 AND delivery_method IN ('PICKUP', 'DELIVERY') AND jsonb_typeof(lines) = 'array');

-- ── RLS, inmutabilidad de tenant_id y grants ─────────────────────────
ALTER TABLE "web_order" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "web_order" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "web_order"
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
CREATE TRIGGER web_order_tenant_immutable BEFORE UPDATE ON "web_order" FOR EACH ROW EXECUTE FUNCTION forbid_tenant_change();

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['erp_app', 'erp_platform'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON web_order TO %I', r);
      EXECUTE format('REVOKE DELETE, TRUNCATE ON web_order FROM %I', r);
    END IF;
  END LOOP;
END $$;
