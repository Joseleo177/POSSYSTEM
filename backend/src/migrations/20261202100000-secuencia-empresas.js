'use strict';

// La migración multiempresa (20260415121000) siembra "Empresa Principal" con id = 1 escrito a
// mano, sin avanzar la secuencia. En una instalación nueva el primer alta de empresa del
// superusuario chocaba contra esa fila y el panel decía "Ese usuario ya está en uso" (el
// controlador traduce así cualquier choque de índice único). El segundo intento sí entraba,
// porque el choque ya había consumido el 1. Lo encontraron las pruebas de dinero
// (backend/tests/dinero), que arrancan siempre sobre una base vacía.
//
// En una base con empresas creadas desde el panel (Supabase) la secuencia ya va adelante y esto
// no cambia nada: setval con el máximo nunca la hace retroceder por debajo de un id existente.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`
      SELECT setval(
               pg_get_serial_sequence('companies', 'id'),
               GREATEST(
                 COALESCE((SELECT MAX("id") FROM "companies"), 1),
                 (SELECT last_value FROM companies_id_seq)
               )
             )
    `);
  },

  async down() {
    // Nada que deshacer: una secuencia alineada no rompe nada.
  },
};
