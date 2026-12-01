-- Fusionar contactos duplicados (migración 20261201100000-fusion-contactos.js).
--
-- Correr en el editor SQL de Supabase ANTES de desplegar el backend. Es idempotente y solo crea
-- una tabla nueva: no toca contactos, ventas ni compras.
--
-- Qué es: el registro de cada fusión (quién, cuándo, los datos del duplicado y qué se movió).
-- También redirige el contacto viejo al que se conservó, para las cajas que aún lo tengan.
-- El permiso nuevo customers.merge ("Fusionar contactos duplicados") no requiere SQL: de entrada
-- solo lo tiene el administrador (permissions.all).

BEGIN;

CREATE TABLE IF NOT EXISTS contactos_fusionados (
  id             SERIAL PRIMARY KEY,
  company_id     INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  lote           VARCHAR(40) NOT NULL,
  accion         VARCHAR(10) NOT NULL CHECK (accion IN ('unida', 'pasada')),
  origen_id      INTEGER NOT NULL,
  destino_id     INTEGER NOT NULL,
  antes          JSONB NOT NULL,
  destino_antes  JSONB,
  movidos        JSONB NOT NULL DEFAULT '{}'::jsonb,
  employee_id    INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS contactos_fusionados_origen
  ON contactos_fusionados (origen_id) WHERE accion = 'unida';
CREATE INDEX IF NOT EXISTS contactos_fusionados_destino ON contactos_fusionados (company_id, destino_id);
ALTER TABLE contactos_fusionados ENABLE ROW LEVEL SECURITY;

INSERT INTO "SequelizeMeta" (name)
SELECT '20261201100000-fusion-contactos.js'
 WHERE NOT EXISTS (SELECT 1 FROM "SequelizeMeta" WHERE name = '20261201100000-fusion-contactos.js');

COMMIT;

-- Verificación: deben salir las 11 columnas y rls = true.
SELECT (SELECT COUNT(*) FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'contactos_fusionados') AS columnas,
       (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.contactos_fusionados'::regclass) AS rls;
