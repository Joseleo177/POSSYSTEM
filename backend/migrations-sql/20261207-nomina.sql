-- Nómina básica (migración 20261207100000-nomina.js).
-- Correr en el editor SQL de Supabase ANTES de desplegar el backend: los modelos Company, Seller,
-- CommissionPayout y TipPayout leen estas columnas. Sin ellas fallan el inicio de sesión, la caja
-- (lista de vendedores) y Comisiones y Propinas.
-- Requiere sellers (20261105), tip_payouts (20261121). Es idempotente.

BEGIN;
ALTER TABLE companies ADD COLUMN IF NOT EXISTS nomina_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE sellers ADD COLUMN IF NOT EXISTS en_nomina     BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE sellers ADD COLUMN IF NOT EXISTS cargo         VARCHAR(80);
ALTER TABLE sellers ADD COLUMN IF NOT EXISTS fecha_ingreso DATE;
ALTER TABLE sellers ADD COLUMN IF NOT EXISTS sueldo        NUMERIC(14, 2) NOT NULL DEFAULT 0;
ALTER TABLE sellers ADD COLUMN IF NOT EXISTS frecuencia    VARCHAR(12) NOT NULL DEFAULT 'quincenal';
ALTER TABLE sellers ADD COLUMN IF NOT EXISTS horario       JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE sellers ADD COLUMN IF NOT EXISTS customer_id   INTEGER REFERENCES customers(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS nomina_anticipos (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  seller_id   INTEGER NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
  tipo        VARCHAR(10) NOT NULL CHECK (tipo IN ('adelanto', 'prestamo')),
  monto       NUMERIC(14, 5) NOT NULL CHECK (monto > 0),
  cuota       NUMERIC(14, 5),
  fecha       DATE NOT NULL,
  expense_id  INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  notas       VARCHAR(300),
  estado      VARCHAR(10) NOT NULL DEFAULT 'activo',
  employee_id INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  anulado_por INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  anulado_at  TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS nomina_anticipos_seller ON nomina_anticipos (seller_id, fecha);
CREATE INDEX IF NOT EXISTS nomina_anticipos_expense ON nomina_anticipos (expense_id);
ALTER TABLE nomina_anticipos ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS nomina_recibos (
  id           SERIAL PRIMARY KEY,
  company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  seller_id    INTEGER NOT NULL REFERENCES sellers(id) ON DELETE CASCADE,
  period_from  DATE,
  period_to    DATE,
  paid_at      DATE NOT NULL,
  ingresos     NUMERIC(14, 5) NOT NULL DEFAULT 0,
  descuentos   NUMERIC(14, 5) NOT NULL DEFAULT 0,
  neto         NUMERIC(14, 5) NOT NULL DEFAULT 0 CHECK (neto >= 0),
  expense_id   INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  warehouse_id INTEGER REFERENCES warehouses(id) ON DELETE SET NULL,
  estado       VARCHAR(10) NOT NULL DEFAULT 'activo',
  notas        VARCHAR(300),
  employee_id  INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  anulado_por  INTEGER REFERENCES employees(id) ON DELETE SET NULL,
  anulado_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS nomina_recibos_seller ON nomina_recibos (seller_id, paid_at);
CREATE INDEX IF NOT EXISTS nomina_recibos_expense ON nomina_recibos (expense_id);
ALTER TABLE nomina_recibos ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS nomina_recibo_lineas (
  id          SERIAL PRIMARY KEY,
  company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  recibo_id   INTEGER NOT NULL REFERENCES nomina_recibos(id) ON DELETE CASCADE,
  tipo        VARCHAR(12) NOT NULL CHECK (tipo IN ('sueldo', 'bono', 'comision', 'propina', 'adelanto', 'prestamo', 'compra', 'descuento')),
  descripcion VARCHAR(200),
  monto       NUMERIC(14, 5) NOT NULL CHECK (monto > 0),
  anticipo_id INTEGER REFERENCES nomina_anticipos(id) ON DELETE SET NULL,
  sale_id     INTEGER REFERENCES sales(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS nomina_recibo_lineas_recibo ON nomina_recibo_lineas (recibo_id);
CREATE INDEX IF NOT EXISTS nomina_recibo_lineas_anticipo ON nomina_recibo_lineas (anticipo_id) WHERE anticipo_id IS NOT NULL;
ALTER TABLE nomina_recibo_lineas ENABLE ROW LEVEL SECURITY;

ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS nomina_recibo_id INTEGER REFERENCES nomina_recibos(id) ON DELETE SET NULL;
ALTER TABLE tip_payouts        ADD COLUMN IF NOT EXISTS nomina_recibo_id INTEGER REFERENCES nomina_recibos(id) ON DELETE SET NULL;

INSERT INTO "SequelizeMeta" (name)
SELECT '20261207100000-nomina.js'
 WHERE NOT EXISTS (SELECT 1 FROM "SequelizeMeta" WHERE name = '20261207100000-nomina.js');

COMMIT;

-- Encender el extra en una empresa (cambiar el id), o desde Empresas → editar → Nómina:
-- UPDATE companies SET nomina_enabled = true WHERE id = 0000;

-- Verificación final: debe devolver CERO filas.
SELECT esperado.t AS tabla, esperado.c AS columna_faltante
  FROM (VALUES
    ('companies', 'nomina_enabled'), ('sellers', 'en_nomina'), ('sellers', 'sueldo'), ('sellers', 'horario'),
    ('sellers', 'customer_id'), ('nomina_anticipos', 'cuota'), ('nomina_recibos', 'neto'),
    ('nomina_recibo_lineas', 'anticipo_id'), ('commission_payouts', 'nomina_recibo_id'), ('tip_payouts', 'nomina_recibo_id')
  ) AS esperado(t, c)
 WHERE NOT EXISTS (
   SELECT 1 FROM information_schema.columns ic
    WHERE ic.table_schema = 'public' AND ic.table_name = esperado.t AND ic.column_name = esperado.c
 );
