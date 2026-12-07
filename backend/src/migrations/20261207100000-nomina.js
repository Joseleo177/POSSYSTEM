'use strict';

// Nómina básica (07-12-2026), un extra general para cualquier empresa (companies.nomina_enabled,
// apagado). Decisiones del dueño del sistema:
//  - Nada de las reglas de la LOTTT (IVSS, FAOV, INCES, prestaciones, utilidades, vacaciones).
//  - La persona es la misma de Comisiones y Propinas (sellers): se le agregan sueldo, frecuencia,
//    cargo, fecha de ingreso y un horario SOLO referencial (no marca entrada ni descuenta solo).
//  - Adelantos y préstamos salen del propio módulo como egreso y se descuentan en los pagos.
//  - El pago del período (recibo) se arma con sugerencias que se editan al pagar: sueldo, bonos,
//    comisiones y propinas pendientes, menos adelantos, cuota de préstamo, compras de mercancía
//    que la tienda elige cruzar y otros descuentos. El neto sale como UN egreso "Nómina".
//  - Las compras se saldan sin mover caja: pagos sin diario, método 'nomina', lote 'nomina:<id>'
//    (como el cruce de cuentas). Anular el recibo, o su egreso en Contabilidad, deshace todo.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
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

      -- Comisiones y propinas pagadas dentro de un recibo: cuentan mientras el recibo esté vivo.
      ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS nomina_recibo_id INTEGER REFERENCES nomina_recibos(id) ON DELETE SET NULL;
      ALTER TABLE tip_payouts        ADD COLUMN IF NOT EXISTS nomina_recibo_id INTEGER REFERENCES nomina_recibos(id) ON DELETE SET NULL;
    `);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`
      ALTER TABLE tip_payouts DROP COLUMN IF EXISTS nomina_recibo_id;
      ALTER TABLE commission_payouts DROP COLUMN IF EXISTS nomina_recibo_id;
      DROP TABLE IF EXISTS nomina_recibo_lineas;
      DROP TABLE IF EXISTS nomina_recibos;
      DROP TABLE IF EXISTS nomina_anticipos;
      ALTER TABLE sellers DROP COLUMN IF EXISTS customer_id;
      ALTER TABLE sellers DROP COLUMN IF EXISTS horario;
      ALTER TABLE sellers DROP COLUMN IF EXISTS frecuencia;
      ALTER TABLE sellers DROP COLUMN IF EXISTS sueldo;
      ALTER TABLE sellers DROP COLUMN IF EXISTS fecha_ingreso;
      ALTER TABLE sellers DROP COLUMN IF EXISTS cargo;
      ALTER TABLE sellers DROP COLUMN IF EXISTS en_nomina;
      ALTER TABLE companies DROP COLUMN IF EXISTS nomina_enabled;
    `);
  },
};
