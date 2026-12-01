/**
 * A qué contacto llevó la fusión un id que ya no existe (services/customers/fusion.js), o null.
 *
 * Una caja puede seguir teniendo el contacto duplicado después de fusionarlo: una venta hecha sin
 * conexión, un carrito guardado, una tablet abierta. Se llama SOLO cuando el contacto no aparece,
 * así que una venta normal no consulta nada de más.
 */
async function contactoVigente(sequelize, id, companyId, transaction) {
  const origen = parseInt(id, 10);
  if (!origen || !companyId) return null;
  const [fila] = await sequelize.query(
    `SELECT f.destino_id
       FROM contactos_fusionados f
       JOIN customers c ON c.id = f.destino_id AND c.company_id = f.company_id
      WHERE f.origen_id = :origen AND f.company_id = :companyId AND f.accion = 'unida'`,
    { replacements: { origen, companyId }, type: sequelize.QueryTypes.SELECT, transaction },
  );
  return fila?.destino_id ?? null;
}

module.exports = { contactoVigente };
