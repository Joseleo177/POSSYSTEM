const { Payment, Sale, Return, Sequelize, sequelize, Op, getSaleBalance, anularVueltos, revertirSobrantes } = require("./shared");
const { resolveSaleStatus, saleSettleTolerance } = require("../../utils/saleBalance");
const { deshacerTasaDeCobro } = require("../sales/fxRate");
const { assertWarehouseAccess } = require("../../middleware/auth");

/**
 * Elimina de una vez todos los cobros de un mismo lote.
 *
 * Un cobro conjunto entró como un solo movimiento de dinero: borrar una de sus partes dejaría
 * media caja cuadrada y media no, con facturas saldadas por un pago que ya no existe. Se
 * deshace entero o no se deshace.
 *
 * Cada factura recupera el estado que le corresponda por lo que quede cobrado en ella.
 */
module.exports = async function removeBatchPayment(batchId, req) {
  const clave = String(batchId || "").trim();
  if (!clave) {
    throw Object.assign(new Error("Lote no indicado"), { status: 400, isOperational: true });
  }
  const { esDeCruce, ERROR_PAGO_DE_CRUCE } = require("../cruces");
  if (esDeCruce(clave)) throw Object.assign(new Error(ERROR_PAGO_DE_CRUCE), { status: 400, isOperational: true });
  const { esDeNomina, ERROR_PAGO_DE_NOMINA } = require("../nomina");
  if (esDeNomina(clave)) throw Object.assign(new Error(ERROR_PAGO_DE_NOMINA), { status: 400, isOperational: true });

  const t = await sequelize.transaction();
  try {
    const pagos = await Payment.findAll({ where: { batch_id: clave }, transaction: t, lock: true });
    if (!pagos.length) {
      throw Object.assign(new Error("Cobro no encontrado"), { status: 404, isOperational: true });
    }

    const saleIds = [...new Set(pagos.map(p => p.sale_id))];
    // Todas las facturas del lote tienen que ser de una sede del empleado: el lote se borra
    // entero o no se borra, así que una sola ajena lo frena completo.
    const facturas = await Sale.findAll({ where: { id: saleIds }, attributes: ["id", "warehouse_id"], transaction: t });
    for (const f of facturas) await assertWarehouseAccess(req, f.warehouse_id, { optional: true });
    await Payment.destroy({ where: { batch_id: clave }, transaction: t });
    // El vuelto del lote cuelga de uno de sus cobros: se anula con ellos.
    const conVuelto = pagos.filter(p => parseFloat(p.change_given) > 0);
    if (conVuelto.length) {
      const venta = await Sale.findByPk(conVuelto[0].sale_id, { transaction: t });
      if (venta) await anularVueltos(conVuelto, venta, t);
    }
    // Y el sobrante que el lote dejó a favor del cliente (todas sus facturas son del mismo
    // cliente y sucursal, ver createBulkPayment).
    const primera = await Sale.findByPk(saleIds[0], { attributes: ["id", "customer_id", "warehouse_id", "company_id"], transaction: t });
    if (primera) {
      await revertirSobrantes(pagos, {
        saleIds, customerId: primera.customer_id, warehouseId: primera.warehouse_id, companyId: primera.company_id,
      }, t);
    }

    const estados = [];
    for (const saleId of saleIds) {
      const sale = await Sale.findByPk(saleId, { transaction: t, lock: true });
      if (!sale) continue;
      // La tasa de divisas aplicada en este lote se deshace si la factura queda sin cobros.
      await deshacerTasaDeCobro(sale, t);

      // Misma cuenta que el cobro: descuenta el vuelto y suma el crédito; lo exonerado va aparte.
      const cobrado = (await getSaleBalance(saleId, t)) - parseFloat(sale.forgiven_amount || 0);
      const devuelto = parseFloat(await Return.sum("total", {
        where: { sale_id: saleId, status: { [Op.ne]: "anulado" } },
        transaction: t,
      }) || 0);

      // 'anulado' y 'devuelto' los fija otro flujo: quitar un cobro no revive esas facturas.
      if (sale.status === "anulado" || sale.status === "devuelto") {
        estados.push({ sale_id: saleId, sale_status: sale.status });
        continue;
      }

      const nuevoEstado = resolveSaleStatus({
        saleTotal: sale.total,
        paid: cobrado,
        returned: devuelto,
        forgiven: sale.forgiven_amount, forgivenFx: sale.fx_forgiven,
        hasInvoice: !!sale.invoice_number,
        tolerance: await saleSettleTolerance(sale, t),
      });
      await sale.update({ status: nuevoEstado }, { transaction: t });
      estados.push({ sale_id: saleId, sale_status: nuevoEstado });
    }

    await t.commit();
    return { removed: pagos.length, sales: estados };
  } catch (e) {
    await t.rollback();
    throw e;
  }
};
