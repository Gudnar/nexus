-- Unidad de compra en las líneas de la orden. Cantidad y costo siguen en unidad base (lo que usan stock y recepciones); aquí se
-- guarda en qué unidad se pidió y lo tecleado, para mostrar la orden como se pidió y no perder decimales al dividir el costo.
ALTER TABLE "purchase_order_line"
  ADD COLUMN "unit_id" UUID,
  ADD COLUMN "unit_factor" DECIMAL(18,6) NOT NULL DEFAULT 1,
  ADD COLUMN "unit_qty" DECIMAL(18,6),
  ADD COLUMN "unit_price" DECIMAL(18,6);

ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_tenant_id_unit_id_fkey"
  FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "unit_of_measure"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Coherencia: o no hay unidad de compra, o están los tres datos tecleados; el factor es positivo.
ALTER TABLE "purchase_order_line" ADD CONSTRAINT "purchase_order_line_unit_chk" CHECK (
  "unit_factor" > 0 AND (
    ("unit_id" IS NULL AND "unit_qty" IS NULL AND "unit_price" IS NULL)
    OR ("unit_id" IS NOT NULL AND "unit_qty" > 0 AND "unit_price" >= 0)
  )
);
