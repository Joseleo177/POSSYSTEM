-- WhatsApp por sucursal (migración 20261208100000-whatsapp-por-sucursal.js).
--
-- Correr en el editor SQL de Supabase ANTES de desplegar el backend: el modelo Warehouse lee la
-- columna nueva en todas sus consultas y, sin ella, fallan la caja, el catálogo y los reportes.
-- Es idempotente y solo agrega una columna vacía: ninguna sucursal cambia de número.

BEGIN;

ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS whatsapp VARCHAR(20);

INSERT INTO "SequelizeMeta" (name)
SELECT '20261208100000-whatsapp-por-sucursal.js'
 WHERE NOT EXISTS (SELECT 1 FROM "SequelizeMeta" WHERE name = '20261208100000-whatsapp-por-sucursal.js');

COMMIT;

-- Verificación: debe salir 1.
SELECT COUNT(*) AS columna FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'warehouses' AND column_name = 'whatsapp';
