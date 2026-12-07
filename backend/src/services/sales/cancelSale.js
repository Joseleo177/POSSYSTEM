const { Sale, SaleItem, Product, ProductStock, Op, sequelize } = require("./shared");

const { assertWarehouseAccess } = require("../../middleware/auth");
const { consumoDeLinea } = require("../products/recipeStock");
const { restoreLots } = require("../products/lotStock");

module.exports = async function cancelSale(id, req) {
  const transaction = await sequelize.transaction();
  try {
    const sale = await Sale.findByPk(id, { transaction, lock: true });
    if (!sale) throw new Error("Venta no encontrada");
    // Anular devuelve inventario a una sucursal concreta.
    await assertWarehouseAccess(req, sale.warehouse_id, { optional: true });

    // Una factura con nota de crédito viva no se anula: la NC ya repuso lo devuelto y acreditó
    // su monto, y anular encima volvía a reponer todo (lo devuelto, dos veces). Primero se
    // anula la NC, que revierte lo suyo; después, la factura.
    const { Return } = require("../../models");
    const nc = await Return.findOne({
      where: { sale_id: sale.id, status: { [Op.ne]: "anulado" } },
      attributes: ["nc_number"],
      order: [["id", "ASC"]],
      transaction,
    });
    if (nc) {
      throw Object.assign(
        new Error(`Esta factura tiene la nota de crédito ${nc.nc_number || "sin número"}. Anula primero la nota de crédito y después la factura.`),
        { status: 400 }
      );
    }

    // Saldada (en parte) con un cruce de cuentas: borrar sus pagos dejaría la compra del otro lado
    // pagada sin respaldo. Se anula primero el cruce (ver services/cruces).
    {
      const { Payment } = require("../../models");
      const deCruce = await Payment.findOne({ where: { sale_id: sale.id, batch_id: { [Op.like]: "cruce:%" } }, attributes: ["batch_id"], transaction });
      if (deCruce) {
        throw Object.assign(new Error(`Esta factura está saldada con un cruce de cuentas (#${deCruce.batch_id.slice(6)}). Anula primero el cruce desde la ficha del contacto.`), { status: 400, isOperational: true });
      }
      // Lo mismo si se descontó del pago de nómina de un trabajador (services/nomina).
      const deNomina = await Payment.findOne({ where: { sale_id: sale.id, batch_id: { [Op.like]: "nomina:%" } }, attributes: ["batch_id"], transaction });
      if (deNomina) {
        throw Object.assign(new Error(`Esta factura se descontó del recibo de nómina #${deNomina.batch_id.slice(7)}. Anula primero ese recibo en Nómina.`), { status: 400, isOperational: true });
      }
    }

    const items = await SaleItem.findAll({
      where: { sale_id: sale.id },
      transaction,
    });

    // Un pedido del catálogo que todavía no fue aceptado nunca descontó inventario:
    // "devolverlo" aquí regalaría existencias que jamás salieron.
    const stockWasTaken = sale.status !== 'pedido';

    for (const item of stockWasTaken ? items : []) {
      if (!item.product_id) continue;
      const product = await Product.findByPk(item.product_id, { transaction });
      // Lo que la línea descontó (su foto), no la receta de hoy (ver recipeStock.js).
      const consumo = await consumoDeLinea(item, product, sale.created_at, transaction);

      if (consumo) {
        for (const cItem of consumo) {
          const qtyToRestore = item.quantity * parseFloat(cItem.quantity);
          const [stockEntry] = await ProductStock.findOrCreate({
            where: { warehouse_id: sale.warehouse_id, product_id: cItem.product_id },
            defaults: { qty: 0 },
            transaction,
            lock: true,
          });
          await stockEntry.increment("qty", { by: qtyToRestore, transaction });

          const totalStock = await ProductStock.sum("qty", {
            where: { product_id: cItem.product_id },
            transaction,
          });
          await Product.update({ stock: totalStock || 0 }, { where: { id: cItem.product_id }, transaction });
        }
      } else if (product && product.is_service) {
        // no-op
      } else {
        const [stockEntry] = await ProductStock.findOrCreate({
          where: { warehouse_id: sale.warehouse_id, product_id: item.product_id },
          defaults: { qty: 0 },
          transaction,
          lock: true,
        });
        const qtyToRestore = parseFloat(item.quantity);
        await stockEntry.increment("qty", { by: qtyToRestore, transaction });
        if (item.lot_allocations?.length) {
          await restoreLots({
            allocations: item.lot_allocations,
            warehouse_id: sale.warehouse_id,
            product_id: item.product_id,
            company_id: sale.company_id,
            transaction,
          });
        }

        const totalStock = await ProductStock.sum("qty", {
          where: { product_id: item.product_id },
          transaction,
        });
        await Product.update({ stock: totalStock || 0 }, { where: { id: item.product_id }, transaction });
      }
    }

    const { Payment } = require("../../models");
    await Payment.destroy({ where: { sale_id: id }, transaction });

    // Una cuenta en espera nunca llegó a ser un documento: no consumió correlativo ni se
    // entregó nada. Dejarla como 'anulado' ensuciaría el historial de facturas con algo
    // que nunca existió, así que se borra de verdad (sale_items va en cascada).
    // El resto sí se anula en lugar de destruirse: ya son documentos con número emitido.
    if (sale.status === 'espera' || sale.status === 'pedido') {
      await sale.destroy({ transaction });
    } else {
      // Si el saldo se había exonerado, el perdón muere con la factura: anulada ya no debe
      // nada, y dejar el monto puesto lo seguiría contando como saldo perdonado del período.
      await sale.update({
        status: 'anulado',
        forgiven_amount: 0,
        forgiven_reason: null,
        forgiven_by: null,
        forgiven_at: null,
      }, { transaction });
    }

    await transaction.commit();
  } catch (err) {
    await transaction.rollback();
    throw err;
  }
};
