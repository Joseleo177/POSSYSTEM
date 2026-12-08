'use strict';

// WhatsApp por sucursal (08-12-2026). Cada sede puede tener su propio número para el catálogo:
// el botón flotante, la consulta por un producto, "Escribir a la tienda" del pedido y el carrito
// por WhatsApp usan el de la sucursal elegida. Vacío = el número de la empresa (catalog_whatsapp),
// como hasta ahora.
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`ALTER TABLE warehouses ADD COLUMN IF NOT EXISTS whatsapp VARCHAR(20)`);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`ALTER TABLE warehouses DROP COLUMN IF EXISTS whatsapp`);
  },
};
