-- Vacía los datos que dejó la migración desde el sistema anterior (catálogo, terceros, almacenes, stock, precios y ventas históricas)
-- de UNA empresa, para volver a migrarla desde un volcado más reciente. NO toca usuarios, roles, sucursales, impuestos, ni la auditoría.
--
-- Se ejecuta como superusuario de PostgreSQL (desactiva triggers y llaves foráneas solo durante esta transacción):
--   Simulación (no borra nada):  sudo -u postgres psql -d erp -v slug=moyacenter -v commit=0 -f infra/reset-migrated-data.sql
--   Borrar de verdad:            sudo -u postgres psql -d erp -v slug=moyacenter -v commit=1 -f infra/reset-migrated-data.sql
--
-- GUARDAS: se detiene sin borrar si la empresa ya tiene actividad propia (compras, cotizaciones, cajas, conteos, transferencias,
-- reservas, devoluciones, cuentas por pagar, asientos de finanzas, fotos de producto, marcas, grupos, importaciones, ventas o ajustes
-- que no vengan de la migración). Haz un respaldo antes: pg_dump -Fc -d erp -f respaldo.dump

\set ON_ERROR_STOP on
BEGIN;
SET LOCAL session_replication_role = replica;

SELECT id AS tid FROM tenant WHERE slug = :'slug' \gset
\if :{?tid}
\else
  \echo 'No existe la empresa'
  \quit
\endif

SELECT set_config('mig.tid', :'tid', true);

DO $$
DECLARE
  t uuid := current_setting('mig.tid')::uuid;
  n bigint;
  tbl text;
BEGIN
  -- Tablas con actividad propia: deben estar vacías.
  FOREACH tbl IN ARRAY ARRAY['purchase_order','purchase_order_line','goods_receipt','goods_receipt_line','quote','quote_line','cash_register','cash_session',
    'cash_movement','inventory_count','inventory_count_line','stock_transfer','stock_reservation','sale_return','sale_return_line','refund','payable',
    'supplier_payment','supplier_bank_account','finance_entry','fund_use','fund_allocation','product_group','product_image','brand','import_job',
    'valuation_policy','approval_request','sale_line_allocation'] LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE tenant_id = $1', tbl) INTO n USING t;
    IF n > 0 THEN RAISE EXCEPTION 'La empresa tiene actividad propia en % (% filas): no se reinicia.', tbl, n; END IF;
  END LOOP;
  SELECT count(*) INTO n FROM sale WHERE tenant_id = t AND code NOT LIKE 'MC-%';
  IF n > 0 THEN RAISE EXCEPTION 'Hay % ventas que no vienen de la migración: no se reinicia.', n; END IF;
  SELECT count(*) INTO n FROM stock_adjustment WHERE tenant_id = t AND reason <> 'Saldo inicial migrado';
  IF n > 0 THEN RAISE EXCEPTION 'Hay % ajustes de stock hechos a mano: no se reinicia.', n; END IF;
  SELECT count(*) INTO n FROM stock_movement WHERE tenant_id = t AND source_type NOT IN ('ADJUSTMENT');
  IF n > 0 THEN RAISE EXCEPTION 'Hay % movimientos de stock que no son del saldo inicial: no se reinicia.', n; END IF;
END $$;

\echo '--- Filas que se borrarían / borraron ---'
CREATE TEMP TABLE reset_log (tabla text, filas bigint);

DO $$
DECLARE
  t uuid := current_setting('mig.tid')::uuid;
  tbl text;
  n bigint;
BEGIN
  -- Con las llaves foráneas desactivadas el orden no importa, pero va de lo más dependiente a lo menos.
  FOREACH tbl IN ARRAY ARRAY['payment','sale_line','sale','stock_adjustment_line','stock_adjustment','stock_movement','stock_balance','inventory_valuation',
    'lot','price_history','product_price_tier','product_price','price_list','product_barcode','product_unit_conversion','product','category','customer',
    'supplier_history','supplier','warehouse'] LOOP
    EXECUTE format('DELETE FROM %I WHERE tenant_id = $1', tbl) USING t;
    GET DIAGNOSTICS n = ROW_COUNT;
    INSERT INTO reset_log VALUES (tbl, n);
  END LOOP;
  -- Los correlativos vuelven a empezar (ventas V-, clientes C-, lotes L-, ajustes AJ-).
  UPDATE sequence SET current_value = 0 WHERE tenant_id = t AND document_type IN ('SALE','CUSTOMER','LOT','ADJUSTMENT');
  INSERT INTO audit_log (id, tenant_id, action, entity_type, entity_id, after, occurred_at)
    VALUES (gen_random_uuid(), t, 'migration.reset', 'tenant', t, (SELECT jsonb_object_agg(tabla, filas) FROM reset_log), now());
END $$;

SELECT tabla, filas FROM reset_log WHERE filas > 0 ORDER BY filas DESC;

\if :commit
  COMMIT;
  \echo 'LISTO: datos migrados borrados. Ahora vuelve a ejecutar las migraciones con el volcado nuevo.'
\else
  ROLLBACK;
  \echo 'SIMULACION: no se borro nada (usa -v commit=1 para borrar de verdad).'
\endif
