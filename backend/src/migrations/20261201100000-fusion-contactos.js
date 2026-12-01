'use strict';

/**
 * Fusionar contactos duplicados (01-12-2026): la misma persona cargada dos veces, casi siempre
 * por un documento mal escrito. Ver services/customers/fusion.js.
 *
 * contactos_fusionados guarda una fila por ficha (cliente o proveedor) que tocó la fusión:
 *  - accion 'unida':  la ficha duplicada (origen_id) se unió a la que se conserva (destino_id) y
 *    se borró. Sirve además de redirección: una caja que todavía tenga el id viejo (venta sin
 *    conexión, carrito guardado) termina en el contacto correcto (utils/tenantRefs.js).
 *  - accion 'pasada': el contacto que se conserva no tenía ficha de ese tipo, así que la del
 *    duplicado pasó a ser suya, con su documento. El id no cambia (origen_id = destino_id).
 * `antes`, `destino_antes` y `movidos` (ids por tabla) son el rastro para reconstruirla a mano.
 *
 * origen_id y destino_id van sin llave foránea: el origen ya no existe en customers.
 */
const SQL_UP = `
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
`;

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(t => queryInterface.sequelize.query(SQL_UP, { transaction: t }));
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query('DROP TABLE IF EXISTS contactos_fusionados;');
  },
};
